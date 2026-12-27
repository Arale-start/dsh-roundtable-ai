import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PROJECT_LIMITS, runProjectStream } from '../src/project.js'


const reply = (content, extra = {}) => Response.json({
  choices: [{ message: { content, ...extra } }],
  usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
})
const passed = id => reply(JSON.stringify({ verdicts: [{ taskId: id, pass: true }] }))
const tasks = n => Array.from({ length: n }, (_, i) => ({ title: `测试${i + 1}`, brief: '完成', acceptance: '已完成' }))
const tool = name => ({ type: 'function', function: { name, arguments: '{}' } })
const run = async (plan, review, opts = {}) => {
  const events = []
  const snapshots = []
  const bodies = []
  await runProjectStream({
    question: '测试',
    roster: ['lead', 'a', 'b', 'c', 'd'].map(id => ({
      id, label: id, endpoint: 'https://mock.invalid', model: id, key: 'test',
    })),
    emit: event => events.push(event),
    onCheckpoint: snapshot => snapshots.push(snapshot),
    fetchImpl: async (_, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const system = body.messages[0].content
      if (system.includes('supervisor')) return reply(JSON.stringify({ tasks: plan }))
      if (system.includes('验收裁决')) {
        const id = body.messages[1].content.match(/### (t\d+)/)[1]
        return review(id, body, init.signal)
      }
      return reply('结果')
    },
    ...opts,
  })
  return { events, bodies, last: snapshots.at(-1) }
}

test('two first reviews can overlap, each verdict and usage is recorded exactly once', async () => {
  let active = 0
  let peak = 0
  const { last, events } = await run(tasks(5), async id => {
    peak = Math.max(++active, peak)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return passed(id)
  })
  assert.equal(peak, 2)
  assert.equal(peak, PROJECT_LIMITS.maxReviews)
  assert.equal(last.verifyUsage.length, 5)
  assert.equal(last.verifyRounds, 5)
  assert.equal(last.final.ok, true)
  const ids = events.filter(e => e.type === 'verify-done').map(e => e.taskId)
  assert.deepEqual(ids.sort(), ['t1', 't2', 't3', 't4', 't5'])
  assert.ok(last.tasks.every(t => t.verdict.pass && !t.verifying))
})

test('a queued prerequisite takes priority over queued leaf reviews', async () => {
  const order = []
  const plan = tasks(5)
  plan[4].dependsOn = ['t4']
  const { events, last } = await run(plan, async id => {
    order.push(id)
    await new Promise(resolve => setImmediate(resolve))
    return passed(id)
  })
  assert.equal(last.final.ok, true)
  assert.ok(order.indexOf('t4') < order.indexOf('t3'))
  assert.ok(events.findIndex(e => e.type === 'verify-done' && e.taskId === 't4')
    < events.findIndex(e => e.type === 'task-start' && e.taskId === 't5'))
})

test('a concurrent 429 downgrades remaining reviews to serial, without duplicate events', async () => {
  let active = 0
  let hit = false
  let afterPeak = 0
  const calls = []
  const { last, events } = await run(tasks(5), async id => {
    calls.push(id)
    active++
    if (active === 2 && !hit) {
      hit = true
      active--
      return new Response('busy', { status: 429 })
    }
    if (hit) afterPeak = Math.max(afterPeak, active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return passed(id)
  })
  assert.equal(afterPeak, 1)
  assert.equal(calls.length, 6)
  assert.equal(last.final.ok, true)
  assert.equal(last.verifyUsage.length, 5)
  assert.equal(events.filter(e => e.type === 'verify-start').length, 5)
  assert.equal(events.filter(e => e.type === 'verify-done').length, 5)
})

test('serial retry still limited aborts; no repeated requests or synthesis', async () => {
  const calls = []
  const { last, events } = await run(tasks(2), async id => {
    calls.push(id)
    if (id === 't2') return new Response('busy', { status: 429 })
    await new Promise(resolve => setImmediate(resolve))
    return passed(id)
  })
  assert.deepEqual(calls, ['t1', 't2', 't2'])
  assert.equal(last.final.failure.httpStatus, 429)
  assert.equal(events.some(e => e.type === 'synthesis-start'), false)
})

test('an active review failure cancels its peer and leaves queued reviews unstarted', async () => {
  const seen = []
  const { last, events } = await run(tasks(5), async (id, body, signal) => {
    seen.push(id)
    if (id === 't1') {
      await new Promise(resolve => setImmediate(resolve))
      return new Response('down', { status: 502 })
    }
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  })
  assert.deepEqual(seen, ['t1', 't2'])
  assert.equal(last.final.failure.httpStatus, 502)
  assert.equal(events.some(e => ['verify-done', 'task-rework', 'synthesis-start'].includes(e.type)), false)
  assert.ok(last.tasks.every(t => !t.verifying))
})

test('review restricts both native schemas and actual calls while workers keep their tools', async () => {
  const calls = []
  const harness = {
    tools: ['read', 'write', 'edit', 'apply_patch', 'pwsh', 'load_workspace_dependencies'].map(tool),
    toolExecutor: async call => { calls.push(call.name); return { text: 'ok' } },
  }
  const { last, bodies, events } = await run(tasks(2), async (id, body) => {
    if (body.messages.length > 2) return passed(id)
    return reply('', { tool_calls: [tool('write'), tool('read')], reasoning_content: '检查' })
  }, { harness })
  assert.equal(last.final.ok, true)
  assert.deepEqual(calls, ['read', 'read'])
  const verify = bodies.filter(b => b.messages[0].content.includes('验收裁决'))
  assert.ok(verify.every(b => b.tools.length === 1 && b.tools[0].function.name === 'read'))
  const workers = bodies.filter(b => b.messages[0].content.includes('执行成员（worker）'))
  assert.equal(workers.length, 2)
  assert.ok(workers.every(b => b.tools.length === 6))
  const steps = events.filter(e => e.phase === 'verify')
  assert.ok(steps.every(e => e.taskId === 't1' || e.taskId === 't2'))
  assert.equal(steps.filter(e => e.type === 'tool-result' && e.ok === false).length, 2)
})

test('429 after a completed tool call never replays the tool', async () => {
  const calls = []
  const harness = {
    tools: [tool('read')],
    toolExecutor: async call => { calls.push(call.name); return { text: 'ok' } },
  }
  const { last } = await run(tasks(2), async (id, body) => {
    if (id === 't1') {
      await new Promise(resolve => setImmediate(resolve))
      return passed(id)
    }
    if (body.messages.length > 2) return new Response('busy', { status: 429 })
    return reply('', { tool_calls: [tool('read')] })
  }, { harness })
  assert.deepEqual(calls, ['read'])
  assert.equal(last.final.failure.httpStatus, 429)
})

test('unknown extension tools retain exclusive review scheduling', async () => {
  let active = 0
  let peak = 0
  const { last } = await run(tasks(3), async id => {
    peak = Math.max(++active, peak)
    await new Promise(resolve => setImmediate(resolve))
    active--
    return passed(id)
  }, { harness: { tools: [tool('third_party')], toolExecutor: async () => ({ text: 'ok' }) } })
  assert.equal(peak, 1)
  assert.equal(last.final.ok, true)
})

test('a no-file instruction stays local to its text task for worker and supervisor', async () => {
  const plan = tasks(3)
  plan[0].brief = '提两项建议。不读写任何文件。'
  plan[1].brief = '可读取附件，不写文件。'
  plan[2].deliverable = 'file'
  plan[2].format = 'pptx'
  plan[2].brief = '合并文案并制稿。'
  const harness = { tools: ['read','glob','write','pwsh'].map(tool), toolExecutor: async () => assert.fail('unexpected tool') }
  const { bodies, last } = await run(plan, async (id, body) => {
    if (id === 't1') {
      assert.equal(body.tools?.length || 0, 0)
      assert.match(body.messages[1].content, /去空白后为 2 个字符/)
    } else assert.deepEqual(body.tools.map(t => t.function.name), ['read','glob'])
    if (id === 't3') assert.match(body.messages[1].content, /不要用 grep/)
    return passed(id)
  }, { harness, workspace: '/test/session' })
  assert.equal(last.final.ok, true)
  const workers = bodies.filter(b => b.messages[0].content.includes('执行成员（worker）'))
  assert.equal(workers.length, 3)
  for (const body of workers) {
    const content = body.messages[1].content
    // Shared project memory lists every task brief, so scope local rules to the
    // worker's own assignment section rather than the whole prompt.
    const own = content.slice(content.indexOf('主管分给你的子任务'))
    assert.equal(body.tools?.length || 0, own.includes('提两项建议') ? 0 : 4)
    if (own.includes('合并文案')) assert.match(own, /PPT 版式硬约束/)
  }
})
