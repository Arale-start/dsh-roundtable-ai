// 上下文预算与自动压缩的纯计算部分（浏览器端）。
//
// 有效输入 = contextWindow − maxTokens − 5% 安全余量。占用率按请求的 prompt
// token ÷ 该座位的有效输入计算；项目组和辩论会都保留本轮每个席位（含执行成员/
// 辩手/主持人）的占用，环形指示取其中最高者。达到 80% 时，客户端把较早的轮次
// 压缩成一段摘要（保留最近 4 轮原文），后续请求只带摘要 + 最近轮次。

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

function contextUsedOf(result, fallbackToUsage = true) {
  if (!result || typeof result !== 'object') return { used: 0, context: null }
  const context = result.context && typeof result.context === 'object' ? result.context : null
  const fromContext = Math.max(0, Number(context && context.total) || 0)
  if (fromContext) return { used: fromContext, context }
  // Answer / host / final usage belongs to one request and is a usable legacy
  // estimate. A project task's usage is aggregated over every tool hop and can
  // exceed the window many times, so tasks must have a real context breakdown.
  return { used: fallbackToUsage ? promptTokensOf(result.usage) : 0, context: null }
}

function candidateFor(rows, seatId, fallbackSeatId, scale, result, source, fallbackToUsage) {
  const { used, context } = contextUsedOf(result, fallbackToUsage)
  if (!used) return null
  const seats = Array.isArray(rows) ? rows : []
  const byId = new Map(seats.map((seat) => [seat.id, seat]))
  const configured = byId.get(seatId)
  const seat = configured || byId.get(fallbackSeatId) || seats[0]
  const capacity = Math.max(1024, Math.round(effectiveInput(seat) * scale))
  const resolvedId = configured && configured.id ? configured.id : (seatId || (seat && seat.id) || '')
  const resolvedLabel = configured
    ? (configured.label || configured.id)
    : (seatId || (seat && (seat.label || seat.id)) || '')
  return {
    ratio: used / capacity,
    used,
    capacity,
    seatId: resolvedId,
    seatLabel: resolvedLabel,
    model: (configured && configured.model) || (seat && seat.model) || '',
    color: (configured && configured.color) || (seat && seat.color) || '',
    context,
    source,
  }
}

/**
 * All current request contexts in one round, largest occupancy first.
 *
 * Project mode uses this for the panel's context ring: with a 1M-window lead
 * and a 131k worker doing the heavy tool work, the lead's final synthesis can
 * be 2.5k tokens while the worker is nearly full. Showing only the lead made
 * a completed run look like "<1%".
 */
function roundContextCandidates(round, rows, fallbackSeatId = '', options = {}) {
  const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1
  const candidates = []
  const push = (seatId, result, source, fallbackToUsage = true) => {
    const candidate = candidateFor(rows, seatId, fallbackSeatId, scale, result, source, fallbackToUsage)
    if (candidate) candidates.push(candidate)
  }
  for (const answer of Array.isArray(round && round.answers) ? round.answers : []) {
    push(answer.id, answer, 'answer')
  }
  const project = round && round.project
  if (project) {
    for (const task of Array.isArray(project.tasks) ? project.tasks : []) {
      push(task.workerId, task, `task:${task.id || ''}`, false)
    }
    // An aborted/stopped/error final may carry the whole run's aggregate usage.
    // Its context breakdown is still a real request, but never fall back to that
    // numeric aggregate as if it were one prompt.
    const final = project.final
    const finalUsageUsable = Boolean(final && final.ok !== false && final.aborted !== true && final.stopped !== true)
    push(fallbackSeatId, final, 'final', finalUsageUsable)
    if (project.planContext) push(fallbackSeatId, { context: project.planContext }, 'plan', false)
    if (project.verifyContext) push(fallbackSeatId, { context: project.verifyContext }, 'verify', false)
  } else if (round && round.host) {
    push(round.host.id, round.host, 'host')
  }
  candidates.sort((left, right) => right.ratio - left.ratio)
  return candidates
}

/** Occupancy of one round: the highest-occupancy request wins. */
export function roundOccupancy(round, rows, fallbackSeatId = '', options = {}) {
  const candidates = roundContextCandidates(round, rows, fallbackSeatId, options)
  if (candidates[0]) return candidates[0]
  const seats = Array.isArray(rows) ? rows : []
  const scale = Number.isFinite(options.scale) && options.scale > 0 ? options.scale : 1
  const seat = seats.find((item) => item && item.id === fallbackSeatId) || seats[0]
  return {
    ratio: 0,
    used: 0,
    capacity: Math.max(1024, Math.round(effectiveInput(seat) * scale)),
    seatId: (seat && seat.id) || fallbackSeatId || '',
    seatLabel: (seat && (seat.label || seat.id)) || fallbackSeatId || '',
    model: (seat && seat.model) || '',
    context: null,
    source: '',
  }
}

