import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createSessionCleaner, SessionCleanupError } from '../cleanup.js'
import { findAgentLifecycleDisposers, lifecycleEffectLabel } from '../agent-teardown.js'
import { apply, DELETE_ROUTE } from '../index.js'

const SESSION_ID = 'session-cleaner-test'
const CHILD_ID = 'session-cleaner-child'

function namedError(name, fields = {}, message = name) {
  const error = new Error(message)
  error.name = name
  Object.assign(error, fields)
  return error
}

function transientDeleteFailure(remainingSessionIds, code = 'EPERM') {
  return namedError('WorkspaceSessionDeleteFailedError', {
    remainingSessionIds,
    cause: Object.assign(new Error(`${code}: simulated transient filesystem error`), { code }),
  })
}

/**
 * Small in-memory model of the DSH 0.4 services used by cleanup.js.
 * DSH owns physical session files; the registry fake owns their membership,
 * persistence visibility and returned cascade ids.
 */
function fixture(options = {}) {
  const id = options.id ?? SESSION_ID
  const descendants = options.descendants ?? []
  const members = [id, ...descendants]
  const state = {
    known: new Set(options.known ?? members),
    live: new Set(options.live === true ? [id] : []),
    agentLive: new Set(options.live === true ? [id] : []),
    members: new Set(members),
    archived: new Set(members),
    pinned: new Set(members),
    cache: new Set(members),
    resumeMarkers: new Set(members),
    resumeItems: new Set(members),
    resumeDecisions: [],
    events: [],
    order: [],
    registryCalls: [],
    registryDeleted: [],
    detachCalls: [],
    statCalls: 0,
    capabilityCalls: 0,
    capabilitiesDelete: options.capabilitiesDelete ?? true,
    capabilitiesError: options.capabilitiesError,
    statError: options.statError,
    headerExtra: options.headerExtra ?? {},
    deleteFailure: options.deleteFailure,
    deleteFailures: [...(options.deleteFailures ?? [])],
    deleteGate: options.deleteGate,
    failDetachOn: options.failDetachOn,
    failCacheOn: options.failCacheOn,
    failResumeOnce: options.failResumeOnce === true,
    lifecycleCalls: 0,
    lifecycleFinished: false,
    lifecycleSawKnown: null,
    teardownError: options.teardownError,
    leaveLoaded: options.leaveLoaded === true,
    teardownDelayMs: options.teardownDelayMs ?? 0,
  }
  const headerFor = (value) => {
    if (value === id) return { id: value, ...state.headerExtra }
    if (descendants.includes(value)) {
      return { id: value, parentSession: id, origin: 'subagent', ...(options.memberHeaders?.[value] ?? {}) }
    }
    return { id: value, ...(options.memberHeaders?.[value] ?? {}) }
  }

  const sessions = {
    get(value) {
      return state.live.has(value) ? { id: value } : undefined
    },
    list() {
      return [...state.live].map((value) => ({ header: headerFor(value) }))
    },
  }
  const agents = {
    get(value) {
      return state.agentLive.has(value) ? { id: value } : undefined
    },
  }
  const persistence = {
    async stat(value) {
      state.statCalls += 1
      state.order.push('stat')
      if (state.statError !== undefined) throw state.statError
      if (!state.known.has(value)) return undefined
      return {
        header: headerFor(value),
        location: { kind: 'jsonl', path: `/<test>/${value}/session.v4.jsonl.zstd` },
      }
    },
    async list() {
      return [...state.known].map((value) => ({ header: headerFor(value) }))
    },
    capabilities() {
      state.capabilityCalls += 1
      state.order.push('capabilities')
      if (state.capabilitiesError !== undefined) throw state.capabilitiesError
      return { delete: state.capabilitiesDelete }
    },
  }

  const workspace = {
    id: 'workspace-test',
    async detachSession(value) {
      state.detachCalls.push(value)
      if (state.failDetachOn === value) {
        state.failDetachOn = undefined
        throw new Error('simulated workspace write failure')
      }
      state.members.delete(value)
    },
  }
  const deletionSets = new Map([[id, [id, ...descendants]]])
  const registry = {
    async deleteSession(value) {
      state.registryCalls.push(value)
      state.order.push('registry-delete')
      if (state.deleteGate !== undefined) await state.deleteGate
      if (state.deleteFailures.length > 0) throw state.deleteFailures.shift()
      if (state.deleteFailure !== undefined) throw state.deleteFailure
      if (!state.known.has(value)) {
        throw namedError('WorkspaceUnknownSessionError', {}, `unknown session ${value}`)
      }
      const deleted = deletionSets.get(value) ?? [value]
      for (const member of deleted) {
        state.known.delete(member)
        state.members.delete(member)
        state.archived.delete(member)
        state.pinned.delete(member)
      }
      state.registryDeleted.push(...deleted)
      return deleted
    },
    list: () => [workspace],
    get archivedSessionIds() { return [...state.archived] },
    get pinnedSessionIds() { return [...state.pinned] },
    async unarchiveSession(value) { state.archived.delete(value) },
    async unpinSession(value) { state.pinned.delete(value) },
  }
  if (options.noDeleteApi === true) delete registry.deleteSession

  const teardown = async () => {
    state.lifecycleCalls += 1
    state.order.push('teardown')
    state.lifecycleSawKnown = state.known.has(id)
    if (state.teardownDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.teardownDelayMs))
    }
    if (state.teardownError !== undefined) throw state.teardownError
    if (!state.leaveLoaded) {
      state.live.delete(id)
      state.agentLive.delete(id)
    }
    state.lifecycleFinished = true
  }
  Object.defineProperty(teardown, Symbol.for('cordis.effect'), {
    value: { label: lifecycleEffectLabel(id), children: [] },
  })
  const cordisRegistry = {
    values() {
      return [{
        fibers: new Set([{
          _disposables: new Set(options.lifecycle === false ? [] : [teardown]),
        }]),
      }]
    },
  }

  const cacheTable = {
    async delete(value) {
      if (state.failCacheOn === value) {
        state.failCacheOn = undefined
        throw new Error('simulated projection-cache write failure')
      }
      state.cache.delete(value)
      return true
    },
  }
  const resumeTable = {
    async delete(value) {
      if (state.failResumeOnce) {
        state.failResumeOnce = false
        throw new Error('simulated recovery-store write failure')
      }
      state.resumeMarkers.delete(value)
      return true
    },
  }
  const getStorageDomain = options.noStorage === true
    ? () => undefined
    : () => ({
      get(name) {
        if (name === 'session_projcache') {
          return { table: (tableName) => { assert.equal(tableName, 'sessions'); return cacheTable } }
        }
        if (name === 'session_auto_resume' && options.autoResume !== false) {
          return { table: (tableName) => { assert.equal(tableName, 'running'); return resumeTable } }
        }
        return undefined
      },
    })
  const getAutoResume = options.autoResume === false
    ? undefined
    : () => ({
      decide(decision) {
        state.resumeDecisions.push(decision)
        for (const value of decision.dismiss) state.resumeItems.delete(value)
      },
    })
  const emit = (event, value) => {
    state.events.push({ event, id: value })
  }
  const cleaner = createSessionCleaner({
    sessions,
    agents,
    persistence,
    registry,
    agentRegistry: cordisRegistry,
    getStorageDomain,
    getAutoResume,
    emit,
    retryDelaysMs: options.retryDelaysMs,
  })

  return {
    id,
    state,
    cleaner,
    sessions,
    agents,
    persistence,
    registry,
    cordisRegistry,
    getStorageDomain,
    getAutoResume,
    emit,
  }
}

