import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { callProvider, buildToolFinalizeMessages } from '../src/chat.js'
import { streamProvider } from '../src/stream.js'

const seat = {
  id: 'deepseek',
  label: 'DeepSeek',
  model: 'deepseek-flash',
  endpoint: 'https://api.deepseek.com/chat/completions',
  key: 'sk-test',
  color: '#4d6bfe',
}
const tools = [{
  type: 'function',
  function: {
    name: 'read',
    description: 'Read a file',
    parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
  },
}]
const messages = [
  { role: 'system', content: '你是成员。' },
  { role: 'user', content: '读取文件并总结。' },
]
const sse = (chunks) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder()
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
    controller.close()
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })
const toolCallChunks = (reasoning = '先读文件') => [
  `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: reasoning } }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"file_path":"a.txt"}' } }] } }] })}\n\n`,
  'data: [DONE]\n\n',
]
const contentChunks = (text) => [
  `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
  'data: [DONE]\n\n',
]
const jsonResponse = (message) => new Response(JSON.stringify({
  choices: [{ message }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
}), { status: 200, headers: { 'content-type': 'application/json' } })

describe('tool-round finalization', () => {
  it('replays a clean, tool-free summary instead of tool history when rounds run out (stream)', async () => {
    const requests = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      if (requests.length === 1) return sse(toolCallChunks())
      return sse(contentChunks('最终回答'))
    }
    const result = await streamProvider(seat, {
      messages,
      tools,
      toolExecutor: async () => ({ text: 'FILE-CONTENT' }),
      maxToolRounds: 1,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '最终回答')
    assert.equal(result.errorKind, undefined)
    assert.equal(requests.length, 2)
    assert.ok(Array.isArray(requests[0].tools) && requests[0].tools.length === 1)
    const finalRequest = requests[1]
    assert.equal(finalRequest.tools, undefined, 'finalization must omit tools')
    assert.equal(finalRequest.messages.some((message) => message.role === 'tool'), false, 'no tool-role history may remain')
    assert.equal(finalRequest.messages.some((message) => Array.isArray(message.tool_calls)), false, 'no tool_calls history may remain')
    const last = finalRequest.messages.at(-1)
    assert.equal(last.role, 'user')
    assert.match(last.content, /工具调用轮次已用尽/)
    assert.match(last.content, /FILE-CONTENT/)
    assert.equal(finalRequest.messages.length, messages.length + 1)
  })

  it('replays a clean, tool-free summary when rounds run out (non-stream)', async () => {
    const requests = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      if (requests.length === 1) {
        return jsonResponse({
          role: 'assistant',
          content: '',
          reasoning_content: '先读文件',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read', arguments: '{"file_path":"a.txt"}' } }],
        })
      }
      return jsonResponse({ role: 'assistant', content: '最终回答' })
    }
    const result = await callProvider(seat, {
      messages,
      tools,
      toolExecutor: async () => ({ text: 'FILE-CONTENT' }),
      maxToolRounds: 1,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '最终回答')
    assert.equal(requests.length, 2)
    assert.ok(Array.isArray(requests[0].tools) && requests[0].tools.length === 1)
    assert.equal(requests[1].tools, undefined)
    assert.equal(requests[1].messages.some((message) => message.role === 'tool'), false)
    assert.equal(requests[1].messages.some((message) => Array.isArray(message.tool_calls)), false)
    assert.match(requests[1].messages.at(-1).content, /FILE-CONTENT/)
  })

  it('passes DeepSeek reasoning_content back on assistant tool-call turns', async () => {
    const requests = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      if (requests.length === 1) return sse(toolCallChunks('先读文件'))
      return sse(contentChunks('最终回答'))
    }
    const result = await streamProvider(seat, {
      messages,
      tools,
      toolExecutor: async () => ({ text: 'FILE-CONTENT' }),
      maxToolRounds: 2,
      fetchImpl,
    })
    assert.equal(result.ok, true)
    const assistant = requests[1].messages.find((message) => message.role === 'assistant')
    assert.ok(assistant)
    assert.equal(assistant.reasoning_content, '先读文件')
    assert.ok(Array.isArray(assistant.tool_calls))
    assert.ok(Array.isArray(requests[1].tools) && requests[1].tools.length === 1, 'the second normal hop keeps tools')
  })

  it('keeps the original system/user messages and latest tool results in the summary', () => {
    const out = buildToolFinalizeMessages(messages, [
      { name: 'read', text: 'old-result' },
      { name: 'write', isError: true, text: 'last-error' },
    ])
    assert.equal(out[0].role, 'system')
    assert.equal(out[1].role, 'user')
    assert.equal(out[1].content, '读取文件并总结。')
    assert.match(out[2].content, /old-result/)
    assert.match(out[2].content, /last-error/)
    assert.match(out[2].content, /工具调用轮次已用尽/)
  })
})
