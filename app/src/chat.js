// Core of the round table: one question, every seat answers in parallel.
//
// Deliberately free of Node built-ins and of DeepSeek Harness: everything that
// touches the world (the roster with its keys, HTTP) arrives as plain values and
// a `fetch`. That is what lets the same module run in the dev server, in tests
// with a fake upstream, and later inside a DSH plugin.

import { selectProviders } from './roster.js'
import { messagesForSeat, roundMessages } from './roundtable.js'
import { resolveCardSkills } from './skills.js'
import { appendToolResults } from './tool-events.js'
import { looksLikeRawToolMarkup } from '../public/tool-markup.js'

export { looksLikeRawToolMarkup }

export const LIMITS = Object.freeze({
  /** Older messages are dropped from the wire, not from the UI. */
  maxMessages: 60,
  maxChars: 16_000,
  /** @deprecated Legacy fixed cap; the dynamic policy lives in TIMEOUT_DEFAULTS. */
  timeoutMs: 120_000,
})

// ---------------------------------------------------------------------------
// Dynamic model-request timeout policy
//
// One fixed deadline from request start is wrong in both directions: a healthy
// answer can stream for minutes (and gets cut), while a request that never
// produces a byte hangs just as long. Each model request ("hop") now gets three
// independent deadlines:
//
//   firstResponseMs  request start -> first effective response. Streaming: the
//                    first parsed data payload. Non-stream: the first body
//                    chunk (a buffered provider sends headers + body together
//                    after generating the whole answer).
//   idleMs           after the first response, the maximum gap without progress.
//                    Data / reasoning / tool-call payloads reset it; blank lines
//                    and SSE keep-alive comments do not count as progress.
//   totalMs          hard budget for the whole hop; never reset by progress.
//
// Tool execution happens between hops and is charged to none of the three;
// every hop gets a fresh watchdog. A legacy numeric `timeoutMs` still works and
// applies to all three deadlines, reproducing the old whole-request cap.
// ---------------------------------------------------------------------------

export const TIMEOUT_DEFAULTS = Object.freeze({
  firstResponseMs: 30_000,
  idleMs: 45_000,
  totalMs: 300_000,
})

/**
 * Non-stream requests only produce their first observable output when the body
 * arrives: buffered providers send headers and body together after generating
 * the whole answer. A 30s "first token" budget would therefore cut healthy long
 * verifier/summary answers, so keep the previous 120s grace for that default.
 * An explicit firstResponseMs (or legacy timeoutMs) still overrides it.
 */
export const NON_STREAM_FIRST_RESPONSE_MS = 120_000

const TIMEOUT_KEYS = Object.freeze(['timeoutMs', 'timeoutPolicy', 'timeouts', 'firstResponseMs', 'idleMs', 'totalMs'])

function positiveMs(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.max(1, Math.trunc(number)) : 0
}

function groupedTimeout(options) {
  for (const key of ['timeoutPolicy', 'timeouts', 'timeoutMs']) {
    const value = options[key]
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  }
  return {}
}

/**
 * Normalize the timeout options accepted by callProvider / streamProvider /
 * ask / askStream. Precedence: top-level firstResponseMs / idleMs / totalMs,
 * then a grouped object (`timeoutPolicy`, `timeouts`, or an object `timeoutMs`),
 * then a numeric legacy `timeoutMs` (applied to all three deadlines, i.e. the
 * old "one cap for the whole request" behavior), then the defaults.
 *
 * @param {Record<string, any>} [options]
 * @param {{ nonStream?: boolean }} [kind]
 * @returns {{ firstResponseMs: number, idleMs: number, totalMs: number }}
 */
export function resolveTimeoutPolicy(options = {}, { nonStream = false } = {}) {
  const source = options && typeof options === 'object' ? options : {}
  const grouped = groupedTimeout(source)
  const legacy = positiveMs(source.timeoutMs)
  const pick = (...values) => {
    for (const value of values) {
      const ms = positiveMs(value)
      if (ms) return ms
    }
    return 0
  }
  return {
    firstResponseMs: pick(source.firstResponseMs, grouped.firstResponseMs, legacy)
      || (nonStream ? NON_STREAM_FIRST_RESPONSE_MS : TIMEOUT_DEFAULTS.firstResponseMs),
    idleMs: pick(source.idleMs, grouped.idleMs, legacy) || TIMEOUT_DEFAULTS.idleMs,
    totalMs: pick(source.totalMs, grouped.totalMs, legacy) || TIMEOUT_DEFAULTS.totalMs,
  }
}

