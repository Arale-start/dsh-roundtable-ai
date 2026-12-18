// 辩论会（原「无领导小组」）的架构规则：
//   - 1–2 位入座成员：各自直接回答（沿用 askStream）；
//   - 3 位及以上：第 1 位成员自动成为「会议主持人」，其余成员先发言，
//     主持人最后汇总其他成员的意见（不参加辩论式作答）。
//
// 主持人是架构级分工，不是用户可配置的角色。

import { selectProviders } from './roster.js'
import { streamProvider, askStream } from './stream.js'
import { seatMessages } from './chat.js'
import { roundMessages } from './roundtable.js'
import { resolveCardSkills } from './skills.js'
import { createToolEventReporter } from './tool-events.js'

/** 3 人及以上时，第一位入座成员自动担任会议主持人。 */
export function debateHostOf(seats) {
  return Array.isArray(seats) && seats.length >= 3 ? seats[0] : null
}

/**
 * @param {{
 *   rounds?: any[], question: string, images?: any[], messages?: any[],
 *   targets?: string[], roster: any[], cards?: object, autoSkills?: any,
 *   mode?: 'parallel'|'sequential', summary?: string, memories?: any[],
 *   timeoutMs?: number, fetchImpl?: typeof fetch, emit?: (event: object) => void,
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
  const explicitHost = typeof request.hostId === 'string'
    ? seats.find((seat) => seat.id === request.hostId)
    : null
  const host = explicitHost || debateHostOf(seats)
  if (!host) {
    await askStream(request)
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
    emit({ type: 'seat-start', id: provider.id })
    const result = await streamProvider(provider, {
      messages: seatMessages(request, roster, provider, peerNotes.slice()),
      timeoutMs: request.timeoutMs,
      fetchImpl: request.fetchImpl,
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
    for (const provider of debaters) await runSeat(provider)
  } else {
    await Promise.all(debaters.map(runSeat))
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
    onDelta: (text) => emit({ type: 'host-delta', text }),
    onReasoning: (text) => emit({ type: 'reasoning-delta', phase: 'peer', seatId: host.id, text }),
    ...createToolEventReporter(emit, { phase: 'peer', seatId: host.id }),
    ...(harness || {}),
  })
  emit({ type: 'host-done', id: host.id, label: host.label, color: host.color, model: host.model, result: hostResult })
  emit({ type: 'all-done', results, mode })
}

export { askStream }
