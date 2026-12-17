/**
 * Host-side deletion of one cold Session and its owned local records.
 *
 * DSH deliberately exposes no Session deletion API. This module keeps the
 * destructive filesystem step narrow: it only removes the directory that the
 * configured Session persistence backend itself reports for a known stored
 * Session. It never constructs a path from a client-supplied Session id.
 */

import { lstat, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

const SESSION_LOG_NAME = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/i
const MAX_SESSION_ID_LENGTH = 512

/** A failure the HTTP adapter may safely show to the local owner. */
export class SessionCleanupError extends Error {
  /**
   * @param {string} code stable machine-readable failure code
   * @param {string} message operator-facing explanation
   * @param {number} status HTTP status the adapter should use
   * @param {Record<string, unknown>} [partial] work already completed
   */
  constructor(code, message, status = 500, partial = undefined) {
    super(message)
    this.name = 'SessionCleanupError'
    this.code = code
    this.status = status
    if (partial !== undefined) this.partial = partial
  }
}

/** Human-readable text for an unknown thrown value. */
function messageOf(error) {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

/** Whether a fs error means the target has already disappeared. */
function isMissing(error) {
  return error !== null
    && typeof error === 'object'
    && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

/** Validate the only user-controlled input before it reaches any service. */
function validateSessionId(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new SessionCleanupError('bad-request', 'A non-empty string sessionId is required.', 400)
  }
  if (raw.length > MAX_SESSION_ID_LENGTH || raw.includes('\0')) {
    throw new SessionCleanupError('bad-request', 'The sessionId is not valid.', 400)
  }
  return raw
}

/**
 * Check that the backend-reported path still names a regular Session log in a
 * regular directory. Rejecting links avoids following one outside the store.
 * @param {unknown} location persistence snapshot location
 * @param {typeof import('node:fs/promises')} fs filesystem operations (injectable for tests)
 * @returns {Promise<{ directory: string, file: string }>} verified paths
 */
async function verifyLogLocation(location, fs) {
  if (location === null || typeof location !== 'object') {
    throw new SessionCleanupError('unsupported-storage', 'The Session persistence backend did not report a local log file.', 409)
  }
  const value = /** @type {{ kind?: unknown, path?: unknown }} */ (location)
  if (value.kind !== 'jsonl' || typeof value.path !== 'string' || !path.isAbsolute(value.path)) {
    throw new SessionCleanupError('unsupported-storage', 'Only the built-in JSONL Session log store is supported.', 409)
  }

  const file = path.normalize(value.path)
  const directory = path.dirname(file)
  const base = path.basename(directory)

  if (!SESSION_LOG_NAME.test(path.basename(file))
    || base === '' || base === '.' || base === '..'
    || directory === path.dirname(directory)) {
    throw new SessionCleanupError('invalid-path', 'The Session log path failed its safety check.', 409)
  }

  let fileInfo
  try {
    fileInfo = await fs.lstat(file)
  } catch (error) {
    if (isMissing(error)) {
      throw new SessionCleanupError('delete-failed', 'The reported Session log file no longer exists.', 409)
    }
    throw new SessionCleanupError('delete-failed', `Could not inspect the Session log file: ${messageOf(error)}`, 500)
  }
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) {
    throw new SessionCleanupError('invalid-path', 'The Session log is not a regular file.', 409)
  }

  let directoryInfo
  try {
    directoryInfo = await fs.lstat(directory)
  } catch (error) {
    throw new SessionCleanupError('delete-failed', `Could not inspect the Session log directory: ${messageOf(error)}`, 500)
  }
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw new SessionCleanupError('invalid-path', 'The Session log directory is not a regular directory.', 409)
  }

  // On Windows, Node's lstat reports a directory junction as a directory,
  // not as a symbolic link. Compare the resolved directory with resolving
  // only its parent: a linked final component differs, while a linked
  // ancestor (for example a symlinked DSH_HOME) stays allowed.
  let resolvedDirectory
  let resolvedParent
  try {
    resolvedDirectory = await fs.realpath(directory)
    resolvedParent = await fs.realpath(path.dirname(directory))
  } catch (error) {
    throw new SessionCleanupError('delete-failed', `Could not resolve the Session log directory: ${messageOf(error)}`, 500)
  }
  const expected = path.join(resolvedParent, base)
  const normalize = (value) => process.platform === 'win32' ? value.toLowerCase() : value
  if (normalize(resolvedDirectory) !== normalize(expected)) {
    throw new SessionCleanupError('invalid-path', 'The Session log directory must not be a symbolic link or junction.', 409)
  }

  return { directory, file }
}

/**
 * Build the deletion operation shared by the HTTP UI entry point and tests.
 *
 * @param {object} deps
 * @param {{ get(id: string): unknown }} deps.sessions DSH live Session store
 * @param {{ stat(id: string): Promise<{ location?: unknown } | undefined> }} deps.persistence persistence facade
 * @param {object} deps.registry workspace registry facade
 * @param {() => { get(name: string): { table(name: string): { delete(key: string): Promise<boolean> } } | undefined } | undefined} [deps.getStorageDomain]
 * @param {(event: string, id: string) => void} [deps.emit]
 * @param {{ warn?: (...args: unknown[]) => void }} [deps.logger]
 * @param {typeof import('node:fs/promises')} [deps.fs]
 * @returns {{ deleteSession(rawId: unknown): Promise<Record<string, unknown>> }}
 */
