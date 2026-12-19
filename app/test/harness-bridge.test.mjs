import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { callProvider, estimateTokens } from '../src/chat.js'
import { streamProvider } from '../src/stream.js'
import { HARNESS_BRIDGE_LIMITS, normalizeHarnessBridge, prepareHarness } from '../src/harness-bridge.js'

const seat = {
  id: 's1',
  label: 'Seat',
  color: '#4d6bfe',
  model: 'mock-model',
  endpoint: 'https://provider.test/v1/chat/completions',
  key: 'sk-test',
}

const tool = {
  type: 'function',
  function: {
    name: 'lookup',
    description: 'Look something up',
    parameters: { type: 'object', properties: { q: { type: 'string' } } },
  },
}

const json = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' },
})

const sseData = (value) => `data: ${JSON.stringify(value)}\n\n`

const sseResponse = (chunks) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder()
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
    controller.close()
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })

describe('harness bridge request parsing', () => {
  it('accepts only a loopback bridge with tools and a strong token', () => {
    const good = normalizeHarnessBridge({
      url: 'http://127.0.0.1:50217/roundtable-ai/harness-bridge',
      token: 'a'.repeat(32),
      tools: [tool],
      maxCalls: 9999,
      maxToolRounds: 0,
    })
    assert.equal(good.url, 'http://127.0.0.1:50217/roundtable-ai/harness-bridge')
    assert.equal(good.maxCalls, 512)
    assert.equal(good.maxToolRounds, 1)
    assert.equal(good.tools.length, 1)
    assert.deepEqual(
      { maxCalls: HARNESS_BRIDGE_LIMITS.maxCalls, maxToolRounds: HARNESS_BRIDGE_LIMITS.maxToolRounds },
      { maxCalls: 512, maxToolRounds: 16 },
    )

    // A session-sized budget from the Host must pass through unclamped.
    const session = normalizeHarnessBridge({
      url: 'http://127.0.0.1:50217/roundtable-ai/harness-bridge',
      token: 'a'.repeat(32),
      tools: [tool],
      maxCalls: 256,
      maxToolRounds: 16,
    })
    assert.equal(session.maxCalls, 256)
    assert.equal(session.maxToolRounds, 16)

    assert.equal(normalizeHarnessBridge({
      url: 'http://203.0.113.4/roundtable-ai/harness-bridge',
      token: 'a'.repeat(32),
      tools: [tool],
    }), null)
    assert.equal(normalizeHarnessBridge({
      url: 'http://127.0.0.1:50217/roundtable-ai/harness-bridge',
      token: 'short',
      tools: [tool],
    }), null)
    assert.equal(normalizeHarnessBridge({
      url: 'http://127.0.0.1:50217/roundtable-ai/harness-bridge',
      token: 'a'.repeat(32),
      tools: [],
    }), null)
  })

  it('executes a tool through the bridge with a bearer token', async () => {
    let seen = null
    const harness = prepareHarness({
      url: 'http://127.0.0.1:50217/roundtable-ai/harness-bridge',
      token: 'b'.repeat(32),
      tools: [tool],
      maxCalls: 3,
      maxToolRounds: 2,
    }, async (url, init) => {
      seen = { url, init }
      return json({ ok: true, results: [{ callId: 'call-1', isError: false, text: 'bridge result' }] })
    })
    const result = await harness.toolExecutor({ id: 'call-1', name: 'lookup', arguments: '{"q":"x"}' })
    assert.deepEqual(result, { isError: false, text: 'bridge result' })
    assert.equal(seen.url, 'http://127.0.0.1:50217/roundtable-ai/harness-bridge')
    assert.equal(seen.init.headers.authorization, `Bearer ${'b'.repeat(32)}`)
    assert.deepEqual(JSON.parse(seen.init.body), {
      calls: [{ id: 'call-1', name: 'lookup', arguments: '{"q":"x"}' }],
    })
  })

  it('explains the bridge call cap as a safety limit, not account quota', async () => {
    const harness = prepareHarness({
      url: 'http://127.0.0.1:50217/roundtable-ai/harness-bridge',
      token: 'c'.repeat(32),
      tools: [tool],
      maxCalls: 1,
      maxToolRounds: 2,
    }, async () => json({ ok: true, results: [{ callId: 'call-1', isError: false, text: 'bridge result' }] }))
    const first = await harness.toolExecutor({ id: 'call-1', name: 'lookup', arguments: '{}' })
    assert.equal(first.isError, false)
    const blocked = await harness.toolExecutor({ id: 'call-2', name: 'lookup', arguments: '{}' })
    assert.equal(blocked.isError, true)
    assert.match(blocked.text, /安全上限（1 次）已用完/)
    assert.match(blocked.text, /不是模型账户额度/)
  })
})

