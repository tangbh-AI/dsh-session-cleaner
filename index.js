/**
 * DSH Host half: authenticated, local-only HTTP entry for the UI's confirmed
 * Session deletion. The destructive work lives in ./cleanup.js.
 */

import { createSessionCleaner, SessionCleanupError } from './cleanup.js'

export const DELETE_ROUTE = '/api/dsh-session-cleaner/delete'
const MAX_BODY_BYTES = 4096

export const inject = ['webServer', 'sessionPersistence', 'sessions', 'agents', 'workspaceRegistry']

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

function contentType(req) {
  const raw = req.headers['content-type']
  return typeof raw === 'string' ? raw.split(';', 1)[0].trim().toLowerCase() : ''
}

/**
 * Read a small JSON body. The route is state-changing, so the browser must
 * send application/json; the same-origin UI explicitly does.
 * @param {import('node:http').IncomingMessage} req request
 * @returns {Promise<Record<string, unknown>>} parsed request object
 */
async function readJsonRequest(req) {
  if (contentType(req) !== 'application/json') {
    throw new SessionCleanupError('unsupported-media-type', 'Content-Type must be application/json.', 415)
  }

  const declaredLength = Number(req.headers['content-length'])
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new SessionCleanupError('request-too-large', 'The request body is too large.', 413)
  }

  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) {
      throw new SessionCleanupError('request-too-large', 'The request body is too large.', 413)
    }
    chunks.push(chunk)
  }
  if (total === 0) {
    throw new SessionCleanupError('bad-request', 'A JSON request body is required.', 400)
  }

  let parsed
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new SessionCleanupError('bad-request', 'The request body is not valid JSON.', 400)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SessionCleanupError('bad-request', 'The request body must be a JSON object.', 400)
  }
  return parsed
}

function errorPayload(error) {
  if (error instanceof SessionCleanupError) {
    return {
      status: error.status,
      body: {
        ok: false,
        error: { code: error.code, message: error.message },
        ...(error.partial === undefined ? {} : { partial: error.partial }),
      },
    }
  }
  return {
    status: 500,
    body: {
      ok: false,
      error: { code: 'internal', message: 'Unexpected error while deleting the Session.' },
    },
  }
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx host context
 */
export function apply(ctx) {
  const cleaner = createSessionCleaner({
    sessions: ctx.sessions,
    agents: ctx.agents,
    persistence: ctx.sessionPersistence,
    registry: ctx.workspaceRegistry,
    agentRegistry: ctx.registry,
    getStorageDomain: () => ctx.get('storageDomain'),
    getAutoResume: () => ctx.get('sessionAutoResume'),
    emit: (event, id) => { ctx.emit(event, id) },
    logger: ctx.logger,
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DELETE_ROUTE,
    // Default is required too; make the intent explicit. Admission still runs
    // through Connection's same-origin checks and credential verification.
    auth: 'required',
    handler: async (req, res) => {
      try {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'Use POST.' } }, { allow: 'POST' })
          return
        }
        const body = await readJsonRequest(req)
        const result = await cleaner.deleteSession(body.sessionId)
        sendJson(res, 200, result)
      } catch (error) {
        const payload = errorPayload(error)
        if (payload.body.error.code === 'internal') {
          try {
            ctx.logger?.warn?.(`[dsh-session-cleaner] ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
          } catch {
            // No logger available; the JSON error still reaches the UI.
          }
        }
        sendJson(res, payload.status, payload.body)
      }
    },
  }), 'dsh-session-cleaner: delete route')
}
