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
  createTimeoutWatchdog,
  httpErrorKind,
  isDeepSeekOfficial,
  looksLikeRawToolMarkup,
  mergeUsage,
  networkErrorText,
  normalizeUsage,
  raceAbort,
  readResponseText,
  reasoningTextOf,
  resolveTimeoutPolicy,
  seatMessages,
  timeoutErrorMessage,
  timeoutOptionsOf,
  validateRequest,
} from './chat.js'
import { createToolEventReporter, appendToolResults } from './tool-events.js'
import { selectProviders } from './roster.js'

function abortedStreamText() {
  return '本轮已停止，后续调用已取消。'
}

// On ordinary deltas avoid repeatedly normalizing and searching the whole
// answer. All forms recognized by tool-markup.js start with one of these
// prefixes. Preserve partial prefixes across frames (including long spaces),
// and defer to the shared detector once a candidate is seen.
function markupGuard() {
  let prefix = ''
  let candidate = false
  return (piece, fullText) => {
    if (!candidate) {
      if (!prefix && !piece.includes('<')) return false
      const probe = prefix + piece
      candidate = /<\s*(?:[｜|]|tool_call|function_call|invoke)/iu.test(probe)
      if (!candidate) {
        const tail = probe.slice(probe.lastIndexOf('<') + 1).trimStart()
        prefix = tail.length < 'function_call'.length ? '<' + tail : ''
        return false
      }
    }
    return looksLikeRawToolMarkup(fullText)
  }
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
 *   timeoutMs?: number | { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   firstResponseMs?: number,
 *   idleMs?: number,
 *   totalMs?: number,
 *   timeoutPolicy?: { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   timeouts?: { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   fetchImpl?: typeof fetch,
 *   onDelta?: (text: string) => void,
 *   onReasoning?: (text: string) => void,
 *   tools?: any[],
 *   toolExecutor?: (call: {id: string, name: string, arguments: string}) => Promise<{text: string, isError?: boolean}>,
 *   maxToolRounds?: number,
 *   onToolStart?: (info: {id: string, name: string, arguments: string, category: string, summary: string}) => void,
 *   onToolEnd?: (info: {id: string, name: string, arguments: string, category: string, summary: string, ms: number}, result: {text?: string, isError?: boolean}) => void,
 *   onContext?: (info: {context: {total: number, system: number, tools: number, conversation: number}, usage: any, iteration: number}) => void,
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

  // Each hop below gets a fresh watchdog built from this policy. A numeric
  // legacy `timeoutMs` maps to all three deadlines; see resolveTimeoutPolicy.
  const timeoutPolicy = resolveTimeoutPolicy(options)
  const doFetch = options.fetchImpl || globalThis.fetch
  const externalSignal = options.signal && typeof options.signal === 'object' ? options.signal : null
  const onDelta = typeof options.onDelta === 'function' ? options.onDelta : () => {}
  const onReasoning = typeof options.onReasoning === 'function' ? options.onReasoning : () => {}
  const onToolStart = typeof options.onToolStart === 'function' ? options.onToolStart : () => {}
  const onToolEnd = typeof options.onToolEnd === 'function' ? options.onToolEnd : () => {}
  const onContext = typeof options.onContext === 'function' ? options.onContext : () => {}
  const toolDefinitions = Array.isArray(options.tools) ? options.tools : []
  const toolExecutor = typeof options.toolExecutor === 'function' ? options.toolExecutor : null
  const configuredRounds = Number.isFinite(Number(options.maxToolRounds))
    ? Number(options.maxToolRounds)
    : 6
  const maxToolRounds = toolDefinitions.length && toolExecutor
    ? Math.max(0, Math.min(24, Math.trunc(configuredRounds)))
    : 0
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
  // Scope this capability to one invocation. Never share it across providers.
  let includeUsage = true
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

  for (;;) {
    if (externalSignal && externalSignal.aborted) {
      return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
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
      const priorUsage = mergedUsage
      let response = await raceAbort(sendRequest(includeUsage), controller.signal)
      if (!response.ok) {
        // The upstream answered with an HTTP error. Consume its body under the
        // same idle/total budget so a stalled error body cannot hang the seat.
        watchdog.progress()
        let raw = await readResponseText(response, { signal: controller.signal, watchdog })
        // Some strict relays reject the unknown `stream_options` field. Retry the
        // same request once without it instead of failing the whole seat.
        if (includeUsage && response.status === 400 && /stream_options/i.test(raw)) {
          response = await raceAbort(sendRequest(false), controller.signal)
          if (response.ok) includeUsage = false
          else {
            watchdog.progress()
            raw = await readResponseText(response, { signal: controller.signal, watchdog })
          }
        }
        if (timeoutKind) {
          return fail(timeoutErrorMessage(timeoutKind, timeoutPolicy), { errorKind: 'timeout', timeoutKind })
        }
        if (!response.ok) {
          // A provider that rejects the tools field should still be usable. Only
          // retry without tools when the first request failed before any tool ran.
          if (useTools && iteration === 0 && toolCallsUsed === 0 && [400, 404, 422].includes(response.status)) {
            // Some relays support streaming and tools separately but not together
            // (or refuse streaming outright). Keep the tools by falling back to the
            // non-streaming tool loop instead of silently dropping them.
            if (/(stream|sse)/i.test(raw)) {
              watchdog.dispose()
              const result = await callProvider(provider, {
                messages: options.messages,
                ...timeoutOptionsOf(options),
                fetchImpl: doFetch,
                signal: externalSignal,
                tools: toolDefinitions,
                toolExecutor,
                maxToolRounds,
                onToolStart,
                onToolEnd,
                onContext,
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
      if (timeoutKind) {
        return fail(timeoutErrorMessage(timeoutKind, timeoutPolicy), { errorKind: 'timeout', timeoutKind })
      }

      const contentType = String(response.headers.get('content-type') || '').toLowerCase()
      let hopContent = ''
      let hopReasoning = ''
      let guardHeld = ''
      let guardReleased = false
      let holdingMarkup = false
      let hopProtocolError = false
      /** @type {{id:string, name:string, arguments:string}[]} */
      let hopCalls = []

      if (!contentType.includes('text/event-stream')) {
        // The provider ignored `stream: true`: parse it as one plain response.
        // Its first body chunk is the first effective response; later chunks
        // reset the idle timer (readResponseText feeds the watchdog).
        const raw = await readResponseText(response, { signal: controller.signal, watchdog })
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
          mergedUsage = mergeUsage(priorUsage, chunkUsage)
        }
        const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null
        if (['length', 'content_filter'].includes(choice?.finish_reason)) {
          return fail('上游提前截断了回复，未执行本次工具调用。', { errorKind: 'truncated' })
        }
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
        let streamError = ''
        let finished = false
        const toolAcc = new Map()
        const rawContent = markupGuard()
        const rawReasoning = markupGuard()
        const pushContent = (piece) => {
          if (!piece || hopProtocolError) return
          hopContent += piece
          if (rawContent(piece, hopContent)) {
            hopProtocolError = true
            return
          }
          if (guardReleased) {
            onDelta(piece)
            return
          }
          guardHeld += piece
          if (!holdingMarkup) {
            const trimmed = piece.trimStart()
            if (!trimmed) return
            // Leading markup may be ordinary HTML. Delay only that prefix.
            holdingMarkup = /^[<｜|]/u.test(trimmed)
          }
          if (!holdingMarkup || guardHeld.trimStart().length >= 160) {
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
            mergedUsage = mergeUsage(priorUsage, chunkUsage)
          }
          const choice = parsed && Array.isArray(parsed.choices) ? parsed.choices[0] : null
          if (choice?.finish_reason) finished = true
          if (['length', 'content_filter'].includes(choice?.finish_reason)) {
            streamError = '上游提前截断了回复，未执行本次工具调用。'
            return
          }
          const delta = choice && choice.delta && typeof choice.delta === 'object' ? choice.delta : null
          if (!delta) return
          const reasoning = reasoningTextOf(delta)
          if (reasoning) {
            hopReasoning += reasoning
            if (rawReasoning(reasoning, hopReasoning)) {
              hopProtocolError = true
              return
            }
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
              // A few relays omit index on continuation chunks. Only infer
              // the target when a single call is unambiguous.
              let index = rawCall.index
              if (!Number.isInteger(index)) {
                const same = rawCall.id && [...toolAcc.values()].find((item) => item.id === rawCall.id)
                if (same) index = same.index
                else if (!rawCall.id && !fn.name && toolAcc.size === 1) index = toolAcc.keys().next().value
                else if (!rawCall.id && !fn.name) {
                  streamError = '上游工具参数缺少调用标识，未执行本次工具调用。'
                  return
                } else {
                  index = toolAcc.size
                  while (toolAcc.has(index)) index++
                }
              }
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
        try {
          while (!done) {
            if (externalSignal && externalSignal.aborted) {
              return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
            }
            // raceAbort makes the idle/first/total timers effective even when a
            // test stream (or relay) ignores the fetch AbortSignal.
            const chunk = await raceAbort(reader.read(), controller.signal)
            // Some relays close immediately after the last JSON payload.
            if (chunk.done) {
              buffer += decoder.decode() + '\n'
              done = true
            } else {
              const decoded = decoder.decode(chunk.value, { stream: true })
              buffer += decoded
              // Do not rescan a long, still-incomplete JSON line on every read.
              if (!decoded.includes('\n')) continue
            }
            const lines = buffer.split(/\r?\n/)
            buffer = lines.pop() || ''
            for (const line of lines) {
              const trimmed = line.trim()
              if (!trimmed.startsWith('data:')) continue
              const payload = trimmed.slice(5).trim()
              if (!payload || payload === '[DONE]') {
                if (payload === '[DONE]') {
                  finished = true
                  done = true
                  break
                }
                continue
              }
              let parsed = null
              try {
                parsed = JSON.parse(payload)
              } catch {
                streamError = '上游返回了无法解析的流式数据，本次回复不完整。'
                break
              }
              if (parsed?.error) {
                streamError = '上游在输出过程中返回错误，本次回复不完整。'
                break
              }
              handlePayload(parsed)
              if (hopProtocolError || streamError) break
              // Any real data payload counts as progress: content, reasoning,
              // tool_calls deltas, finish_reason, usage, even a role-only frame.
              // Blank SSE comments/keep-alives never reach this point.
              watchdog.progress()
              if (timeoutKind) break
            }
            if (hopProtocolError || streamError || timeoutKind) break
          }
        } finally {
          try {
            await reader.cancel()
          } catch {
            /* already closed */
          }
        }
        if (timeoutKind) {
          return fail(timeoutErrorMessage(timeoutKind, timeoutPolicy), { errorKind: 'timeout', timeoutKind })
        }
        if (hopProtocolError) {
          return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
        }
        if (streamError) return fail(streamError, { errorKind: 'stream' })
        if (toolAcc.size && !finished) {
          return fail('上游工具调用流提前中断，未执行本次工具调用。', { errorKind: 'stream' })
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

      // The network phase of this hop is over. Stop its timers before tool
      // execution (tools are not charged to model-request timeouts) and report
      // a timeout that fired on the final read before interpreting the result.
      watchdog.dispose()
      if (timeoutKind) {
        return fail(timeoutErrorMessage(timeoutKind, timeoutPolicy), { errorKind: 'timeout', timeoutKind })
      }

      if (hopProtocolError) {
        return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
      }
      if (externalSignal?.aborted) return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
      if (!guardReleased && guardHeld.trim()) {
        guardReleased = true
        const held = guardHeld
        guardHeld = ''
        onDelta(held)
      }
      if (looksLikeRawToolMarkup(hopContent) || looksLikeRawToolMarkup(hopReasoning)) {
        return fail(RAW_TOOL_MARKUP_ERROR, { errorKind: 'protocol' })
      }
      // Live prompt size for this hop. Emitting before tool execution lets the
      // panel update while a long worker task is still running, instead of
      // waiting for task-done and using the cumulative task usage.
      onContext({
        context: buildRequestContext(requestMessages, useTools ? toolDefinitions : [], lastUsage),
        usage: lastUsage,
        iteration,
      })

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
        toolCallsUsed += await appendToolResults(hopCalls, {
          toolExecutor, signal: externalSignal, onToolStart, onToolEnd, messages, toolLog,
        })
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
      watchdog.dispose()
      if (externalSignal && externalSignal.aborted) {
        return fail(abortedStreamText(), { apiError: false, errorKind: 'aborted', aborted: true })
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
 *   timeoutMs?: number | { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   firstResponseMs?: number,
 *   idleMs?: number,
 *   totalMs?: number,
 *   timeoutPolicy?: { firstResponseMs?: number, idleMs?: number, totalMs?: number },
 *   timeouts?: { firstResponseMs?: number, idleMs?: number, totalMs?: number },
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
  const signal = request.signal || request.externalSignal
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
    if (signal?.aborted) return
    emit({ type: 'seat-start', id: provider.id })
    const harnessOptions = request.harness && typeof request.harness === 'object'
      ? {
        tools: request.harness.tools,
        toolExecutor: request.harness.toolExecutor,
        maxToolRounds: request.harness.maxToolRounds,
      }
      : null
    const result = await streamProvider(provider, {
      messages: seatMessages(request, seats, provider, peerNotes.slice()),
      signal,
      ...timeoutOptionsOf(request),
      fetchImpl: request.fetchImpl,
      onDelta: (text) => emit({ type: 'delta', id: provider.id, text }),
      onReasoning: (text) => emit({ type: 'reasoning-delta', phase: 'peer', seatId: provider.id, text }),
      onContext: (info) => {
        if (info && info.context) emit({ type: 'seat-context', id: provider.id, context: info.context })
      },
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
      if (signal?.aborted) break
      await runSeat(provider)
    }
  } else {
    await Promise.all(seats.map(runSeat))
  }

  emit({ type: 'all-done', results, mode, ...(signal?.aborted ? { stopped: true } : {}) })
}

export { callProvider }
