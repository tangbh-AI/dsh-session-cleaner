import test from 'node:test'
import assert from 'node:assert/strict'
import { access, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createSessionCleaner, SessionCleanupError } from '../cleanup.js'
import { apply, DELETE_ROUTE } from '../index.js'

const SESSION_ID = 'session-cleaner-test'

async function exists(target) {
  try {
    await lstat(target)
    return true
  } catch {
    return false
  }
}

async function fixture(options = {}) {
  const id = options.id ?? SESSION_ID
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-session-cleaner-test-'))
  const projectDir = path.join(root, 'sessions', '--project--')
  const dir = path.join(projectDir, id)
  await mkdir(dir, { recursive: true })
  const logName = options.logName ?? 'session.v4.jsonl.zstd'
  const log = path.join(dir, logName)
  await writeFile(log, 'fake log data')
  const sibling = path.join(projectDir, 'another-session', 'session.v4.jsonl.zstd')
  await mkdir(path.dirname(sibling), { recursive: true })
  await writeFile(sibling, 'keep this sibling')

  const state = {
    live: options.live === true,
    cached: new Set([id]),
    members: new Set([id]),
    archived: new Set([id]),
    pinned: new Set([id]),
    events: [],
    failDetachOnce: options.failDetachOnce === true,
  }
  const snapshot = {
    header: { id },
    location: options.location ?? { kind: 'jsonl', path: log },
  }

  const sessions = {
    get(value) {
      return state.live && value === id ? { id: value } : undefined
    },
  }
  const persistence = {
    async stat(value) {
      if (value !== id) return undefined
      try {
        await access(log)
        return snapshot
      } catch {
        return undefined
      }
    },
  }

  const workspace = {
    id: 'workspace-test',
    async detachSession(value) {
      if (state.failDetachOnce) {
        state.failDetachOnce = false
        throw new Error('simulated workspace write failure')
      }
      state.members.delete(value)
    },
  }
  const registry = {
    list: () => [workspace],
    get archivedSessionIds() { return [...state.archived] },
    get pinnedSessionIds() { return [...state.pinned] },
    async unarchiveSession(value) { state.archived.delete(value) },
    async unpinSession(value) { state.pinned.delete(value) },
  }
  const cache = {
    table(name) {
      assert.equal(name, 'sessions')
      return {
        async delete(value) {
          return state.cached.delete(value)
        },
      }
    },
  }
  const getStorageDomain = () => ({
    get(name) {
      return name === 'session_projcache' ? cache : undefined
    },
  })
  const emit = (event, value) => {
    state.events.push({ event, id: value })
  }
  const cleaner = createSessionCleaner({
    sessions,
    persistence,
    registry,
    getStorageDomain,
    emit,
  })

  return {
    id,
    root,
    dir,
    log,
    sibling,
    state,
    snapshot,
    cleaner,
    sessions,
    persistence,
    registry,
    getStorageDomain,
    emit,
    async cleanup() {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    },
  }
}

test('deletes the session directory, cache, workspace account, archive, and pin records', async () => {
  const f = await fixture()
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.deepEqual(result, {
      ok: true,
      sessionId: f.id,
      filesRemoved: true,
      alreadyAbsent: false,
    })
    assert.equal(await exists(f.dir), false)
    assert.equal(await exists(f.root), true, 'the sessions root must remain')
    assert.equal(await exists(f.sibling), true, 'adjacent session files must remain')
    assert.equal(f.state.cached.has(f.id), false)
    assert.equal(f.state.members.has(f.id), false)
    assert.equal(f.state.archived.has(f.id), false)
    assert.equal(f.state.pinned.has(f.id), false)
    assert.deepEqual(f.state.events, [{ event: 'api-session/removed', id: f.id }])
  } finally {
    await f.cleanup()
  }
})

test('refuses a loaded session before touching files or records', async () => {
  const f = await fixture({ live: true })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'live-session')
      assert.equal(error.status, 409)
      return true
    })
    assert.equal(await exists(f.log), true)
    assert.equal(f.state.cached.has(f.id), true)
    assert.equal(f.state.members.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup()
  }
})

test('rejects a file name that is not a session log before any deletion', async () => {
  const f = await fixture({ logName: 'not-a-session-log.txt' })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'invalid-path')
      return true
    })
    assert.equal(await exists(f.log), true)
    assert.equal(f.state.cached.has(f.id), true)
    assert.equal(f.state.members.has(f.id), true)
  } finally {
    await f.cleanup()
  }
})

