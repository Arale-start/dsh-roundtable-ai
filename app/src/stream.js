// Streaming one seat, and streaming the whole round.
//
// Providers answer with Server-Sent Events: lines of `data: {…}` where each
// chunk carries a little more of the answer. `streamProvider` folds those chunks
// into text and calls `onDelta` for each piece; `askStream` multiplexes several
// seats into one event stream for the browser.
//
// A provider that ignores `stream: true` and returns plain JSON is handled too:
// the whole answer arrives as a single delta, so callers never need to care.
//
// With `tools` + `toolExecutor` the same streaming request drives an
// OpenAI-compatible tool loop: `delta.tool_calls` is accumulated across chunks,
// the tools run, and the loop continues. The final answer is still delivered
// chunk by chunk through `onDelta`; `delta.reasoning_content` is forwarded
// through `onReasoning` instead of leaking into the answer.

import {
  RAW_TOOL_MARKUP_ERROR,
  buildToolFinalizeMessages,
  buildRequestContext,
  callProvider,
  httpErrorKind,
  isDeepSeekOfficial,
  looksLikeRawToolMarkup,
  mergeUsage,
  networkErrorText,
  normalizeUsage,
  reasoningTextOf,
  seatMessages,
  validateRequest,
} from './chat.js'
import { createToolEventReporter, toolCallInfo } from './tool-events.js'
import { selectProviders } from './roster.js'

function abortedStreamText() {
  return '已中止：另一项 API 调用失败，本轮已停止。'
}

function normalizeToolCalls(rawCalls, iteration) {
  if (!Array.isArray(rawCalls)) return []
  return rawCalls
    .filter((item) => item && item.function && typeof item.function.name === 'string')
    .map((item, index) => ({
      id: String(item.id || `rtcall_${iteration}_${index}`),
      name: item.function.name,
      arguments: typeof item.function.arguments === 'string'
        ? item.function.arguments
        : JSON.stringify(item.function.arguments ?? {}),
    }))
}

/**
 * @param {import('./roster.js').Provider} provider
 * @param {{
 *   messages: {role: string, content: string}[],
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 *   onDelta?: (text: string) => void,
 *   onReasoning?: (text: string) => void,
 *   tools?: any[],
 *   toolExecutor?: (call: {id: string, name: string, arguments: string}) => Promise<{text: string, isError?: boolean}>,
 *   maxToolRounds?: number,
 *   onToolStart?: (info: {id: string, name: string, arguments: string, category: string, summary: string}) => void,
 *   onToolEnd?: (info: {id: string, name: string, arguments: string, category: string, summary: string, ms: number}, result: {text?: string, isError?: boolean}) => void,
 * }} options
 */