/** Copy the timeout-related keys so request wrappers forward them verbatim. */
export function timeoutOptionsOf(options) {
  const source = options && typeof options === 'object' ? options : {}
  const out = {}
  for (const key of TIMEOUT_KEYS) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

/** User-facing timeout text; every variant contains "超时" for legacy classifiers. */
export function timeoutErrorMessage(kind, policy) {
  const duration = (value) => {
    const ms = Number(value)
    if (!Number.isFinite(ms) || ms <= 0) return '0 秒'
    if (ms < 1_000) return `${Math.max(1, Math.round(ms))} 毫秒`
    const number = ms / 1000
    return Number.isInteger(number) ? `${number} 秒` : `${Math.round(number * 10) / 10} 秒`
  }
  if (kind === 'first-response') {
    return `模型首响应超时：${duration(policy && policy.firstResponseMs)}内没有收到有效输出`
  }
  if (kind === 'idle') {
    return `模型生成停滞超时：${duration(policy && policy.idleMs)}内没有新的输出或工具进展`
  }
  if (kind === 'total') {
    return `模型请求总预算超时：已超过 ${duration(policy && policy.totalMs)}上限`
  }
  return '模型请求超时'
}

function abortError() {
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  error.code = 'ABORT_ERR'
  return error
}

/**
 * Await `promise`, but reject as soon as `signal` aborts. This keeps timeouts
 * reliable even for a fake fetch/stream that ignores `fetch`'s AbortSignal.
 */
export function raceAbort(promise, signal) {
  const target = Promise.resolve(promise)
  if (!signal) return target
  if (signal.aborted) {
    // The caller will only see the abort error. Still attach a handler to the
    // original promise: if it rejects later (a fetch that saw the abort), it
    // would otherwise surface as an unhandled rejection.
    target.catch(() => {})
    return Promise.reject(abortError())
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    target.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * One watchdog per model-request hop. It never fires while effective progress
 * is arriving (until totalMs), resets idle on every progress() call, and
 * remembers why it fired so callers can tell a first-response stall from a
 * mid-stream stall and from the hard budget.
 *
 * @param {{ firstResponseMs: number, idleMs: number, totalMs: number }} policy
 * @param {(kind: 'first-response' | 'idle' | 'total') => void} [onTimeout]
 */
export function createTimeoutWatchdog(policy, onTimeout) {
  const startedAt = Date.now()
  const firstResponseMs = positiveMs(policy && policy.firstResponseMs) || TIMEOUT_DEFAULTS.firstResponseMs
  const idleMs = positiveMs(policy && policy.idleMs) || TIMEOUT_DEFAULTS.idleMs
  const totalMs = positiveMs(policy && policy.totalMs) || TIMEOUT_DEFAULTS.totalMs
  let firstSeen = false
  let fired = ''
  let disposed = false
  let firstTimer = null
  let idleTimer = null
  let totalTimer = null

  const clearFirst = () => {
    if (firstTimer) {
      clearTimeout(firstTimer)
      firstTimer = null
    }
  }
  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }
  const clearAll = () => {
    clearFirst()
    clearIdle()
    if (totalTimer) {
      clearTimeout(totalTimer)
      totalTimer = null
    }
  }
  const fire = (kind) => {
    if (disposed || fired || (kind === 'first-response' && firstSeen)) return
    fired = kind
    clearAll()
    if (typeof onTimeout === 'function') {
      try {
        onTimeout(kind)
      } catch {
        /* a listener error must not hide the timeout */
      }
    }
  }
  const armIdle = () => {
    clearIdle()
    if (!disposed && !fired) idleTimer = setTimeout(() => fire('idle'), idleMs)
  }

  // Both deadlines run from request start; whichever is tighter fires first.
  firstTimer = setTimeout(() => fire('first-response'), firstResponseMs)
  totalTimer = setTimeout(() => fire('total'), totalMs)

  return {
    /** Call on every effective data/reasoning/tool payload. */
    progress() {
      if (disposed || fired) return
      if (Date.now() - startedAt >= totalMs) {
        fire('total')
        return
      }
      if (!firstSeen) {
        firstSeen = true
        clearFirst()
      }
      armIdle()
    },
    dispose() {
      disposed = true
      clearAll()
    },
    /** '' while running; 'first-response' | 'idle' | 'total' after firing. */
    get timeoutKind() { return fired },
    get firstSeen() { return firstSeen },
  }
}

/**
 * Read a response body as text. For real fetch streams this feeds the watchdog
 * on every chunk so a non-stream body that keeps delivering data is not cut by
 * the idle timer; `raceAbort` makes timeout/cancel work for streams that do not
 * wire `fetch`'s AbortSignal themselves.
 */
export async function readResponseText(response, { signal, watchdog } = {}) {
  const body = response && response.body
  if (!body || typeof body.getReader !== 'function') {
    const text = await raceAbort(response.text(), signal)
    if (watchdog) watchdog.progress()
    return text
  }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  try {
    for (;;) {
      const chunk = await raceAbort(reader.read(), signal)
      if (chunk.done) {
        text += decoder.decode()
        break
      }
      const value = chunk.value
      if (typeof value === 'string') text += value
      else if (value) text += decoder.decode(value, { stream: true })
      if (watchdog) watchdog.progress()
    }
  } finally {
    try {
      await reader.cancel()
    } catch {
      /* already closed */
    }
  }
  return text
}

/**
 * Fold a provider's `usage` object into the four numbers the UI cares about.
 * Providers differ: some say prompt/completion, some input/output, and cache
 * hits hide under `prompt_tokens_details.cached_tokens`. Anything unusable
 * becomes null so callers never show a fake 0.
 *
 * @param {unknown} usage
 * @returns {{ input: number, output: number, total: number, cacheRead: number } | null}
 */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const pick = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? Math.round(number) : 0
  }
  const record = /** @type {Record<string, any>} */ (usage)
  const input = pick(record.prompt_tokens ?? record.input_tokens ?? record.input)
  const output = pick(record.completion_tokens ?? record.output_tokens ?? record.output)
  const total = pick(record.total_tokens ?? record.total) || input + output
  const details = record.prompt_tokens_details || record.input_tokens_details || {}
  // Providers report prompt-cache hits under different names:
  //   OpenAI: prompt_tokens_details.cached_tokens
  //   DeepSeek: prompt_cache_hit_tokens (top level)
  //   Anthropic-style relays: cache_read_input_tokens
  const cacheRead = pick(
    details.cached_tokens
      ?? details.cache_read_tokens
      ?? record.cached_tokens
      ?? record.prompt_cache_hit_tokens
      ?? record.cache_read_input_tokens
      ?? record.cacheRead,
  )
  if (!input && !output && !total) return null
  return { input, output, total, cacheRead }
}

