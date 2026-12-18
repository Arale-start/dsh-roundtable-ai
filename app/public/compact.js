// 上下文预算与自动压缩的纯计算部分（浏览器端）。
//
// 有效输入 = contextWindow − maxTokens − 5% 安全余量。占用率按最近一次请求的
// prompt token ÷ 该座位的有效输入计算；达到 80% 时，客户端把较早的轮次压缩成
// 一段摘要（保留最近 4 轮原文），后续请求只带摘要 + 最近轮次。

export const SAFETY_RATE = 0.05
export const COMPACT_TRIGGER = 0.8
export const KEEP_ROUNDS = 4
export const DEFAULT_CONTEXT_WINDOW = 131072
export const DEFAULT_MAX_TOKENS = 4096
/** 辩论会（无领导小组）的上下文上限 = 项目组的一半。 */
export const DEBATE_CONTEXT_SCALE = 0.5

/** 架构对上下文预算的缩放：项目组 1，辩论会 0.5。 */
export function contextScale(architecture) {
  return architecture === 'peer' ? DEBATE_CONTEXT_SCALE : 1
}

/** The effective input budget of one seat, in tokens. */
export function effectiveInput(seat) {
  const window = Number(seat && seat.contextWindow) || DEFAULT_CONTEXT_WINDOW
  const maxTokens = Number(seat && seat.maxTokens) || DEFAULT_MAX_TOKENS
  const safety = Math.round(window * SAFETY_RATE)
  return Math.max(1024, window - maxTokens - safety)
}

function promptTokensOf(usage) {
  if (!usage || typeof usage !== 'object') return 0
  const input = Number(usage.input) || 0
  const cache = Number(usage.cacheRead) || 0
  return Math.max(0, input || cache)
}

/** Occupancy of one round: the worst seat wins (used / effective input). */
export function roundOccupancy(round, rows, fallbackSeatId = '', options = {}) {
  const seats = Array.isArray(rows) ? rows : []
  const byId = new Map(seats.map((seat) => [seat.id, seat]))
  const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1
  let worst = { ratio: 0, used: 0, capacity: 0, seatId: '' }
  const consider = (seatId, usage) => {
    const used = promptTokensOf(usage)
    if (!used) return
    const seat = byId.get(seatId) || byId.get(fallbackSeatId) || seats[0]
    const capacity = Math.max(1024, Math.round(effectiveInput(seat) * scale))
    const ratio = used / capacity
    if (ratio > worst.ratio) worst = { ratio, used, capacity, seatId: seatId || (seat && seat.id) || '' }
  }
  for (const answer of Array.isArray(round && round.answers) ? round.answers : []) {
    consider(answer.id, answer.usage)
  }
  const project = round && round.project
  if (project) {
    for (const task of Array.isArray(project.tasks) ? project.tasks : []) {
      consider(task.workerId, task.usage)
    }
    consider(fallbackSeatId, project.final && project.final.usage)
  }
  return worst
}

/** The context window the ring should be measured against (effective input). */
export function occupancyOfLastRound(session, rows) {
  const rounds = session && Array.isArray(session.rounds) ? session.rounds : []
  const scale = contextScale(session && session.architecture)
  const last = rounds[rounds.length - 1]
  if (!last) {
    return {
      ratio: 0,
      used: 0,
      capacity: Math.max(1024, Math.round(effectiveInput((rows || [])[0]) * scale)),
      seatId: '',
    }
  }
  return roundOccupancy(last, rows, session.leadSeatId || '', { scale })
}

function contextOfResult(result) {
  if (!result || typeof result !== 'object') return null
  const context = result.context && typeof result.context === 'object' ? result.context : null
  const used = Math.max(0, Number(context && context.total) || 0) || promptTokensOf(result.usage)
  if (!used) return null
  return { used, context }
}

function latestPrimaryContext(session, primaryId) {
  const rounds = Array.isArray(session && session.rounds) ? session.rounds : []
  const project = session && session.architecture !== 'peer'
  for (let index = rounds.length - 1; index >= 0; index -= 1) {
    const round = rounds[index]
    if (!round) continue
    if (project) {
      const final = round.project && round.project.final
      const fromFinal = contextOfResult(final)
      if (fromFinal) return { ...fromFinal, source: 'final' }
      const fromPlan = contextOfResult({ context: round.project && round.project.planContext })
      if (fromPlan) return { ...fromPlan, source: 'plan' }
      for (const task of (round.project && Array.isArray(round.project.tasks) ? round.project.tasks : [])) {
        if (task && primaryId && task.workerId === primaryId) {
          const fromTask = contextOfResult(task)
          if (fromTask) return { ...fromTask, source: `task:${task.id || ''}` }
        }
      }
    } else {
      const host = round.host
      if (host && (primaryId === host.id || primaryId === session.hostSeatId)) {
        const fromHost = contextOfResult(host)
        if (fromHost) return { ...fromHost, source: 'host' }
      }
      const answer = (Array.isArray(round.answers) ? round.answers : []).find((item) => item && item.id === primaryId)
      const fromAnswer = contextOfResult(answer)
      if (fromAnswer) return { ...fromAnswer, source: 'answer' }
    }
  }
  return null
}