describe('provider tool loops', () => {
  it('executes tool calls, feeds results back, and sums usage', async () => {
    const bodies = []
    const calls = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (bodies.length === 1) {
        return json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'call_1',
                type: 'function',
                function: { name: 'lookup', arguments: '{"q":"x"}' },
              }],
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      }
      return json({
        choices: [{ message: { role: 'assistant', content: 'done using tool' } }],
        usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
      })
    }
    const result = await callProvider(seat, {
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'question' }],
      tools: [tool],
      toolExecutor: async (call) => {
        calls.push(call)
        return { isError: false, text: 'found answer' }
      },
      maxToolRounds: 3,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'done using tool')
    assert.equal(result.usage.input, 30)
    assert.equal(result.usage.output, 12)
    assert.equal(result.usage.total, 42)
    assert.equal(result.toolCalls, 1)
    assert.deepEqual(calls, [{ id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' }])
    assert.equal(bodies[0].tools.length, 1)
    assert.equal(bodies[0].tool_choice, 'auto')
    assert.equal(bodies[1].messages.at(-1).role, 'tool')
    assert.equal(bodies[1].messages.at(-1).tool_call_id, 'call_1')
    assert.equal(bodies[1].messages.at(-1).content, 'found answer')
  })

  it('falls back once when the provider rejects the tools field', async () => {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (bodies.length === 1) {
        return json({ error: { message: 'tools are not supported' } }, 400)
      }
      return json({ choices: [{ message: { role: 'assistant', content: 'without tools' } }] })
    }
    const result = await callProvider(seat, {
      messages: [{ role: 'user', content: 'question' }],
      tools: [tool],
      toolExecutor: async () => ({ isError: false, text: 'nope' }),
      maxToolRounds: 2,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'without tools')
    assert.equal(result.toolFallback, true)
    assert.ok(Array.isArray(bodies[0].tools))
    assert.equal(bodies[1].tools, undefined)
  })

  it('streams the final answer chunk by chunk after a tool round', async () => {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (bodies.length === 1) {
        return sseResponse([
          sseData({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":' } }] } }] }),
          sseData({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] }),
          sseData({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
          sseData({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }),
          'data: [DONE]\n\n',
        ])
      }
      return sseResponse([
        sseData({ choices: [{ delta: { content: 'worker ' } }] }),
        sseData({ choices: [{ delta: { content: 'final' } }] }),
        sseData({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 } }),
        'data: [DONE]\n\n',
      ])
    }
    const deltas = []
    const toolStarts = []
    const toolEnds = []
    const calls = []
    const result = await streamProvider(seat, {
      messages: [{ role: 'system', content: '系统提示' }, { role: 'user', content: '用户问题' }],
      tools: [tool],
      toolExecutor: async (call) => {
        calls.push(call)
        return { isError: false, text: 'tool result' }
      },
      maxToolRounds: 2,
      fetchImpl,
      onDelta: (text) => deltas.push(text),
      onToolStart: (info) => toolStarts.push(info),
      onToolEnd: (info, endResult) => toolEnds.push({ info, result: endResult }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'worker final')
    // The final answer streams piece by piece; it is not delivered as one block.
    assert.deepEqual(deltas, ['worker ', 'final'])
    assert.equal(bodies[0].stream, true)
    assert.equal(bodies[0].tools.length, 1)
    assert.equal(bodies[1].stream, true)
    assert.equal(bodies[1].tools.length, 1)
    assert.equal(bodies[1].messages.at(-1).role, 'tool')
    assert.equal(bodies[1].messages.at(-1).content, 'tool result')
    assert.deepEqual(calls, [{ id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' }])
    // Usage is merged across hops; context reflects only the last request.
    assert.equal(result.usage.input, 13)
    assert.equal(result.usage.output, 5)
    assert.equal(result.usage.total, 18)
    assert.equal(result.toolCalls, 1)
    assert.equal(result.context.total, 8)
    assert.equal(result.context.system, estimateTokens('系统提示'))
    assert.equal(result.context.tools, estimateTokens(JSON.stringify([tool])))
    assert.ok(result.context.conversation > 0)
    assert.equal(toolStarts[0].id, 'call_1')
    assert.equal(toolStarts[0].name, 'lookup')
    assert.equal(toolStarts[0].category, 'tool')
    assert.match(toolStarts[0].summary, /lookup/)
    assert.equal(toolStarts[0].arguments, '{"q":"x"}')
    assert.equal(toolEnds[0].info.id, 'call_1')
    assert.equal(toolEnds[0].result.text, 'tool result')
    assert.ok(toolEnds[0].info.ms >= 0)
  })

  it('falls back to a tool-free stream when the provider rejects tools', async () => {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (bodies.length === 1) return json({ error: { message: 'tools are not supported' } }, 400)
      return sseResponse([
        sseData({ choices: [{ delta: { content: 'without tools' } }] }),
        'data: [DONE]\n\n',
      ])
    }
    const deltas = []
    const result = await streamProvider(seat, {
      messages: [{ role: 'user', content: 'question' }],
      tools: [tool],
      toolExecutor: async () => ({ isError: false, text: 'nope' }),
      maxToolRounds: 2,
      fetchImpl,
      onDelta: (text) => deltas.push(text),
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'without tools')
    assert.equal(result.toolFallback, true)
    assert.deepEqual(deltas, ['without tools'])
    assert.ok(Array.isArray(bodies[0].tools))
    assert.equal(bodies[1].tools, undefined)
    assert.equal(bodies[1].stream, true)
  })

  it('keeps tools via the non-streaming loop when streaming with tools is rejected', async () => {
    const bodies = []
    let nonStreamHops = 0
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.stream) {
        return json({ error: { message: 'streaming with tools is not supported' } }, 400)
      }
      nonStreamHops += 1
      if (nonStreamHops === 1) {
        return json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
            },
          }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        })
      }
      return json({
        choices: [{ message: { role: 'assistant', content: 'non-stream final' } }],
        usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 },
      })
    }
    const deltas = []
    const calls = []
    const result = await streamProvider(seat, {
      messages: [{ role: 'user', content: 'question' }],
      tools: [tool],
      toolExecutor: async (call) => {
        calls.push(call)
        return { isError: false, text: 'found' }
      },
      maxToolRounds: 2,
      fetchImpl,
      onDelta: (text) => deltas.push(text),
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'non-stream final')
    // The final answer is delivered once on the non-streaming fallback.
    assert.deepEqual(deltas, ['non-stream final'])
    assert.equal(bodies[0].stream, true)
    assert.equal(bodies[0].tools.length, 1)
    assert.equal(bodies[1].stream, false)
    assert.equal(bodies[1].tools.length, 1)
    assert.equal(bodies[2].stream, false)
    assert.equal(bodies[2].messages.at(-1).role, 'tool')
    assert.deepEqual(calls, [{ id: 'call_1', name: 'lookup', arguments: '{"q":"x"}' }])
    assert.equal(result.toolCalls, 1)
    assert.equal(result.context.total, 8)
  })

  it('routes reasoning_content to onReasoning instead of the answer', async () => {
    const answer = []
    const thoughts = []
    const result = await streamProvider(seat, {
      messages: [{ role: 'user', content: 'question' }],
      fetchImpl: async () => sseResponse([
        sseData({ choices: [{ delta: { reasoning_content: '先想' } }] }),
        sseData({ choices: [{ delta: { reasoning_content: '一下' } }] }),
        sseData({ choices: [{ delta: { content: '答案' } }] }),
        'data: [DONE]\n\n',
      ]),
      onDelta: (text) => answer.push(text),
      onReasoning: (text) => thoughts.push(text),
    })
    assert.deepEqual(answer, ['答案'])
    assert.deepEqual(thoughts, ['先想', '一下'])
    assert.equal(result.text, '答案')
    assert.equal(result.reasoning, '先想一下')
  })

  it('caps tool calls per assistant turn at 16 with a safety-limit message', async () => {
    const manyCalls = Array.from({ length: 17 }, (_, index) => ({
      id: `call_${index}`,
      type: 'function',
      function: { name: 'lookup', arguments: '{"q":"x"}' },
    }))
    const bodies = []
    let executed = 0
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.messages.some((message) => message.role === 'tool')) {
        return json({ choices: [{ message: { role: 'assistant', content: 'done' } }] })
      }
      return json({ choices: [{ message: { role: 'assistant', content: '', tool_calls: manyCalls } }] })
    }
    const result = await callProvider(seat, {
      messages: [{ role: 'user', content: 'question' }],
      tools: [tool],
      toolExecutor: async () => {
        executed += 1
        return { isError: false, text: 'ok' }
      },
      maxToolRounds: 2,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'done')
    assert.equal(executed, 16)
    assert.equal(result.toolCalls, 16)
    const refused = bodies[1].messages.find((message) => message.tool_call_id === 'call_16')
    assert.ok(refused, 'the 17th call should still be answered with an error')
    assert.match(refused.content, /安全上限（每次回复最多 16 次）/)
    assert.match(refused.content, /不是模型账户额度/)
  })

  it('runs every tool call from one streamed hop, in order, and pairs the events', async () => {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.messages.some((message) => message.role === 'tool')) {
        return sseResponse([
          sseData({ choices: [{ delta: { content: 'all done' } }] }),
          'data: [DONE]\n\n',
        ])
      }
      return sseResponse([
        sseData({
          choices: [{
            delta: {
              tool_calls: [
                { index: 0, id: 'call_a', type: 'function', function: { name: 'read', arguments: '{"file_path":"a.md"}' } },
                { index: 1, id: 'call_b', type: 'function', function: { name: 'read', arguments: '{"file_path":"b.md"}' } },
              ],
            },
          }],
        }),
        sseData({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } }),
        'data: [DONE]\n\n',
      ])
    }
    const starts = []
    const ends = []
    const executed = []
    const result = await streamProvider(seat, {
      messages: [{ role: 'user', content: 'read both' }],
      tools: [tool],
      maxToolRounds: 2,
      fetchImpl,
      onToolStart: (info) => starts.push(info),
      onToolEnd: (info, toolResult) => ends.push({ info, result: toolResult }),
      toolExecutor: async (call) => {
        executed.push(call.id)
        return { isError: false, text: `content of ${call.arguments}` }
      },
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'all done')
    assert.equal(result.toolCalls, 2)
    assert.deepEqual(executed, ['call_a', 'call_b'])
    assert.deepEqual(starts.map((info) => info.id), ['call_a', 'call_b'])
    assert.deepEqual(starts.map((info) => info.category), ['read', 'read'])
    assert.deepEqual(starts.map((info) => info.summary), ['读取 a.md', '读取 b.md'])
    assert.deepEqual(ends.map((entry) => entry.info.id), ['call_a', 'call_b'])
    assert.deepEqual(ends.map((entry) => entry.result.text), ['content of {"file_path":"a.md"}', 'content of {"file_path":"b.md"}'])
    const toolMessages = bodies[1].messages.filter((message) => message.role === 'tool')
    assert.deepEqual(toolMessages.map((message) => message.tool_call_id), ['call_a', 'call_b'])
  })

  it('caps streamed tool calls per assistant turn at 16 too', async () => {
    const manyCalls = Array.from({ length: 17 }, (_, index) => ({
      index,
      id: `call_${index}`,
      type: 'function',
      function: { name: 'read', arguments: '{"file_path":"x.md"}' },
    }))
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.messages.some((message) => message.role === 'tool')) {
        return sseResponse([
          sseData({ choices: [{ delta: { content: 'done' } }] }),
          'data: [DONE]\n\n',
        ])
      }
      return sseResponse([
        sseData({ choices: [{ delta: { tool_calls: manyCalls } }] }),
        'data: [DONE]\n\n',
      ])
    }
    const ends = []
    let executed = 0
    const result = await streamProvider(seat, {
      messages: [{ role: 'user', content: 'question' }],
      tools: [tool],
      maxToolRounds: 2,
      fetchImpl,
      onToolEnd: (info, toolResult) => ends.push({ info, result: toolResult }),
      toolExecutor: async () => {
        executed += 1
        return { isError: false, text: 'ok' }
      },
    })
    assert.equal(result.ok, true)
    assert.equal(executed, 16)
    assert.equal(result.toolCalls, 16)
    assert.equal(ends.length, 17)
    assert.equal(ends[16].result.isError, true)
    assert.match(ends[16].result.text, /安全上限（每次回复最多 16 次）/)
    assert.match(ends[16].result.text, /不是模型账户额度/)
    const toolMessages = bodies[1].messages.filter((message) => message.role === 'tool')
    assert.equal(toolMessages.length, 17)
    assert.equal(toolMessages[16].tool_call_id, 'call_16')
    assert.match(toolMessages[16].content, /不是模型账户额度/)
  })
})

