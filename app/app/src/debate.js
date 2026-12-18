// 辩论会（原「无领导小组」）的架构规则：
//   - 1–2 位入座成员：各自直接回答（peer 流程，事件流与 askStream 一致）；
//   - 3 位及以上：第 1 位成员自动成为「会议主持人」，其余成员先发言，
//     主持人最后汇总其他成员的意见（不参加辩论式作答）。
//
// 主持人是架构级分工，不是用户可配置的角色。
//
// 外部停止：request.signal（或 request.externalSignal）。停止时取消在途调用、不再启动
// 剩余成员/主持人，正常 resolve（不 throw、不发 failed），最后发 all-done{stopped:true}。

import { selectProviders } from './roster.js'
import { streamProvider, askStream } from './stream.js'
import { seatMessages, validateRequest } from './chat.js'
import { roundMessages } from './roundtable.js'
import { resolveCardSkills } from './skills.js'
import { createToolEventReporter } from './tool-events.js'

/** 3 人及以上时，第一位入座成员自动担任会议主持人。 */
export function debateHostOf(seats) {
  return Array.isArray(seats) && seats.length >= 3 ? seats[0] : null
}

/** 取外部停止信号：优先 request.signal，兼容 request.externalSignal。 */
function pickExternalSignal(request) {
  for (const candidate of [request && request.signal, request && request.externalSignal]) {
    if (candidate && typeof candidate === 'object'
      && typeof candidate.aborted === 'boolean'
      && typeof candidate.addEventListener === 'function') {
      return candidate
    }
  }
  return null
}

/**
 * 没有主持人时的 peer 流程：与 askStream 发出同样的事件（round-start / seat-start /
 * delta / reasoning-delta / tool-* / seat-done / all-done），但支持外部停止。
 */
