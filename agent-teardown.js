/**
 * Locate the cleanup effect that owns a live Agent and Session.
 *
 * DSH does not expose an AgentHandle to plugins, but the Agent loop already
 * registers its complete teardown as an ordinary Cordis effect on the fiber of
 * the caller that resumed it. The public effects catalog contains only labels,
 * so this module inspects the owning fibers and returns the teardown functions.
 *
 * This is deliberately a small, shape-checked adapter around Cordis internals.
 * It never removes registry entries directly: the Agent loop's own teardown
 * cancels the current turn, waits for it to settle, closes the log, and then
 * detaches the Agent and Session from their runtime stores.
 */

const EFFECT_META = Symbol.for('cordis.effect')
const LIFECYCLE_PREFIX = 'agentLoop.lifecycle('

/** The private Cordis effect label used by dsh-agent-loop for one Session. */
export function lifecycleEffectLabel(sessionId) {
  return `${LIFECYCLE_PREFIX}${sessionId})`
}

/**
 * Find live Agent-loop lifecycle cleanup functions for exactly one Session.
 *
 * @param {object | undefined} registry Cordis `ctx.registry` service
 * @param {string} sessionId exact Session id
 * @returns {Function[]} callable effect disposers owned by live fibers
 */
export function findAgentLifecycleDisposers(registry, sessionId) {
  if (registry === null || typeof registry !== 'object' || typeof registry.values !== 'function') return []
  const label = lifecycleEffectLabel(sessionId)
  const found = []

  for (const runtime of registry.values()) {
    const fibers = runtime?.fibers
    if (fibers === null || fibers === undefined || typeof fibers[Symbol.iterator] !== 'function') continue
    for (const fiber of fibers) {
      if (fiber === null || fiber === undefined) continue
      const disposables = fiber._disposables
      if (disposables === null || disposables === undefined || typeof disposables[Symbol.iterator] !== 'function') continue
      for (const dispose of disposables) {
        if (typeof dispose !== 'function') continue
        let meta
        try {
          meta = dispose[EFFECT_META]
        } catch {
          continue
        }
        if (meta !== null && typeof meta === 'object' && meta.label === label) found.push(dispose)
      }
    }
  }

  return found
}