function removalEvents(ids) {
  return ids.map((id) => ({ event: 'api-session/removed', id }))
}

test('uses the 0.4 Workspace deletion API and cleans every returned member', async () => {
  const f = fixture({ descendants: [CHILD_ID] })
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.deepEqual(result, {
      ok: true,
      sessionId: f.id,
      filesRemoved: true,
      alreadyAbsent: false,
      deletedSessionIds: [f.id, CHILD_ID],
    })
    assert.deepEqual(f.state.registryCalls, [f.id])
    assert.deepEqual(f.state.registryDeleted, [f.id, CHILD_ID])
    assert.deepEqual(f.state.order, ['stat', 'capabilities', 'stat', 'registry-delete'])
    assert.deepEqual(f.state.detachCalls, [f.id, CHILD_ID])
    for (const value of [f.id, CHILD_ID]) {
      assert.equal(f.state.known.has(value), false)
      assert.equal(f.state.members.has(value), false)
      assert.equal(f.state.archived.has(value), false)
      assert.equal(f.state.pinned.has(value), false)
      assert.equal(f.state.cache.has(value), false)
      assert.equal(f.state.resumeMarkers.has(value), false)
      assert.equal(f.state.resumeItems.has(value), false)
    }
    assert.deepEqual(f.state.events, removalEvents([f.id, CHILD_ID]))
  } finally {
    await f.cleanup?.()
  }
})