/**
 * Keep only well-formed turns, newest last, capped. Anything odd is dropped
 * instead of failing the round: a broken client shouldn't take the table down.
 *
 * @param {unknown} raw
 * @returns {{ ok: true, messages: {role: 'user'|'assistant', content: string}[] } | { ok: false, error: string }}
 */
export function sanitizeMessages(raw, limits = LIMITS) {
  if (!Array.isArray(raw)) return { ok: false, error: 'messages 必须是数组' }
  /** @type {{role: 'user'|'assistant', content: string}[]} */
  const messages = []
  for (const item of raw.slice(-limits.maxMessages)) {
    if (!item || typeof item !== 'object') continue
    const role = item.role === 'user' || item.role === 'assistant' ? item.role : ''
    const content = typeof item.content === 'string' ? item.content : ''
    if (!role || !content.trim()) continue
    messages.push({ role, content: content.slice(0, limits.maxChars) })
  }
  if (!messages.length) return { ok: false, error: '没有可发送的消息' }
  return { ok: true, messages }
}

/** Sum two normalized usage records (tool loops merge every hop's usage). */
export function mergeUsage(total, addition) {
  if (!addition) return total
  if (!total) return { ...addition }
  return {
    input: total.input + addition.input,
    output: total.output + addition.output,
    total: total.total + addition.total,
    cacheRead: total.cacheRead + addition.cacheRead,
  }
}

