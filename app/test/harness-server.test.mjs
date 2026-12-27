import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp } from '../src/server.js'
import { createConfigStore } from '../src/config.js'

const json = (value) => new Response(JSON.stringify(value), {
  status: 200,
  headers: { 'content-type': 'application/json' },
})

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Reject if `promise` takes longer than `ms`, clearing the timer on settlement. */
async function withTimeout(promise, ms, message) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function parseEvents(text) {
  return text
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5).trim()))
}

/**
 * Read an SSE response incrementally: `waitForEvent(type)` resolves as soon as
 * an event of that type arrives and `finish()` returns everything after the
 * stream ended. Keeps one reader pump so aborts don't leave unhandled reads.
 */
function openSse(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let done = false
  const waiters = []
  const settleWaiters = () => {
    const events = parseEvents(text)
    for (const waiter of [...waiters]) {
      const found = events.find((event) => event.type === waiter.type)
      if (!found) continue
      waiters.splice(waiters.indexOf(waiter), 1)
      clearTimeout(waiter.timer)
      waiter.resolve(found)
    }
  }
  const pump = (async () => {
    try {
      while (true) {
        const { value, done: ended } = await reader.read()
        if (ended) break
        text += decoder.decode(value, { stream: true })
        settleWaiters()
      }
    } catch {
      /* client aborted the response: the pump simply ends */
    } finally {
      done = true
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error(`stream ended before ${waiter.type}; got: ${text}`))
      }
    }
  })()
  const waitForEvent = (type, timeoutMs = 5_000) => {
    const found = parseEvents(text).find((event) => event.type === type)
    if (found) return Promise.resolve(found)
    if (done) return Promise.reject(new Error(`stream ended before ${type}; got: ${text}`))
    return new Promise((resolve, reject) => {
      const waiter = {
        type,
        resolve,
        reject,
        timer: setTimeout(() => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(new Error(`timed out waiting for ${type}; got: ${text}`))
        }, timeoutMs),
      }
      waiters.push(waiter)
    })
  }
  const finish = async () => {
    await pump
    return parseEvents(text)
  }
  const cancel = () => reader.cancel().catch(() => {})
  return { waitForEvent, finish, cancel }
}

/** Resolve when the engine's AbortSignal fires (or after a safety timeout). */
function waitForAbort(signal) {
  return new Promise((resolve) => {
    if (!signal || signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(resolve, 5_000)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

const lookupTool = {
  type: 'function',
  function: {
    name: 'lookup',
    description: 'Look something up',
    parameters: { type: 'object', properties: { q: { type: 'string' } } },
  },
}

describe('server harness bridge integration', () => {
  let app
  let base
  let dir
  let providerBodies
  const bridgeUrl = 'http://127.0.0.1:9/roundtable-ai/harness-bridge'

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-harness-server-'))
    createConfigStore(join(dir, 'config.json')).write([{
      id: 'mock',
      label: 'Mock',
      color: '#4d6bfe',
      endpoint: 'https://provider.test/v1/chat/completions',
      model: 'mock-model',
      key: 'sk-test',
    }])
    providerBodies = []
    const fetchImpl = async (url, init) => {
      if (String(url) === bridgeUrl) {
        const body = JSON.parse(init.body)
        return json({
          ok: true,
          results: body.calls.map((call) => ({
            callId: call.id,
            isError: false,
            text: `bridge result for ${call.name}`,
          })),
        })
      }
      const body = JSON.parse(init.body)
      providerBodies.push(body)
      if (providerBodies.length === 1) {
        return json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }],
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        })
      }
      return json({
        choices: [{ message: { role: 'assistant', content: 'final after tool' } }],
        usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
      })
    }
    app = createApp({ dataDir: dir, fetchImpl })
    const started = await app.start(0)
    base = started.url
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('advertises the harness bridge capability', async () => {
    const data = await (await fetch(`${base}/api/status`)).json()
    assert.ok(data.capabilities.includes('harness-tools'))
  })

  it('runs a tool-enabled /api/ask through the provided bridge', async () => {
    const response = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'hi' }],
        harnessBridge: {
          url: bridgeUrl,
          token: 't'.repeat(32),
          tools: [lookupTool],
          maxCalls: 3,
          maxToolRounds: 2,
        },
      }),
    })
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.equal(data.results[0].text, 'final after tool')
    assert.equal(data.results[0].usage.input, 30)
    assert.equal(data.results[0].usage.output, 7)
    assert.equal(data.results[0].usage.total, 37)
    assert.equal(data.results[0].toolCalls, 1)
    assert.equal(providerBodies[0].tools.length, 1)
    assert.equal(providerBodies[1].messages.at(-1).role, 'tool')
    assert.equal(providerBodies[1].messages.at(-1).content, 'bridge result for lookup')
  })
})

