/**
 * Host-side permanent deletion of one Session and its owned local records.
 *
 * DSH 0.4 exposes `workspaceRegistry.deleteSession(rootId)`: the registry
 * stops its deletion set, takes only its own Session write locks, removes the
 * stored history (subagent and side-conversation descendants included), and
 * forgets Workspace, archive and pin references. This module uses that public
 * operation instead of manipulating the JSONL store itself.
 *
 * An ordinary Agent holds its Session write handle until the Agent loop's
 * Cordis lifecycle effect is disposed. The registry's stop notification does
 * not release that handle, so a Session that is still loaded here is first
 * stopped through the same effect DSH uses to unload its runtime. Only then
 * is the official deletion called. The remaining local records are disposable
 * caches and, when installed, the interrupted-run recovery state.
 */

import { findAgentLifecycleDisposers } from './agent-teardown.js'

const MAX_SESSION_ID_LENGTH = 512
// Antivirus scanners, search indexers, and backup tools can keep a directory
// name busy briefly on Windows. DSH's JSONL deletion renames the directory
// before removing it, and reports EPERM/EACCES/EBUSY as a failed deletion.
const TRANSIENT_DELETE_CODES = new Set(['EACCES', 'EBUSY', 'EPERM'])
// Retry the same official operation with a bounded total wait of 12.6 seconds.
const DEFAULT_RETRY_DELAYS_MS = [200, 400, 800, 1600, 3200, 6400]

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

/** Find a transient file-system code on an error, its cause, or an AggregateError. */
function hasTransientDeleteCode(error, seen = new Set()) {
  if (error === null || typeof error !== 'object' || seen.has(error)) return false
  seen.add(error)
  if (typeof error.code === 'string' && TRANSIENT_DELETE_CODES.has(error.code)) return true
  if (hasTransientDeleteCode(error.cause, seen)) return true
  return Array.isArray(error.errors) && error.errors.some((child) => hasTransientDeleteCode(child, seen))
}

/** Whether a Workspace deletion failure carries a transient file-system cause. */
function isTransientDeleteFailure(error) {
  return errorName(error) === 'WorkspaceSessionDeleteFailedError'
    && hasTransientDeleteCode(error.cause ?? error)
}

/** Wait between two attempts at the same official deletion. */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Reproduce DSH's documented permanent-deletion membership rule.
 *
 * `workspaceRegistry.deleteSession` returns only members actually removed by
 * that call. A retry after a partial failure cannot see descendants that a
 * previous attempt already removed, so keep the pre-attempt set for the
 * secondary cleanup.
 */