/**
 * Rough token estimate from character counts: CJK / full-width chars count as
 * ~0.6 token, everything else as ~0.25 token. Only used for the context
 * breakdown popover (the UI labels it approximate); real token counts still
 * come from the provider's `usage`.
 *
 * @param {unknown} raw
 */
export function estimateTokens(raw) {
  const text = typeof raw === 'string' ? raw : String(raw ?? '')
  if (!text) return 0
  let wide = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) || 0
    if (cp >= 0x2e80) wide += 1
  }
  const narrow = Math.max(0, text.length - wide)
  return Math.ceil(wide * 0.6 + narrow * 0.25)
}

function messageText(message) {
  const content = message && message.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : (part && typeof part.text === 'string' ? part.text : '')))
      .join('\n')
  }
  return ''
}

/**
 * Break the LAST request down into system / tools / conversation token
 * estimates. `total` prefers the last request's real `usage.input`; when the
 * provider reported no usage it falls back to the sum of the estimates.
 *
 * @param {unknown} messages
 * @param {unknown} tools
 * @param {{input?: number}|null} [lastUsage]
 * @returns {{ total: number, system: number, tools: number, conversation: number }}
 */
export function buildRequestContext(messages, tools, lastUsage) {
  const list = Array.isArray(messages) ? messages : []
  let system = 0
  let conversation = 0
  for (const message of list) {
    if (!message || typeof message !== 'object') continue
    let text = messageText(message)
    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      text += `\n${JSON.stringify(message.tool_calls)}`
    }
    const tokens = estimateTokens(text)
    if (message.role === 'system' || message.role === 'developer') system += tokens
    else conversation += tokens
  }
  const toolDefinitions = Array.isArray(tools) ? tools : []
  const toolTokens = toolDefinitions.length ? estimateTokens(JSON.stringify(toolDefinitions)) : 0
  const estimated = system + toolTokens + conversation
  const input = lastUsage && Number.isFinite(Number(lastUsage.input)) ? Math.round(Number(lastUsage.input)) : 0
  return {
    total: input > 0 ? input : estimated,
    system,
    tools: toolTokens,
    conversation,
  }
}

/**
 * Reasoning text on a non-streaming message or a streaming delta. Providers
 * disagree on the name (`reasoning_content` for DeepSeek, `reasoning` for
 * OpenRouter-style relays).
 *
 * @param {unknown} source
 */
export function reasoningTextOf(source) {
  if (!source || typeof source !== 'object') return ''
  const value = /** @type {Record<string, any>} */ (source).reasoning_content
    ?? /** @type {Record<string, any>} */ (source).reasoning
  return typeof value === 'string' ? value : ''
}

/** Map an HTTP failure to a stable, user-facing error kind. */
export function httpErrorKind(status) {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limit'
  if (status === 408 || status === 504) return 'timeout'
  return 'http'
}

/** A network failure with the low-level cause when Node/undici provides one. */
export function networkErrorText(error) {
  const cause = error && typeof error === 'object' ? error.cause : null
  const code = (cause && (cause.code || cause.errno)) || (error && (error.code || error.errno)) || ''
  const raw = String((cause && cause.message) || (error && error.message) || 'fetch failed')
  const suffix = code ? `（${code}）` : ''
  return `网络请求失败：无法连接上游 API${suffix || `（${raw.slice(0, 80)}）`}`
}

function abortedResultText() {
  return '本轮已停止，后续调用已取消。'
}

export const RAW_TOOL_MARKUP_ERROR =
  '模型在工具轮次用尽/工具可用性切换时返回了内部 DSML 工具调用标记；已中止并隐藏原始标记。请重试；若反复出现请更换模型或关闭工具。'

/** DeepSeek's thinking mode expects the prior reasoning_content back on assistant tool-call turns. */
export function isDeepSeekOfficial(provider) {
  const endpoint = String((provider && provider.endpoint) || '')
  try {
    return /(^|\.)api\.deepseek\.com$/i.test(new URL(endpoint).hostname)
  } catch {
    return /api\.deepseek\.com/i.test(endpoint)
  }
}