test('stops a loaded session through its Agent lifecycle before calling the registry', async () => {
  const f = fixture({ live: true, descendants: [CHILD_ID], teardownDelayMs: 20 })
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.equal(result.ok, true)
    assert.deepEqual(result.deletedSessionIds, [f.id, CHILD_ID])
    assert.equal(f.state.lifecycleCalls, 1)
    assert.equal(f.state.lifecycleSawKnown, true, 'teardown must run before the registry removes stored history')
    assert.equal(f.state.lifecycleFinished, true, 'deletion must await asynchronous teardown')
    assert.equal(f.state.live.has(f.id), false)
    assert.equal(f.state.agentLive.has(f.id), false)
    assert.equal(f.state.statCalls, 2, 'persistence.stat must be refreshed after teardown')
    assert.deepEqual(f.state.order, ['stat', 'capabilities', 'teardown', 'stat', 'registry-delete'])
    assert.equal(f.state.known.has(CHILD_ID), false)
  } finally {
    await f.cleanup?.()
  }
})

test('reports teardown-unavailable and changes nothing when no lifecycle effect is exposed', async () => {
  const f = fixture({ live: true, lifecycle: false })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'teardown-unavailable')
      assert.equal(error.status, 409)
      return true
    })
    assert.equal(f.state.lifecycleCalls, 0)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.live.has(f.id), true)
    assert.equal(f.state.agentLive.has(f.id), true)
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.cache.has(f.id), true)
    assert.equal(f.state.members.has(f.id), true)
    assert.equal(f.state.resumeMarkers.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('reports teardown-failed and changes nothing when the Agent remains loaded', async () => {
  const f = fixture({ live: true, leaveLoaded: true })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'teardown-failed')
      assert.equal(error.status, 500)
      return true
    })
    assert.equal(f.state.lifecycleCalls, 1)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.live.has(f.id), true)
    assert.equal(f.state.agentLive.has(f.id), true)
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.cache.has(f.id), true)
    assert.equal(f.state.members.has(f.id), true)
    assert.equal(f.state.resumeMarkers.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('turns a thrown lifecycle failure into teardown-failed without calling the registry', async () => {
  const f = fixture({ live: true, teardownError: new Error('simulated teardown failure') })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'teardown-failed')
      assert.match(error.message, /simulated teardown failure/)
      return true
    })
    assert.equal(f.state.lifecycleCalls, 1)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.cache.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('refuses a backend without delete support before stopping the live session', async () => {
  const f = fixture({ live: true, capabilitiesDelete: false })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'unsupported-storage')
      assert.equal(error.status, 409)
      return true
    })
    assert.deepEqual(f.state.order, ['stat', 'capabilities'])
    assert.equal(f.state.lifecycleCalls, 0)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.live.has(f.id), true)
    assert.equal(f.state.cache.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('reports unsupported-runtime when the Workspace registry cannot delete sessions', async () => {
  const f = fixture({ noDeleteApi: true })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'unsupported-runtime')
      assert.equal(error.status, 409)
      return true
    })
    assert.equal(f.state.statCalls, 0)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.known.has(f.id), true)
  } finally {
    await f.cleanup?.()
  }
})

test('maps Workspace deletion errors to stable, actionable failures', async () => {
  const cases = [
    { name: 'WorkspaceSessionDeleteUnsupportedError', code: 'unsupported-storage', status: 409 },
    { name: 'WorkspaceSessionDeleteOriginError', code: 'delete-origin', status: 409 },
    { name: 'WorkspaceSessionReleaseTimeoutError', code: 'delete-timeout', status: 409 },
    { name: 'SessionAlreadyOwnedError', code: 'session-in-use', status: 409 },
  ]
  for (const item of cases) {
    const f = fixture({ deleteFailure: namedError(item.name, {}, `simulated ${item.name}`) })
    try {
      await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
        assert.ok(error instanceof SessionCleanupError)
        assert.equal(error.code, item.code)
        assert.equal(error.status, item.status)
        return true
      })
      assert.deepEqual(f.state.registryCalls, [f.id])
      assert.equal(f.state.events.length, 0)
      assert.equal(f.state.cache.has(f.id), true, 'no secondary cleanup runs after a failed registry deletion')
    } finally {
      await f.cleanup?.()
    }
  }
})

