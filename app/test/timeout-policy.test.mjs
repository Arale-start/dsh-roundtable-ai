import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  ask,
  callProvider,
  resolveTimeoutPolicy,
  timeoutErrorMessage,
} from '../src/chat.js'
import { askStream, streamProvider } from '../src/stream.js'

// Dynamic timeout policy (0.2.24): first effective response, idle/no-progress
// resets, and a per-request total budget. The timeouts in these tests are tiny
// on purpose; the real defaults are 30s / 45s / 300s (see resolveTimeoutPolicy).

const encoder = new TextEncoder()
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sseData = (value) => `data: ${JSON.stringify(value)}\n\n`
const delta = (fields) => ({ choices: [{ delta: fields }] })

function seat(id = 'a', label = 'A') {
  return {
    id,
    label,
    endpoint: 'https://x.test/v1/chat/completions',
    model: 'mock-model',
    key: 'sk-test',
    color: '#4d6bfe',
  }
}

/** SSE response whose frames are emitted after per-step delays. */
function sseFromSteps(steps, { keepOpen = false } = {}) {
  return new Response(new ReadableStream({
    async start(controller) {
      try {
        for (const step of steps) {
          if (step.wait) await wait(step.wait)
          const text = step.raw !== undefined ? step.raw : sseData(step.data)
          controller.enqueue(encoder.encode(text))
        }
        if (!keepOpen) controller.close()
      } catch {
        /* the client cancelled the stream */
      }
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** SSE response that keeps emitting content (or reasoning) until cancelled. */
function tickingSse({ every, maxFrames = 60, field = 'content' }) {
  let timer = null
  const stop = () => {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }
  return new Response(new ReadableStream({
    start(controller) {
      let frame = 0
      timer = setInterval(() => {
        frame += 1
        if (frame > maxFrames) {
          stop()
          try { controller.close() } catch { /* already cancelled */ }
          return
        }
        try {
          const fields = field === 'reasoning'
            ? { reasoning_content: `想${frame}` }
            : { content: `片${frame}` }
          controller.enqueue(encoder.encode(sseData(delta(fields))))
        } catch {
          stop()
        }
      }, every)
    },
    cancel() { stop() },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** Non-stream JSON response whose body chunks arrive over time. */
function timedBody(chunks, { every = 0, keepOpen = false } = {}) {
  return new Response(new ReadableStream({
    async start(controller) {
      try {
        for (const chunk of chunks) {
          if (every) await wait(every)
          controller.enqueue(encoder.encode(chunk))
        }
        if (!keepOpen) controller.close()
      } catch {
        /* the client cancelled the body */
      }
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** A fetch that only settles when its AbortSignal fires (like a stalled upstream). */
function hangingFetch() {
  return (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const error = new Error('upstream aborted')
      error.name = 'AbortError'
      reject(error)
    }, { once: true })
  })
}

describe('resolveTimeoutPolicy', () => {
  it('uses 30s first response / 45s idle / 300s total for streams', () => {
    assert.deepEqual(resolveTimeoutPolicy({}), {
      firstResponseMs: 30_000,
      idleMs: 45_000,
      totalMs: 300_000,
    })
  })

  it('keeps a 120s first-response default for non-stream requests', () => {
    // A non-stream provider sends headers + body only after generating the whole
    // answer, so a 30s first-token budget would cut healthy long verifications.
    assert.deepEqual(resolveTimeoutPolicy({}, { nonStream: true }), {
      firstResponseMs: 120_000,
      idleMs: 45_000,
      totalMs: 300_000,
    })
  })

  it('keeps legacy numeric timeoutMs as one cap for all three deadlines', () => {
    assert.deepEqual(resolveTimeoutPolicy({ timeoutMs: 25 }), {
      firstResponseMs: 25,
      idleMs: 25,
      totalMs: 25,
    })
    assert.deepEqual(resolveTimeoutPolicy({ timeoutMs: 120_000 }, { nonStream: true }), {
      firstResponseMs: 120_000,
      idleMs: 120_000,
      totalMs: 120_000,
    })
  })

  it('accepts granular top-level, grouped and object-timeoutMs options', () => {
    assert.deepEqual(resolveTimeoutPolicy({ firstResponseMs: 1_000, idleMs: 2_000, totalMs: 3_000 }), {
      firstResponseMs: 1_000,
      idleMs: 2_000,
      totalMs: 3_000,
    })
    assert.deepEqual(resolveTimeoutPolicy({ timeoutPolicy: { firstResponseMs: 10, idleMs: 20, totalMs: 30 } }), {
      firstResponseMs: 10,
      idleMs: 20,
      totalMs: 30,
    })
    assert.deepEqual(resolveTimeoutPolicy({ timeouts: { idleMs: 20 } }), {
      firstResponseMs: 30_000,
      idleMs: 20,
      totalMs: 300_000,
    })
    assert.deepEqual(resolveTimeoutPolicy({ timeoutMs: { firstResponseMs: 10, idleMs: 20, totalMs: 30 } }), {
      firstResponseMs: 10,
      idleMs: 20,
      totalMs: 30,
    })
  })

  it('gives top-level fields precedence over grouped fields over legacy timeoutMs', () => {
    assert.deepEqual(resolveTimeoutPolicy({
      timeoutMs: 5,
      timeoutPolicy: { firstResponseMs: 10, idleMs: 20, totalMs: 30 },
      idleMs: 99,
    }), {
      firstResponseMs: 10,
      idleMs: 99,
      totalMs: 30,
    })
  })

  it('ignores unusable values instead of disabling timeouts', () => {
    assert.deepEqual(resolveTimeoutPolicy({
      timeoutMs: 0,
      firstResponseMs: -5,
      idleMs: 'nope',
      totalMs: Number.NaN,
    }), {
      firstResponseMs: 30_000,
      idleMs: 45_000,
      totalMs: 300_000,
    })
  })

  it('names each timeout kind explicitly (and still contains 超时)', () => {
    assert.match(timeoutErrorMessage('first-response', { firstResponseMs: 30_000 }), /首响应超时.*30 秒/)
    assert.match(timeoutErrorMessage('idle', { idleMs: 45_000 }), /生成停滞超时.*45 秒/)
    assert.match(timeoutErrorMessage('total', { totalMs: 300_000 }), /总预算超时.*300 秒/)
    assert.match(timeoutErrorMessage('aborted', {}), /超时/)
    // Tiny test/debug budgets stay readable instead of becoming "0 秒".
    assert.match(timeoutErrorMessage('first-response', { firstResponseMs: 60 }), /60 毫秒/)
  })
})

describe('streamProvider dynamic timeouts', () => {
  it('reports a first-response timeout when the upstream never answers', async () => {
    const startedAt = Date.now()
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      // Deliberately ignores AbortSignal: the policy must still return.
      fetchImpl: () => new Promise(() => {}),
      firstResponseMs: 60,
      idleMs: 500,
      totalMs: 2_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'first-response')
    assert.match(result.error, /首响应超时/)
    assert.equal(result.aborted, false)
    assert.equal(result.apiError, true)
    assert.equal(result.fatal, true)
    assert.ok(Date.now() - startedAt < 1_500, 'first-response timeout should fire quickly')
  })

  it('does not treat SSE headers alone as the first effective response', async () => {
    const empty = new Response(new ReadableStream({ start() {} }), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
    const startedAt = Date.now()
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => empty,
      firstResponseMs: 70,
      idleMs: 1_500,
      totalMs: 5_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'first-response')
    assert.match(result.error, /首响应超时/)
    assert.ok(Date.now() - startedAt < 1_200, 'must fire on first-response, well before the idle budget')
  })

  it('ignores SSE keep-alive comments when waiting for effective output', async () => {
    // `: ping` frames keep the socket warm but carry no model output; they must
    // not satisfy the first-response deadline or reset the idle timer forever.
    const pings = Array.from({ length: 40 }, (_, index) => ({
      wait: index === 0 ? 0 : 20,
      raw: ': keep-alive\n\n',
    }))
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseFromSteps(pings, { keepOpen: true }),
      firstResponseMs: 90,
      idleMs: 1_000,
      totalMs: 3_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'first-response')
    assert.match(result.error, /首响应超时/)
  })

  it('reports a stagnation timeout after output stops', async () => {
    const deltas = []
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseFromSteps([
        { data: delta({ content: '开头' }) },
      ], { keepOpen: true }),
      onDelta: (text) => deltas.push(text),
      firstResponseMs: 500,
      idleMs: 80,
      totalMs: 3_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'idle')
    assert.match(result.error, /生成停滞超时/)
    assert.deepEqual(deltas, ['开头'], 'already streamed text stays streamed')
    assert.ok(result.ms >= 60 && result.ms < 1_500, `idle timeout fired at ${result.ms}ms`)
  })

  it('keeps a healthy long stream alive while data keeps arriving', async () => {
    // 16 frames, ~30ms apart: the stream runs ~450ms, longer than both the
    // first-response budget (120ms) and the idle budget (200ms), and longer
    // than the legacy 100ms timeoutMs passed alongside. This is the PPT case:
    // data kept arriving, so the request must not be cut.
    const steps = Array.from({ length: 16 }, (_, index) => ({
      wait: index === 0 ? 0 : 30,
      data: delta({ content: `片${index}|` }),
    }))
    steps.push({ wait: 0, raw: 'data: [DONE]\n\n' })
    const startedAt = Date.now()
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseFromSteps(steps),
      timeoutMs: 100,
      firstResponseMs: 120,
      idleMs: 200,
      totalMs: 3_000,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, Array.from({ length: 16 }, (_, index) => `片${index}|`).join(''))
    assert.ok(Date.now() - startedAt >= 400, 'the stream really did run past the old fixed cap')
  })

  it('applies progress resets to a provider that ignores stream:true and returns plain JSON', async () => {
    const payload = '{"choices":[{"message":{"content":"慢慢来"}}]}'
    const parts = payload.match(/.{1,6}/gu)
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => timedBody(parts, { every: 40 }),
      firstResponseMs: 150,
      idleMs: 200,
      totalMs: 3_000,
    })
    // ~320ms of plain JSON arriving chunk by chunk, longer than both budgets.
    assert.equal(result.ok, true)
    assert.equal(result.text, '慢慢来')
  })

  it('resets the idle timer on reasoning progress', async () => {
    const steps = Array.from({ length: 9 }, (_, index) => ({
      wait: index === 0 ? 0 : 30,
      data: delta({ reasoning_content: `想${index}` }),
    }))
    steps.push({ wait: 0, data: delta({ content: '答案' }) }, { wait: 0, raw: 'data: [DONE]\n\n' })
    const reasoning = []
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseFromSteps(steps),
      onReasoning: (text) => reasoning.push(text),
      firstResponseMs: 200,
      idleMs: 160,
      totalMs: 3_000,
    })
    // ~240ms of reasoning frames, longer than idleMs, with gaps of only 30ms.
    assert.equal(result.ok, true)
    assert.equal(result.text, '答案')
    assert.equal(reasoning.join(''), Array.from({ length: 9 }, (_, index) => `想${index}`).join(''))
    assert.match(result.reasoning, /想0/)
  })

  it('enforces the total budget even while chunks keep flowing', async () => {
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => tickingSse({ every: 25, maxFrames: 80 }),
      firstResponseMs: 500,
      idleMs: 1_000,
      totalMs: 180,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'total')
    assert.match(result.error, /总预算超时/)
    assert.ok(result.ms >= 140 && result.ms < 1_500, `total budget fired at ${result.ms}ms`)
  })

  it('keeps legacy timeoutMs alone as a fixed whole-request cap', async () => {
    // Backward compatibility: timeoutMs without granular options means one cap
    // for all three deadlines, i.e. the old behavior.
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => tickingSse({ every: 20, maxFrames: 60 }),
      timeoutMs: 120,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.match(result.error, /超时/)
    assert.ok(result.ms >= 100 && result.ms < 1_500, `legacy cap fired at ${result.ms}ms`)
  })

  it('gives every tool hop a fresh policy and does not charge tool execution time', async () => {
    let hop = 0
    let toolCalls = 0
    const tool = {
      type: 'function',
      function: {
        name: 'read',
        description: 'Read a file',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
    }
    const fetchImpl = async () => {
      hop += 1
      if (hop === 1) {
        // Tool-call argument deltas arrive 40ms apart (~100ms in total), longer
        // than the idle gap would allow if only content counted as progress.
        return sseFromSteps([
          { data: delta({ tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'read', arguments: '{"file_path":' } }] }) },
          { wait: 40, data: delta({ tool_calls: [{ index: 0, function: { arguments: '"a.md"}' } }] }) },
          { wait: 40, data: delta({ tool_calls: [{ index: 0, function: { arguments: '' } }] }) },
          { wait: 20, data: { choices: [{ finish_reason: 'tool_calls', delta: {} }] } },
          { wait: 0, raw: 'data: [DONE]\n\n' },
        ])
      }
      // Hop 2's first data arrives 110ms after its request and only after hop 1
      // + the tool ran for well over every per-hop budget, proving the timer
      // restarted for this hop instead of measuring the whole seat call.
      return sseFromSteps([
        { wait: 110, data: delta({ content: '完成' }) },
        { wait: 0, raw: 'data: [DONE]\n\n' },
      ])
    }
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      tools: [tool],
      maxToolRounds: 2,
      fetchImpl,
      toolExecutor: async () => {
        toolCalls += 1
        await wait(260) // longer than both the idle and first-response budgets
        return { text: '文件内容' }
      },
      firstResponseMs: 200,
      idleMs: 180,
      totalMs: 3_000,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '完成')
    assert.equal(toolCalls, 1)
    assert.equal(hop, 2)
  })

  it('lets an external stop win over timeout classification', async () => {
    const controller = new AbortController()
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('upstream aborted')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
        setTimeout(() => controller.abort(), 10)
      }),
      firstResponseMs: 500,
      idleMs: 500,
      totalMs: 2_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.aborted, true)
    assert.equal(result.errorKind, 'aborted')
    assert.doesNotMatch(result.error, /超时/)
    assert.equal(result.timeoutKind, undefined)
  })
})