test('rejects a symlinked session directory', async (t) => {
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-session-cleaner-outside-'))
  const realDir = path.join(outside, 'real-session')
  await mkdir(realDir, { recursive: true })
  const realLog = path.join(realDir, 'session.v4.jsonl.zstd')
  await writeFile(realLog, 'outside data')

  const root = await mkdtemp(path.join(tmpdir(), 'dsh-session-cleaner-link-test-'))
  const projectDir = path.join(root, 'sessions', '--project--')
  await mkdir(projectDir, { recursive: true })
  const linkDir = path.join(projectDir, SESSION_ID)
  try {
    try {
      await symlink(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if (error?.code === 'EPERM' || error?.code === 'EACCES') {
        t.skip(`symlinks are unavailable: ${error.code}`)
        return
      }
      throw error
    }

    const state = { cached: new Set([SESSION_ID]), members: new Set([SESSION_ID]), archived: new Set(), pinned: new Set(), events: [] }
    const snapshot = { header: { id: SESSION_ID }, location: { kind: 'jsonl', path: path.join(linkDir, 'session.v4.jsonl.zstd') } }
    const cleaner = createSessionCleaner({
      sessions: { get: () => undefined },
      persistence: { stat: async () => snapshot },
      registry: {
        list: () => [{ id: 'ws', detachSession: async (id) => { state.members.delete(id) } }],
        archivedSessionIds: [],
        pinnedSessionIds: [],
        unarchiveSession: async () => {},
        unpinSession: async () => {},
      },
      getStorageDomain: () => ({ get: () => ({ table: () => ({ delete: async (id) => state.cached.delete(id) }) }) }),
      emit: (event, id) => { state.events.push({ event, id }) },
    })

    await assert.rejects(cleaner.deleteSession(SESSION_ID), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'invalid-path')
      return true
    })
    assert.equal(await exists(realLog), true, 'the symlink target must not be deleted')
    assert.equal(await exists(realDir), true)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    await rm(outside, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})

test('rejects a non-JSONL backend without deleting its files', async () => {
  const f = await fixture({ location: { kind: 'sqlite', path: '/tmp/sessions.db' } })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'unsupported-storage')
      return true
    })
    assert.equal(await exists(f.log), true)
    assert.equal(f.state.cached.has(f.id), true)
  } finally {
    await f.cleanup()
  }
})

test('retries after deleting the log but failing to detach the workspace record', async () => {
  const f = await fixture({ failDetachOnce: true })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'cleanup-incomplete')
      assert.equal(error.partial.filesRemoved, true)
      assert.equal(error.partial.warnings.length, 1)
      assert.equal(error.partial.warnings[0].step, 'workspace')
      return true
    })
    assert.equal(await exists(f.dir), false, 'the primary log is gone after the first attempt')
    assert.equal(f.state.members.has(f.id), true, 'the failed side effect is still present')
    assert.equal(f.state.events.length, 0, 'clients are notified only after a complete cleanup')

    const second = await f.cleaner.deleteSession(f.id)
    assert.deepEqual(second, {
      ok: true,
      sessionId: f.id,
      filesRemoved: false,
      alreadyAbsent: true,
    })
    assert.equal(f.state.members.has(f.id), false)
    assert.equal(f.state.archived.has(f.id), false)
    assert.equal(f.state.pinned.has(f.id), false)
    assert.equal(f.state.cached.has(f.id), false)
    assert.deepEqual(f.state.events, [{ event: 'api-session/removed', id: f.id }])
  } finally {
    await f.cleanup()
  }
})

test('is idempotent for an absent session id', async () => {
  const f = await fixture()
  try {
    const result = await f.cleaner.deleteSession('session-does-not-exist')
    assert.deepEqual(result, {
      ok: true,
      sessionId: 'session-does-not-exist',
      filesRemoved: false,
      alreadyAbsent: true,
    })
    assert.equal(f.state.members.has(f.id), true, 'unrelated workspace membership must remain')
    assert.equal(await exists(f.log), true)
  } finally {
    await f.cleanup()
  }
})

test('rejects a concurrent deletion of the same session', async () => {
  const f = await fixture()
  try {
    const first = f.cleaner.deleteSession(f.id)
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-busy')
      return true
    })
    const result = await first
    assert.equal(result.ok, true)
    assert.equal(await exists(f.dir), false)
  } finally {
    await f.cleanup()
  }
})

