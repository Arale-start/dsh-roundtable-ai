import test from 'node:test'
import assert from 'node:assert/strict'

import {
  costForUsage,
  formatCost,
  priceForModel,
  roundUsage,
  sessionUsage,
} from '../public/usage.js'

const usage = (input, output, cacheRead = 0) => ({ input, output, total: input + output, cacheRead })

test('prices known model families and falls back for unknown names', () => {
  assert.equal(priceForModel('deepseek-flash').input, 0.28)
  assert.equal(priceForModel('deepseek-flash').output, 0.42)
  assert.equal(priceForModel('gpt-5.2').input, 1.25)
  assert.equal(priceForModel('grok-4').input, 3)
  assert.equal(priceForModel('gemini-4-neon').input, 1.25)
  const unknown = priceForModel('some-custom-model')
  assert.equal(unknown.matched, false)
  assert.ok(unknown.input > 0 && unknown.output > 0)
})

test('estimates cost from cached and uncached input plus output', () => {
  const cost = costForUsage(usage(1000, 500, 200), 'deepseek-flash')
  assert.ok(Math.abs(cost - 0.0004396) < 1e-12)
  assert.equal(formatCost(cost), '$0.0004')
  assert.equal(formatCost(0), '$0')
})

test('aggregates a project round across plan, tasks, verification and synthesis', () => {
  const round = {
    project: {
      leadLabel: '主管',
      leadModel: 'deepseek-flash',
      planUsage: usage(100, 20),
      verifyUsage: [usage(80, 10)],
      tasks: [
        { workerId: 'a', workerLabel: '甲', workerModel: 'gpt-5.2', usage: usage(300, 120, 50) },
        { workerId: 'b', workerLabel: '乙', workerModel: 'grok-4', usage: usage(200, 80, 0) },
      ],
      final: { usage: usage(400, 150, 100) },
    },
  }
  const summary = roundUsage(round, [])
  assert.equal(summary.totals.requests, 5)
  assert.equal(summary.totals.input, 1080)
  assert.equal(summary.totals.output, 380)
  assert.equal(summary.totals.cacheRead, 150)
  assert.equal(summary.models.length, 3)
  assert.equal(summary.models.find((item) => item.label === '主管').usage.requests, 3)
  assert.ok(summary.cost.total > 0)
  assert.equal(summary.cost.approximate, true)
})

test('does not double-count an aborted final aggregate usage', () => {
  const round = {
    project: {
      leadLabel: '主管',
      leadModel: 'deepseek-flash',
      planUsage: usage(100, 20),
      verifyUsage: [usage(50, 5)],
      tasks: [{ workerId: 'a', workerLabel: '甲', workerModel: 'gpt-5.2', usage: usage(500, 10) }],
      final: { ok: false, aborted: true, stopped: true, usage: usage(650, 35) },
    },
  }
  const summary = roundUsage(round, [])
  assert.equal(summary.totals.requests, 3)
  assert.equal(summary.totals.input, 650)
  assert.equal(summary.totals.output, 35)
})

test('session usage sums rounds and includes host/answer usage', () => {
  const round = {
    answers: [
      { label: 'DeepSeek', model: 'deepseek-flash', usage: usage(100, 20, 10) },
      { label: 'GPT', model: 'gpt-5.2', usage: usage(200, 30) },
    ],
    host: { label: '主持人', model: 'deepseek-flash', usage: usage(50, 10) },
  }
  const summary = sessionUsage({ rounds: [round, round] }, [])
  assert.equal(summary.totals.requests, 6)
  assert.equal(summary.totals.input, 700)
  assert.equal(summary.totals.output, 120)
  assert.equal(summary.models.length, 3)
})
