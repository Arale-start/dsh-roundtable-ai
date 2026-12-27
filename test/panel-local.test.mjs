import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSession, usageTotals } from '../app/public/sessions.js'
import {
  draftFor, prepareAttachments, isComposing, roundIsRunning, finishRound, recoverInterrupted,
  applyLiveCheckpointToRound, applyCheckpointToRound, replayDebate,
} from '../app/public/session-runtime.js'

const restored = (round) => normalizeSession({ title: '组', rounds: [{ content: 'q', ...round }] }).rounds[0]
const project = () => restored({ running: true, runId: 'run_abc', project: { phase: 'planning', tasks: [] } })

test('输入法确认键不触发回车发送', () => {
  assert.equal(isComposing({ nativeEvent: { isComposing: true } }), true)
  assert.equal(isComposing({ keyCode: 229 }), true)
  assert.equal(isComposing({ nativeEvent: { isComposing: false } }), false)
})

test('解析中切会话或删除草稿不会让晚到的附件进入别的会话', async () => {
  const drafts = new Map()
  const a = draftFor(drafts, 'a')
  a.input = 'A 的草稿'
  const { promise, resolve } = Promise.withResolvers()
  const pending = prepareAttachments(a, [{ name: 'a.txt' }], null, () => promise, (patch) => Object.assign(a, patch))
  assert.equal(a.pending, 1)
  const b = draftFor(drafts, 'b')
  assert.equal(b.input, '')
  assert.equal(draftFor(drafts, 'a').input, 'A 的草稿')
  drafts.delete('a')
  resolve({ kind: 'file', text: 'A' })
  await pending
  assert.equal(a.pending, 0)
  assert.equal(a.attachments.length, 1)
  assert.deepEqual(b.attachments, [])
  assert.deepEqual(draftFor(drafts, 'a').attachments, [])
})

test('并发拖拽和粘贴共用图片上限，出错后解除等待', async () => {
  const draft = draftFor(new Map(), 'a')
  const update = (patch) => Object.assign(draft, patch)
  await Promise.all(Array.from({ length: 9 }, () => prepareAttachments(draft,
    [{ name: 'x.png' }], async () => ({ kind: 'image' }), null, update)))
  assert.equal(draft.pending, 0)
  assert.equal(draft.attachments.length, 6)
  assert.match(draft.error, /6 张/)
  await prepareAttachments(draft, [{ name: 'a.txt' }], null, async () => ({ text: '' }), update)
  assert.match(draft.error, /没有提取到文字/)
  assert.equal(draft.pending, 0)
})

test('发出停止后保持占用，直到本轮真正收尾', () => {
  const r = project()
  r.stopped = true
  assert.equal(roundIsRunning(r), true)
  finishRound(r, true)
  assert.equal(roundIsRunning(r), false)
  assert.equal(r.project.final.stopped, true)
})

test('未拿到运行编号便重挂载的轮次不会永久等待', () => {
  for (const r of [project(), restored({ running: true, answers: [{ id: 'a', pending: true }] })]) {
    r.runId = ''
    recoverInterrupted(r)
    assert.equal(roundIsRunning(r), false)
    assert.equal(restored(r).error, r.error)
  }
})

test('规划时刷新能从后续检查点补齐任务，审核失败不被判为成功', () => {
  const r = project()
  const task = { id: 't1', title: '分析', workerId: 'w', status: 'running', currentTool: '读取数据' }
  const snapshot = { phase: 'executing', tasks: [task] }
  assert.equal(r.project.phase, 'planning')
  assert.equal(applyLiveCheckpointToRound(r, snapshot), true)
  assert.equal(r.project.tasks[0].steps[0].summary, '读取数据')
  assert.equal(r.project.phase, 'executing')
  applyCheckpointToRound(r, {
    status: 'failed', error: '验收失败', tasks: [{ ...task, verdict: { pass: false } }],
    results: { t1: { ok: true, text: '不合格产出' } },
  })
  assert.equal(r.project.final.error, '验收失败')
  assert.equal(r.project.tasks[0].status, 'error')
  assert.equal(roundIsRunning(r), false)
})