describe('server run abort', () => {
  let app
  let base
  let dir
  const streams = []

  const startStream = (body) => fetch(`${base}/api/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  const postAbort = (runId) => fetch(`${base}/api/runs/abort`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId }),
  })

  const peerBody = (question = 'hi') => ({
    question,
    messages: [{ role: 'user', content: question }],
    targets: ['mock'],
  })

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-abort-server-'))
    createConfigStore(join(dir, 'config.json')).write([{
      id: 'mock',
      label: 'Mock',
      color: '#4d6bfe',
      endpoint: 'https://provider.test/v1/chat/completions',
      model: 'mock-model',
      key: 'sk-test',
    }])
    // Test doubles for the project/debate engines: they follow the same signal
    // contract (request.signal, resolve normally on stop, emit stopped events)
    // without calling a real provider. `__quick__` completes immediately so
    // normal-finish cleanup can be exercised too.
    const runProjectStream = async (request) => {
      streams.push({ architecture: 'project', request })
      const gate = request.resume && request.resume.gate
      if (gate && !request.clarifyAnswers) {
        // Mirror project.js: the awaiting-user checkpoint is written before the
        // project-question event, so the server can persist the gate.
        request.onCheckpoint?.({ phase: 'awaiting-user', gate })
        request.emit({ type: 'project-question', gate, usage: null, context: null })
        return { awaitingUser: true }
      }
      request.emit({
        type: 'project-start',
        lead: { id: 'mock', label: 'Mock', model: 'mock-model' },
        workers: [],
      })
      if (request.question === '__quick__') {
        request.emit({ type: 'all-done', mode: 'project' })
        return undefined
      }
      await waitForAbort(request.signal)
      request.emit({
        type: 'project-aborted',
        stopped: true,
        failure: null,
        failures: [],
        failedMembers: [],
        report: '**本轮已由用户停止。**',
        leadId: 'mock',
        leadLabel: 'Mock',
        leadModel: 'mock-model',
        usage: null,
      })
      request.emit({ type: 'all-done', mode: 'project', stopped: true })
      return undefined
    }
    const runDebateStream = async (request) => {
      streams.push({ architecture: 'debate', request })
      request.emit({ type: 'round-start', mode: 'sequential', seats: [] })
      if (request.question === '__quick__') {
        request.emit({ type: 'all-done', results: [], mode: 'sequential' })
        return
      }
      await waitForAbort(request.signal)
      request.emit({ type: 'all-done', results: [], mode: 'sequential', stopped: true })
    }
    app = createApp({
      dataDir: dir,
      fetchImpl: async () => {
        throw new Error('abort tests never call a provider')
      },
      runProjectStream,
      runDebateStream,
    })
    base = (await app.start(0)).url
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('emits run-start for peer/debate and stops the engine through POST /api/runs/abort', async () => {
    const sse = openSse(await startStream(peerBody('停止这一轮')))
    const start = await sse.waitForEvent('run-start')
    assert.match(start.runId, /^run_[a-z0-9]+$/)
    assert.equal(start.resumed, undefined)
    await sse.waitForEvent('round-start')

    const response = await postAbort(start.runId)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, stopped: true, runId: start.runId })

    const events = await sse.finish()
    assert.ok(!events.some((event) => event.type === 'failed'), 'a user stop is not a failure')
    const done = events.find((event) => event.type === 'all-done')
    assert.equal(done.stopped, true)
    assert.ok(events.some((event) => event.type === 'run-start' && event.runId === start.runId))

    const call = streams.at(-1)
    assert.equal(call.architecture, 'debate')
    assert.ok(call.request.signal instanceof AbortSignal)
    assert.equal(call.request.signal.aborted, true)

    // Once the stream ended, the runId is no longer abortable.
    const again = await postAbort(start.runId)
    assert.equal(again.status, 404)
    assert.equal((await again.json()).ok, false)
  })

  it('passes signal to project runs, aborts them, and records a stopped checkpoint', async () => {
    const sse = openSse(await startStream({
      architecture: 'project',
      question: '做一个任务',
      leadId: 'mock',
      targets: ['mock'],
      messages: [{ role: 'user', content: '做一个任务' }],
    }))
    const start = await sse.waitForEvent('run-start')
    assert.equal(start.resumed, false)
    await sse.waitForEvent('project-start')

    const response = await postAbort(start.runId)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, stopped: true, runId: start.runId })

    const events = await sse.finish()
    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.equal(aborted.stopped, true)
    assert.equal(aborted.failure, null)
    assert.ok(!events.some((event) => event.type === 'failed'))
    assert.ok(!events.some((event) => event.type === 'project-direct'))

    const call = streams.at(-1)
    assert.equal(call.architecture, 'project')
    assert.equal(call.request.signal.aborted, true)
    const checkpoint = JSON.parse(readFileSync(join(dir, 'runs', `${start.runId}.json`), 'utf8'))
    assert.equal(checkpoint.status, 'stopped')
    assert.equal(checkpoint.stopped, true)
    assert.equal(checkpoint.phase, 'done')

    assert.equal((await postAbort(start.runId)).status, 404)
  })

  it('finishes resume/awaiting-user runs normally without aborting and clears activeRuns', async () => {
    const runId = 'run_await01'
    const gate = {
      id: 'gate_1',
      createdAt: 1_700_000_000_000,
      questions: [{ id: 'env', title: '部署环境选哪一个？', blocking: true, required: true, options: [] }],
    }
    mkdirSync(join(dir, 'runs'), { recursive: true })
    writeFileSync(join(dir, 'runs', `${runId}.json`), JSON.stringify({
      runId,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      status: 'awaiting-user',
      architecture: 'project',
      question: '继续这个任务',
      leadId: 'mock',
      tasks: [],
      results: {},
      phase: 'awaiting-user',
      gate,
    }), 'utf8')

    const sse = openSse(await startStream({
      architecture: 'project',
      resumeRunId: runId,
      question: '继续这个任务',
      leadId: 'mock',
      targets: ['mock'],
      messages: [{ role: 'user', content: '继续这个任务' }],
    }))
    const start = await sse.waitForEvent('run-start')
    assert.equal(start.runId, runId)
    assert.equal(start.resumed, true)
    const question = await sse.waitForEvent('project-question')
    assert.deepEqual(question.gate, gate)

    const events = await sse.finish()
    assert.ok(events.some((event) => event.type === 'project-question'))
    assert.ok(!events.some((event) => event.type === 'project-aborted'))

    const call = streams.at(-1)
    assert.equal(call.architecture, 'project')
    assert.equal(call.request.resume.runId, runId)
    assert.equal(call.request.signal.aborted, false, 'an awaiting-user finish must not abort the signal')

    const checkpoint = JSON.parse(readFileSync(join(dir, 'runs', `${runId}.json`), 'utf8'))
    assert.equal(checkpoint.status, 'awaiting-user')
    assert.equal(checkpoint.phase, 'awaiting-user')
    assert.deepEqual(checkpoint.gate, gate)

    // activeRuns was cleaned up, so the finished run cannot be aborted.
    const abort = await postAbort(runId)
    assert.equal(abort.status, 404)
  })

  it('clears activeRuns when a stream completes normally', async () => {
    const sse = openSse(await startStream(peerBody('__quick__')))
    const start = await sse.waitForEvent('run-start')
    const events = await sse.finish()
    assert.deepEqual(events.map((event) => event.type), ['run-start', 'round-start', 'all-done'])
    assert.ok(!events.some((event) => event.stopped === true))
    assert.equal((await postAbort(start.runId)).status, 404)
  })

  it('aborts the engine when the client disconnects', async () => {
    const client = new AbortController()
    const response = await fetch(`${base}/api/ask/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(peerBody('断开连接')),
      signal: client.signal,
    })
    const sse = openSse(response)
    const start = await sse.waitForEvent('run-start')
    await sse.waitForEvent('round-start')
    client.abort()

    const deadline = Date.now() + 3_000
    while (Date.now() < deadline && !streams.at(-1).request.signal.aborted) await delay(25)
    assert.equal(streams.at(-1).request.signal.aborted, true, 'res close aborts the run signal')

    let status = 0
    const cleanupDeadline = Date.now() + 3_000
    while (Date.now() < cleanupDeadline) {
      const abort = await postAbort(start.runId)
      status = abort.status
      if (status === 404) break
      await delay(25)
    }
    assert.equal(status, 404, 'activeRuns is cleaned after the client goes away')
  })

  it('validates abort requests', async () => {
    const unknown = await postAbort('run_missing')
    assert.equal(unknown.status, 404)
    assert.equal((await unknown.json()).ok, false)

    const missing = await fetch(`${base}/api/runs/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(missing.status, 400)
    assert.match((await missing.json()).error, /缺少 runId/)

    const invalid = await fetch(`${base}/api/runs/abort`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not-json',
    })
    assert.equal(invalid.status, 400)

    const get = await fetch(`${base}/api/runs/abort`)
    assert.equal(get.status, 405)
  })
})

describe('server real project stop (integration)', () => {
  let app
  let base
  let dir

  const startStream = (body) => fetch(`${base}/api/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  const postAbort = (runId) => fetch(`${base}/api/runs/abort`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId }),
  })

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-real-stop-'))
    createConfigStore(join(dir, 'config.json')).write([
      {
        id: 'lead',
        label: 'Lead',
        color: '#4d6bfe',
        endpoint: 'https://provider.test/v1/chat/completions',
        model: 'lead-model',
        key: 'sk-test',
      },
      {
        id: 'worker',
        label: 'Worker',
        color: '#00aa88',
        endpoint: 'https://provider.test/v1/chat/completions',
        model: 'worker-model',
        key: 'sk-test',
      },
      {
        id: 'extra',
        label: 'Extra',
        color: '#aa6600',
        endpoint: 'https://provider.test/v1/chat/completions',
        model: 'extra-model',
        key: 'sk-test',
      },
    ])
    // Every provider call hangs until its AbortSignal fires: the lead's planning
    // call is in flight when the user stops, and the real project engine must
    // resolve with a stopped report (not throw/fail).
    const fetchImpl = (url, init) => new Promise((resolve, reject) => {
      const signal = init && init.signal
      const abort = () => reject(Object.assign(new Error('upstream aborted'), { name: 'AbortError' }))
      if (signal && signal.aborted) abort()
      else if (signal) signal.addEventListener('abort', abort, { once: true })
    })
    app = createApp({ dataDir: dir, fetchImpl, timeoutMs: 30_000 })
    base = (await app.start(0)).url
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('stops a real project run whose model call is still in flight', async () => {
    const response = await startStream({
      architecture: 'project',
      question: '帮我做一个季度营收分析报告',
      leadId: 'lead',
      targets: ['lead', 'worker'],
      messages: [{ role: 'user', content: '帮我做一个季度营收分析报告' }],
    })
    assert.equal(response.status, 200)
    const sse = openSse(response)
    try {
      const start = await sse.waitForEvent('run-start', 10_000)
      assert.match(start.runId, /^run_[a-z0-9]+$/)
      await sse.waitForEvent('project-start', 10_000)
      // Let the lead's planning call reach the (hanging) provider.
      await delay(150)

      const abortResponse = await postAbort(start.runId)
      assert.equal(abortResponse.status, 200)
      assert.deepEqual(await abortResponse.json(), { ok: true, stopped: true, runId: start.runId })

      const events = await withTimeout(sse.finish(), 10_000, 'real project stream did not end after abort')
      const types = events.map((event) => event.type)
      assert.ok(types.includes('project-aborted'), `events: ${types.join(', ')}`)
      assert.ok(!types.includes('failed'), `no failed event: ${types.join(', ')}`)
      assert.ok(!types.includes('project-direct'), `no failed direct event: ${types.join(', ')}`)
      const aborted = events.find((event) => event.type === 'project-aborted')
      assert.equal(aborted.stopped, true)
      assert.equal(aborted.failure, null)
      assert.match(aborted.report, /用户停止/)
      const done = events.find((event) => event.type === 'all-done')
      assert.equal(done.stopped, true)

      const checkpoint = JSON.parse(readFileSync(join(dir, 'runs', `${start.runId}.json`), 'utf8'))
      assert.equal(checkpoint.status, 'stopped')
      assert.equal(checkpoint.stopped, true)
      assert.equal(checkpoint.phase, 'done')

      const again = await postAbort(start.runId)
      assert.equal(again.status, 404)
    } finally {
      await sse.cancel()
    }
  })

  it('stops a real 2-seat peer stream whose seat is still generating', async () => {
    const response = await startStream({
      architecture: 'peer',
      question: '两座位同伴停止',
      targets: ['lead', 'worker'],
      messages: [{ role: 'user', content: '两座位同伴停止' }],
    })
    assert.equal(response.status, 200)
    const sse = openSse(response)
    try {
      const start = await sse.waitForEvent('run-start', 10_000)
      await sse.waitForEvent('round-start', 10_000)
      await sse.waitForEvent('seat-start', 10_000)
      await delay(100)

      const abortResponse = await postAbort(start.runId)
      assert.equal(abortResponse.status, 200)
      assert.deepEqual(await abortResponse.json(), { ok: true, stopped: true, runId: start.runId })

      const events = await withTimeout(sse.finish(), 10_000, 'real peer stream did not end after abort')
      const types = events.map((event) => event.type)
      assert.ok(!types.includes('failed'), `no failed event: ${types.join(', ')}`)
      const done = events.find((event) => event.type === 'all-done')
      assert.ok(done, `all-done emitted: ${types.join(', ')}`)
      assert.equal(done.stopped, true)
      const seatDones = events.filter((event) => event.type === 'seat-done')
      assert.ok(seatDones.length >= 1, 'the in-flight seat reports a seat-done')
      assert.ok(seatDones.every((event) => event.result && event.result.aborted === true), 'in-flight seats are aborted')
      assert.equal((await postAbort(start.runId)).status, 404)
    } finally {
      await sse.cancel()
    }
  })

  it('stops a real 3-seat debate before host synthesis starts', async () => {
    const response = await startStream({
      architecture: 'peer',
      question: '三座位辩论停止',
      targets: ['lead', 'worker', 'extra'],
      messages: [{ role: 'user', content: '三座位辩论停止' }],
    })
    assert.equal(response.status, 200)
    const sse = openSse(response)
    try {
      const start = await sse.waitForEvent('run-start', 10_000)
      const roundStart = await sse.waitForEvent('round-start', 10_000)
      assert.equal(roundStart.host && roundStart.host.id, 'lead')
      await sse.waitForEvent('seat-start', 10_000)
      await delay(100)

      const abortResponse = await postAbort(start.runId)
      assert.equal(abortResponse.status, 200)

      const events = await withTimeout(sse.finish(), 10_000, 'real debate stream did not end after abort')
      const types = events.map((event) => event.type)
      assert.ok(!types.includes('failed'), `no failed event: ${types.join(', ')}`)
      assert.ok(!types.includes('host-start'), `host must not start after a stop: ${types.join(', ')}`)
      assert.ok(!types.includes('host-done'), `no host-done after a stop: ${types.join(', ')}`)
      const done = events.find((event) => event.type === 'all-done')
      assert.ok(done, `all-done emitted: ${types.join(', ')}`)
      assert.equal(done.stopped, true)
      const seatDones = events.filter((event) => event.type === 'seat-done')
      assert.ok(seatDones.length >= 1, 'the in-flight debater reports a seat-done')
      assert.ok(seatDones.every((event) => event.result && event.result.aborted === true), 'in-flight debaters are aborted')
      assert.equal((await postAbort(start.runId)).status, 404)
    } finally {
      await sse.cancel()
    }
  })
})