/** The context window the ring should be measured against (effective input). */
export function occupancyOfLastRound(session, rows) {
  const rounds = session && Array.isArray(session.rounds) ? session.rounds : []
  const scale = contextScale(session && session.architecture)
  const primaryId = session && session.architecture === 'peer'
    ? (session.hostSeatId || session.leadSeatId || '')
    : (session && session.leadSeatId) || ''
  const last = rounds[rounds.length - 1]
  if (!last) {
    const seats = Array.isArray(rows) ? rows : []
    const seat = seats.find((item) => item && item.id === primaryId) || seats[0]
    return {
      ratio: 0,
      used: 0,
      capacity: Math.max(1024, Math.round(effectiveInput(seat) * scale)),
      seatId: (seat && seat.id) || primaryId || '',
      seatLabel: (seat && (seat.label || seat.id)) || primaryId || '',
      model: (seat && seat.model) || '',
    }
  }
  return roundOccupancy(last, rows, primaryId, { scale })
}

function latestContextCandidates(session, rows, primaryId, scale) {
  const rounds = Array.isArray(session && session.rounds) ? session.rounds : []
  for (let index = rounds.length - 1; index >= 0; index -= 1) {
    const round = rounds[index]
    if (!round) continue
    const candidates = roundContextCandidates(round, rows, primaryId, { scale })
    if (candidates.length) return { candidates, roundIndex: index }
  }
  return null
}

/**
 * One entry per seat for the current round. Seats with no request yet are
 * still listed (pending, used=0) so the UI can truthfully say "all seats"
 * instead of silently showing only the one seat that happens to have data.
 */
function seatContextList(session, rows, candidates, scale) {
  const seats = Array.isArray(rows) ? rows : []
  const byId = new Map(seats.map((seat) => [seat.id, seat]))
  const selected = []
  const add = (id) => {
    if (id && !selected.includes(id)) selected.push(id)
  }
  for (const id of (Array.isArray(session && session.seatIds) ? session.seatIds : [])) add(id)
  add(session && session.leadSeatId)
  add(session && session.hostSeatId)
  for (const candidate of candidates) add(candidate.seatId)
  const bestBySeat = new Map()
  for (const candidate of candidates) {
    const current = bestBySeat.get(candidate.seatId)
    if (!current || candidate.ratio > current.ratio) bestBySeat.set(candidate.seatId, candidate)
  }
  const list = []
  for (const id of selected) {
    const current = bestBySeat.get(id)
    if (current) {
      list.push({ ...current, pending: false })
      continue
    }
    const seat = byId.get(id)
    if (!seat) continue
    list.push({
      seatId: seat.id,
      seatLabel: seat.label || seat.id,
      model: seat.model || '',
      color: seat.color || '',
      ratio: 0,
      used: 0,
      capacity: Math.max(1024, Math.round(effectiveInput(seat) * scale)),
      context: null,
      source: '',
      pending: true,
    })
  }
  for (const [id, candidate] of bestBySeat) {
    if (!selected.includes(id)) list.push({ ...candidate, pending: false })
  }
  return list
}

/**
 * The context ring for the current session.
 *
 * Both architectures return every seat's current-round request context and
 * use the highest-occupancy request for the ring. In project mode the lead's
 * final synthesis can be a tiny 2.5k prompt on a 1M window while a worker
 * doing the real tool work is near its limit; in debate the host can likewise
 * be light while a debater is heavy. The old single-seat ring made both look
 * like "<1%".
 */
export function contextOccupancyOfSession(session, rows) {
  const seats = Array.isArray(rows) ? rows : []
  const scale = contextScale(session && session.architecture)
  const firstSeatId = (Array.isArray(session && session.seatIds) ? session.seatIds[0] : '') || (seats[0] && seats[0].id) || ''
  const primaryId = session && session.architecture === 'peer'
    ? (session.hostSeatId || session.leadSeatId || firstSeatId)
    : (session && session.leadSeatId) || firstSeatId
  const seat = seats.find((item) => item && item.id === primaryId) || seats[0]
  const capacity = Math.max(1024, Math.round(effectiveInput(seat) * scale))
  const found = latestContextCandidates(session, seats, primaryId, scale)
  if (found) {
    const best = found.candidates[0]
    return {
      ...best,
      candidates: found.candidates.slice(0, 12),
      seats: seatContextList(session, seats, found.candidates, scale),
      roundIndex: found.roundIndex,
      strategy: 'all',
    }
  }
  const fallback = occupancyOfLastRound(session, seats)
  const fallbackSeat = seats.find((item) => item && item.id === fallback.seatId) || seat
  return {
    ...fallback,
    seatLabel: fallback.seatLabel || (fallbackSeat && (fallbackSeat.label || fallbackSeat.id)) || fallback.seatId || '',
    model: fallback.model || (fallbackSeat && fallbackSeat.model) || '',
    context: fallback.context || null,
    source: 'last-round',
    strategy: 'fallback',
    candidates: [],
    seats: seatContextList(session, seats, [], scale),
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