describe('context breakdown', () => {
  it('prefers the last request usage.input and estimates system/tools/conversation', async () => {
    let hop = 0
    const fetchImpl = async () => {
      hop += 1
      if (hop === 1) {
        return json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      }
      return json({
        choices: [{ message: { role: 'assistant', content: '最终答案' } }],
        usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
      })
    }
    const result = await callProvider(seat, {
      messages: [{ role: 'system', content: '系统提示' }, { role: 'user', content: '用户问题' }],
      tools: [tool],
      toolExecutor: async () => ({ isError: false, text: '工具结果' }),
      maxToolRounds: 2,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    // Existing usage accounting still sums every hop.
    assert.deepEqual(result.usage, { input: 30, output: 12, total: 42, cacheRead: 0 })
    // Context is the LAST request only.
    assert.equal(result.context.total, 20)
    assert.equal(result.context.system, estimateTokens('系统提示'))
    assert.equal(result.context.tools, estimateTokens(JSON.stringify([tool])))
    assert.ok(
      result.context.conversation > estimateTokens('用户问题') + estimateTokens('工具结果'),
      'tool_calls JSON is part of the conversation estimate',
    )
  })

  it('falls back to the estimate sum when the provider reports no usage', async () => {
    const result = await callProvider(seat, {
      messages: [{ role: 'system', content: '系统提示' }, { role: 'user', content: '用户问题' }],
      fetchImpl: async () => json({ choices: [{ message: { role: 'assistant', content: '答案' } }] }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.context.total, result.context.system + result.context.tools + result.context.conversation)
    assert.equal(result.context.system, estimateTokens('系统提示'))
    assert.equal(result.context.conversation, estimateTokens('用户问题'))
  })
})

describe('streaming request retry', () => {
  it('retries once without stream_options when a strict relay rejects it', async () => {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (bodies.length === 1) return json({ error: { message: 'unknown field: stream_options' } }, 400)
      return sseResponse([
        sseData({ choices: [{ delta: { content: 'ok' } }] }),
        sseData({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }),
        'data: [DONE]\n\n',
      ])
    }
    const result = await streamProvider(seat, {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'ok')
    assert.deepEqual(bodies[0].stream_options, { include_usage: true })
    assert.equal(bodies[1].stream_options, undefined)
    assert.equal(bodies[1].stream, true)
    assert.deepEqual(result.usage, { input: 3, output: 1, total: 4, cacheRead: 0 })
  })
})