/**
 * Build the final, tool-free request after the tool-round budget is spent.
 *
 * Never send assistant tool_calls/tool history without a tools array: DeepSeek
 * V4 (deepseek-flash) treats that combination as "tool calling requested but
 * unavailable" and leaks its internal DSML markup into message.content. We
 * instead replay the original messages plus a user-side summary of tool
 * results, with no tool history, so any provider can answer normally.
 */
export function buildToolFinalizeMessages(initialMessages, toolLog) {
  const base = Array.isArray(initialMessages) ? initialMessages.map((message) => ({ ...message })) : []
  const entries = Array.isArray(toolLog) ? toolLog.filter(Boolean) : []
  const maxEntry = 1400
  const maxTotal = 10_000
  const selected = []
  let used = 0
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    const text = String(entry.text || '').trim()
    if (!text) continue
    const clipped = text.length > maxEntry ? `${text.slice(0, maxEntry)}…` : text
    const block = `[${entry.name || '工具'}${entry.isError ? ' · 失败' : ''}]\n${clipped}`
    if (used + block.length > maxTotal && selected.length) break
    selected.push(block)
    used += block.length
    if (used >= maxTotal) break
  }
  selected.reverse()
  const notice = [
    '【工具调用轮次已用尽】',
    `本次回复已执行 ${entries.length} 次工具调用；下面只保留最近的工具结果摘要（可能截断）。`,
    '请直接基于这些结果完成上面的原始请求并给出最终回答；不要再调用工具，也不要输出工具调用标记。',
    selected.length ? `\n工具结果摘要：\n${selected.join('\n\n')}` : '',
  ].join('\n')
  return [...base, { role: 'user', content: notice }]
}

/**
 * One seat call. Without `tools`, this is exactly one provider request. With
 * `tools` + `toolExecutor`, it is an OpenAI-compatible tool loop; usage from
 * every hop is merged so the roundtable's token ledger sees the full cost.
 *
 * @param {import('./roster.js').Provider} provider
 * @param {{
 *   messages: any[],
 *   timeoutMs?: number | { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   firstResponseMs?: number,
 *   idleMs?: number,
 *   totalMs?: number,
 *   timeoutPolicy?: { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   timeouts?: { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   fetchImpl?: typeof fetch,
 *   tools?: any[],
 *   toolExecutor?: (call: {id: string, name: string, arguments: string}) => Promise<{text: string, isError?: boolean}>,
 *   maxToolRounds?: number,
 *   onToolStart?: (info: {id: string, name: string, arguments: string, category: string, summary: string}) => void,
 *   onToolEnd?: (info: {id: string, name: string, arguments: string, category: string, summary: string, ms: number}, result: {text?: string, isError?: boolean}) => void,
 *   onContext?: (info: {context: {total: number, system: number, tools: number, conversation: number}, usage: any, iteration: number}) => void,
 *   onReasoning?: (text: string) => void,
 * }} options
 */
