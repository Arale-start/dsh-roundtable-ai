import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { createApp } from '../src/server.js'
import { createConfigStore } from '../src/config.js'
import { streamProvider } from '../src/stream.js'

function seat(id, label, model) {
  return {
    id,
    label,
    endpoint: 'https://x.test/v1/chat/completions',
    model,
    key: 'sk-test',
    color: '#4d6bfe',
  }
}

const sseFor = (model) => {
  const label = model === 'ma' ? 'A' : 'B'
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":"${label}"}}]}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function parseEvents(text) {
  return text
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5).trim()))
}

describe('streamed round route', () => {
  let app
  let base
  let dir

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-stream-'))
    createConfigStore(join(dir, 'config.json')).write([seat('a', 'A', 'ma'), seat('b', 'B', 'mb')])
    app = createApp({
      dataDir: dir,
      fetchImpl: async (url, init) => sseFor(JSON.parse(init.body).model),
    })
    base = (await app.start(0)).url
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const postStream = (body) => fetch(`${base}/api/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  it('serves the round as Server-Sent Events', async () => {
    const response = await postStream({ messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)

    const events = parseEvents(await response.text())
    const roundStart = events.find((event) => event.type === 'round-start')
    assert.ok(roundStart, 'round-start missing')
    assert.equal(roundStart.seats.length, 2)
    assert.ok(events.filter((event) => event.type === 'delta').length >= 2)
    const done = events.find((event) => event.type === 'all-done')
    assert.equal(done.results.length, 2)
    assert.ok(done.results.every((result) => result.ok && result.text))
  })

  it('carries the sequential mode through', async () => {
    const response = await postStream({ messages: [{ role: 'user', content: 'hi' }], mode: 'sequential' })
    const events = parseEvents(await response.text())
    const roundStart = events.find((event) => event.type === 'round-start')
    assert.equal(roundStart.mode, 'sequential')
  })

  it('rejects a GET and an empty conversation', async () => {
    const get = await fetch(`${base}/api/ask/stream`)
    assert.equal(get.status, 405)
    const empty = await postStream({ messages: [] })
    assert.equal(empty.status, 200) // the stream itself opens, then reports the failure
    const events = parseEvents(await empty.text())
    // Every stream opens with run-start {runId} so the client can stop it; a bad
    // conversation then reports failed right after.
    assert.equal(events[0].type, 'run-start')
    assert.match(events[0].runId, /^run_[a-z0-9]+$/)
    assert.ok(events.some((event) => event.type === 'failed'))
  })
})

const sseData = (value) => `data: ${JSON.stringify(value)}\n\n`

const sseChunks = (chunks) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder()
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
    controller.close()
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })

const jsonResponse = (value) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

describe('streamProvider raw-tool-markup guard', () => {
  it('never emits DSML chunks as deltas and returns a protocol error', async () => {
    const deltas = []
    const raw = '\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="pwsh">\n<｜｜DSML｜｜ parameter name="command" string="true">Get-ChildItem</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
    const pieces = raw.match(/[\s\S]{1,30}/gu) || [raw]
    const result = await streamProvider(seat('a', 'A', 'ma'), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseChunks([
        ...pieces.map((piece) => sseData({ choices: [{ delta: { content: piece } }] })),
        'data: [DONE]\n\n',
      ]),
      onDelta: (text) => deltas.push(text),
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'protocol')
    assert.equal(result.text, '')
    assert.equal(deltas.length, 0)
    assert.match(result.error, /DSML/)
    assert.doesNotMatch(result.error, /<｜｜DSML/)
  })

  it('still streams ordinary answers that start with markup-like characters', async () => {
    const deltas = []
    const result = await streamProvider(seat('a', 'A', 'ma'), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseChunks([
        sseData({ choices: [{ delta: { content: '<' } }] }),
        sseData({ choices: [{ delta: { content: 'div>普通答案</div>' } }] }),
        'data: [DONE]\n\n',
      ]),
      onDelta: (text) => deltas.push(text),
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '<div>普通答案</div>')
    assert.equal(deltas.join(''), '<div>普通答案</div>')
  })
})

describe('streamed tool rounds on the routes', () => {
  let app
  let base
  let dir
  let providerBodies
  const bridgeUrl = 'http://127.0.0.1:9/roundtable-ai/harness-bridge'
  const readTool = {
    type: 'function',
    function: {
      name: 'read',
      description: 'Read a file',
      parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
    },
  }

  /** One fake upstream serving the bridge, peer seats and every project phase. */
  const fetchImpl = async (url, init) => {
    if (String(url) === bridgeUrl) {
      const body = JSON.parse(init.body)
      return jsonResponse({
        ok: true,
        results: body.calls.map((call) => ({
          callId: call.id,
          isError: false,
          text: `bridge result for ${call.name}`,
        })),
      })
    }
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    const hasTool = body.messages.some((message) => message.role === 'tool')
    providerBodies.push({ body, system, hasTool })

    if (system.includes('验收裁决')) {
      if (!hasTool) {
        return jsonResponse({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'verify-call', type: 'function', function: { name: 'read', arguments: '{"file_path":"verify.md"}' } }],
            },
          }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        })
      }
      return jsonResponse({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }) } }],
        usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
      })
    }
    if (system.includes('supervisor')) {
      // Planning is tool-less; return the plan as streamed content.
      return sseChunks([
        sseData({ choices: [{ delta: { content: '{"tasks":[{"title":"拆解",' } }] }),
        sseData({ choices: [{ delta: { content: '"brief":"拆一下"}]}' } }] }),
        sseData({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }),
        'data: [DONE]\n\n',
      ])
    }
    if (system.includes('执行成员（worker）')) {
      if (!hasTool) {
        return sseChunks([
          sseData({ choices: [{ delta: { reasoning_content: '先查文件' } }] }),
          sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'worker-call', type: 'function', function: { name: 'read', arguments: '{"file_path":"worker.md"}' } }] } }] }),
          sseData({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } }),
          'data: [DONE]\n\n',
        ])
      }
      return sseChunks([
        sseData({ choices: [{ delta: { content: 'worker ' } }] }),
        sseData({ choices: [{ delta: { content: 'final' } }] }),
        sseData({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 6, total_tokens: 36 } }),
        'data: [DONE]\n\n',
      ])
    }
    if (system.includes('汇总裁决阶段')) {
      return sseChunks([
        sseData({ choices: [{ delta: { content: '最终' } }] }),
        sseData({ choices: [{ delta: { content: '答案' } }] }),
        sseData({ choices: [], usage: { prompt_tokens: 70, completion_tokens: 10, total_tokens: 80 } }),
        'data: [DONE]\n\n',
      ])
    }
    // Peer seat: one tool round, then a streamed final answer with reasoning.
    if (!hasTool) {
      return sseChunks([
        sseData({ choices: [{ delta: { reasoning_content: '先想' } }] }),
        sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'peer-call', type: 'function', function: { name: 'read', arguments: '{"file_path":"README.md"}' } }] } }] }),
        sseData({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 } }),
        'data: [DONE]\n\n',
      ])
    }
    return sseChunks([
      sseData({ choices: [{ delta: { reasoning_content: '再答' } }] }),
      sseData({ choices: [{ delta: { content: '你好' } }] }),
      sseData({ choices: [{ delta: { content: '，世界' } }] }),
      sseData({ choices: [], usage: { prompt_tokens: 60, completion_tokens: 10, total_tokens: 70 } }),
      'data: [DONE]\n\n',
    ])
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-stream-tools-'))
    createConfigStore(join(dir, 'config.json')).write([seat('a', 'A', 'ma'), seat('b', 'B', 'mb')])
    providerBodies = []
    app = createApp({ dataDir: dir, fetchImpl })
    base = (await app.start(0)).url
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const postStream = (body) => fetch(`${base}/api/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  it('streams a tool-enabled peer answer with peer tool, reasoning and context events', async () => {
    providerBodies = []
    const response = await postStream({
      messages: [{ role: 'user', content: '你好' }],
      targets: ['a'],
      harnessBridge: {
        url: bridgeUrl,
        token: 't'.repeat(32),
        tools: [readTool],
        maxCalls: 6,
        maxToolRounds: 3,
      },
    })
    const events = parseEvents(await response.text())
    // The final answer is streamed chunk by chunk, not delivered as one block.
    assert.deepEqual(events.filter((event) => event.type === 'delta').map((event) => event.text), ['你好', '，世界'])

    const toolCall = events.find((event) => event.type === 'tool-call')
    assert.equal(toolCall.phase, 'peer')
    assert.equal(toolCall.seatId, 'a')
    assert.equal(toolCall.toolCallId, 'peer-call')
    assert.equal(toolCall.name, 'read')
    assert.equal(toolCall.category, 'read')
    assert.equal(toolCall.arguments, '{"file_path":"README.md"}')
    assert.match(toolCall.summary, /README\.md/)
    const toolResult = events.find((event) => event.type === 'tool-result')
    assert.equal(toolResult.phase, 'peer')
    assert.equal(toolResult.seatId, 'a')
    assert.equal(toolResult.toolCallId, 'peer-call')
    assert.equal(toolResult.ok, true)
    assert.equal(toolResult.error, '')
    assert.equal(toolResult.text, 'bridge result for read')
    assert.ok(toolResult.ms >= 0)

    const reasoning = events.filter((event) => event.type === 'reasoning-delta')
    assert.ok(reasoning.some((event) => event.phase === 'peer' && event.seatId === 'a' && event.text === '先想'))
    assert.ok(reasoning.some((event) => event.phase === 'peer' && event.seatId === 'a' && event.text === '再答'))
    // Reasoning never leaks into the streamed answer.
    assert.ok(!events.filter((event) => event.type === 'delta').some((event) => /想|答/.test(event.text)))

    const seatDone = events.find((event) => event.type === 'seat-done')
    assert.equal(seatDone.result.text, '你好，世界')
    assert.equal(seatDone.result.usage.input, 90) // merged across both hops
    assert.equal(seatDone.result.context.total, 60) // last request only
    assert.ok(seatDone.result.context.system > 0)
    assert.ok(seatDone.result.context.tools > 0)
    assert.ok(seatDone.result.context.conversation > 0)
    assert.deepEqual(
      events.filter((event) => event.type === 'seat-context').map((event) => [event.id, event.context.total]),
      [['a', 30], ['a', 60]],
    )

    assert.equal(providerBodies[0].body.stream, true)
    assert.equal(providerBodies[0].body.tools.length, 1)
    assert.equal(providerBodies[1].body.stream, true)
    assert.equal(providerBodies[1].body.messages.at(-1).role, 'tool')
    assert.equal(providerBodies[1].body.messages.at(-1).content, 'bridge result for read')
  })

  it('streams plan-delta, worker/verify tool events and the session workspace on /api/ask/stream', async () => {
    providerBodies = []
    const response = await postStream({
      question: '帮我拆解需求',
      architecture: 'project',
      targets: ['a', 'b'],
      leadId: 'a',
      workspace: 'C:\\work\\sessions\\s1',
      harnessBridge: {
        url: bridgeUrl,
        token: 't'.repeat(32),
        tools: [readTool],
        maxCalls: 8,
        maxToolRounds: 3,
      },
    })
    const events = parseEvents(await response.text())

    // plan-delta streams the raw lead plan before the parsed project-plan event.
    const planDeltas = events.filter((event) => event.type === 'plan-delta')
    assert.equal(planDeltas.map((event) => event.text).join(''), '{"tasks":[{"title":"拆解","brief":"拆一下"}]}')
    const planEvent = events.find((event) => event.type === 'project-plan')
    assert.ok(planEvent)
    assert.ok(events.indexOf(planDeltas[0]) < events.indexOf(planEvent))
    assert.equal(planEvent.tasks.length, 1)
    assert.equal(planEvent.tasks[0].title, '拆解')
    assert.equal(planEvent.context.total, 100)
    assert.equal(planEvent.context.tools, 0, 'planning is deliberately tool-less')
    assert.ok(events.some((event) => event.type === 'plan-context' && event.context.total === 100))

    // Tool events cover task (with taskId) and verify phases; planning stays tool-less.
    const calls = events.filter((event) => event.type === 'tool-call')
    const results = events.filter((event) => event.type === 'tool-result')
    assert.deepEqual([...new Set(calls.map((event) => event.phase))].sort(), ['task', 'verify'])
    const taskCall = calls.find((event) => event.phase === 'task')
    assert.equal(taskCall.taskId, 't1')
    assert.equal(taskCall.toolCallId, 'worker-call')
    const verifyCall = calls.find((event) => event.phase === 'verify')
    assert.equal(verifyCall.name, 'read')
    assert.equal(verifyCall.toolCallId, 'verify-call')
    assert.ok(results.every((event) => event.ok === true && event.error === '' && event.ms >= 0))
    assert.ok(results.some((event) => event.phase === 'task' && event.taskId === 't1' && event.text === 'bridge result for read'))
    assert.ok(events.some((event) => event.type === 'reasoning-delta' && event.phase === 'task' && event.taskId === 't1' && event.text === '先查文件'))

    // Worker and synthesis answers stream chunk by chunk.
    assert.deepEqual(events.filter((event) => event.type === 'task-delta').map((event) => event.text), ['worker ', 'final'])
    const synthDeltas = events.filter((event) => event.type === 'synthesis-delta')
    assert.deepEqual(synthDeltas.map((event) => event.text), ['最终', '答案'])
    const synthDone = events.find((event) => event.type === 'synthesis-done')
    assert.equal(synthDone.result.text, '最终答案')
    assert.equal(synthDone.result.usage.input, 70)
    assert.equal(synthDone.result.context.total, 70)
    const taskDone = events.find((event) => event.type === 'task-done')
    assert.equal(taskDone.result.text, 'worker final')
    assert.equal(taskDone.result.context.total, 30)
    assert.equal(taskDone.result.usage.input, 50) // 20 + 30 merged
    // Live context is reported after each request/tool hop; cumulative task
    // usage (50) must never be mistaken for a single request's context.
    assert.deepEqual(
      events.filter((event) => event.type === 'task-context').map((event) => event.context.total),
      [20, 30],
    )
    assert.ok(events.some((event) => event.type === 'verify-context' && event.context.total === 5))
    assert.ok(events.some((event) => event.type === 'verify-context' && event.context.total === 12))
    assert.ok(events.some((event) => event.type === 'synthesis-context' && event.context.total === 70))

    // The workspace prompt reaches plan, worker, verify and synthesis requests.
    const userText = (entry) => entry.body.messages.find((message) => message.role === 'user').content
    const hasWorkspace = (entry) => userText(entry).includes('【本次会话工作区】C:\\work\\sessions\\s1')
    assert.ok(providerBodies.filter((entry) => entry.system.includes('supervisor')).every(hasWorkspace))
    assert.ok(providerBodies.filter((entry) => entry.system.includes('执行成员（worker）')).every(hasWorkspace))
    assert.ok(providerBodies.filter((entry) => entry.system.includes('验收裁决')).every(hasWorkspace))
    assert.ok(providerBodies.filter((entry) => entry.system.includes('汇总裁决阶段')).every(hasWorkspace))
    assert.equal(events[events.length - 1].type, 'all-done')
  })
})