export async function streamProvider(provider, options) {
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

  const timeoutMs = options.timeoutMs || 120_000
  const doFetch = options.fetchImpl || globalThis.fetch
  const externalSignal = options.signal && typeof options.signal === 'object' ? options.signal : null
  const onDelta = typeof options.onDelta === 'function' ? options.onDelta : () => {}
  const onReasoning = typeof options.onReasoning === 'function' ? options.onReasoning : () => {}
  const onToolStart = typeof options.onToolStart === 'function' ? options.onToolStart : () => {}
  const onToolEnd = typeof options.onToolEnd === 'function' ? options.onToolEnd : () => {}
  const toolDefinitions = Array.isArray(options.tools) ? options.tools : []
  const toolExecutor = typeof options.toolExecutor === 'function' ? options.toolExecutor : null
  const configuredRounds = Number.isFinite(Number(options.maxToolRounds))
    ? Number(options.maxToolRounds)
    : 6
  const maxToolRounds = toolDefinitions.length && toolExecutor
    ? Math.max(0, Math.min(24, Math.trunc(configuredRounds)))
    : 0
  // Safety cap for one assistant turn (not a model-account quota).
  const maxCallsPerTurn = 16
  const messages = Array.isArray(options.messages) ? options.messages.slice() : []
  const initialMessages = messages.map((message) => ({ ...message }))
  const toolLog = []
  let mergedUsage = null
  /** @type {{input:number,output:number,total:number,cacheRead:number}|null} */
  let lastUsage = null
  /** @type {{messages:any[], tools:any[]}|null} */
  let lastRequest = null
  let lastModel = ''
  let toolCallsUsed = 0
  let toolFallback = false
  let iteration = 0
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
    ms: Date.now() - startedAt,
  })

  /** Execute one tool call (or refuse it past the per-turn safety cap). */
  const runTool = async (call, index) => {
    const info = toolCallInfo(call)
    onToolStart(info)
    const toolStartedAt = Date.now()
    let result
    if (index >= maxCallsPerTurn) {
      result = {
        isError: true,
        text: `本轮单次回复的工具调用已达到安全上限（每次回复最多 ${maxCallsPerTurn} 次），本次未执行；这是本次回复的调用数量安全上限，不是模型账户额度。`,
      }
    } else {
      try {
        result = await toolExecutor({ id: call.id, name: call.name, arguments: call.arguments })
      } catch (error) {
        result = { isError: true, text: `工具执行失败：${String((error && error.message) || error)}` }
      }
      if (!result || typeof result !== 'object') result = { isError: false, text: String(result ?? '') }
      toolCallsUsed += 1
    }
    onToolEnd({ ...info, ms: Date.now() - toolStartedAt }, result)
    return result
  }

  for (;;) {
    if (externalSignal && externalSignal.aborted) {
      return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
    }
    const useTools = maxToolRounds > 0 && !toolFallback && iteration < maxToolRounds
    const finalizing = maxToolRounds > 0 && !toolFallback && iteration >= maxToolRounds && toolLog.length > 0
    const requestMessages = finalizing ? buildToolFinalizeMessages(initialMessages, toolLog) : messages
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onExternalAbort = () => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const sendRequest = (withUsage) => doFetch(provider.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: provider.model,
        messages: requestMessages,
        stream: true,
        ...(useTools ? { tools: toolDefinitions, tool_choice: 'auto' } : {}),
        // Ask for the final usage chunk; providers that ignore it simply omit it.
        ...(withUsage ? { stream_options: { include_usage: true } } : {}),
      }),
      signal: controller.signal,
    })
    try {
      lastRequest = {
        messages: requestMessages.map((message) => ({ ...message })),
        tools: useTools ? toolDefinitions : [],
      }
      // Usage belongs to this request only; context.total must reflect the last
      // request, not an earlier hop that happened to report usage.
      lastUsage = null
      let response = await sendRequest(true)
      if (!response.ok) {
        let raw = await response.text()
        // Some strict relays reject the unknown `stream_options` field. Retry the
        // same request once without it instead of failing the whole seat.
        if (response.status === 400 && /stream_options/i.test(raw)) {
          response = await sendRequest(false)
          if (!response.ok) raw = await response.text()
        }
        if (!response.ok) {
          // A provider that rejects the tools field should still be usable. Only
          // retry without tools when the first request failed before any tool ran.
          if (useTools && iteration === 0 && toolCallsUsed === 0 && [400, 404, 422].includes(response.status)) {
            // Some relays support streaming and tools separately but not together
            // (or refuse streaming outright). Keep the tools by falling back to the
            // non-streaming tool loop instead of silently dropping them.
            if (/(stream|sse)/i.test(raw)) {
              const result = await callProvider(provider, {
                messages: options.messages,
                timeoutMs,
                fetchImpl: doFetch,
                signal: externalSignal,
                tools: toolDefinitions,
                toolExecutor,
                maxToolRounds,
                onToolStart,
                onToolEnd,
                onReasoning,
              })
              if (result.ok && result.text) onDelta(result.text)
              return result
            }
            toolFallback = true
            continue
          }
          let detail = String(raw || '').slice(0, 400)
          try {
            const parsed = raw ? JSON.parse(raw) : null
            detail = (parsed && parsed.error && (parsed.error.message || parsed.error.type)) || detail
          } catch {
            /* keep the raw text */
          }
          return fail(
            `HTTP ${response.status}: ${detail || `HTTP ${response.status}`}`,
            { errorKind: httpErrorKind(response.status), httpStatus: response.status },
          )
        }
      }

      const contentType = String(response.headers.get('content-type') || '')
      let hopContent = ''
      let hopReasoning = ''
      let guardHeld = ''
      let guardReleased = false
      let hopProtocolError = false
      /** @type {{id:string, name:string, arguments:string}[]} */
      let hopCalls = []

      if (!contentType.includes('text/event-stream')) {
        // The provider ignored `stream: true`: parse it as one plain response.
        const raw = await response.text()
        let parsed = null
        try {
          parsed = raw ? JSON.parse(raw) : null
        } catch {
          parsed = null
        }
        lastModel = (parsed && parsed.model) || lastModel
        const chunkUsage = normalizeUsage(parsed && parsed.usage)
        if (chunkUsage) {
          lastUsage = chunkUsage
          mergedUsage = mergeUsage(mergedUsage, chunkUsage)
        }
        const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null
        const message = choice && choice.message && typeof choice.message === 'object'
          ? choice.message
          : (choice && typeof choice.text === 'string' ? { role: 'assistant', content: choice.text } : null)
        if (!message) return fail('上游返回了空内容', { errorKind: 'empty' })
        const reasoning = reasoningTextOf(message)
        if (reasoning) {
          if (looksLikeRawToolMarkup(reasoning)) {
            return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
          }
          hopReasoning += reasoning
          onReasoning(reasoning)
        }
        const content = (typeof message.content === 'string' && message.content) || ''
        if (content) {
          if (looksLikeRawToolMarkup(content)) {
            return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
          }
          hopContent += content
          onDelta(content)
        }
        hopCalls = normalizeToolCalls(
          useTools && Array.isArray(message.tool_calls) ? message.tool_calls : [],
          iteration,
        )
      } else {
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let done = false
        const toolAcc = new Map()
        const pushContent = (piece) => {
          if (!piece || hopProtocolError) return
          hopContent += piece
          if (looksLikeRawToolMarkup(hopContent)) {
            hopProtocolError = true
            return
          }
          if (guardReleased) {
            onDelta(piece)
            return
          }
          guardHeld += piece
          const trimmed = guardHeld.trimStart()
          if (!trimmed) return
          // Plain answers usually don't start with a markup character. Hold a
          // leading `<`/`｜` just long enough to tell raw tool markup from HTML.
          if (!/^[<｜|]/u.test(trimmed)) {
            guardReleased = true
            const out = guardHeld
            guardHeld = ''
            onDelta(out)
            return
          }
          if (trimmed.length >= 160) {
            guardReleased = true
            const out = guardHeld
            guardHeld = ''
            onDelta(out)
          }
        }
        const handlePayload = (parsed) => {
          lastModel = (parsed && parsed.model) || lastModel
          // The usage-only chunk arrives last (empty choices), so remember it.
          const chunkUsage = normalizeUsage(parsed && parsed.usage)
          if (chunkUsage) {
            lastUsage = chunkUsage
            mergedUsage = mergeUsage(mergedUsage, chunkUsage)
          }
          const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null
          const delta = choice && choice.delta && typeof choice.delta === 'object' ? choice.delta : null
          if (!delta) return
          const reasoning = reasoningTextOf(delta)
          if (reasoning) {
            if (looksLikeRawToolMarkup(`${hopReasoning}${reasoning}`)) {
              hopProtocolError = true
              return
            }
            hopReasoning += reasoning
            onReasoning(reasoning)
          }
          const content = (typeof delta.content === 'string' && delta.content)
            || (choice && typeof choice.text === 'string' ? choice.text : '')
            || ''
          if (content) {
            pushContent(content)
          }
          if (useTools && Array.isArray(delta.tool_calls)) {
            for (const rawCall of delta.tool_calls) {
              if (!rawCall || typeof rawCall !== 'object') continue
              const fn = rawCall.function && typeof rawCall.function === 'object' ? rawCall.function : {}
              const index = Number.isInteger(rawCall.index) ? rawCall.index : toolAcc.size
              let entry = toolAcc.get(index)
              if (!entry) {
                entry = { index, id: '', name: '', arguments: '' }
                toolAcc.set(index, entry)
              }
              if (typeof rawCall.id === 'string' && rawCall.id && !entry.id) entry.id = rawCall.id
              if (typeof fn.name === 'string' && fn.name) {
                // Some relays stream the name in pieces; others repeat it whole.
                if (!entry.name) entry.name = fn.name
                else if (fn.name !== entry.name) entry.name += fn.name
              }
              if (typeof fn.arguments === 'string') entry.arguments += fn.arguments
              else if (fn.arguments && typeof fn.arguments === 'object') entry.arguments += JSON.stringify(fn.arguments)
            }
          }
        }
        while (!done) {
          if (externalSignal && externalSignal.aborted) {
            try {
              await reader.cancel()
            } catch {
              /* already closed */
            }
            return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
          }
          const chunk = await reader.read()
          if (chunk.done) break
          buffer += decoder.decode(chunk.value, { stream: true })
          const lines = buffer.split(/\r?\n/)
          buffer = lines.pop() || ''
          for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed.startsWith('data:')) continue
            const payload = trimmed.slice(5).trim()
            if (!payload || payload === '[DONE]') {
              if (payload === '[DONE]') done = true
              continue
            }
            let parsed = null
            try {
              parsed = JSON.parse(payload)
            } catch {
              continue
            }
            handlePayload(parsed)
            if (hopProtocolError) break
          }
          if (hopProtocolError) break
        }
        try {
          await reader.cancel()
        } catch {
          /* already closed */
        }
        if (hopProtocolError) {
          return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
        }
        hopCalls = [...toolAcc.values()]
          .filter((entry) => entry.name)
          .sort((a, b) => a.index - b.index)
          .map((entry, index) => ({
            id: entry.id || `rtcall_${iteration}_${index}`,
            name: entry.name,
            arguments: entry.arguments || '{}',
          }))
      }

      if (hopProtocolError) {
        return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
      }
      if (!guardReleased && guardHeld.trim()) {
        guardReleased = true
        const held = guardHeld
        guardHeld = ''
        onDelta(held)
      }
      if (looksLikeRawToolMarkup(hopContent)) {
        return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
      }

      if (hopCalls.length) {
        // Content emitted alongside tool calls is a pre-tool explanation: it has
        // already streamed to the caller as interim narration, so keep it as
        // reasoning instead of the final answer.
        if (hopReasoning) reasoningParts.push(hopReasoning)
        if (hopContent.trim()) reasoningParts.push(hopContent)
        messages.push({
          role: 'assistant',
          content: hopContent,
          ...(isDeepSeekOfficial(provider) && hopReasoning ? { reasoning_content: hopReasoning } : {}),
          tool_calls: hopCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments },
          })),
        })
        for (const [index, call] of hopCalls.entries()) {
          const result = await runTool(call, index)
          const toolText = String((result && result.text) || (result && result.isError ? '工具调用失败' : '（工具没有返回文本）'))
          toolLog.push({ name: call.name, isError: Boolean(result && result.isError), text: toolText })
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            name: call.name,
            content: toolText.slice(0, 16_000),
          })
        }
        iteration += 1
        continue
      }

      if (hopReasoning) reasoningParts.push(hopReasoning)
      if (!hopContent.trim()) return fail('上游返回了空内容', { errorKind: 'empty' })
      return finish({
        id: provider.id,
        label: provider.label,
        color: provider.color,
        ok: true,
        text: hopContent,
        error: '',
        model: lastModel || provider.model,
        usage: mergedUsage,
        ms: Date.now() - startedAt,
      })
    } catch (error) {
      if (externalSignal && externalSignal.aborted) {
        return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
      }
      const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
      return fail(
        aborted
          ? `请求超时（${Math.round(timeoutMs / 1000)} 秒）`
          : networkErrorText(error),
        { errorKind: aborted ? 'timeout' : 'network' },
      )
    } finally {
      clearTimeout(timer)
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }
}