function collectDeletionIds(rootId, headers) {
  const children = new Map()
  for (const header of headers) {
    if (header === null || typeof header !== 'object' || typeof header.id !== 'string') continue
    if (typeof header.parentSession !== 'string') continue
    if (header.origin !== 'subagent' && header.origin !== 'side') continue
    const siblings = children.get(header.parentSession)
    if (siblings === undefined) children.set(header.parentSession, [header.id])
    else if (!siblings.includes(header.id)) siblings.push(header.id)
  }
  const collected = [rootId]
  const seen = new Set(collected)
  for (let index = 0; index < collected.length; index += 1) {
    for (const child of children.get(collected[index]) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      collected.push(child)
    }
  }
  return collected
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

/** The stable name a standardized DSH deletion failure carries. */
function errorName(error) {
  return error !== null && typeof error === 'object' && typeof error.name === 'string' ? error.name : ''
}

/** Translate a Workspace registry deletion failure without leaking internals. */
function officialDeleteFailure(error) {
  switch (errorName(error)) {
    case 'WorkspaceSessionDeleteUnsupportedError':
      return new SessionCleanupError(
        'unsupported-storage',
        'The current DSH Session persistence backend does not support permanent deletion.',
        409,
      )
    case 'WorkspaceSessionDeleteOriginError':
      return new SessionCleanupError(
        'delete-origin',
        'A sub-session is deleted only together with the Session that created it.',
        409,
      )
    case 'WorkspaceSessionReleaseTimeoutError':
      return new SessionCleanupError(
        'delete-timeout',
        'DSH did not finish releasing the Session in time. Wait for running work to stop, then try again.',
        409,
      )
    case 'SessionAlreadyOwnedError':
      return new SessionCleanupError(
        'session-in-use',
        'DSH could not get exclusive write access to the Session. Another DSH process or writer is using it; try again once it is free.',
        409,
      )
    case 'WorkspaceSessionDeleteFailedError': {
      const remaining = Array.isArray(error.remainingSessionIds)
        ? error.remainingSessionIds.filter((value) => typeof value === 'string')
        : undefined
      return new SessionCleanupError(
        'delete-failed',
        `DSH could not finish deleting the Session: ${messageOf(error.cause ?? error)}`,
        500,
        remaining === undefined ? undefined : { remainingSessionIds: remaining },
      )
    }
    default:
      return new SessionCleanupError(
        'delete-failed',
        `DSH could not delete the Session: ${messageOf(error)}`,
        500,
      )
  }
}

/**
 * Build the deletion operation shared by the HTTP UI entry point and tests.
 *
 * @param {object} deps
 * @param {{ get(id: string): unknown }} deps.sessions DSH live Session store
 * @param {{ get(id: string): unknown } | undefined} [deps.agents] DSH live Agent registry
 * @param {{
 *   stat(id: string): Promise<{ location?: unknown } | undefined>,
 *   list?(): Promise<readonly { header?: { id?: string, origin?: string, parentSession?: string } }[]>,
 *   capabilities(): { delete: boolean },
 * }} deps.persistence Session persistence facade
 * @param {{ deleteSession(id: string): Promise<readonly string[]> }} deps.registry Workspace registry facade
 * @param {object} [deps.agentRegistry] Cordis registry service (`ctx.registry`) holding live fiber effects
 * @param {() => { get(name: string): { table(name: string): { delete(key: string): Promise<boolean> } } | undefined } | undefined} [deps.getStorageDomain]
 * @param {() => { decide(decision: { resume: string[], dismiss: string[], acknowledge: string[] }): unknown } | undefined} [deps.getAutoResume]
 * @param {(event: string, id: string) => void} [deps.emit]
 * @param {{ warn?: (...args: unknown[]) => void }} [deps.logger]
 * @param {readonly number[]} [deps.retryDelaysMs] test override for retry delays
 * @returns {{ deleteSession(rawId: unknown): Promise<Record<string, unknown>> }}
 */
export function createSessionCleaner(deps) {
  const inFlight = new Set()
  const retryDelaysMs = deps.retryDelaysMs === undefined
    ? DEFAULT_RETRY_DELAYS_MS
    : Array.isArray(deps.retryDelaysMs)
      ? deps.retryDelaysMs.filter((value) => Number.isFinite(value) && value >= 0)
      : []
  // A registry deletion can succeed while a secondary record fails to clean.
  // Keep the cascade report for this process so Retry also reaches descendants
  // after the registry reports the already-removed root as unknown.
  const deletedMembers = new Map()

  const warn = (message, error) => {
    try {
      deps.logger?.warn?.(`[dsh-session-cleaner] ${message}: ${messageOf(error)}`)
    } catch {
      // Logging must never change the deletion result.
    }
  }

  /** Whether either DSH runtime store still holds this Session. */
  function isLoaded(id) {
    return deps.sessions.get(id) !== undefined || deps.agents?.get?.(id) !== undefined
  }

  /**
   * Best-effort snapshot of every member the official deletion is expected to
   * remove. This is used only for cleanup bookkeeping and is allowed to fail.
   */
  async function plannedDeletionIds(id) {
    try {
      const snapshots = typeof deps.persistence.list === 'function'
        ? await deps.persistence.list()
        : []
      const live = typeof deps.sessions.list === 'function'
        ? deps.sessions.list()
        : []
      const headers = []
      for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
        if (snapshot?.header !== null && typeof snapshot?.header === 'object' && typeof snapshot.header.id === 'string') {
          headers.push(snapshot.header)
        }
      }
      for (const session of Array.isArray(live) ? live : []) {
        if (session?.header !== null && typeof session?.header === 'object' && typeof session.header.id === 'string') {
          headers.push(session.header)
        }
      }
      return collectDeletionIds(id, headers)
    } catch {
      return undefined
    }
  }

  /**
   * Stop a loaded Session through its Agent loop lifecycle effect.
   *
   * `ctx.agents.get(id)` intentionally returns the bare Agent, not the
   * AgentHandle that owns disposal. The Agent loop nevertheless registers the
   * complete teardown as `agentLoop.lifecycle(<id>)` on the cordis fiber of
   * the consumer that resumed it. Calling that effect waits for the active
   * turn to settle, closes the log writer, and removes both live entries.
   *
   * @param {string} id validated Session id
   * @returns {Promise<boolean>} whether a live Session was stopped
   */
  async function stopLoadedSession(id) {
    if (!isLoaded(id)) return false

    let disposers
    try {
      disposers = findAgentLifecycleDisposers(deps.agentRegistry, id)
    } catch (error) {
      throw new SessionCleanupError(
        'teardown-unavailable',
        `DSH could not inspect the running Session lifecycle: ${messageOf(error)}`,
        409,
      )
    }
    if (disposers.length === 0) {
      throw new SessionCleanupError(
        'teardown-unavailable',
        'DSH did not expose a safe way to stop the loaded Session in this version. No files were deleted; restart DSH, then delete it without opening it.',
        409,
      )
    }

    let lastError
    for (const dispose of disposers) {
      try {
        await dispose()
      } catch (error) {
        lastError = error
        warn(`the Agent loop teardown for ${id} reported an error`, error)
      }
      if (!isLoaded(id)) return true
    }

    if (!isLoaded(id)) return true
    throw new SessionCleanupError(
      'teardown-failed',
      `Could not stop the running Session; no files were deleted.${lastError === undefined ? '' : ` ${messageOf(lastError)}`}`,
      500,
    )
  }

  async function cleanupSidebar(id, warnings) {
    const registry = deps.registry

    // The official deletion already forgets its known members. Asking again
    // is idempotent and also handles a retry after the log disappeared but a
    // local record failed to clean up.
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

    // The auto-resume service deliberately keeps a running marker when an
    // Agent is disposed so that a graceful shutdown can resume the interrupted
    // turn. After a permanent deletion that marker must not bring the Session
    // back (or leave an orphaned recovery card). Clear the durable marker,
    // then dismiss any same-process recovery item; either step may be absent
    // when that optional service is not installed.
    try {
      const domain = deps.getStorageDomain?.()?.get('session_auto_resume')
      if (domain !== undefined) {
        await domain.table('running').delete(id)
      }
      const autoResume = deps.getAutoResume?.()
      if (autoResume !== undefined && typeof autoResume.decide === 'function') {
        autoResume.decide({ resume: [], dismiss: [id], acknowledge: [] })
      }
    } catch (error) {
      warnings.push({ step: 'resume', message: messageOf(error) })
      warn(`could not clear the interrupted-run recovery state for ${id}`, error)
    }
  }

  /**
   * Permanently delete one Session and its DSH-owned descendants. A loaded
   * root is stopped first. Calling again after a partial cleanup is safe and
   * finishes remaining cache and recovery-record work.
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
      if (typeof deps.registry?.deleteSession !== 'function') {
        throw new SessionCleanupError(
          'unsupported-runtime',
          'This DSH version does not expose the Session deletion API required by this plugin.',
          409,
        )
      }

      let snapshot
      try {
        snapshot = await deps.persistence.stat(id)
      } catch (error) {
        throw new SessionCleanupError('delete-failed', `Could not inspect the stored Session: ${messageOf(error)}`, 500)
      }

      // The registry rejects a subagent while its creator still exists. Check
      // that rule before stopping a loaded Agent so the rejection is truly
      // non-destructive (and do not trust a missing parent without checking).
      const header = snapshot?.header ?? deps.sessions.get(id)?.header
      if (header?.origin === 'subagent' && typeof header.parentSession === 'string') {
        let parentKnown = deps.sessions.get(header.parentSession) !== undefined
        if (!parentKnown) {
          try {
            parentKnown = (await deps.persistence.stat(header.parentSession)) !== undefined
          } catch {
            // The registry repeats this check with its own consistent view.
          }
        }
        if (parentKnown) {
          throw new SessionCleanupError(
            'delete-origin',
            'A sub-session is deleted only together with the Session that created it.',
            409,
          )
        }
      }

      // Check support before stopping a live Agent: an incompatible backend
      // must leave the running Session exactly as it was.
      if (snapshot !== undefined || isLoaded(id)) {
        let capabilities
        try {
          capabilities = deps.persistence.capabilities()
        } catch (error) {
          throw new SessionCleanupError('delete-failed', `Could not inspect Session deletion support: ${messageOf(error)}`, 500)
        }
        if (capabilities?.delete === false) {
          throw new SessionCleanupError(
            'unsupported-storage',
            'The current DSH Session persistence backend does not support permanent deletion.',
            409,
          )
        }
      }

      // A resume may have started while stat() yielded. The teardown is the
      // same lifecycle operation DSH uses when unloading its own runtime; it
      // waits for the current turn and log writer to settle before proceeding.
      await stopLoadedSession(id)
      if (isLoaded(id)) {
        throw new SessionCleanupError(
          'teardown-failed',
          'The Session is still loaded after stopping it. No files were deleted.',
          500,
        )
      }

      // Teardown may flush the final log or turn a temporary log into the
      // stored generation. Refresh the observed history before asking the
      // registry to delete it.
      try {
        snapshot = await deps.persistence.stat(id)
      } catch (error) {
        throw new SessionCleanupError('delete-failed', `Could not inspect the stored Session: ${messageOf(error)}`, 500)
      }

      const planned = await plannedDeletionIds(id)
      const accumulated = new Set(deletedMembers.get(id) ?? [])
      if (planned !== undefined) for (const value of planned) accumulated.add(value)
      if (accumulated.size > 0) deletedMembers.set(id, [...accumulated])

      let deletedSessionIds
      let alreadyAbsent = false
      let rememberedMembers
      let attempt = 0
      for (;;) {
        try {
          const returned = await deps.registry.deleteSession(id)
          if (Array.isArray(returned)) {
            for (const value of returned) if (typeof value === 'string') accumulated.add(value)
          }
          accumulated.add(id)
          deletedSessionIds = [...accumulated]
          deletedMembers.set(id, deletedSessionIds)
          break
        } catch (error) {
          if (errorName(error) === 'WorkspaceUnknownSessionError') {
            alreadyAbsent = true
            accumulated.add(id)
            rememberedMembers = [...accumulated]
            deletedMembers.set(id, rememberedMembers)
            deletedSessionIds = []
            break
          }

          // The registry stops removing as soon as one member fails. Keep all
          // members for the next attempt (and the cleanup after it), including
          // descendants that no longer appear in the store after a partial try.
          if (Array.isArray(error.remainingSessionIds)) {
            for (const value of error.remainingSessionIds) {
              if (typeof value === 'string') accumulated.add(value)
            }
          }
          if (accumulated.size > 0) deletedMembers.set(id, [...accumulated])

          if (isTransientDeleteFailure(error) && attempt < retryDelaysMs.length) {
            await delay(retryDelaysMs[attempt])
            attempt += 1
            continue
          }
          throw officialDeleteFailure(error)
        }
      }

      const filesRemoved = !alreadyAbsent && snapshot !== undefined
      const idsToClean = alreadyAbsent ? (rememberedMembers ?? [id]) : deletedSessionIds
      const warnings = []
      for (const targetId of idsToClean) await cleanupSidebar(targetId, warnings)
      if (warnings.length > 0) {
        throw new SessionCleanupError(
          'cleanup-incomplete',
          `DSH deleted the stored Session history, but related local records still need cleanup: ${warnings.map(w => `${w.step}: ${w.message}`).join('; ')}`,
          500,
          { filesRemoved, alreadyAbsent, warnings, deletedSessionIds },
        )
      }

      for (const targetId of idsToClean) {
        try {
          deps.emit?.('api-session/removed', targetId)
        } catch (error) {
          warn(`could not notify clients that ${targetId} was removed`, error)
        }
      }
      deletedMembers.delete(id)

      return {
        ok: true,
        sessionId: id,
        filesRemoved,
        alreadyAbsent,
        deletedSessionIds,
      }
    } finally {
      inFlight.delete(id)
    }
  }

  return { deleteSession }
}
