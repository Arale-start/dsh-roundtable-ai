import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callProvider } from '../src/chat.js'
import { streamProvider } from '../src/stream.js'
import { parseVerdicts, runProjectStream } from '../src/project.js'
import { runDebateStream } from '../src/debate.js'
import { roundUsage } from '../public/usage.js'

const seat = (id) => ({ id, model: id, label: id, key: 'mock', endpoint: 'https://mock.invalid' })
const roster = ['lead', 'worker', 'other'].map(seat)
const reply = (content, extra = {}) => Response.json({
  choices: [{ message: { content, ...extra } }],
  usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
})
const tool = (name) => ({ type: 'function', function: { name, arguments: '{}' } })
const sse = (...frames) => new Response(
  frames.map((frame) => 'data: ' + (typeof frame === 'string' ? frame : JSON.stringify(frame))).join('\r\n\r\n'),
  { headers: { 'content-type': 'text/event-stream' } },
)
const delta = (content, tokens) => ({ choices: [{ delta: { content } }], usage: { total_tokens: tokens } })
const project = async (handler, overrides = {}) => {
  const events = []
  const snapshots = []
  const requests = []
  await runProjectStream({
    roster, question: 'test',
    emit: (event) => events.push(event),
    onCheckpoint: (snapshot) => snapshots.push(snapshot),
    fetchImpl: async (_, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      return handler(body.messages[0].content, body.messages[1].content, body)
    },
    ...overrides,
  })
  return { events, snapshots, requests, last: snapshots.at(-1) }
}

for (const call of [callProvider, streamProvider]) {
  test(call.name + ' forwards cancellation and stops before the next tool', async () => {
    const controller = new AbortController()
    const calls = []
    const result = await call(roster[0], {
      signal: controller.signal,
      tools: [tool('read'), tool('write')],
      fetchImpl: async () => reply('', { tool_calls: [tool('read'), tool('write')] }),
      toolExecutor: async ({ name }, { signal }) => {
        calls.push([name, signal])
        controller.abort()
        return { text: 'ok' }
      },
    })
    assert.equal(result.aborted, true)
    assert.deepEqual(calls, [['read', controller.signal]])
  })
}

test('non-streaming tool fallback honors the 24-round file budget', async () => {
  const result = await callProvider(roster[0], {
    tools: [tool('read')], maxToolRounds: 24, toolExecutor: async () => ({ text: 'ok' }),
    fetchImpl: async (_, init) => JSON.parse(init.body).tools ? reply('', { tool_calls: [tool('read')] }) : reply('done'),
  })
  assert.equal(result.toolCalls, 24)
  assert.equal(result.text, 'done')
})

test('SSE flushes EOF and charges only the final cumulative usage per request', async () => {
  const result = await streamProvider(roster[0], {
    fetchImpl: async () => sse(delta('首', 3), delta('中', 5), delta('尾', 9)),
  })
  assert.equal(result.text, '首中尾')
  assert.equal(result.usage.total, 9)
})