export async function callProvider(provider, options) {
  const startedAt = Date.now()
  const key = typeof provider.key === 'string' ? provider.key.trim() : ''
  if (!key) {
    return {
      id: provider.id,
      label: provider.label,
      color: provider.color,
      model: provider.model,
      ok: false,
      text: '',
      error: `还没有配置 ${provider.label} 的 API Key`,
      apiError: true,
      errorKind: 'no_key',
      fatal: true,
      ms: 0,
    }
  }

  // Non-stream: first response == response headers (see resolveTimeoutPolicy).
  const timeoutPolicy = resolveTimeoutPolicy(options, { nonStream: true })
  const doFetch = options.fetchImpl || globalThis.fetch
  const externalSignal = options.signal && typeof options.signal === 'object' ? options.signal : null
  const toolDefinitions = Array.isArray(options.tools) ? options.tools : []
  const toolExecutor = typeof options.toolExecutor === 'function' ? options.toolExecutor : null
  const configuredRounds = Number.isFinite(Number(options.maxToolRounds))
    ? Number(options.maxToolRounds)
    : 6
  const maxToolRounds = toolDefinitions.length && toolExecutor
    ? Math.max(0, Math.min(24, Math.trunc(configuredRounds)))
    : 0
  const onToolStart = typeof options.onToolStart === 'function' ? options.onToolStart : () => {}
  const onToolEnd = typeof options.onToolEnd === 'function' ? options.onToolEnd : () => {}
  const onContext = typeof options.onContext === 'function' ? options.onContext : () => {}
  const onReasoning = typeof options.onReasoning === 'function' ? options.onReasoning : () => {}
  const messages = Array.isArray(options.messages) ? options.messages.slice() : []
  const initialMessages = messages.map((message) => ({ ...message }))
  const toolLog = []
  let mergedUsage = null
  /** @type {{input:number,output:number,total:number,cacheRead:number}|null} */
  let lastUsage = null
  /** @type {{messages:any[], tools:any[]}|null} */
  let lastRequest = null
  let toolCallsUsed = 0
  let toolFallback = false
  /** @type {string[]} */
  const reasoningParts = []

  const finish = (result) => {
    if (mergedUsage) result.usage = mergedUsage
    if (toolCallsUsed) result.toolCalls = toolCallsUsed
    if (toolFallback) result.toolFallback = true
    const reasoning = reasoningParts.filter(Boolean).join('\n')
    if (reasoning) result.reasoning = reasoning
    if (lastRequest) result.context = buildRequestContext(lastRequest.messages, lastRequest.tools, lastUsage)
    return result
  }
  const fail = (error, meta = {}) => finish({
    id: provider.id,
    label: provider.label,
    color: provider.color,
    model: provider.model,
    ok: false,
    text: '',
    error,
    apiError: meta.apiError !== false,
    errorKind: meta.errorKind || 'unknown',
    fatal: meta.apiError !== false,
    aborted: meta.aborted === true,
    httpStatus: Number(meta.httpStatus) || 0,
    ...(meta.timeoutKind ? { timeoutKind: meta.timeoutKind } : {}),
    ms: Date.now() - startedAt,
  })

  let iteration = 0
  for (;;) {
    if (externalSignal && externalSignal.aborted) {
      return fail(abortedResultText(), { apiError: false, errorKind: 'aborted', aborted: true })
    }
    const useTools = maxToolRounds > 0 && !toolFallback && iteration < maxToolRounds
    const finalizing = maxToolRounds > 0 && !toolFallback && iteration >= maxToolRounds && toolLog.length > 0
    const requestMessages = finalizing ? buildToolFinalizeMessages(initialMessages, toolLog) : messages
    const controller = new AbortController()
    let timeoutKind = ''
    const watchdog = createTimeoutWatchdog(timeoutPolicy, (kind) => {
      timeoutKind = kind
      controller.abort()
    })
    const onExternalAbort = () => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    let status = 0
    let raw = ''
    /** @type {any} */
    let parsed = null
    try {
      lastRequest = {
        messages: requestMessages.map((message) => ({ ...message })),
        tools: useTools ? toolDefinitions : [],
      }
      const response = await raceAbort(doFetch(provider.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: provider.model,
          messages: requestMessages,
          stream: false,
          ...(useTools ? { tools: toolDefinitions, tool_choice: 'auto' } : {}),
        }),
        signal: controller.signal,
      }), controller.signal)
      status = response.status
      // The first body chunk counts as the first effective response; later
      // chunks reset the idle timer (see readResponseText).
      raw = await readResponseText(response, { signal: controller.signal, watchdog })
      try {
        parsed = raw ? JSON.parse(raw) : null
      } catch {
        parsed = null
      }
    } catch (error) {
      watchdog.dispose()
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
      if (externalSignal && externalSignal.aborted) {
        return fail(abortedResultText(), { apiError: false, errorKind: 'aborted', aborted: true })
      }
      if (timeoutKind) {
        return fail(timeoutErrorMessage(timeoutKind, timeoutPolicy), { errorKind: 'timeout', timeoutKind })
      }
      const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
      return fail(
        aborted
          ? timeoutErrorMessage('aborted', timeoutPolicy)
          : networkErrorText(error),
        { errorKind: aborted ? 'timeout' : 'network', ...(aborted ? { timeoutKind: 'aborted' } : {}) },
      )
    } finally {
      watchdog.dispose()
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
    }

    if (externalSignal?.aborted) return fail(abortedResultText(), { apiError: false, errorKind: 'aborted', aborted: true })
    if (status < 200 || status >= 300) {
      const detail =
        (parsed && parsed.error && (parsed.error.message || parsed.error.type)) ||
        raw.slice(0, 400) ||
        `HTTP ${status}`
      // A provider that rejects the tools field should still be usable. Only
      // retry when the first request failed before any tool result was added.
      if (useTools && iteration === 0 && toolCallsUsed === 0 && [400, 404, 422].includes(status)) {
        toolFallback = true
        iteration += 1
        continue
      }
      return fail(`HTTP ${status}: ${detail}`, { errorKind: httpErrorKind(status), httpStatus: status })
    }

    const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null
    const message = choice && choice.message && typeof choice.message === 'object' ? choice.message : null
    if (!message) return fail('上游返回了空内容', { errorKind: 'empty' })

    lastUsage = normalizeUsage(parsed.usage)
    mergedUsage = mergeUsage(mergedUsage, lastUsage)
    // Report the prompt size of this request as soon as it finishes. The
    // aggregated task usage is unsuitable for context occupancy: it sums every
    // tool hop, while context is the prompt of the most recent request.
    onContext({
      context: buildRequestContext(requestMessages, useTools ? toolDefinitions : [], lastUsage),
      usage: lastUsage,
      iteration,
    })

    if (['length', 'content_filter'].includes(choice.finish_reason)) {
      return fail('上游提前截断了回复，未执行本次工具调用。', { errorKind: 'truncated' })
    }
    const hopReasoning = reasoningTextOf(message)
    if (hopReasoning) {
      if (looksLikeRawToolMarkup(hopReasoning)) {
        return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
      }
      reasoningParts.push(hopReasoning)
      onReasoning(hopReasoning)
    }

    const rawToolCalls = useTools && Array.isArray(message.tool_calls)
      ? message.tool_calls.filter((item) => item && item.function && typeof item.function.name === 'string')
      : []
    const normalizedCalls = rawToolCalls.map((item, index) => ({
      id: String(item.id || `rtcall_${iteration}_${index}`),
      name: item.function.name,
      arguments: typeof item.function.arguments === 'string'
        ? item.function.arguments
        : JSON.stringify(item.function.arguments ?? {}),
    }))

    if (normalizedCalls.length) {
      // Content emitted alongside tool calls is a pre-tool explanation, not the
      // final answer; keep it as reasoning so the UI can show it as 思考/说明.
      const preToolContent = typeof message.content === 'string' ? message.content : ''
      if (preToolContent.trim()) {
        if (looksLikeRawToolMarkup(preToolContent)) {
          return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
        }
        reasoningParts.push(preToolContent)
        // Non-streaming callers have no delta channel, so surface it once here.
        onReasoning(preToolContent)
      }
      messages.push({
        role: 'assistant',
        content: preToolContent,
        ...(isDeepSeekOfficial(provider) && hopReasoning ? { reasoning_content: hopReasoning } : {}),
        tool_calls: normalizedCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      })
      toolCallsUsed += await appendToolResults(normalizedCalls, {
        toolExecutor, signal: externalSignal, onToolStart, onToolEnd, messages, toolLog,
      })
      iteration += 1
      continue
    }

    const content =
      (typeof message.content === 'string' && message.content) ||
      (choice && typeof choice.text === 'string' && choice.text) ||
      ''
    if (looksLikeRawToolMarkup(content)) {
      return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
    }
    if (!content.trim()) return fail('上游返回了空内容', { errorKind: 'empty' })
    return finish({
      id: provider.id,
      label: provider.label,
      color: provider.color,
      ok: true,
      text: content,
      error: '',
      model: (parsed && parsed.model) || provider.model,
      usage: mergedUsage,
      ms: Date.now() - startedAt,
    })
  }
}