test('keeps the partial report from a failed registry deletion', async () => {
  const failure = namedError('WorkspaceSessionDeleteFailedError', {
    remainingSessionIds: [CHILD_ID],
    cause: new Error('simulated disk full'),
  })
  const f = fixture({ deleteFailure: failure, descendants: [CHILD_ID] })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-failed')
      assert.equal(error.status, 500)
      assert.match(error.message, /simulated disk full/)
      assert.deepEqual(error.partial, { remainingSessionIds: [CHILD_ID] })
      return true
    })
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('retries the official deletion after a transient Windows filesystem error', async () => {
  const f = fixture({
    deleteFailures: [transientDeleteFailure([SESSION_ID])],
    retryDelaysMs: [0],
  })
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.equal(result.ok, true)
    assert.deepEqual(result.deletedSessionIds, [f.id])
    assert.deepEqual(f.state.registryCalls, [f.id, f.id])
    assert.equal(f.state.known.has(f.id), false)
    assert.equal(f.state.cache.has(f.id), false)
    assert.deepEqual(f.state.events, removalEvents([f.id]))
  } finally {
    await f.cleanup?.()
  }
})

test('stops retrying after the bounded transient filesystem retry budget', async () => {
  const f = fixture({
    deleteFailures: [
      transientDeleteFailure([SESSION_ID]),
      transientDeleteFailure([SESSION_ID], 'EBUSY'),
      transientDeleteFailure([SESSION_ID], 'EACCES'),
    ],
    retryDelaysMs: [0, 0],
  })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-failed')
      assert.match(error.message, /EACCES: simulated transient filesystem error/)
      return true
    })
    assert.equal(f.state.registryCalls.length, 3)
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('keeps pre-attempt descendants for cleanup when a retry only removes the root', async () => {
  const f = fixture({ descendants: [CHILD_ID], retryDelaysMs: [0] })
  let calls = 0
  f.registry.deleteSession = async (value) => {
    calls += 1
    f.state.registryCalls.push(value)
    if (calls === 1) {
      for (const member of [CHILD_ID]) {
        f.state.known.delete(member)
        f.state.members.delete(member)
        f.state.archived.delete(member)
        f.state.pinned.delete(member)
      }
      throw transientDeleteFailure([f.id])
    }
    f.state.known.delete(value)
    f.state.members.delete(value)
    f.state.archived.delete(value)
    f.state.pinned.delete(value)
    f.state.registryDeleted.push(value)
    return [value]
  }
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.deepEqual(result.deletedSessionIds, [f.id, CHILD_ID])
    assert.equal(f.state.registryCalls.length, 2)
    assert.equal(f.state.cache.has(CHILD_ID), false)
    assert.equal(f.state.resumeMarkers.has(CHILD_ID), false)
    assert.equal(f.state.resumeItems.has(CHILD_ID), false)
    assert.equal(f.state.detachCalls.includes(CHILD_ID), true)
    assert.deepEqual(f.state.events, removalEvents([f.id, CHILD_ID]))
  } finally {
    await f.cleanup?.()
  }
})

test('rejects a subagent with an existing creator before touching its live Agent', async () => {
  const parentId = 'session-cleaner-parent'
  const f = fixture({
    live: true,
    headerExtra: { origin: 'subagent', parentSession: parentId },
  })
  f.state.known.add(parentId)
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-origin')
      assert.equal(error.status, 409)
      return true
    })
    assert.equal(f.state.lifecycleCalls, 0)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.live.has(f.id), true)
    assert.equal(f.state.cache.has(f.id), true)
    assert.equal(f.state.events.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('turns a thrown persistence error before deletion into delete-failed', async () => {
  const f = fixture({ statError: new Error('simulated storage offline') })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-failed')
      assert.equal(error.status, 500)
      assert.match(error.message, /simulated storage offline/)
      return true
    })
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.lifecycleCalls, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('turns a thrown capabilities error into delete-failed without stopping the Agent', async () => {
  const f = fixture({ live: true, capabilitiesError: new Error('capabilities unavailable') })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-failed')
      assert.equal(error.status, 500)
      assert.match(error.message, /capabilities unavailable/)
      return true
    })
    assert.equal(f.state.lifecycleCalls, 0)
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.known.has(f.id), true)
  } finally {
    await f.cleanup?.()
  }
})