test('SSE error or corrupt frame cannot produce a successful partial reply', async () => {
  for (const failure of [{ error: { message: 'failed' } }, '{"choices":']) {
    const result = await streamProvider(roster[0], {
      fetchImpl: async () => sse(delta('partial', 3), failure, '[DONE]'),
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'stream')
  }
})

test('unknown, absent, duplicate or non-boolean verdicts do not count as approval', () => {
  const yes = { taskId: 't1', pass: true }
  for (const verdicts of [[], [{ taskId: 'other', pass: true }], [yes, yes], [{ taskId: 't1', pass: 'false' }]]) {
    assert.deepEqual(parseVerdicts(JSON.stringify({ verdicts }), [{ id: 't1' }]), [])
  }
})

test('invalid verdicts get a single lead-only correction and never prompt worker rework', async () => {
  const { events, requests, last } = await project((system) => {
    if (system.includes('supervisor')) return reply('{"tasks":[{"title":"A"}]}')
    return reply('no verdict')
  }, { harness: { tools: [tool('read')], toolExecutor: async () => ({ text: 'ok' }) } })
  const verifies = requests.filter((item) => item.messages[0].content.includes('验收裁决'))
  assert.equal(verifies.length, 2)
  assert.ok(verifies[0].tools)
  assert.equal(verifies[1].tools, undefined)
  assert.equal(last.final.failure.errorKind, 'invalid_verdict')
  assert.equal(last.final.ok, false)
  assert.equal(events.some(({ type }) => ['verify-done', 'task-rework', 'synthesis-start'].includes(type)), false)
})

test('a valid correction counts both lead requests and verifies exactly once', async () => {
  let verifies = 0
  const { events, last } = await project((system) => {
    if (system.includes('supervisor')) return reply('{"tasks":[{"title":"A"}]}')
    if (system.includes('验收裁决')) return reply(++verifies === 1 ? 'malformed' : '{"verdicts":[{"taskId":"t1","pass":true}]}')
    return reply('ok')
  })
  assert.equal(last.final.ok, true)
  assert.equal(last.verifyUsage[0].total, 12)
  assert.equal(events.filter(({ type }) => type === 'verify-done').length, 1)
})

test('direct and fallback replies persist a single final checkpoint with images and full question', async () => {
  for (const direct of [true, false]) {
    const { requests, last } = await project((system) => {
      if (direct) return reply('{"mode":"direct","answer":"answer"}')
      return reply(system.includes('supervisor') ? 'unusable plan' : 'answer')
    }, { images: [{ dataUrl: 'data:image/png;base64,AAAA' }], question: 'a'.repeat(39_999) + '尾' })
    assert.ok(requests.every(({ messages }) => messages[1].content[0].text.includes('尾') && messages[1].content[1].type === 'image_url'))
    assert.equal(last.direct, true)
    assert.equal(last.final.text, 'answer')
    assert.equal(last.final.usage.total, direct ? 6 : 12)
    assert.equal(last.final.error, '')
    assert.equal(last.planUsage, null)
  }
})

test('only the reviewed revision reaches a dependent task, and attempts are billed once each', async () => {
  let revisions = 0
  const { events, last, requests } = await project((system, user) => {
    if (system.includes('supervisor')) return reply('{"tasks":[{"title":"A"},{"title":"B","dependsOn":["t1"]}]}')
    if (system.includes('验收裁决')) {
      const taskId = user.includes('### t1') ? 't1' : 't2'
      return reply(JSON.stringify({ verdicts: [{ taskId, pass: revisions > 1 }] }))
    }
    if (user.includes('子任务「A」')) return reply(++revisions === 1 ? 'obsolete' : 'reviewed')
    return reply('ok')
  })
  const child = requests.find(({ messages }) => messages[1].content.includes('子任务「B」'))
  assert.match(child.messages[1].content, /reviewed/)
  assert.doesNotMatch(child.messages[1].content, /obsolete/)
  const usage = events.filter((event) => event.type === 'task-done' && event.taskId === 't1').at(-1).result.usage
  assert.equal(usage.total, 12)
  assert.deepEqual(usage, last.results.t1.usage)
  assert.equal(roundUsage({ project: { tasks: [{ usage }] } }).totals.total, 12)
})

test('invalid dependency checkpoints fail instead of waiting forever', { timeout: 2000 }, async () => {
  await assert.rejects(project(() => reply('x'), { resume: { tasks: [{ id: 't1', dependsOn: ['absent'] }] } }), /依赖无效/)
})

test('debate includes role cards and selected seats only', async () => {
  const requests = []
  await runDebateStream({
    roster, targets: ['lead', 'worker'], hostId: 'lead', rounds: [], question: 'test',
    cards: { worker: { prompt: '独立分析' }, lead: { outputs: '总结风险' } },
    fetchImpl: async (_, init) => { requests.push(JSON.parse(init.body)); return reply('ok') },
  })
  assert.match(requests[0].messages[0].content, /独立分析/)
  assert.doesNotMatch(requests[0].messages[0].content, /other/)
  assert.match(requests[1].messages[0].content, /总结风险/)
})

test('no host synthesis when no debater replied successfully', async () => {
  let calls = 0
  const events = []
  await runDebateStream({
    roster, rounds: [], question: 'test',
    fetchImpl: async () => { calls++; return new Response(null, { status: 401 }) },
    emit: (event) => events.push(event),
  })
  assert.equal(calls, 2)
  assert.equal(events.find((event) => event.type === 'host-done').result.ok, false)
})

test('incomplete tool streams do not execute and a single index-less continuation is safe', async () => {
  const first = { choices: [{ delta: { tool_calls: [{ function: { name: 'read', arguments: '{"path":' } }] } }] }
  const rest = { choices: [{ delta: { tool_calls: [{ function: { arguments: '"x"}' } }] } }] }
  const calls = []
  const run = (...frames) => streamProvider(roster[0], {
    tools: [tool('read')], toolExecutor: async (call) => { calls.push(call); return { text: 'done' } },
    fetchImpl: async () => calls.length ? reply('ok') : sse(...frames),
  })
  assert.equal((await run(first)).ok, false)
  assert.equal((await run(first, { choices: [{ finish_reason: 'length' }] }, '[DONE]')).ok, false)
  assert.equal(calls.length, 0)
  assert.equal((await run(first, rest, '[DONE]')).ok, true)
  assert.deepEqual(calls.map((call) => call.arguments), ['{"path":"x"}'])
})

test('clarification answers and images reach worker, verification and synthesis', async () => {
  const { requests, last } = await project((system) => {
    if (system.includes('supervisor')) return reply('{"tasks":[{"title":"A"}]}')
    if (system.includes('验收裁决')) return reply('{"verdicts":[{"taskId":"t1","pass":true}]}')
    return reply('ok')
  }, {
    images: [{ dataUrl: 'data:image/png;base64,AAAA' }],
    resume: { gate: { questions: [{ id: 'os', title: '系统' }] } },
    clarifyAnswers: { os: { custom: 'Windows 11' } },
  })
  assert.equal(last.final.ok, true)
  assert.equal(requests.length, 4)
  for (const { messages } of requests) {
    assert.match(messages[1].content[0].text, /Windows 11/)
    assert.equal(messages[1].content[1].type, 'image_url')
  }
})

test('reassigned work is billed to the model that performed each attempt', async () => {
  const { last } = await project((system, _, body) => {
    if (system.includes('supervisor')) return reply('{"tasks":[{"title":"A"}]}')
    if (body.model === 'worker') return reply('')
    if (system.includes('验收裁决')) return reply('{"verdicts":[{"taskId":"t1","pass":true}]}')
    return reply('ok')
  })
  const usage = last.results.t1.usage
  const cost = roundUsage({ project: { tasks: [{ usage }] } })
  assert.equal(cost.totals.total, 12)
  assert.deepEqual(cost.models.map((group) => group.model).sort(), ['other', 'worker'])
})