/**
 * Stream a whole round.
 *
 * @param {{
 *   messages: unknown,
 *   targets?: string[],
 *   roster: import('./roster.js').Provider[],
 *   mode?: 'parallel' | 'sequential',
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 *   emit?: (event: object) => void,
 * }} request
 */
export async function askStream(request) {
  const emit = typeof request.emit === 'function' ? request.emit : () => {}
  const valid = validateRequest(request)
  if (!valid.ok) {
    emit({ type: 'failed', error: valid.error })
    return
  }

  const roster = Array.isArray(request.roster) ? request.roster : []
  const seats = selectProviders(roster, request.targets)
  if (!seats.length) {
    emit({ type: 'failed', error: '没有选中任何 API' })
    return
  }

  const mode = request.mode === 'sequential' ? 'sequential' : 'parallel'
  emit({
    type: 'round-start',
    mode,
    seats: seats.map((provider) => ({
      id: provider.id,
      label: provider.label,
      color: provider.color,
      model: provider.model,
    })),
  })

  /** @type {any[]} */
  const results = []
  /** @type {string[]} */
  const peerNotes = []

  const runSeat = async (provider) => {
    emit({ type: 'seat-start', id: provider.id })
    const harnessOptions = request.harness && typeof request.harness === 'object'
      ? {
        tools: request.harness.tools,
        toolExecutor: request.harness.toolExecutor,
        maxToolRounds: request.harness.maxToolRounds,
      }
      : null
    const result = await streamProvider(provider, {
      messages: seatMessages(request, roster, provider, peerNotes.slice()),
      timeoutMs: request.timeoutMs,
      fetchImpl: request.fetchImpl,
      onDelta: (text) => emit({ type: 'delta', id: provider.id, text }),
      onReasoning: (text) => emit({ type: 'reasoning-delta', phase: 'peer', seatId: provider.id, text }),
      ...createToolEventReporter(emit, { phase: 'peer', seatId: provider.id }),
      ...(harnessOptions || {}),
    })
    results.push(result)
    emit({ type: 'seat-done', id: provider.id, result })
    if (result.ok && result.text) peerNotes.push(`[${provider.label}] ${result.text}`)
    return result
  }

  if (mode === 'sequential') {
    for (const provider of seats) {
      await runSeat(provider)
    }
  } else {
    await Promise.all(seats.map(runSeat))
  }

  emit({ type: 'all-done', results, mode })
}

export { callProvider }