test('is idempotent for a missing session whose local records still remain', async () => {
  const f = fixture()
  f.state.known.delete(f.id)
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.deepEqual(result, {
      ok: true,
      sessionId: f.id,
      filesRemoved: false,
      alreadyAbsent: true,
      deletedSessionIds: [],
    })
    assert.deepEqual(f.state.registryCalls, [f.id])
    assert.equal(f.state.statCalls, 2)
    assert.equal(f.state.members.has(f.id), false)
    assert.equal(f.state.archived.has(f.id), false)
    assert.equal(f.state.pinned.has(f.id), false)
    assert.equal(f.state.cache.has(f.id), false)
    assert.equal(f.state.resumeMarkers.has(f.id), false)
    assert.equal(f.state.resumeItems.has(f.id), false)
    assert.deepEqual(f.state.events, removalEvents([f.id]))
  } finally {
    await f.cleanup?.()
  }
})

test('retries a failed cascade cleanup and still reaches a descendant after the root is absent', async () => {
  const f = fixture({ descendants: [CHILD_ID], failCacheOn: CHILD_ID })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'cleanup-incomplete')
      assert.equal(error.status, 500)
      assert.equal(error.partial.filesRemoved, true)
      assert.equal(error.partial.alreadyAbsent, false)
      assert.deepEqual(error.partial.deletedSessionIds, [f.id, CHILD_ID])
      assert.equal(error.partial.warnings.length, 1)
      assert.equal(error.partial.warnings[0].step, 'cache')
      return true
    })
    assert.equal(f.state.known.has(f.id), false)
    assert.equal(f.state.known.has(CHILD_ID), false)
    assert.equal(f.state.cache.has(CHILD_ID), true, 'the failed derived record must remain for Retry')
    assert.equal(f.state.events.length, 0, 'clients are notified after the full cleanup')

    const second = await f.cleaner.deleteSession(f.id)
    assert.equal(second.ok, true)
    assert.equal(second.alreadyAbsent, true)
    assert.equal(second.filesRemoved, false)
    assert.deepEqual(second.deletedSessionIds, [])
    assert.equal(f.state.cache.has(CHILD_ID), false)
    assert.deepEqual(f.state.events, removalEvents([f.id, CHILD_ID]))
  } finally {
    await f.cleanup?.()
  }
})

test('reports and then retries a failed interrupted-run recovery cleanup', async () => {
  const f = fixture({ failResumeOnce: true })
  try {
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'cleanup-incomplete')
      assert.equal(error.partial.filesRemoved, true)
      assert.equal(error.partial.warnings.length, 1)
      assert.equal(error.partial.warnings[0].step, 'resume')
      return true
    })
    assert.equal(f.state.known.has(f.id), false)
    assert.equal(f.state.resumeMarkers.has(f.id), true, 'the durable marker still needs cleanup')
    assert.equal(f.state.resumeItems.has(f.id), true, 'the recovery card still needs dismissal')
    assert.equal(f.state.events.length, 0)

    const second = await f.cleaner.deleteSession(f.id)
    assert.equal(second.ok, true)
    assert.equal(second.alreadyAbsent, true)
    assert.equal(f.state.resumeMarkers.has(f.id), false)
    assert.equal(f.state.resumeItems.has(f.id), false)
    assert.deepEqual(f.state.resumeDecisions.at(-1), {
      resume: [],
      dismiss: [f.id],
      acknowledge: [],
    })
    assert.deepEqual(f.state.events, removalEvents([f.id]))
  } finally {
    await f.cleanup?.()
  }
})

test('does not require optional cache or interrupted-run services', async () => {
  const f = fixture({ autoResume: false, noStorage: true })
  try {
    const result = await f.cleaner.deleteSession(f.id)
    assert.equal(result.ok, true)
    assert.equal(f.state.known.has(f.id), false)
    assert.deepEqual(f.state.events, removalEvents([f.id]))
  } finally {
    await f.cleanup?.()
  }
})

