// Helpers for the DSH Host "harness bridge": a per-run, locally hosted tool
// executor supplied by the roundtable plugin. The external app receives only
// loopback configuration (validated here); provider credentials and the bridge
// token never go to browser code or the provider.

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
  if (url.username || url.password) return null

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
export function createHarnessToolExecutor(bridge, fetchImpl = globalThis.fetch) {
  let used = 0
  return async function executeHarnessTool(call) {
    if (used >= bridge.maxCalls) {
      return {
        isError: true,
        text: `本轮 Harness 工具调用安全上限（${bridge.maxCalls} 次）已用完；这不是模型账户额度。`,
      }
    }
    used += 1
    const id = call && typeof call.id === 'string' && call.id ? call.id : `call_${used}`
    const name = call && typeof call.name === 'string' ? call.name : ''
    const args = call && typeof call.arguments === 'string' ? call.arguments : '{}'
    try {
      const response = await fetchImpl(bridge.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bridge.token}`,
        },
        body: JSON.stringify({ calls: [{ id, name, arguments: args }] }),
      })
      const raw = await response.text()
      let data = null
      try {
        data = raw ? JSON.parse(raw) : null
      } catch {
        data = null
      }
      if (!response.ok) {
        return {
          isError: true,
          text: shortText((data && data.error) || raw || `Harness bridge 返回 HTTP ${response.status}`),
        }
      }
      const entry = Array.isArray(data && data.results)
        ? data.results.find((item) => item && item.callId === id)
        : null
      if (!entry) {
        return { isError: true, text: 'Harness bridge 没有返回这次工具调用的结果。' }
      }
      return {
        isError: entry.isError === true,
        text: shortText(entry.text || (entry.isError ? '工具调用失败' : '（工具没有返回文本）')),
      }
    } catch (error) {
      return {
        isError: true,
        text: `Harness bridge 调用失败：${String((error && error.message) || error)}`,
      }
    }
  }
}

/** @param {unknown} raw @param {typeof fetch} [fetchImpl] */
export function prepareHarness(raw, fetchImpl = globalThis.fetch) {
  const bridge = normalizeHarnessBridge(raw)
  if (!bridge) return null
  return {
    tools: bridge.tools,
    toolExecutor: createHarnessToolExecutor(bridge, fetchImpl),
    maxToolRounds: bridge.maxToolRounds,
    maxCalls: bridge.maxCalls,
  }
}

export const HARNESS_BRIDGE_LIMITS = Object.freeze({
  maxText: MAX_TOOL_TEXT,
  maxCalls: 512,
  maxToolRounds: 16,
})