test('运行中检查点恢复上下文峰值：旧值不会覆盖新值，重开任务会清掉旧峰值', () => {
  const r = project()
  r.project.planContext = { total: 100, system: 10, tools: 0, conversation: 90 }
  r.project.verifyContext = { total: 200, system: 10, tools: 0, conversation: 190 }
  const task = { id: 't1', title: '分析', workerId: 'w', status: 'running', attempts: 1, context: { total: 500, system: 10, tools: 0, conversation: 490 } }
  const snapshot = {
    phase: 'verifying',
    planContext: { total: 120, system: 10, tools: 0, conversation: 110 },
    verifyContext: { total: 300, system: 10, tools: 0, conversation: 290 },
    tasks: [task],
    results: {},
  }
  assert.equal(applyLiveCheckpointToRound(r, snapshot), true)
  assert.equal(r.project.planContext.total, 120)
  assert.equal(r.project.verifyContext.total, 300)
  assert.equal(r.project.tasks[0].context.total, 500)

  // A later checkpoint with smaller numbers must not lower the peak.
  applyLiveCheckpointToRound(r, {
    phase: 'executing',
    verifyContext: { total: 250, system: 10, tools: 0, conversation: 240 },
    tasks: [{ ...task, context: { total: 300, system: 10, tools: 0, conversation: 290 } }],
  })
  assert.equal(r.project.verifyContext.total, 300)
  assert.equal(r.project.tasks[0].context.total, 500)

  // attempts=2 means a new attempt; the previous attempt's context must go.
  applyLiveCheckpointToRound(r, {
    phase: 'executing',
    tasks: [{ ...task, attempts: 2, context: { total: 120, system: 10, tools: 0, conversation: 110 } }],
  })
  assert.equal(r.project.tasks[0].context.total, 120)
})

test('结束后的任务检查点保留已有文本而不是用空结果覆盖', () => {
  const r = project()
  applyCheckpointToRound(r, {
    status: 'done',
    tasks: [{ id: 't1', title: '分析', workerId: 'w', status: 'running', text: '仍在生成的部分文本' }],
    results: {},
  })
  assert.equal(r.project.tasks[0].text, '仍在生成的部分文本')

  const stopped = project()
  applyCheckpointToRound(stopped, {
    status: 'stopped',
    stopped: true,
    tasks: [{ id: 't1', title: '分析', workerId: 'w', status: 'running', text: '停止前的部分文本' }],
    results: { t1: { ok: false, aborted: true, text: '' } },
  })
  assert.equal(stopped.project.tasks[0].text, '停止前的部分文本')
})

test('辩论检查点可重复回放，保留工具轨迹、主持人和用量', () => {
  const r = restored({ running: true, answers: [{ id: 'a', pending: true, steps: [{ summary: '检查资料' }] }] })
  const checkpoint = { architecture: 'debate', events: [
    { type: 'round-start', seats: [{ id: 'a' }], host: { id: 'h' } },
    { type: 'seat-context', id: 'a', context: { total: 12 } },
    { type: 'seat-done', id: 'a', result: { ok: true, text: '答', usage: { total: 3 }, context: { total: 5 } } },
    { type: 'host-start', id: 'h' },
    { type: 'host-context', id: 'h', context: { total: 20 } },
  ] }
  replayDebate(r, checkpoint, true)
  replayDebate(r, checkpoint, true)
  assert.equal(r.host.pending, true)
  assert.equal(r.answers.length, 1)
  checkpoint.events.push({ type: 'host-done', id: 'h', result: { ok: true, text: '结论', usage: { total: 4 } } })
  replayDebate(r, checkpoint)
  const final = restored(r)
  assert.equal(final.host.text, '结论')
  assert.equal(final.answers[0].steps[0].summary, '检查资料')
  assert.equal(final.answers[0].context.total, 12, 'live context peak survives the smaller finalize hop')
  assert.equal(final.host.context.total, 20, 'host peak survives the smaller finalize hop')
  assert.equal(usageTotals({ rounds: [final] }).total, 7)
  assert.equal(roundIsRunning(final), false)
})

test('汇总中断后不会继续显示生成中或成功', () => {
  const r = restored({ running: true, project: { phase: 'synthesizing', final: { status: 'running', text: '片段' } } })
  assert.equal(r.project.final.status, 'running')
  finishRound(r, true)
  assert.equal(r.project.final.status, 'done')
  assert.equal(r.project.final.ok, false)
  assert.equal(r.project.final.text, '片段')
})

test('澄清后直答检查点仅累计一次用量', () => {
  const r = project()
  r.project.planUsage = { total: 2 }
  applyCheckpointToRound(r, { direct: true, final: { ok: true, text: '结论', usage: { total: 8 } } })
  assert.equal(usageTotals({ rounds: [restored(r)] }).total, 8)
})

test('历史保留改派的逐模型用量，合计不叠加', () => {
  const attempts = [{ model: 'a', usage: { total: 2 } }, { model: 'b', usage: { total: 6 } }]
  const r = restored({ project: { tasks: [{ id: 't1', usage: { total: 8, attempts } }] } })
  assert.equal(r.project.tasks[0].usage.attempts[1].model, 'b')
  const summary = usageTotals({ rounds: [r] })
  assert.equal(summary.total, 8)
  assert.equal(summary.requests, 2)
})

test('重挂载按检查点完成时间计时，不累计后续离线时长', () => {
  const r = project()
  r.runStartedAt = 1_000
  applyCheckpointToRound(r, { status: 'done', updatedAt: 2_500, final: { ok: true, text: '完成' } }, 100_000)
  assert.equal(r.elapsedMs, 1_500)
  assert.equal(r.endedAt, 2_500)
})