describe('callProvider dynamic timeouts (non-stream)', () => {
  it('reports a first-response timeout when fetch never settles', async () => {
    const startedAt = Date.now()
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: () => new Promise(() => {}),
      firstResponseMs: 60,
      idleMs: 500,
      totalMs: 2_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'first-response')
    assert.match(result.error, /首响应超时/)
    assert.equal(result.aborted, false)
    assert.ok(Date.now() - startedAt < 1_500)
  })

  it('does not treat non-stream response headers (with no body yet) as the first response', async () => {
    // A relay that flushes 200 headers and then stalls before any body byte:
    // first-response governs until real output, not idle (which only starts
    // once the body begins).
    const silentBody = timedBody([], { keepOpen: true })
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => silentBody,
      firstResponseMs: 80,
      idleMs: 1_000,
      totalMs: 3_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'first-response')
    assert.match(result.error, /首响应超时/)
  })

  it('reports a stagnation timeout when the response body starts and then stalls', async () => {
    const body = timedBody(['{"choices":'], { keepOpen: true })
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => body,
      firstResponseMs: 500,
      idleMs: 80,
      totalMs: 3_000,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'idle')
    assert.match(result.error, /生成停滞超时/)
    assert.ok(result.ms >= 60 && result.ms < 1_500, `idle timeout fired at ${result.ms}ms`)
  })

  it('enforces the total budget while the body is still flowing', async () => {
    const chunks = Array.from({ length: 80 }, () => ' ')
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => timedBody(chunks, { every: 20 }),
      firstResponseMs: 500,
      idleMs: 1_000,
      totalMs: 160,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.equal(result.timeoutKind, 'total')
    assert.match(result.error, /总预算超时/)
    assert.ok(result.ms >= 120 && result.ms < 1_500, `total budget fired at ${result.ms}ms`)
  })

  it('lets a slow, steadily progressing non-stream body finish', async () => {
    const payload = '{"choices":[{"message":{"content":"慢慢来"}}]}'
    const parts = payload.match(/.{1,6}/gu)
    assert.ok(parts.length >= 6)
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => timedBody(parts, { every: 40 }),
      // ~8 parts * 40ms = ~320ms, longer than both firstResponse and idle.
      firstResponseMs: 150,
      idleMs: 200,
      totalMs: 3_000,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '慢慢来')
  })

  it('keeps legacy timeoutMs alone as the single deadline', async () => {
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: hangingFetch(),
      timeoutMs: 30,
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'timeout')
    assert.match(result.error, /超时/)
    assert.ok(result.ms < 1_500)
  })

  it('gives every non-stream tool hop a fresh policy and excludes tool execution time', async () => {
    let hop = 0
    let toolCalls = 0
    const tool = {
      type: 'function',
      function: {
        name: 'read',
        description: 'Read a file',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
    }
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      tools: [tool],
      maxToolRounds: 2,
      fetchImpl: async () => {
        hop += 1
        if (hop === 2) await wait(110) // fresh first-response budget for hop 2
        return new Response(JSON.stringify(hop === 1
          ? {
            choices: [{
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }],
              },
            }],
          }
          : { choices: [{ message: { role: 'assistant', content: '完成' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
      toolExecutor: async () => {
        toolCalls += 1
        await wait(260) // longer than both per-hop budgets
        return { text: '文件内容' }
      },
      firstResponseMs: 200,
      idleMs: 180,
      totalMs: 3_000,
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '完成')
    assert.equal(toolCalls, 1)
    assert.equal(hop, 2)
  })
})

describe('request wrappers forward the timeout policy', () => {
  it('ask and askStream pass granular and grouped options through to the provider', async () => {
    const roster = [seat('a', 'A')]
    const messages = [{ role: 'user', content: 'hi' }]
    const asked = await ask({
      roster,
      targets: ['a'],
      messages,
      fetchImpl: hangingFetch(),
      firstResponseMs: 40,
      idleMs: 500,
      totalMs: 2_000,
    })
    assert.equal(asked.ok, true)
    assert.equal(asked.results.length, 1)
    assert.equal(asked.results[0].ok, false)
    assert.equal(asked.results[0].errorKind, 'timeout')
    assert.equal(asked.results[0].timeoutKind, 'first-response')

    const events = []
    await askStream({
      roster,
      targets: ['a'],
      messages,
      fetchImpl: hangingFetch(),
      timeoutPolicy: { firstResponseMs: 40, idleMs: 500, totalMs: 2_000 },
      emit: (event) => events.push(event),
    })
    const seatDone = events.find((event) => event.type === 'seat-done')
    assert.ok(seatDone, 'seat-done missing')
    assert.equal(seatDone.result.errorKind, 'timeout')
    assert.equal(seatDone.result.timeoutKind, 'first-response')
    assert.match(seatDone.result.error, /首响应超时/)
    assert.ok(events.some((event) => event.type === 'all-done'))
  })
})