/**
 * The per-seat wire messages for a request.
 *
 * Structured `rounds`/`question` is preferred: it lets peers' answers be framed
 * as other members rather than as this model's own turns. A plain `messages`
 * array is still accepted (older clients, scripts, tests).
 *
 * @param {{ rounds?: any[], question?: string, images?: {dataUrl: string}[], messages?: unknown }} request
 * @param {import('./roster.js').Provider[]} roster
 * @param {import('./roster.js').Provider} self
 * @param {string[]} [peerNotes] answers from earlier seats in this round (sequential mode)
 * @returns {{role: string, content: string | object[]}[] | null}
 */
export function seatMessages(request, roster, self, peerNotes = []) {
  const card = request.cards && typeof request.cards === 'object' ? request.cards[self.id] : null
  // The server picks skills automatically (request.autoSkills). The card fallback
  // keeps older callers that send a card with skills working.
  const skills = resolveCardSkills(
    card,
    Array.isArray(request.autoSkills) ? request.autoSkills : [],
  )
  if (Array.isArray(request.rounds)) {
    return roundMessages({
      card,
      rounds: request.rounds,
      question: request.question,
      images: request.images,
      roster,
      self,
      peerNotes,
      answerStyle: request.answerStyle,
      skills,
      summary: request.summary,
      memories: request.memories,
    })
  }
  const sanitized = sanitizeMessages(request.messages)
  if (!sanitized.ok) return null
  const messages = messagesForSeat(sanitized.messages, roster, self, { answerStyle: request.answerStyle, card, skills, memories: request.memories })
  if (peerNotes.length) {
    messages.push({
      role: 'user',
      content: `【这一轮在你之前说话的成员】\n${peerNotes.join('\n\n')}\n\n现在轮到你（${self.label}）发言。`,
    })
  }
  return messages
}