test('accepts only non-empty string session ids', async () => {
  const f = await fixture()
  try {
    for (const value of [undefined, null, '', 42, {}, []]) {
      await assert.rejects(f.cleaner.deleteSession(value), (error) => {
        assert.ok(error instanceof SessionCleanupError)
        assert.equal(error.code, 'bad-request')
        return true
      })
    }
    assert.equal(await exists(f.log), true)
  } finally {
    await f.cleanup()
  }
})

function makeResponse() {
  return {
    status: 0,
    headers: {},
    body: '',
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
    },
    end(chunk) {
      this.body += chunk ?? ''
      this.writableEnded = true
    },
  }
}

function makeRequest({ method = 'POST', body = '', contentType = 'application/json', extraHeaders = {} } = {}) {
  const req = Readable.from(body === '' ? [] : [Buffer.from(body)])
  req.method = method
  req.headers = {
    ...(contentType === undefined ? {} : { 'content-type': contentType }),
    ...(body === '' ? {} : { 'content-length': String(Buffer.byteLength(body)) }),
    ...extraHeaders,
  }
  return req
}

function installHostAdapter(f) {
  let route
  const ctx = {
    sessions: f.sessions,
    sessionPersistence: f.persistence,
    workspaceRegistry: f.registry,
    get(name) {
      return name === 'storageDomain' ? f.getStorageDomain() : undefined
    },
    emit: f.emit,
    logger: { warn() {} },
    effect(callback) {
      callback()
    },
    webServer: {
      register(value) {
        route = value
        return () => {}
      },
    },
  }
  apply(ctx)
  return route
}

test('host adapter registers an authenticated POST route and deletes the session', async () => {
  const f = await fixture()
  try {
    const route = installHostAdapter(f)
    assert.equal(route.kind, 'exact')
    assert.equal(route.path, DELETE_ROUTE)
    assert.equal(route.auth, 'required')

    const req = makeRequest({ body: JSON.stringify({ sessionId: f.id }) })
    const res = makeResponse()
    await route.handler(req, res)
    assert.equal(res.status, 200)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.deepEqual(JSON.parse(res.body), {
      ok: true,
      sessionId: f.id,
      filesRemoved: true,
      alreadyAbsent: false,
    })
    assert.equal(await exists(f.dir), false)
  } finally {
    await f.cleanup()
  }
})

test('host adapter rejects wrong methods, media types, malformed bodies, and live sessions', async () => {
  const f = await fixture()
  try {
    const route = installHostAdapter(f)

    let res = makeResponse()
    await route.handler(makeRequest({ method: 'GET' }), res)
    assert.equal(res.status, 405)
    assert.equal(res.headers.allow, 'POST')
    assert.equal(JSON.parse(res.body).error.code, 'method-not-allowed')

    res = makeResponse()
    await route.handler(makeRequest({ body: JSON.stringify({ sessionId: f.id }), contentType: 'text/plain' }), res)
    assert.equal(res.status, 415)
    assert.equal(JSON.parse(res.body).error.code, 'unsupported-media-type')

    res = makeResponse()
    await route.handler(makeRequest({ body: '{not json' }), res)
    assert.equal(res.status, 400)
    assert.equal(JSON.parse(res.body).error.code, 'bad-request')

    res = makeResponse()
    await route.handler(makeRequest({ body: JSON.stringify({ sessionId: f.id }) }), res)
    assert.equal(res.status, 200)
    assert.equal(await exists(f.dir), false)

    const live = await fixture({ live: true })
    try {
      const liveRoute = installHostAdapter(live)
      const liveRes = makeResponse()
      await liveRoute.handler(makeRequest({ body: JSON.stringify({ sessionId: live.id }) }), liveRes)
      assert.equal(liveRes.status, 409)
      assert.equal(JSON.parse(liveRes.body).error.code, 'live-session')
      assert.equal(await exists(live.dir), true)
    } finally {
      await live.cleanup()
    }
  } finally {
    await f.cleanup()
  }
})

test('host adapter rejects oversized request bodies', async () => {
  const f = await fixture()
  try {
    const route = installHostAdapter(f)
    const res = makeResponse()
    await route.handler(makeRequest({ body: 'x'.repeat(5000) }), res)
    assert.equal(res.status, 413)
    assert.equal(JSON.parse(res.body).error.code, 'request-too-large')
    assert.equal(await exists(f.dir), true)
  } finally {
    await f.cleanup()
  }
})
