import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { CAPACITY_DEFAULTS, CAPACITY_LIMITS, capacityOf, normalizeRoster } from '../src/roster.js'
import {
  COMPACT_TRIGGER,
  KEEP_ROUNDS,
  SAFETY_RATE,
  compactionPlan,
  contextScale,
  contextOccupancyOfSession,
  effectiveInput,
  occupancyOfLastRound,
  roundOccupancy,
  transcriptForSummary,
} from '../public/compact.js'

const seat = (id, extra = {}) => ({
  id,
  label: id,
  endpoint: 'http://x/v1/chat/completions',
  model: 'm',
  ...CAPACITY_DEFAULTS,
  ...extra,
})

const usage = (input) => ({ input, output: 10, total: input + 10, cacheRead: 0 })

describe('seat context capacities', () => {
  it('defaults every seat to 128k window / 4k output', () => {
    assert.deepEqual(capacityOf({}), { contextWindow: CAPACITY_DEFAULTS.contextWindow, maxTokens: CAPACITY_DEFAULTS.maxTokens })
    const [first] = normalizeRoster([{ label: 'a', endpoint: 'http://x/v1/chat/completions', model: 'm' }])
    assert.equal(first.contextWindow, CAPACITY_DEFAULTS.contextWindow)
    assert.equal(first.maxTokens, CAPACITY_DEFAULTS.maxTokens)
  })

  it('clamps capacities to sane ranges', () => {
    assert.equal(capacityOf({ contextWindow: 1 }).contextWindow, CAPACITY_LIMITS.minWindow)
    assert.equal(capacityOf({ contextWindow: 99_000_000 }).contextWindow, CAPACITY_LIMITS.maxWindow)
    assert.equal(capacityOf({ maxTokens: 1 }).maxTokens, CAPACITY_LIMITS.minTokens)
    assert.equal(capacityOf({ maxTokens: 999_999 }).maxTokens, CAPACITY_LIMITS.maxTokens)
    assert.equal(capacityOf({ contextWindow: 'nope', maxTokens: null }).contextWindow, CAPACITY_DEFAULTS.contextWindow)
  })
})

describe('effective input budget', () => {
  it('subtracts max output and a 5% safety margin', () => {
    const input = effectiveInput(seat('a', { contextWindow: 100_000, maxTokens: 4_000 }))
    assert.equal(input, 100_000 - 4_000 - Math.round(100_000 * SAFETY_RATE))
  })

  it('never goes below 1k', () => {
    assert.equal(effectiveInput({ contextWindow: 2048, maxTokens: 131072 }), 1024)
  })
})

describe('round occupancy', () => {
  it('takes the worst seat of a peer round', () => {
    const rows = [seat('a', { contextWindow: 10_000, maxTokens: 1_000 }), seat('b', { contextWindow: 10_000, maxTokens: 1_000 })]
    const round = { answers: [{ id: 'a', usage: usage(1_000) }, { id: 'b', usage: usage(5_000) }] }
    const occ = roundOccupancy(round, rows)
    assert.equal(occ.seatId, 'b')
    assert.ok(Math.abs(occ.ratio - 5_000 / effectiveInput(rows[1])) < 1e-9)
  })

  it('covers project tasks and the lead synthesis', () => {
    const rows = [seat('a'), seat('b')]
    const round = { project: { tasks: [{ workerId: 'b', usage: usage(100) }], final: { usage: usage(300) } } }
    const occ = roundOccupancy(round, rows, 'a')
    assert.equal(occ.seatId, 'a')
    assert.equal(occ.used, 300)
  })
})