/**
 * @param {{ rounds?: any[], question?: string, messages?: unknown }} request
 */
export function validateRequest(request) {
  if (Array.isArray(request.rounds)) {
    const question = typeof request.question === 'string' ? request.question.trim() : ''
    if (!question) return { ok: false, error: '没有问题内容' }
    return { ok: true }
  }
  const sanitized = sanitizeMessages(request.messages)
  return sanitized.ok ? { ok: true } : { ok: false, error: sanitized.error }
}

/**
 * Fan one conversation out to the selected seats.
 *
 * `parallel` (default): every seat answers at once, each seeing only the shared
 * history. `sequential`: seats answer in roster order and each later seat sees
 * what the earlier ones said in this same round — slower, but they truly hear
 * each other.
 *
 * @param {{ rounds?: any[], question?: string, messages?: unknown, targets?: string[], roster: import('./roster.js').Provider[], mode?: 'parallel'|'sequential', timeoutMs?: number | object, firstResponseMs?: number, idleMs?: number, totalMs?: number, timeoutPolicy?: object, timeouts?: object, fetchImpl?: typeof fetch }} request
 * @returns {Promise<{ ok: boolean, error?: string, mode?: string, results: any[] }>}
 */
export async function ask(request) {
  const valid = validateRequest(request)
  if (!valid.ok) return { ok: false, error: valid.error, results: [] }

  const roster = Array.isArray(request.roster) ? request.roster : []
  const seats = selectProviders(roster, request.targets)
  const signal = request.signal || request.externalSignal
  if (!seats.length) return { ok: false, error: '没有选中任何 API', results: [] }

  const mode = request.mode === 'sequential' ? 'sequential' : 'parallel'
  const harnessOptions = request.harness && typeof request.harness === 'object'
    ? {
      tools: request.harness.tools,
      toolExecutor: request.harness.toolExecutor,
      maxToolRounds: request.harness.maxToolRounds,
    }
    : null
  /** @type {string[]} */
  const peerNotes = []

  if (mode === 'sequential') {
    /** @type {any[]} */
    const results = []
    for (const provider of seats) {
      if (signal?.aborted) break
      const result = await callProvider(provider, {
        messages: seatMessages(request, seats, provider, peerNotes.slice()),
        signal,
        ...timeoutOptionsOf(request),
        fetchImpl: request.fetchImpl,
        ...(harnessOptions || {}),
      })
      results.push(result)
      if (result.ok && result.text) peerNotes.push(`[${provider.label}] ${result.text}`)
    }
    return signal?.aborted ? { ok: false, mode, results, stopped: true, error: abortedResultText() } : { ok: true, mode, results }
  }

  const results = await Promise.all(
    seats.map((provider) =>
      callProvider(provider, {
        messages: seatMessages(request, seats, provider),
        signal,
        ...timeoutOptionsOf(request),
        fetchImpl: request.fetchImpl,
        ...(harnessOptions || {}),
      }),
    ),
  )
  return signal?.aborted ? { ok: false, mode, results, stopped: true, error: abortedResultText() } : { ok: true, mode, results }
}
