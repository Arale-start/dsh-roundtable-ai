// Helpers for the DSH Host "harness bridge": a per-run, locally hosted tool
// executor supplied by the roundtable plugin. The external app receives only
// loopback configuration (validated here); provider credentials and the bridge
// token never go to the provider. The panel passes its ephemeral bridge token.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const MAX_TOOL_TEXT = 12_000

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

function shortText(value, limit = MAX_TOOL_TEXT) {
  const text = typeof value === 'string' ? value : ''
  return text.length > limit ? `${text.slice(0, limit)}\n…（工具输出已截断）` : text
}

function normalizeTools(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const tools = []
  for (const item of raw.slice(0, 64)) {
    if (!item || typeof item !== 'object') continue
    const fn = item.function && typeof item.function === 'object' ? item.function : item
    const name = typeof fn.name === 'string' ? fn.name.trim() : ''
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(name) || seen.has(name)) continue
    seen.add(name)
    tools.push({
      type: 'function',
      function: {
        name,
        description: typeof fn.description === 'string' ? fn.description.slice(0, 4000) : '',
        parameters: fn.parameters && typeof fn.parameters === 'object'
          ? fn.parameters
          : { type: 'object', properties: {} },
      },
    })
  }
  return tools
}

/**
 * Accept only a loopback bridge created by the local DSH Host. Anything else is
 * ignored instead of turning the roundtable server into an arbitrary fetcher.
 *
 * @param {unknown} raw
 */
export function normalizeHarnessBridge(raw) {
  if (!raw || typeof raw !== 'object') return null
  const input = /** @type {Record<string, any>} */ (raw)
  if (typeof input.url !== 'string' || typeof input.token !== 'string') return null
  if (input.token.trim().length < 16) return null
  const tools = normalizeTools(input.tools)
  if (!tools.length) return null

  let url
  try {
    url = new URL(input.url)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (!LOOPBACK_HOSTS.has(url.hostname)) return null
  if (url.username || url.password || url.pathname !== '/roundtable-ai/harness-bridge' || url.search || url.hash) return null

  return {
    url: url.toString(),
    token: input.token.trim(),
    tools,
    // The Host may hand out a session-sized budget (up to 256 calls / 16
    // rounds); keep headroom above that so the app never clamps it back down.
    maxCalls: clampInt(input.maxCalls, 1, 512, 16),
    maxToolRounds: clampInt(input.maxToolRounds, 1, 16, 6),
  }
}

/**
 * A bridge client whose counter is shared by every provider call in the run.
 *
 * @param {{url: string, token: string, maxCalls: number}} bridge
 * @param {typeof fetch} fetchImpl
 */
export function createHarnessToolExecutor(bridge, fetchImpl = globalThis.fetch, requestSignal, executeHarnessCalls) {
  let used = 0
  const failure = text => ({ isError: true, text: shortText(text) })

  async function dispatch(calls, signal) {
    // The injected function is private to this app instance. A descriptor from
    // the browser can neither replace it nor choose an alternate transport.
    if (executeHarnessCalls) return executeHarnessCalls(bridge.token, calls, signal)
    const response = await fetchImpl(bridge.url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bridge.token}`,
      },
      body: JSON.stringify({ calls }),
    })
    const raw = await response.text()
    let data = null
    try {
      data = raw ? JSON.parse(raw) : null
    } catch {
      /* handle malformed responses as an explicit failure */
    }
    if (!response.ok) {
      return { ok: false, error: data?.error || raw || `Harness bridge 返回 HTTP ${response.status}` }
    }
    return data
  }

  async function batch(calls, { signal } = {}) {
    if (requestSignal?.aborted || signal?.aborted) return calls.map(() => failure('本轮已停止'))
    const outputs = new Array(calls.length)
    const pending = []
    const ids = new Set()
    for (const [index, call] of calls.entries()) {
      if (used >= bridge.maxCalls) {
        outputs[index] = failure(`本轮 Harness 工具调用安全上限（${bridge.maxCalls} 次）已用完；这不是模型账户额度。`)
        continue
      }
      used += 1
      let id = typeof call?.id === 'string' && call.id ? call.id : `call_${used}`
      while (ids.has(id)) id += '_'
      ids.add(id)
      pending.push({
        id,
        name: typeof call?.name === 'string' ? call.name : '',
        arguments: typeof call?.arguments === 'string' ? call.arguments : '{}',
      })
    }
    if (!pending.length) return outputs
    try {
      const combined = AbortSignal.any([requestSignal, signal, AbortSignal.timeout(300_000)].filter(Boolean))
      const data = await dispatch(pending, combined)
      const results = new Map()
      if (Array.isArray(data?.results)) {
        for (const entry of data.results) if (entry) results.set(entry.callId, entry)
      }
      for (const [index, call] of pending.entries()) {
        const entry = results.get(call.id)
        if (data?.ok === false || !entry) {
          outputs[index] = failure(data?.error || 'Harness bridge 没有返回这次工具调用的结果。')
          continue
        }
        outputs[index] = {
          isError: entry.isError === true,
          text: shortText(entry.text || (entry.isError ? '工具调用失败' : '（工具没有返回文本）')),
        }
      }
    } catch (error) {
      for (let i = 0; i < pending.length; i++) {
        outputs[i] = failure(`Harness bridge 调用失败：${String(error?.message || error)}`)
      }
    }
    return outputs
  }

  async function executeHarnessTool(call, options) {
    return (await batch([call], options))[0]
  }
  executeHarnessTool.batch = batch
  return executeHarnessTool
}

/** @param {unknown} raw @param {typeof fetch} [fetchImpl] @param {AbortSignal} [requestSignal] @param {Function} [executeHarnessCalls] */
export function prepareHarness(raw, fetchImpl = globalThis.fetch, requestSignal, executeHarnessCalls) {
  const bridge = normalizeHarnessBridge(raw)
  if (!bridge) return null
  return {
    tools: bridge.tools,
    toolExecutor: createHarnessToolExecutor(bridge, fetchImpl, requestSignal, executeHarnessCalls),
    maxToolRounds: bridge.maxToolRounds,
    maxCalls: bridge.maxCalls,
  }
}

export const HARNESS_BRIDGE_LIMITS = Object.freeze({
  maxText: MAX_TOOL_TEXT,
  maxCalls: 512,
  maxToolRounds: 16,
})