describe('compaction plan', () => {
  const rows = [seat('a', { contextWindow: 10_000, maxTokens: 1_000 })]
  const busyRound = (input) => ({ content: 'q', answers: [{ id: 'a', usage: usage(input) }] })

  it('stays quiet below the 80% trigger', () => {
    const session = { rounds: Array.from({ length: 6 }, () => busyRound(100)) }
    const plan = compactionPlan(session, rows)
    assert.equal(plan.needed, false)
  })

  it('fires at 80% and keeps the newest four rounds as raw history', () => {
    const capacity = effectiveInput(rows[0])
    const session = { rounds: Array.from({ length: 6 }, () => busyRound(Math.ceil(capacity * COMPACT_TRIGGER) + 1)) }
    const plan = compactionPlan(session, rows)
    assert.equal(plan.needed, true)
    assert.equal(plan.keep, KEEP_ROUNDS)
    assert.equal(plan.start, 0)
    assert.equal(plan.end, session.rounds.length - KEEP_ROUNDS)
  })

  it('does nothing when every older round is already summarized', () => {
    const capacity = effectiveInput(rows[0])
    const session = {
      rounds: Array.from({ length: 5 }, () => busyRound(capacity)),
      summaryUpTo: 1,
    }
    const plan = compactionPlan(session, rows)
    assert.equal(plan.needed, false)
  })

  it('serializes only the rounds being folded', () => {
    const rounds = [
      { content: '第一轮问题', answers: [{ label: '甲', text: '旧回答' }] },
      { content: '第二轮问题', answers: [{ label: '乙', text: '要保留' }] },
    ]
    const text = transcriptForSummary(rounds, 0, 1)
    assert.match(text, /第一轮问题/)
    assert.doesNotMatch(text, /第二轮问题/)
  })

  it('halves the context budget for 辩论会 (peer) sessions', () => {
    assert.equal(contextScale('peer'), 0.5)
    assert.equal(contextScale('project'), 1)
    const rows = [seat('a', { contextWindow: 128000, maxTokens: 4096 })]
    const round = { answers: [{ id: 'a', usage: usage(50000) }] }
    const project = roundOccupancy(round, rows, '', { scale: 1 })
    const debate = roundOccupancy(round, rows, '', { scale: 0.5 })
    assert.ok(Math.abs(debate.ratio - project.ratio * 2) < 1e-9)
    const session = { architecture: 'peer', rounds: [round] }
    assert.equal(occupancyOfLastRound(session, rows).capacity, debate.capacity)
  })
})

describe('stable session context', () => {
  const rows = [
    seat('lead', { contextWindow: 100_000, maxTokens: 4_000 }),
    seat('worker', { contextWindow: 10_000, maxTokens: 1_000 }),
  ]
  const context = (total) => ({ total, system: 100, tools: 200, conversation: total - 300 })

  it('follows the lead across rounds instead of the worst seat of only the last round', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [
        { project: { final: { usage: usage(300), context: context(300) }, tasks: [{ workerId: 'worker', usage: usage(900), context: context(900) }] } },
        { project: { final: { usage: usage(600), context: context(600) }, tasks: [{ workerId: 'worker', usage: usage(100), context: context(100) }] } },
      ],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.seatId, 'lead')
    assert.equal(occ.used, 600)
    assert.equal(occ.source, 'final')
    assert.equal(occ.context.conversation, 300)
    assert.equal(occ.capacity, effectiveInput(rows[0]))
    assert.ok(occ.ratio < 1)
  })

  it('uses the host in a debate and the host answer fallback', () => {
    const session = {
      architecture: 'peer',
      seatIds: ['host', 'worker'],
      hostSeatId: 'host',
      rounds: [{
        answers: [{ id: 'worker', usage: usage(500), context: context(500) }],
        host: { id: 'host', usage: usage(400), context: context(400) },
      }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.seatId, 'host')
    assert.equal(occ.used, 400)
    assert.equal(occ.source, 'host')
  })

  it('keeps the primary seat for old rounds that have usage but no context breakdown', () => {
    const session = {
      architecture: 'peer',
      seatIds: ['lead', 'worker'],
      hostSeatId: 'lead',
      rounds: [{ answers: [
        { id: 'lead', usage: usage(100) },
        { id: 'worker', usage: usage(900) },
      ] }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.source, 'answer')
    assert.equal(occ.seatId, 'lead')
    assert.equal(occ.used, 100)
  })

  it('falls back to the last-round worst seat only when the primary has no usage', () => {
    const session = {
      architecture: 'peer',
      seatIds: ['lead', 'worker'],
      hostSeatId: 'lead',
      rounds: [{ answers: [
        { id: 'worker', usage: usage(900) },
      ] }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.source, 'last-round')
    assert.equal(occ.seatId, 'worker')
  })
})
