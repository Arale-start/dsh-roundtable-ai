import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { runDebateStream, debateHostOf } from '../src/debate.js'

function seat(id, label) {
  return {
    id,
    label,
    endpoint: 'https://x.test/v1/chat/completions',
    model: `m-${id}`,
    key: 'sk-test',
    color: '#4d6bfe',
  }
}

const sseFor = (text, usage = null) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder()
    controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n`))
    if (usage) controller.enqueue(encoder.encode(`data: {"choices":[],"usage":${JSON.stringify(usage)}}\n\n`))
    controller.enqueue(encoder.encode('data: [DONE]\n\n'))
    controller.close()
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })

describe('辩论会架构（3 人以上自动主持人）', () => {
  it('gives the first seat the host role only from 3 seats on', () => {
    assert.equal(debateHostOf([seat('a', 'A'), seat('b', 'B')]), null)
    assert.equal(debateHostOf([seat('a', 'A'), seat('b', 'B'), seat('c', 'C')]).id, 'a')
    assert.equal(debateHostOf([]), null)
  })

  it('runs debaters first, then the host summarizes their opinions', async () => {
    const roster = [seat('a', 'A'), seat('b', 'B'), seat('c', 'C')]
    const events = []
    const bodies = []
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const system = body.messages[0].content
      return sseFor(system.includes('主持人') ? '主持汇总' : '辩手观点')
    }
    await runDebateStream({
      rounds: [],
      question: '要不要上这个方案？',
      targets: ['a', 'b', 'c'],
      roster,
      emit: (event) => events.push(event),
      fetchImpl,
    })
    const roundStart = events.find((event) => event.type === 'round-start')
    assert.deepEqual(roundStart.seats.map((item) => item.id), ['b', 'c'], '主持人不在辩论席上')
    assert.equal(roundStart.host.id, 'a')
    assert.ok(events.some((event) => event.type === 'host-start'))
    const hostDone = events.find((event) => event.type === 'host-done')
    assert.equal(hostDone.result.ok, true)
    assert.equal(hostDone.result.text, '主持汇总')

    const hostBody = bodies.find((body) => String(body.messages[0].content).includes('主持人'))
    assert.ok(hostBody, 'host must be called with the host prompt')
    assert.match(hostBody.messages[0].content, /汇总其他成员的意见/)
    assert.match(JSON.stringify(hostBody.messages), /本轮其他成员发言/)
    assert.match(JSON.stringify(hostBody.messages), /\[B\] 辩手观点/)
    // Debaters are told to keep it short by the architecture.
    const debaterBody = bodies.find((body) => String(body.messages[0].content).includes('辩论会'))
    assert.match(debaterBody.messages[0].content, /不超过 200 字/)
  })

  it('keeps the plain peer flow for two seats (no host)', async () => {
    const roster = [seat('a', 'A'), seat('b', 'B')]
    const events = []
    await runDebateStream({
      rounds: [],
      question: 'hi',
      targets: ['a', 'b'],
      roster,
      emit: (event) => events.push(event),
      fetchImpl: async () => sseFor('ok'),
    })
    assert.equal(events.filter((event) => event.type === 'host-start').length, 0)
    const roundStart = events.find((event) => event.type === 'round-start')
    assert.deepEqual(roundStart.seats.map((item) => item.id), ['a', 'b'])
  })

  it('honours an explicit host even when there are only two seats', async () => {
    const roster = [seat('a', 'A'), seat('b', 'B')]
    const events = []
    await runDebateStream({
      rounds: [],
      question: 'hi',
      targets: ['a', 'b'],
      hostId: 'b',
      roster,
      emit: (event) => events.push(event),
      fetchImpl: async () => sseFor('ok'),
    })
    const roundStart = events.find((event) => event.type === 'round-start')
    assert.equal(roundStart.host.id, 'b')
    assert.deepEqual(roundStart.seats.map((item) => item.id), ['a'])
    assert.equal(events.find((event) => event.type === 'host-done').result.text, 'ok')
  })

  it('emits peer tool and reasoning events for debaters and the host', async () => {
    const roster = [seat('a', 'A'), seat('b', 'B'), seat('c', 'C')]
    const events = []
    const tool = {
      type: 'function',
      function: { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } },
    }
    // A fresh stream per request: a Response body can only be read once.
    const toolHop = () => new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const sse = (value) => `data: ${JSON.stringify(value)}\n\n`
        controller.enqueue(encoder.encode(sse({ choices: [{ delta: { reasoning_content: '想' } }] })))
        controller.enqueue(encoder.encode(sse({
          choices: [{
            delta: {
              tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'read', arguments: '{"file_path":"x.md"}' } }],
            },
          }],
        })))
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      const hasTool = body.messages.some((message) => message.role === 'tool')
      return hasTool ? sseFor('完成') : toolHop()
    }
    await runDebateStream({
      rounds: [],
      question: '要不要上这个方案？',
      targets: ['a', 'b', 'c'],
      roster,
      emit: (event) => events.push(event),
      fetchImpl,
      harness: {
        tools: [tool],
        toolExecutor: async () => ({ isError: false, text: '读到了' }),
        maxToolRounds: 2,
      },
    })
    const calls = events.filter((event) => event.type === 'tool-call')
    // Debaters b/c and the host a all report peer tool events with their seatId.
    assert.deepEqual(calls.map((event) => event.seatId).sort(), ['a', 'b', 'c'])
    assert.ok(calls.every((event) => event.phase === 'peer'))
    const hostCall = calls.find((event) => event.seatId === 'a')
    assert.equal(hostCall.name, 'read')
    assert.equal(hostCall.category, 'read')
    assert.equal(hostCall.arguments, '{"file_path":"x.md"}')
    const results = events.filter((event) => event.type === 'tool-result')
    assert.equal(results.length, 3)
    assert.ok(results.every((event) => event.phase === 'peer' && event.ok === true && event.text === '读到了'))
    assert.ok(events.some((event) => event.type === 'reasoning-delta' && event.phase === 'peer' && event.seatId === 'a' && event.text === '想'))
    assert.equal(events.find((event) => event.type === 'host-done').result.text, '完成')
  })

  it('emits live per-seat and host context events with each request', async () => {
    const roster = [seat('a', 'A'), seat('b', 'B'), seat('c', 'C')]
    const events = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      const isHost = String(body.messages[0].content).includes('主持人')
      return sseFor(isHost ? '主持汇总' : '辩手观点', {
        prompt_tokens: isHost ? 300 : 100,
        completion_tokens: 10,
        total_tokens: isHost ? 310 : 110,
      })
    }
    await runDebateStream({
      rounds: [],
      question: '要不要上这个方案？',
      targets: ['a', 'b', 'c'],
      roster,
      emit: (event) => events.push(event),
      fetchImpl,
    })
    assert.deepEqual(
      events.filter((event) => event.type === 'seat-context').map((event) => [event.id, event.context.total]),
      [['b', 100], ['c', 100]],
    )
    assert.deepEqual(
      events.filter((event) => event.type === 'host-context').map((event) => [event.id, event.context.total]),
      [['a', 300]],
    )
  })
})
