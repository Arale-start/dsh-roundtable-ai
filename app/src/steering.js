// Run-scoped queue for user guidance sent while a round is still running.
//
// Flow:
//   POST /api/runs/steer {runId, text}
//     -> server checks activeRuns (must be active) -> steering.steer(runId, text)
//   project.js, at each model-request boundary:
//     -> request.takeGuidance()  (or takeGuidance(runId) from this module)
//     -> guidancePromptBlock(items) appended to the phase's user prompt
//   run end / abort / client disconnect:
//     -> server finally block (or the abort route) calls steering.clear(runId)
//
// Guidance never aborts the run. Queue semantics:
//   - FIFO per runId; runs are isolated (draining A never touches B)
//   - take() drains: a second take() returns [] and never re-delivers
//   - bounded: per-item maxChars (after trim), per-run maxPending messages
//   - only an active run accepts guidance; unknown/ended runs are rejected by
//     the server (404), so guidance queued before run-start or after the run
//     ended is never stored.
//
// The shared `steeringQueue` singleton is what createApp uses by default, so
// project.js may either use the callbacks attached to its request
// (request.takeGuidance / request.peekGuidance / request.takeGuidanceBlock) or
// call the exported takeGuidance(runId) / peekGuidance(runId) helpers directly.
// Both read the same queue. Tests can create isolated queues with
// createSteeringQueue().

export const STEERING_LIMITS = Object.freeze({
  /** Max characters in one guidance message, measured after trim(). */
  maxChars: 2000,
  /** Max pending (not yet drained) messages per run. */
  maxPending: 8,
})

function normalizeRunId(runId) {
  return typeof runId === 'string' ? runId.trim() : ''
}

function normalizeText(text) {
  if (typeof text !== 'string') return ''
  return text.replace(/\r\n?/g, '\n').trim()
}

/**
 * Create an isolated steering queue. Production code shares `steeringQueue`;
 * tests can pass their own instance to createApp({ steering }) or use it
 * standalone.
 *
 * @param {{ maxChars?: number, maxPending?: number }} [limits]
 */
export function createSteeringQueue(limits = {}) {
  const maxChars = Number.isInteger(limits.maxChars) && limits.maxChars > 0
    ? limits.maxChars
    : STEERING_LIMITS.maxChars
  const maxPending = Number.isInteger(limits.maxPending) && limits.maxPending > 0
    ? limits.maxPending
    : STEERING_LIMITS.maxPending
  /** @type {Map<string, { items: string[] }>} */
  const runs = new Map()

  const stateOf = (runId) => {
    const id = normalizeRunId(runId)
    return id ? runs.get(id) || null : null
  }

  return {
    limits: Object.freeze({ maxChars, maxPending }),

    /**
     * Validate and enqueue one guidance message for a run. Pure queue layer:
     * the HTTP route checks that the run is active before calling this.
     *
     * @returns {{ ok: true, pending: number } | { ok: false, code: string, error: string }}
     */
    steer(runId, text) {
      const id = normalizeRunId(runId)
      if (!id) return { ok: false, code: 'missing_run', error: '缺少 runId' }
      if (typeof text !== 'string') return { ok: false, code: 'bad_text', error: '补充指示必须是文字' }
      const value = normalizeText(text)
      if (!value) return { ok: false, code: 'empty_text', error: '补充指示不能为空' }
      if (value.length > maxChars) {
        return { ok: false, code: 'too_long', error: `补充指示最多 ${maxChars} 字` }
      }
      let state = runs.get(id)
      if (!state) {
        state = { items: [] }
        runs.set(id, state)
      }
      if (state.items.length >= maxPending) {
        return {
          ok: false,
          code: 'full',
          error: `待处理的补充指示已达上限（${maxPending} 条），请等当前指示生效后再补充`,
        }
      }
      state.items.push(value)
      return { ok: true, pending: state.items.length }
    },

    /** Drain and return all pending guidance for a run (oldest first). */
    take(runId) {
      const id = normalizeRunId(runId)
      if (!id) return []
      const state = runs.get(id)
      if (!state) return []
      runs.delete(id)
      return state.items
    },

    /** Copy of the pending guidance without consuming it. */
    peek(runId) {
      const state = stateOf(runId)
      return state ? state.items.slice() : []
    },

    /** Number of pending messages for a run. */
    pending(runId) {
      const state = stateOf(runId)
      return state ? state.items.length : 0
    },

    /** Drop all pending guidance for a run; returns how many messages were discarded. */
    clear(runId) {
      const id = normalizeRunId(runId)
      if (!id) return 0
      const state = runs.get(id)
      if (!state) return 0
      runs.delete(id)
      return state.items.length
    },

    /** Drop every run's queue (test cleanup / process shutdown only). */
    clearAll() {
      let dropped = 0
      for (const state of runs.values()) dropped += state.items.length
      runs.clear()
      return dropped
    },
  }
}

/** Shared queue used by createApp and the module-level helpers below. */
export const steeringQueue = createSteeringQueue()

/** Enqueue guidance directly (the HTTP route does the active-run check). */
export function steerGuidance(runId, text) {
  return steeringQueue.steer(runId, text)
}

/** Drain pending guidance for a run. Safe to call at every model-request boundary. */
export function takeGuidance(runId) {
  return steeringQueue.take(runId)
}

/** Inspect pending guidance for a run without consuming it. */
export function peekGuidance(runId) {
  return steeringQueue.peek(runId)
}

/** Drain pending guidance for a run and format it as one prompt block ('' when none). */
export function takeGuidanceBlock(runId) {
  return guidancePromptBlock(steeringQueue.take(runId))
}

/** Number of pending guidance messages for a run. */
export function pendingGuidance(runId) {
  return steeringQueue.pending(runId)
}

/** Discard pending guidance for a run (called when a run ends or is stopped). */
export function clearGuidance(runId) {
  return steeringQueue.clear(runId)
}

/** Discard all queues. */
export function clearAllGuidance() {
  return steeringQueue.clearAll()
}

const GUIDANCE_HEADER = '【用户在执行中补充的指示（最高优先级；与原要求冲突时以这里为准。请在不违反本阶段输出格式的前提下照做）】'

/**
 * Format drained guidance as one prompt block to append to a phase's user
 * prompt. Returns '' when there is nothing to add, so callers can spread it
 * unconditionally: `...(block ? [block] : [])` or just `.join('\n')`.
 *
 * @param {string[] | string | null | undefined} items
 * @returns {string}
 */
export function guidancePromptBlock(items) {
  const list = (Array.isArray(items) ? items : items == null ? [] : [items])
    .map(normalizeText)
    .filter(Boolean)
  if (!list.length) return ''
  return [
    GUIDANCE_HEADER,
    ...list.map((text, index) => `${index + 1}. ${text}`),
  ].join('\n')
}
