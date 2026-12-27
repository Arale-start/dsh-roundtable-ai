import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseLeadOutput, runProjectStream } from '../src/project.js'

const seat = (id) => ({ id, label: id.toUpperCase(), model: `mock-${id}`, key: 'sk-test', endpoint: 'http://127.0.0.1:9/v1' })
const editTool = { type: 'function', function: { name: 'edit', description: 'edit a file', parameters: { type: 'object', properties: {} } } }

function sseText(text) {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function sseToolCall(name, args, id = 'call_edit') {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      const call = { index: 0, id, type: 'function', function: { name, arguments: args } }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

test('parseLeadOutput accepts a direct_execute fast lane but not an empty instruction', () => {
  assert.deepEqual(
    parseLeadOutput('{"mode":"direct_execute","instruction":"改第三页标题并核对"}'),
    { mode: 'direct_execute', instruction: '改第三页标题并核对' },
  )
  assert.equal(parseLeadOutput('{"mode":"direct_execute","instruction":"  "}'), null)
})

test('a simple edit can be executed by the lead with native tools without worker/verify/synthesis', async () => {
  const events = []
  const requests = []
  const executed = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    requests.push({ system, body })
    if (!Array.isArray(body.tools)) {
      // Planning call still has no Harness tools.
      return sseText('{"mode":"direct_execute","instruction":"直接把第三页标题改成新标题并核对页数"}')
    }
    const hasToolResult = (body.messages || []).some((message) => message.role === 'tool')
    if (!hasToolResult) return sseToolCall('edit', '{"file_path":"deck.pptx","title":"新标题"}')
    return sseText('已把第三页标题改成「新标题」，并核对文件为 2 页。')
  }
  await runProjectStream({
    question: '把第三页标题改成新标题',
    roster: [seat('lead'), seat('worker')],
    targets: ['lead', 'worker'],
    leadId: 'lead',
    fetchImpl,
    harness: {
      tools: [editTool],
      toolExecutor: async (call) => {
        executed.push(call)
        return { isError: false, text: 'edited deck.pptx' }
      },
      maxToolRounds: 6,
    },
    emit: (event) => events.push(event),
  })
  const types = events.map((event) => event.type)
  assert.equal(types.some((type) => type === 'task-start'), false, 'no worker task starts')
  assert.equal(types.some((type) => type === 'verify-start' || type === 'synthesis-start'), false, 'no separate verify/synthesis')
  assert.equal(types[types.length - 1], 'all-done')
  const direct = events.find((event) => event.type === 'project-direct')
  assert.match(direct.text, /新标题/)
  assert.equal(direct.ok, true)
  assert.equal(executed.length, 1, 'one native lead tool call')
  assert.equal(executed[0].name, 'edit')
  // Plan call never gets tools; the lead execution call does.
  assert.equal(Array.isArray(requests[0].body.tools), false)
  assert.ok(requests.slice(1).every(({ body }) => Array.isArray(body.tools) && body.tools.length === 1))
  // The direct_execute prompt offers the fast lane and forbids unsolicited files.
  assert.match(requests[0].body.messages[1].content, /direct_execute/)
  assert.match(requests[1].system, /直接使用 Harness 工具完成/)
  assert.match(requests[1].body.messages[1].content, /直接执行指令/)
  // The streamed answer reaches the UI as project-direct-delta before project-direct.
  const delta = events.filter((event) => event.type === 'project-direct-delta').map((event) => event.text).join('')
  assert.match(delta, /已把第三页标题/)
  assert.ok(events.indexOf(events.filter((event) => event.type === 'project-direct-delta').at(-1)) < events.indexOf(direct))
})

test('direct_execute falls back to a normal direct answer when no Harness bridge is available', async () => {
  const requests = []
  const events = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push(body)
    if (!Array.isArray(body.tools)) return sseText('{"mode":"direct_execute","instruction":"改文件"}')
    return sseText('这里没有工具，直接回答。')
  }
  await runProjectStream({
    question: '改一个文件',
    roster: [seat('lead')],
    targets: ['lead'],
    leadId: 'lead',
    fetchImpl,
    emit: (event) => events.push(event),
  })
  const direct = events.find((event) => event.type === 'project-direct')
  assert.ok(direct)
  assert.equal(events.some((event) => event.type === 'task-start'), false)
  assert.equal(requests.length, 2, 'plan + direct fallback')
})