/**
 * The context ring for the current session. Unlike occupancyOfLastRound (which
 * is deliberately the worst seat of the newest round for compaction), this
 * follows one stable primary seat (lead in project, host in debate) and that
 * seat's latest request. It therefore never jumps between models just because
 * another seat had a different window or a smaller request.
 */
export function contextOccupancyOfSession(session, rows) {
  const seats = Array.isArray(rows) ? rows : []
  const rounds = Array.isArray(session && session.rounds) ? session.rounds : []
  const scale = contextScale(session && session.architecture)
  const firstSeatId = (Array.isArray(session && session.seatIds) ? session.seatIds[0] : '') || (seats[0] && seats[0].id) || ''
  const primaryId = session && session.architecture === 'peer'
    ? (session.hostSeatId || session.leadSeatId || firstSeatId)
    : (session && session.leadSeatId) || firstSeatId
  const seat = seats.find((item) => item && item.id === primaryId) || seats[0]
  const capacity = Math.max(1024, Math.round(effectiveInput(seat) * scale))
  const found = latestPrimaryContext(session, primaryId)
  if (found) {
    return {
      ratio: found.used / capacity,
      used: found.used,
      capacity,
      seatId: primaryId,
      seatLabel: (seat && (seat.label || seat.id)) || primaryId,
      model: (seat && seat.model) || '',
      context: found.context,
      source: found.source,
    }
  }
  const fallback = occupancyOfLastRound(session, seats)
  const fallbackSeat = seats.find((item) => item && item.id === fallback.seatId) || seat
  return {
    ...fallback,
    seatLabel: (fallbackSeat && (fallbackSeat.label || fallbackSeat.id)) || fallback.seatId || '',
    model: (fallbackSeat && fallbackSeat.model) || '',
    context: null,
    source: 'last-round',
  }
}

/**
 * Should we compact now, and which rounds become the summary?
 *
 * @param {any} session
 * @param {any[]} rows
 * @param {{ keep?: number }} [options]
 */
export function compactionPlan(session, rows, options = {}) {
  const keep = Number.isFinite(options.keep) && options.keep > 0 ? options.keep : KEEP_ROUNDS
  const rounds = session && Array.isArray(session.rounds) ? session.rounds : []
  const start = Math.max(0, Number(session && session.summaryUpTo) || 0)
  const end = Math.max(start, rounds.length - keep)
  const occupancy = occupancyOfLastRound(session, rows)
  return {
    needed: occupancy.ratio >= COMPACT_TRIGGER && end > start,
    ratio: occupancy.ratio,
    used: occupancy.used,
    capacity: occupancy.capacity,
    start,
    end,
    keep,
  }
}

/**
 * Serialize the rounds that are about to be folded into a summary.
 *
 * @param {any[]} rounds
 * @param {number} start
 * @param {number} end
 * @param {number} [limit]
 */
export function transcriptForSummary(rounds, start, end, limit = 12_000) {
  const all = Array.isArray(rounds) ? rounds : []
  const chunks = []
  for (let index = Math.max(0, start); index < Math.min(all.length, end); index += 1) {
    const round = all[index]
    if (!round) continue
    const lines = [`第 ${index + 1} 轮`, `用户：${String(round.content || '').slice(0, 2_000)}`]
    const project = round.project
    if (project) {
      for (const task of Array.isArray(project.tasks) ? project.tasks : []) {
        if (task && task.text) lines.push(`成员（${task.workerLabel || task.workerId || '工作' }）：${String(task.text).slice(0, 1_500)}`)
      }
      if (project.final && project.final.text) lines.push(`主管总结：${String(project.final.text).slice(0, 1_500)}`)
    } else {
      for (const answer of Array.isArray(round.answers) ? round.answers : []) {
        if (answer && answer.text) lines.push(`成员（${answer.label || answer.id || '?'}）：${String(answer.text).slice(0, 1_500)}`)
      }
      if (round.host && round.host.text) lines.push(`主持人汇总：${String(round.host.text).slice(0, 1_500)}`)
    }
    chunks.push(lines.join('\n'))
  }
  let text = chunks.join('\n\n')
  if (text.length > limit) text = text.slice(text.length - limit)
  return text
}