async function runPeerRound(request, { seats, roster, harness, emit, signal }) {
  // 与 askStream 保持同一套请求校验（例如空对话直接报 failed）。
  const valid = validateRequest(request)
  if (!valid.ok) {
    emit({ type: 'failed', error: valid.error })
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
  const results = []
  const peerNotes = []
  const runSeat = async (provider) => {
    if (signal.aborted) return
    emit({ type: 'seat-start', id: provider.id })
    const result = await streamProvider(provider, {
      messages: seatMessages(request, roster, provider, peerNotes.slice()),
      timeoutMs: request.timeoutMs,
      fetchImpl: request.fetchImpl,
      signal,
      onDelta: (text) => emit({ type: 'delta', id: provider.id, text }),
      onReasoning: (text) => emit({ type: 'reasoning-delta', phase: 'peer', seatId: provider.id, text }),
      ...createToolEventReporter(emit, { phase: 'peer', seatId: provider.id }),
      ...(harness || {}),
    })
    results.push(result)
    emit({ type: 'seat-done', id: provider.id, result })
    if (result.ok && result.text) peerNotes.push(`[${provider.label}] ${result.text}`)
    return result
  }
  if (mode === 'sequential') {
    for (const provider of seats) {
      if (signal.aborted) break
      await runSeat(provider)
    }
  } else {
    await Promise.all(seats.map((provider) => runSeat(provider)))
  }
  if (signal.aborted) emit({ type: 'all-done', results, mode, stopped: true })
  else emit({ type: 'all-done', results, mode })
}

/**
 * @param {{
 *   rounds?: any[], question: string, images?: any[], messages?: any[],
 *   targets?: string[], roster: any[], cards?: object, autoSkills?: any,
 *   mode?: 'parallel'|'sequential', summary?: string, memories?: any[], hostId?: string,
 *   timeoutMs?: number, fetchImpl?: typeof fetch, emit?: (event: object) => void,
 *   signal?: AbortSignal, externalSignal?: AbortSignal,
 *   harness?: { tools: any[], toolExecutor: (call: any) => Promise<any>, maxToolRounds?: number },
 * }} request
 */
export async function runDebateStream(request) {
  const emit = typeof request.emit === 'function' ? request.emit : () => {}
  const harness = request.harness && typeof request.harness === 'object' ? request.harness : null
  const roster = Array.isArray(request.roster) ? request.roster : []
  const seats = selectProviders(roster, request.targets)
  if (!seats.length) {
    emit({ type: 'failed', error: '没有选中任何 API' })
    return
  }
  const externalSignal = pickExternalSignal(request)
  const runAbort = new AbortController()
  let stopped = false
  const onExternalAbort = () => {
    if (stopped) return
    stopped = true
    try {
      runAbort.abort()
    } catch {
      /* already aborted */
    }
  }
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort()
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const isStopped = () => stopped || runAbort.signal.aborted

  try {
    const explicitHost = typeof request.hostId === 'string'
      ? seats.find((seat) => seat.id === request.hostId)
      : null
    const host = explicitHost || debateHostOf(seats)
    if (!host) {
      await runPeerRound(request, { seats, roster, harness, emit, signal: runAbort.signal })
      return
    }

    const mode = request.mode === 'sequential' ? 'sequential' : 'parallel'
    const debaters = seats.filter((seat) => seat.id !== host.id)
    emit({
      type: 'round-start',
      mode,
      seats: debaters.map((provider) => ({
        id: provider.id,
        label: provider.label,
        color: provider.color,
        model: provider.model,
      })),
      host: { id: host.id, label: host.label, color: host.color, model: host.model },
    })

    /** @type {any[]} */
    const results = []
    /** @type {string[]} */
    const peerNotes = []
    const runSeat = async (provider) => {
      if (isStopped()) return
      emit({ type: 'seat-start', id: provider.id })
      const result = await streamProvider(provider, {
        messages: seatMessages(request, roster, provider, peerNotes.slice()),
        timeoutMs: request.timeoutMs,
        fetchImpl: request.fetchImpl,
        signal: runAbort.signal,
        onDelta: (text) => emit({ type: 'delta', id: provider.id, text }),
        onReasoning: (text) => emit({ type: 'reasoning-delta', phase: 'peer', seatId: provider.id, text }),
        ...createToolEventReporter(emit, { phase: 'peer', seatId: provider.id }),
        ...(harness || {}),
      })
      results.push(result)
      emit({ type: 'seat-done', id: provider.id, result })
      if (result.ok && result.text) peerNotes.push(`[${provider.label}] ${result.text}`)
      return result
    }

    if (mode === 'sequential') {
      for (const provider of debaters) {
        if (isStopped()) break
        await runSeat(provider)
      }
    } else {
      await Promise.all(debaters.map(runSeat))
    }

    // 用户停止：不再启动主持人汇总，正常收尾。
    if (isStopped()) {
      emit({ type: 'all-done', results, mode, stopped: true })
      return
    }

    // 主持人最后汇总其他成员的意见。
    emit({ type: 'host-start', id: host.id, label: host.label, color: host.color, model: host.model })
    const card = request.cards && typeof request.cards === 'object' ? request.cards[host.id] : null
    const hostMessages = roundMessages({
      rounds: request.rounds,
      question: request.question,
      images: request.images,
      roster: seats,
      self: host,
      debateHost: true,
      hostNotes: peerNotes,
      skills: resolveCardSkills(card),
      summary: request.summary,
      memories: request.memories,
    })
    const hostResult = await streamProvider(host, {
      messages: hostMessages,
      timeoutMs: request.timeoutMs,
      fetchImpl: request.fetchImpl,
      signal: runAbort.signal,
      onDelta: (text) => emit({ type: 'host-delta', text }),
      onReasoning: (text) => emit({ type: 'reasoning-delta', phase: 'peer', seatId: host.id, text }),
      ...createToolEventReporter(emit, { phase: 'peer', seatId: host.id }),
      ...(harness || {}),
    })
    emit({ type: 'host-done', id: host.id, label: host.label, color: host.color, model: host.model, result: hostResult })
    if (isStopped()) {
      emit({ type: 'all-done', results, mode, stopped: true })
      return
    }
    emit({ type: 'all-done', results, mode })
  } finally {
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
  }
}

export { askStream }
