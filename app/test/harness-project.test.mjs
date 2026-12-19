import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { runProjectStream } from '../src/project.js'

const json = (value) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

const lookupTool = {
  type: 'function',
  function: {
    name: 'lookup',
    description: 'Look something up',
    parameters: { type: 'object', properties: { q: { type: 'string' } } },
  },
}

const readTool = {
  type: 'function',
  function: {
    name: 'read',
    description: 'Read a file',
    parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
  },
}

const sseData = (value) => `data: ${JSON.stringify(value)}\n\n`

const sseResponse = (chunks) => new Response(new ReadableStream({
  start(controller) {
    const encoder = new TextEncoder()
    for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
    controller.close()
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } })

/** A streamed tool-call hop (reasoning + one tool call + usage). */
function toolHop(id, args, reasoning) {
  const chunks = []
  if (reasoning) chunks.push(sseData({ choices: [{ delta: { reasoning_content: reasoning } }] }))
  chunks.push(sseData({
    choices: [{
      delta: {
        tool_calls: [{ index: 0, id, type: 'function', function: { name: 'read', arguments: args } }],
      },
    }],
  }))
  chunks.push(sseData({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }))
  chunks.push('data: [DONE]\n\n')
  return sseResponse(chunks)
}

/** A streamed final-answer hop. */
function contentHop(text, usage = { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 }) {
  return sseResponse([
    sseData({ choices: [{ delta: { content: text } }] }),
    sseData({ choices: [], usage }),
    'data: [DONE]\n\n',
  ])
}

const seat = (id) => ({
  id,
  label: id.toUpperCase(),
  color: '#4d6bfe',
  model: `mock-${id}`,
  endpoint: `https://${id}.test/v1/chat/completions`,
  key: 'sk-test',
})

describe('project harness tool loop', () => {
  it('passes the bridge through workers and verification, but not planning or synthesis', async () => {
    const events = []
    const bodies = []
    const toolCalls = []
    let workerFirstCalls = 0
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const system = body.messages?.[0]?.content || ''
      if (system.includes('验收裁决')) {
        return json({
          choices: [{
            message: {
              content: JSON.stringify({
                verdicts: [
                  { taskId: 't1', pass: true, feedback: '' },
                  { taskId: 't2', pass: true, feedback: '' },
                ],
              }),
            },
          }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      }
      if (system.includes('汇总裁决阶段')) {
        return json({
          choices: [{ message: { content: 'project final' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      }
      if (system.includes('执行成员（worker）')) {
        if (body.messages.some((message) => message.role === 'tool')) {
          return json({
            choices: [{ message: { content: 'worker final' } }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          })
        }
        workerFirstCalls += 1
        return json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: `worker-call-${workerFirstCalls}`,
                type: 'function',
                function: { name: 'lookup', arguments: '{"q":"x"}' },
              }],
            },
          }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      }
      return json({
        choices: [{
          message: {
            content: JSON.stringify({
              tasks: [
                { title: '拆解', brief: '拆一下' },
                { title: '补充', brief: '补一下' },
              ],
            }),
          },
        }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    }

    await runProjectStream({
      question: '用工具拆解一个需求',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
      harness: {
        tools: [lookupTool],
        toolExecutor: async (call) => {
          toolCalls.push(call)
          return { isError: false, text: 'lookup result' }
        },
        maxToolRounds: 3,
      },
    })

    const workerBodies = bodies.filter((body) => (body.messages?.[0]?.content || '').includes('执行成员（worker）'))
    assert.ok(workerBodies.length >= 4)
    assert.ok(workerBodies.every((body) => Array.isArray(body.tools) && body.tools.length === 1))
    assert.equal(toolCalls.length, 2)
    assert.equal(workerFirstCalls, 2)
    // The lead's final synthesis must not use tools: it receives the results as text.
    assert.ok(bodies.some((body) => (body.messages?.[0]?.content || '').includes('汇总裁决阶段') && !Array.isArray(body.tools)))
    assert.equal(
      bodies.filter((body) => (body.messages?.[0]?.content || '').includes('supervisor')).every((body) => !Array.isArray(body.tools)),
      true,
      'lead planning must stay tool-less to avoid DSML mismatches',
    )
    assert.ok(bodies.some((body) => (body.messages?.[0]?.content || '').includes('验收裁决') && Array.isArray(body.tools)))
    assert.ok(workerBodies.some((body) => body.messages.some((message) => message.role === 'tool' && message.content === 'lookup result')))

    const taskDones = events.filter((event) => event.type === 'task-done')
    assert.equal(taskDones.length, 2)
    assert.ok(taskDones.every((event) => event.result.text === 'worker final'))
    assert.ok(taskDones.every((event) => event.result.usage.total === 5))
    // 验收按任务发：两个任务各一次 verify 调用（都带工具），verdicts 只含当前任务。
    const verifyBodies = bodies.filter((body) => (body.messages?.[0]?.content || '').includes('验收裁决'))
    assert.equal(verifyBodies.length, 2)
    assert.ok(verifyBodies.every((body) => Array.isArray(body.tools) && body.tools.length === 1))
    for (const body of verifyBodies) {
      const user = String(body.messages?.find((message) => message.role === 'user')?.content || '')
      assert.equal((user.match(/### t\d+/gu) || []).length, 1, 'a verify prompt carries exactly one task')
    }
    const verifyDones = events.filter((event) => event.type === 'verify-done')
    assert.equal(verifyDones.length, 2)
    assert.ok(verifyDones.every((event) => event.verdicts.length === 1 && event.verdicts[0].taskId === event.taskId))
    // 流水线：两个任务都在汇总开始前完成验收。
    const synthesisStart = events.find((event) => event.type === 'synthesis-start')
    assert.ok(synthesisStart)
    assert.ok(events.indexOf(synthesisStart) > events.indexOf(verifyDones[verifyDones.length - 1]))
    const synthesis = events.find((event) => event.type === 'synthesis-done')
    assert.equal(synthesis.result.text, 'project final')
  })

  it('emits tool-call/tool-result and reasoning-delta for task and verification (planning stays tool-less)', async () => {
    const events = []
    const bodies = []
    const executed = []
    const planText = JSON.stringify({ tasks: [{ title: '拆解', brief: '拆一下', acceptance: 'ok' }] })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const system = String(body.messages?.[0]?.content || '')
      const hasTool = body.messages.some((message) => message.role === 'tool')
      if (system.includes('验收裁决')) {
        if (!hasTool) {
          return json({
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                reasoning_content: '先验收',
                tool_calls: [{ id: 'verify-call', type: 'function', function: { name: 'read', arguments: '{"file_path":"verify.md"}' } }],
              },
            }],
            usage: { prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 },
          })
        }
        return json({
          choices: [{ message: { role: 'assistant', content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }) } }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        })
      }
      if (system.includes('supervisor')) {
        // Planning is tool-less now; the lead returns the plan directly.
        return contentHop(planText, { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 })
      }
      if (system.includes('汇总裁决阶段')) {
        // Synthesis is tool-free: reasoning + final content in one streamed hop.
        return sseResponse([
          sseData({ choices: [{ delta: { reasoning_content: '想汇总' } }] }),
          sseData({ choices: [{ delta: { content: 'final answer' } }] }),
          sseData({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 } }),
          'data: [DONE]\n\n',
        ])
      }
      if (system.includes('执行成员（worker）')) {
        if (!hasTool) return toolHop('worker-call', '{"file_path":"worker.md"}', '先查文件')
        return contentHop('worker final', { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '用工具拆解一个需求',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
      harness: {
        tools: [readTool],
        toolExecutor: async (call) => {
          executed.push(call)
          return { isError: false, text: `read ${call.arguments}` }
        },
        maxToolRounds: 3,
      },
    })

    const toolCalls = events.filter((event) => event.type === 'tool-call')
    const toolResults = events.filter((event) => event.type === 'tool-result')
    assert.deepEqual(
      [...new Set(toolCalls.map((event) => event.phase))].sort(),
      ['task', 'verify'],
    )
    assert.equal(toolCalls.length, 2)
    assert.equal(toolResults.length, 2)
    assert.equal(executed.length, 2)

    // Fields shared by every tool event.
    for (const call of toolCalls) {
      assert.equal(call.name, 'read')
      assert.equal(call.category, 'read')
      assert.equal(typeof call.arguments, 'string')
      assert.match(call.summary, /\.md/)
      assert.ok(call.toolCallId)
    }
    const taskCall = toolCalls.find((event) => event.phase === 'task')
    assert.equal(taskCall.taskId, 't1')
    assert.equal(taskCall.toolCallId, 'worker-call')
    const verifyCall = toolCalls.find((event) => event.phase === 'verify')
    assert.equal(verifyCall.toolCallId, 'verify-call')
    assert.equal(toolCalls.some((event) => event.phase === 'synthesis'), false)
    assert.ok(bodies.filter((body) => (body.messages?.[0]?.content || '').includes('汇总裁决阶段')).every((body) => !Array.isArray(body.tools)))
    // task events carry taskId; other phases do not.
    assert.equal(taskCall.taskId, 't1')

    for (const result of toolResults) {
      assert.equal(result.ok, true)
      assert.equal(result.error, '')
      assert.match(result.text, /^read \{/)
      assert.ok(result.ms >= 0)
      const call = toolCalls.find((event) => event.toolCallId === result.toolCallId)
      assert.ok(call, `tool-result ${result.toolCallId} must have a matching tool-call`)
      assert.ok(events.indexOf(call) < events.indexOf(result), 'tool-call must precede tool-result')
    }
    const taskResult = toolResults.find((event) => event.phase === 'task')
    assert.equal(taskResult.taskId, 't1')
    assert.equal(taskResult.toolCallId, 'worker-call')
    assert.equal(taskResult.text, 'read {"file_path":"worker.md"}')

    // Reasoning streams per phase (callProvider covers verify).
    const reasoning = events.filter((event) => event.type === 'reasoning-delta')
    assert.ok(reasoning.some((event) => event.phase === 'task' && event.taskId === 't1' && event.text === '先查文件'))
    assert.ok(reasoning.some((event) => event.phase === 'verify' && event.text === '先验收'))
    assert.ok(reasoning.some((event) => event.phase === 'synthesis' && event.text === '想汇总'))

    // Plan / workers / synthesis stream; verification stays a JSON call.
    assert.ok(bodies.filter((body) => String(body.messages?.[0]?.content || '').includes('supervisor')).every((body) => body.stream === true))
    assert.ok(bodies.filter((body) => String(body.messages?.[0]?.content || '').includes('supervisor')).every((body) => !Array.isArray(body.tools)))
    assert.ok(bodies.filter((body) => String(body.messages?.[0]?.content || '').includes('验收裁决')).every((body) => body.stream === false))
    // Results carry the last-request context breakdown.
    const taskDone = events.find((event) => event.type === 'task-done')
    assert.equal(taskDone.result.context.total, 10)
    const synthesisDone = events.find((event) => event.type === 'synthesis-done')
    assert.equal(synthesisDone.result.text, 'final answer')
    assert.equal(synthesisDone.result.context.total, 30)
    const planEvent = events.find((event) => event.type === 'project-plan')
    assert.equal(planEvent.context.total, 20)
    assert.equal(planEvent.tasks[0].title, '拆解')
    // 单个任务：只产生一次按任务验收（带工具的 verify 可能是两跳请求：工具调用 + 裁决）。
    const verifyBodies = bodies.filter((body) => String(body.messages?.[0]?.content || '').includes('验收裁决'))
    assert.ok(verifyBodies.length >= 1)
    assert.ok(verifyBodies.every((body) => (String(body.messages?.[1]?.content || '').match(/### t\d+/gu) || []).length === 1))
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 1)
  })

  it('stops a harness-backed run on external abort: cancels in-flight work, emits stopped events, no failed/synthesis', async () => {
    const events = []
    const controller = new AbortController()
    const planText = JSON.stringify({ tasks: [{ title: '拆解', brief: '拆一下', acceptance: 'ok' }] })
    let workerCalls = 0
    let toolCalls = 0
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (system.includes('supervisor')) return contentHop(planText)
      if (system.includes('执行成员（worker）')) {
        workerCalls += 1
        if (workerCalls === 1) controller.abort()
        return new Promise((resolve, reject) => {
          const abort = () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (init.signal.aborted) return abort()
          init.signal.addEventListener('abort', abort, { once: true })
        })
      }
      throw new Error(`unexpected request after stop: ${system.slice(0, 30)}`)
    }
    const outcome = await runProjectStream({
      question: '用工具停一下',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      signal: controller.signal,
      fetchImpl,
      emit: (event) => events.push(event),
      harness: {
        tools: [lookupTool],
        toolExecutor: async () => {
          toolCalls += 1
          return { isError: false, text: 'lookup result' }
        },
        maxToolRounds: 3,
      },
    })
    assert.equal(outcome, undefined)
    assert.equal(workerCalls, 1)
    assert.equal(toolCalls, 0)
    assert.equal(events.filter((event) => event.type === 'failed').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-start').length, 0)
    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.stopped, true)
    assert.equal(aborted.failure, null)
    assert.match(aborted.report, /本轮已由用户停止/)
    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.stopped, true)
  })
})