test('teardown locator finds only the exact lifecycle effect on live fibers', () => {
  const id = 'session-effect-match'
  const wrong = Object.assign(() => {}, {
    [Symbol.for('cordis.effect')]: { label: lifecycleEffectLabel(`${id}-other`), children: [] },
  })
  const right = Object.assign(() => {}, {
    [Symbol.for('cordis.effect')]: { label: lifecycleEffectLabel(id), children: [] },
  })
  const scopeOnly = Object.assign(() => {}, {
    [Symbol.for('cordis.effect')]: { label: `agentLoop.scope(${id})`, children: [] },
  })
  const registry = {
    values() {
      return [
        { fibers: new Set([{ _disposables: new Set([wrong, right]) }]) },
        { fibers: [{ _disposables: [scopeOnly] }] },
        { fibers: new Set([{}]) },
        {},
      ]
    },
  }
  assert.deepEqual(findAgentLifecycleDisposers(registry, id), [right])
  assert.deepEqual(findAgentLifecycleDisposers(undefined, id), [])
  assert.deepEqual(findAgentLifecycleDisposers({}, id), [])
  assert.deepEqual(findAgentLifecycleDisposers(registry, `${id}-missing`), [])
})

test('rejects a concurrent deletion of the same session', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const f = fixture({ deleteGate: gate })
  try {
    const first = f.cleaner.deleteSession(f.id)
    while (f.state.registryCalls.length === 0) await new Promise((resolve) => setImmediate(resolve))
    await assert.rejects(f.cleaner.deleteSession(f.id), (error) => {
      assert.ok(error instanceof SessionCleanupError)
      assert.equal(error.code, 'delete-busy')
      return true
    })
    release()
    const result = await first
    assert.equal(result.ok, true)
    assert.equal(f.state.known.has(f.id), false)
  } finally {
    release?.()
    await f.cleanup?.()
  }
})

test('accepts only non-empty bounded string session ids', async () => {
  const f = fixture()
  try {
    for (const value of [undefined, null, '', 42, {}, [], 'a'.repeat(513), 'id\u0000tail']) {
      await assert.rejects(f.cleaner.deleteSession(value), (error) => {
        assert.ok(error instanceof SessionCleanupError)
        assert.equal(error.code, 'bad-request')
        assert.equal(error.status, 400)
        return true
      })
    }
    assert.equal(f.state.registryCalls.length, 0)
    assert.equal(f.state.known.has(f.id), true)
  } finally {
    await f.cleanup?.()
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
    agents: f.agents,
    sessionPersistence: f.persistence,
    workspaceRegistry: f.registry,
    registry: f.cordisRegistry,
    get(name) {
      if (name === 'storageDomain') return f.getStorageDomain()
      if (name === 'sessionAutoResume') return f.getAutoResume()
      return undefined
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
  const f = fixture({ descendants: [CHILD_ID] })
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
      deletedSessionIds: [f.id, CHILD_ID],
    })
    assert.equal(f.state.known.has(f.id), false)
  } finally {
    await f.cleanup?.()
  }
})

test('host adapter deletes a live session through the Agent lifecycle', async () => {
  const f = fixture({ live: true, teardownDelayMs: 10 })
  try {
    const route = installHostAdapter(f)
    const res = makeResponse()
    await route.handler(makeRequest({ body: JSON.stringify({ sessionId: f.id }) }), res)
    assert.equal(res.status, 200)
    assert.equal(JSON.parse(res.body).ok, true)
    assert.equal(f.state.lifecycleCalls, 1)
    assert.equal(f.state.lifecycleFinished, true)
    assert.equal(f.state.live.has(f.id), false)
    assert.equal(f.state.known.has(f.id), false)
  } finally {
    await f.cleanup?.()
  }
})

test('host adapter maps teardown-unavailable to a non-destructive 409 response', async () => {
  const f = fixture({ live: true, lifecycle: false })
  try {
    const route = installHostAdapter(f)
    const res = makeResponse()
    await route.handler(makeRequest({ body: JSON.stringify({ sessionId: f.id }) }), res)
    assert.equal(res.status, 409)
    assert.equal(JSON.parse(res.body).error.code, 'teardown-unavailable')
    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.members.has(f.id), true)
  } finally {
    await f.cleanup?.()
  }
})

test('host adapter rejects wrong methods, media types, and malformed bodies', async () => {
  const f = fixture()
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

    assert.equal(f.state.known.has(f.id), true)
    assert.equal(f.state.registryCalls.length, 0)
  } finally {
    await f.cleanup?.()
  }
})

test('host adapter rejects oversized request bodies', async () => {
  const f = fixture()
  try {
    const route = installHostAdapter(f)
    const res = makeResponse()
    await route.handler(makeRequest({ body: 'x'.repeat(5000) }), res)
    assert.equal(res.status, 413)
    assert.equal(JSON.parse(res.body).error.code, 'request-too-large')
    assert.equal(f.state.known.has(f.id), true)
  } finally {
    await f.cleanup?.()
  }
})
