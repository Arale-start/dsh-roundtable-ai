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

  it('uses task context and ignores cumulative task usage for project rounds', () => {
    const rows = [
      seat('a', { contextWindow: 10_000, maxTokens: 1_000 }),
      seat('b', { contextWindow: 10_000, maxTokens: 1_000 }),
    ]
    const round = {
      project: {
        tasks: [{ workerId: 'b', usage: usage(100_000), context: { total: 5_000, system: 0, tools: 0, conversation: 5_000 } }],
        final: { usage: usage(300), context: { total: 300, system: 0, tools: 0, conversation: 300 } },
      },
    }
    const occ = roundOccupancy(round, rows, 'a')
    assert.equal(occ.seatId, 'b')
    assert.equal(occ.used, 5_000)
    assert.equal(occ.source, 'task:')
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

describe('all-seat session context', () => {
  const rows = [
    seat('lead', { contextWindow: 100_000, maxTokens: 4_000 }),
    seat('worker', { contextWindow: 10_000, maxTokens: 1_000 }),
  ]
  const context = (total) => ({ total, system: 100, tools: 200, conversation: total - 300 })

  it('shows the highest-occupancy request in the newest project round', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [
        { project: { final: { usage: usage(300), context: context(300) }, tasks: [{ id: 't1', workerId: 'worker', usage: usage(900), context: context(900) }] } },
        { project: { final: { usage: usage(600), context: context(600) }, tasks: [{ id: 't2', workerId: 'worker', usage: usage(500), context: context(500) }] } },
      ],
    }
    const occ = contextOccupancyOfSession(session, rows)
    // 600/95k = 0.6% for the lead, 500/7.1k = 7% for the worker.
    assert.equal(occ.seatId, 'worker')
    assert.equal(occ.used, 500)
    assert.equal(occ.source, 'task:t2')
    assert.equal(occ.strategy, 'all')
    assert.equal(occ.capacity, effectiveInput(rows[1]))
    assert.ok(occ.ratio > 0.05)
    assert.deepEqual(
      occ.seats.map((item) => [item.seatId, item.used, item.pending]),
      [['lead', 600, false], ['worker', 500, false]],
    )
  })

  it('falls back to the previous project round while a new round has no context yet', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [
        { project: { final: { usage: usage(600), context: context(600) }, tasks: [] } },
        { project: { tasks: [], final: { status: 'running', usage: null, context: null } } },
      ],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.seatId, 'lead')
    assert.equal(occ.used, 600)
    assert.equal(occ.source, 'final')
  })

  it('does not use cumulative task usage when a worker has no context breakdown', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [{
        project: {
          final: { usage: usage(600), context: context(600) },
          tasks: [{ id: 't1', workerId: 'worker', usage: usage(1_000_000) }],
        },
      }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.seatId, 'lead')
    assert.equal(occ.used, 600)
  })

  it('ignores aggregate usage on an aborted final and can use a previous round', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [
        { project: { final: { usage: usage(600), context: context(600) }, tasks: [] } },
        { project: { final: { ok: false, aborted: true, usage: usage(400_000), context: null }, tasks: [] } },
      ],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.source, 'final')
    assert.equal(occ.used, 600)
  })

  it('keeps the primary seat budget when a fresh project round has no context yet', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [{ project: { tasks: [], final: { status: 'running', usage: null, context: null } } }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.used, 0)
    assert.equal(occ.capacity, effectiveInput(rows[0]))
    assert.equal(occ.seatId, 'lead')
    assert.deepEqual(occ.seats.map((item) => [item.seatId, item.pending]), [['lead', true], ['worker', true]])
  })

  it('uses the configured lead/host budget even when that seat is not first', () => {
    const rows = [
      seat('grok', { contextWindow: 131_072, maxTokens: 32_768 }),
      seat('deepseek', { contextWindow: 1_048_576, maxTokens: 393_216 }),
    ]
    const project = contextOccupancyOfSession({
      architecture: 'project',
      seatIds: ['grok', 'deepseek'],
      leadSeatId: 'deepseek',
      rounds: [],
    }, rows)
    assert.equal(project.seatId, 'deepseek')
    assert.equal(project.capacity, effectiveInput(rows[1]))

    const peer = contextOccupancyOfSession({
      architecture: 'peer',
      seatIds: ['grok', 'deepseek'],
      hostSeatId: 'deepseek',
      rounds: [],
    }, rows)
    assert.equal(peer.seatId, 'deepseek')
    assert.equal(peer.capacity, Math.round(effectiveInput(rows[1]) * 0.5))
  })

  it('includes verify request context in the project peak', () => {
    const session = {
      architecture: 'project',
      seatIds: ['lead', 'worker'],
      leadSeatId: 'lead',
      rounds: [{
        project: {
          final: { usage: usage(100), context: context(100) },
          verifyContext: context(900),
          tasks: [],
        },
      }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.source, 'verify')
    assert.equal(occ.used, 900)
  })

  it('shows all debate seats and uses the highest-occupancy request', () => {
    const session = {
      architecture: 'peer',
      seatIds: ['host', 'worker'],
      hostSeatId: 'host',
      rounds: [{
        answers: [{ id: 'worker', usage: usage(500), context: context(500) }],
        host: { id: 'host', usage: usage(9_000), context: context(9_000) },
      }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.seatId, 'host')
    assert.equal(occ.used, 9_000)
    assert.equal(occ.source, 'host')
    assert.equal(occ.strategy, 'all')
    assert.deepEqual(
      occ.seats.map((item) => [item.seatId, item.used]),
      [['host', 9_000], ['worker', 500]],
    )
  })

  it('picks the highest usage when old rounds have no context breakdown', () => {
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
    assert.equal(occ.seatId, 'worker')
    assert.equal(occ.used, 900)
    assert.deepEqual(occ.seats.map((item) => item.seatId), ['lead', 'worker'])
  })

  it('lists a pending host while a worker is the only one with context', () => {
    const session = {
      architecture: 'peer',
      seatIds: ['lead', 'worker'],
      hostSeatId: 'lead',
      rounds: [{ answers: [
        { id: 'worker', usage: usage(900) },
      ] }],
    }
    const occ = contextOccupancyOfSession(session, rows)
    assert.equal(occ.source, 'answer')
    assert.equal(occ.seatId, 'worker')
    assert.deepEqual(
      occ.seats.map((item) => [item.seatId, item.pending]),
      [['lead', true], ['worker', false]],
    )
  })
})