export function createSessionCleaner(deps) {
  const fs = deps.fs ?? { lstat, realpath, rm }
  const inFlight = new Set()

  const warn = (message, error) => {
    try {
      deps.logger?.warn?.(`[dsh-session-cleaner] ${message}: ${messageOf(error)}`)
    } catch {
      // Logging must never change the deletion result.
    }
  }

  async function cleanupSidebar(id, warnings) {
    const registry = deps.registry

    // Always ask every workspace to detach: sessionIds is filtered by live
    // headers, so checking it first can hide a stale account after the log is gone.
    try {
      for (const workspace of registry.list()) {
        try {
          await workspace.detachSession(id)
        } catch (error) {
          warnings.push({ step: 'workspace', message: messageOf(error) })
          warn(`could not detach ${id} from workspace ${String(workspace.id)}`, error)
        }
      }
    } catch (error) {
      warnings.push({ step: 'workspace', message: messageOf(error) })
      warn(`could not list workspaces while cleaning ${id}`, error)
    }

    try {
      if (registry.archivedSessionIds.includes(id)) {
        try {
          await registry.unarchiveSession(id)
        } catch (error) {
          warnings.push({ step: 'archive', message: messageOf(error) })
          warn(`could not remove ${id} from the archive set`, error)
        }
      }
    } catch (error) {
      warnings.push({ step: 'archive', message: messageOf(error) })
      warn(`could not read the archive set while cleaning ${id}`, error)
    }

    try {
      if (registry.pinnedSessionIds.includes(id)) {
        try {
          await registry.unpinSession(id)
        } catch (error) {
          warnings.push({ step: 'pin', message: messageOf(error) })
          warn(`could not remove ${id} from the pin set`, error)
        }
      }
    } catch (error) {
      warnings.push({ step: 'pin', message: messageOf(error) })
      warn(`could not read the pin set while cleaning ${id}`, error)
    }

    // The projection cache is disposable derived state stored in a storage
    // domain. Deleting through the live domain keeps its in-memory table and
    // its JSON document coherent; removing the file directly would go stale.
    try {
      const domain = deps.getStorageDomain?.()?.get('session_projcache')
      if (domain !== undefined) {
        await domain.table('sessions').delete(id)
      }
    } catch (error) {
      warnings.push({ step: 'cache', message: messageOf(error) })
      warn(`could not remove the projection cache for ${id}`, error)
    }

  }

  /**
   * Permanently delete one cold Session. A loaded/live Session is refused.
   * Calling again after a partial cleanup is safe and finishes remaining work.
   * @param {unknown} rawId Session id from a trusted local caller
   * @returns {Promise<Record<string, unknown>>} explicit result for the UI
   */
  async function deleteSession(rawId) {
    const id = validateSessionId(rawId)
    if (inFlight.has(id)) {
      throw new SessionCleanupError('delete-busy', 'A deletion for this Session is already in progress.', 409)
    }
    inFlight.add(id)
    try {
      if (deps.sessions.get(id) !== undefined) {
        throw new SessionCleanupError(
          'live-session',
          'The Session is loaded in this DSH process. Restart DSH and delete it without opening it.',
          409,
        )
      }

      let snapshot
      try {
        snapshot = await deps.persistence.stat(id)
      } catch (error) {
        throw new SessionCleanupError('delete-failed', `Could not inspect the stored Session: ${messageOf(error)}`, 500)
      }

      // A resume may have started while stat() yielded.
      if (deps.sessions.get(id) !== undefined) {
        throw new SessionCleanupError(
          'live-session',
          'The Session is loaded in this DSH process. Restart DSH and delete it without opening it.',
          409,
        )
      }

      let filesRemoved = false
      let alreadyAbsent = snapshot === undefined
      if (snapshot !== undefined) {
        const { directory } = await verifyLogLocation(snapshot.location, fs)
        try {
          await fs.rm(directory, { recursive: true, force: false, maxRetries: 3, retryDelay: 100 })
          filesRemoved = true
        } catch (error) {
          if (isMissing(error)) {
            alreadyAbsent = true
          } else {
            throw new SessionCleanupError(
              'delete-failed',
              `Could not delete the Session log directory: ${messageOf(error)}`,
              500,
            )
          }
        }

        if (filesRemoved) {
          let stillExists = false
          try {
            await fs.lstat(directory)
            stillExists = true
          } catch (error) {
            if (!isMissing(error)) {
              throw new SessionCleanupError('delete-failed', `Could not verify the Session log removal: ${messageOf(error)}`, 500)
            }
          }
          if (stillExists) {
            throw new SessionCleanupError('delete-failed', 'The Session log directory still exists after deletion.', 500)
          }
        }
      }

      const warnings = []
      await cleanupSidebar(id, warnings)
      if (warnings.length > 0) {
        throw new SessionCleanupError(
          'cleanup-incomplete',
          `Session log deletion finished, but related local records still need cleanup: ${warnings.map(w => `${w.step}: ${w.message}`).join('; ')}`,
          500,
          { filesRemoved, alreadyAbsent, warnings },
        )
      }

      try {
        deps.emit?.('api-session/removed', id)
      } catch (error) {
        warn(`could not notify clients that ${id} was removed`, error)
      }

      return {
        ok: true,
        sessionId: id,
        filesRemoved,
        alreadyAbsent,
      }
    } finally {
      inFlight.delete(id)
    }
  }

  return { deleteSession }
}
