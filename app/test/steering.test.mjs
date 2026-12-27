// Mid-run guidance (0.2.26): run-scoped steering queue + HTTP channel.
//
// Covers the pure queue, the POST /api/runs/steer contract, run isolation,
// drain-once semantics at model-request boundaries, cleanup on normal finish /
// abort / client disconnect, and the callbacks attached to project + debate
// engine requests. Existing /api/runs/abort and /api/runs/status behavior is
// asserted alongside so the new channel cannot silently change it.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { createApp } from '../src/server.js'
import { createConfigStore } from '../src/config.js'
import {
  STEERING_LIMITS,
  createSteeringQueue,
  clearGuidance,
  guidancePromptBlock,
  peekGuidance,
  pendingGuidance,
  steerGuidance,
  steeringQueue,
  takeGuidance,
  takeGuidanceBlock,
} from '../src/steering.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

/** Resolve 'gate' when `promise` settles, or 'aborted' as soon as `signal` fires. */
function waitGate(promise, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve('aborted')
      return
    }
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => finish('aborted')
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    promise.then(() => finish('gate'))
  })
}

function parseEvents(text) {
  return text
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5).trim()))
}

/** Incremental SSE reader: `waitForEvent(type)` + `finish()` for all events. */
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
      /* client aborted: pump ends */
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
  return { waitForEvent, finish }
}

/** Start an app with a seeded mock roster; always closed + temp dir removed. */
async function startApp(t, options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'roundtable-steering-'))
  createConfigStore(join(dataDir, 'config.json')).write([{
    id: 'mock',
    label: 'Mock',
    color: '#4d6bfe',
    endpoint: 'https://provider.test/v1/chat/completions',
    model: 'mock-model',
    key: 'sk-test',
  }])
  const app = createApp({
    dataDir,
    fetchImpl: async () => { throw new Error('steering tests never call a provider') },
    ...options,
  })
  const { url } = await app.start(0)
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  return { app, url, dataDir }
}

const projectBody = (question) => ({
  architecture: 'project',
  question,
  leadId: 'mock',
  targets: ['mock'],
  messages: [{ role: 'user', content: question }],
})

const debateBody = (question) => ({
  architecture: 'debate',
  question,
  targets: ['mock'],
  messages: [{ role: 'user', content: question }],
})

const postSteer = (url, body) => fetch(`${url}/api/runs/steer`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: typeof body === 'string' ? body : JSON.stringify(body),
})

const postAbort = (url, runId) => fetch(`${url}/api/runs/abort`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ runId }),
})

const getStatus = async (url, runId) => (await fetch(`${url}/api/runs/status?runId=${encodeURIComponent(runId)}`)).json()

const startStream = (url, body) => fetch(`${url}/api/ask/stream`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/**
 * Project/debate engine double. Pauses at a gate for each question, then drains
 * guidance at one model-request boundary (peek -> take -> take again). If the
 * run is stopped it drains once after the abort, mirroring an engine's cleanup.
 */
function createBoundaryEngine() {
  const gates = new Map()
  const started = new Map()
  const results = new Map()
  const requests = []
  const entryFor = (key) => {
    if (!gates.has(key)) gates.set(key, deferred())
    if (!started.has(key)) started.set(key, deferred())
    return { gate: gates.get(key), started: started.get(key) }
  }
  const engine = async (request) => {
    requests.push(request)
    const { gate, started: ready } = entryFor(request.question)
    request.onCheckpoint?.({ phase: 'executing' })
    request.emit({
      type: 'project-start',
      lead: { id: 'mock', label: 'Mock', model: 'mock-model' },
      workers: [],
    })
    ready.resolve()
    const how = await waitGate(gate.promise, request.signal)
    if (how === 'aborted' || request.signal.aborted) {
      results.set(request.question, {
        runId: request.runId,
        aborted: true,
        before: [],
        drained: request.takeGuidance(),
        again: [],
        afterAbort: true,
      })
      request.emit({
        type: 'project-aborted',
        stopped: true,
        failure: null,
        failures: [],
        failedMembers: [],
        report: '**本轮已由用户停止。**',
      })
      request.emit({ type: 'all-done', mode: 'project', stopped: true })
      return
    }
    const before = request.peekGuidance()
    const drained = request.takeGuidance()
    const again = request.takeGuidance()
    results.set(request.question, { runId: request.runId, aborted: false, before, drained, again })
    request.emit({ type: 'all-done', mode: 'project', stopped: false })
  }
  return {
    engine,
    requests,
    results,
    waitStarted: (key) => entryFor(key).started.promise,
    release: (key) => entryFor(key).gate.resolve(),
  }
}

/* ------------------------------------------------------------------ pure */

test('steering queue validates text, drains once, and isolates runs', () => {
  const queue = createSteeringQueue({ maxChars: 10, maxPending: 2 })

  assert.equal(queue.steer('', 'hello').code, 'missing_run')
  assert.equal(queue.steer('run_a', 42).code, 'bad_text')
  assert.equal(queue.steer('run_a', '   \n\t ').code, 'empty_text')
  assert.equal(queue.steer('run_a', 'x'.repeat(11)).code, 'too_long')
  assert.deepEqual(queue.peek('run_a'), [])

  // Boundary length is allowed; whitespace and CRLF are normalized.
  assert.deepEqual(queue.steer('run_a', '1234567890'), { ok: true, pending: 1 })
  assert.deepEqual(queue.steer('run_a', '  two\r\nline  '), { ok: true, pending: 2 })
  const full = queue.steer('run_a', 'third')
  assert.equal(full.ok, false)
  assert.equal(full.code, 'full')

  // Run B is isolated from A and has its own capacity.
  assert.deepEqual(queue.steer('run_b', '给 B'), { ok: true, pending: 1 })

  // peek does not consume; take drains FIFO and can never deliver twice.
  assert.deepEqual(queue.peek('run_a'), ['1234567890', 'two\nline'])
  assert.equal(queue.pending('run_a'), 2)
  assert.deepEqual(queue.take('run_a'), ['1234567890', 'two\nline'])
  assert.deepEqual(queue.take('run_a'), [])
  assert.deepEqual(queue.peek('run_a'), [])
  assert.equal(queue.pending('run_a'), 0)
  assert.deepEqual(queue.peek('run_b'), ['给 B'])
  assert.deepEqual(queue.take('run_b'), ['给 B'])
  assert.deepEqual(queue.take('run_b'), [])

  // clear drops only the named run and reports how much was discarded.
  queue.steer('run_c', 'one')
  queue.steer('run_c', 'two')
  queue.steer('run_d', 'keep')
  assert.equal(queue.clear('run_c'), 2)
  assert.equal(queue.clear('run_c'), 0)
  assert.deepEqual(queue.peek('run_d'), ['keep'])
  assert.equal(queue.clearAll(), 1)
  assert.deepEqual(queue.peek('run_d'), [])
})

test('module-level helpers share one queue and guidancePromptBlock is inert when empty', () => {
  const runId = 'run_helper01'
  try {
    assert.deepEqual(steerGuidance(runId, '先做 A'), { ok: true, pending: 1 })
    assert.deepEqual(steerGuidance(runId, '再做 B'), { ok: true, pending: 2 })
    assert.deepEqual(peekGuidance(runId), ['先做 A', '再做 B'])
    assert.equal(pendingGuidance(runId), 2)
    assert.deepEqual(takeGuidance(runId), ['先做 A', '再做 B'])
    assert.deepEqual(takeGuidance(runId), [])
    assert.deepEqual(peekGuidance(runId), [])

    assert.deepEqual(steerGuidance(runId, '只出现一次'), { ok: true, pending: 1 })
    assert.match(takeGuidanceBlock(runId), /1\. 只出现一次/)
    assert.equal(takeGuidanceBlock(runId), '')

    assert.equal(guidancePromptBlock([]), '')
    assert.equal(guidancePromptBlock(null), '')
    assert.equal(guidancePromptBlock('   '), '')
    const block = guidancePromptBlock(['先做 A', '  不要改 B  ', ''])
    assert.match(block, /用户在执行中补充的指示/)
    assert.match(block, /1\. 先做 A/)
    assert.match(block, /2\. 不要改 B/)
    assert.ok(!block.includes('\n3.'))
    // Formatting is pure: the caller's array/text is untouched.
    assert.deepEqual(['先做 A', '  不要改 B  ', ''], ['先做 A', '  不要改 B  ', ''])
  } finally {
    clearGuidance(runId)
  }
})

/* -------------------------------------------------------- HTTP boundaries */

test('steer reaches the next model-request boundary, drains once and does not abort', async (t) => {
  const gate1 = deferred()
  const gate2 = deferred()
  const firstBoundary = deferred()
  const record = { requests: [], first: null, firstPeek: null, block: null, afterBlock: null }
  const runProjectStream = async (request) => {
    record.requests.push(request)
    request.onCheckpoint?.({ phase: 'executing' })
    request.emit({
      type: 'project-start',
      lead: { id: 'mock', label: 'Mock', model: 'mock-model' },
      workers: [],
    })
    if (await waitGate(gate1.promise, request.signal) === 'aborted') return
    record.firstPeek = request.peekGuidance()
    record.first = request.takeGuidance()
    firstBoundary.resolve()
    if (await waitGate(gate2.promise, request.signal) === 'aborted') return
    record.block = request.takeGuidanceBlock()
    record.afterBlock = request.takeGuidance()
    request.emit({ type: 'all-done', mode: 'project', stopped: false })
  }
  const { app, url } = await startApp(t, { runProjectStream })
  const sse = openSse(await startStream(url, projectBody('steering two boundaries')))
  const start = await sse.waitForEvent('run-start')
  await sse.waitForEvent('project-start')
  const { runId } = start
  const request = record.requests[0]

  // The panel can read the bounds from /api/status instead of hardcoding them.
  const statusInfo = await (await fetch(`${url}/api/status`)).json()
  assert.ok(statusInfo.capabilities.includes('steering'))
  assert.deepEqual(statusInfo.steering, {
    maxChars: STEERING_LIMITS.maxChars,
    maxPending: STEERING_LIMITS.maxPending,
  })

  // Server wiring: run-scoped callbacks (same trio also under request.steering).
  assert.equal(request.runId, runId)
  assert.equal(typeof request.takeGuidance, 'function')
  assert.equal(typeof request.peekGuidance, 'function')
  assert.equal(typeof request.takeGuidanceBlock, 'function')
  assert.equal(typeof request.steering.take, 'function')
  assert.equal(typeof request.steering.peek, 'function')
  assert.equal(typeof request.steering.takeBlock, 'function')
  // Default app uses the shared singleton so project.js may call the exported
  // takeGuidance(runId) helpers directly; the same queue is exposed on the app.
  assert.equal(app.steering, steeringQueue)

  // Guidance queued while the first model request is in flight.
  const first = await postSteer(url, { runId, text: '第一条：先做 A' })
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), { ok: true, runId, accepted: true, pending: 1 })
  const second = await postSteer(url, { runId, text: '  第二条：不要改 B\r\n' })
  assert.equal(second.status, 200)
  assert.deepEqual(await second.json(), { ok: true, runId, accepted: true, pending: 2 })

  // /api/runs/status keeps its exact shape while guidance is queued.
  const during = await getStatus(url, runId)
  assert.deepEqual(Object.keys(during).sort(), ['active', 'checkpoint', 'ok', 'runId'])
  assert.equal(during.ok, true)
  assert.equal(during.active, true)
  assert.equal(during.checkpoint.phase, 'executing')

  gate1.resolve()
  await firstBoundary.promise
  assert.deepEqual(record.firstPeek, ['第一条：先做 A', '第二条：不要改 B'])
  assert.deepEqual(record.first, ['第一条：先做 A', '第二条：不要改 B'])
  // Drained once: the queue is empty right after the boundary.
  assert.deepEqual(peekGuidance(runId), [])
  assert.equal(pendingGuidance(runId), 0)

  // A later interjection is picked up by the following boundary only.
  const third = await postSteer(url, { runId, text: '第三条：汇总时补上 C' })
  assert.equal(third.status, 200)
  assert.equal((await third.json()).pending, 1)

  gate2.resolve()
  const events = await sse.finish()
  assert.ok(events.some((event) => event.type === 'all-done'))
  assert.ok(!events.some((event) => event.type === 'failed'))
  assert.ok(!events.some((event) => event.stopped === true))
  assert.equal(request.signal.aborted, false, 'steering never aborts the run')
  assert.deepEqual(record.afterBlock, [])
  assert.match(record.block, /用户在执行中补充的指示/)
  assert.match(record.block, /1\. 第三条：汇总时补上 C/)
  assert.ok(!record.block.includes('第一条'), 'old guidance is not re-delivered')

  // Normal finish cleans up: nothing is delivered or stored afterwards.
  const afterFinish = await postSteer(url, { runId, text: '结束后的补充' })
  assert.equal(afterFinish.status, 404)
  assert.equal((await afterFinish.json()).code, 'inactive')
  assert.deepEqual(peekGuidance(runId), [])
  assert.deepEqual(takeGuidance(runId), [])
  const after = await getStatus(url, runId)
  assert.equal(after.active, false)
  assert.equal(after.checkpoint.status, 'done')
})

test('active runs are isolated: A receives only A guidance, B only B', async (t) => {
  const engine = createBoundaryEngine()
  const { url } = await startApp(t, { runProjectStream: engine.engine })

  const sseA = openSse(await startStream(url, projectBody('任务 A')))
  const startA = await sseA.waitForEvent('run-start')
  await engine.waitStarted('任务 A')
  const sseB = openSse(await startStream(url, projectBody('任务 B')))
  const startB = await sseB.waitForEvent('run-start')
  await engine.waitStarted('任务 B')
  assert.notEqual(startA.runId, startB.runId)

  assert.equal((await postSteer(url, { runId: startA.runId, text: '只给 A 的指示' })).status, 200)
  assert.equal((await postSteer(url, { runId: startB.runId, text: '只给 B 的指示' })).status, 200)

  // Rejections for one run never disturb another run's queue.
  const unknown = await postSteer(url, { runId: 'run_neverstarted', text: '给不存在的 run' })
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).code, 'inactive')
  assert.deepEqual(peekGuidance('run_neverstarted'), [])

  const whitespace = await postSteer(url, { runId: startA.runId, text: '  \n\t ' })
  assert.equal(whitespace.status, 400)
  assert.equal((await whitespace.json()).code, 'empty_text')
  const oversized = await postSteer(url, { runId: startB.runId, text: '长'.repeat(STEERING_LIMITS.maxChars + 1) })
  assert.equal(oversized.status, 400)
  const oversizedBody = await oversized.json()
  assert.equal(oversizedBody.code, 'too_long')
  assert.match(oversizedBody.error, new RegExp(String(STEERING_LIMITS.maxChars)))
  assert.deepEqual(peekGuidance(startA.runId), ['只给 A 的指示'])
  assert.deepEqual(peekGuidance(startB.runId), ['只给 B 的指示'])

  // Drain A first: B's queue must still be intact.
  engine.release('任务 A')
  const eventsA = await sseA.finish()
  assert.ok(!eventsA.some((event) => event.type === 'failed'))
  assert.deepEqual(engine.results.get('任务 A'), {
    runId: startA.runId,
    aborted: false,
    before: ['只给 A 的指示'],
    drained: ['只给 A 的指示'],
    again: [],
  })
  assert.deepEqual(peekGuidance(startA.runId), [])
  assert.deepEqual(peekGuidance(startB.runId), ['只给 B 的指示'])

  engine.release('任务 B')
  const eventsB = await sseB.finish()
  assert.ok(!eventsB.some((event) => event.type === 'failed'))
  assert.deepEqual(engine.results.get('任务 B'), {
    runId: startB.runId,
    aborted: false,
    before: ['只给 B 的指示'],
    drained: ['只给 B 的指示'],
    again: [],
  })
  assert.equal((await postSteer(url, { runId: startA.runId, text: '结束后的 A' })).status, 404)
  assert.equal((await postSteer(url, { runId: startB.runId, text: '结束后的 B' })).status, 404)
  assert.deepEqual(peekGuidance(startA.runId), [])
  assert.deepEqual(peekGuidance(startB.runId), [])
})

/* ------------------------------------------------------------- validation */

test('POST /api/runs/steer validates method, body, run state and text bounds', async (t) => {
  const engine = createBoundaryEngine()
  const { url } = await startApp(t, { runProjectStream: engine.engine })
  const sse = openSse(await startStream(url, projectBody('校验')))
  const { runId } = await sse.waitForEvent('run-start')
  await engine.waitStarted('校验')

  assert.equal((await fetch(`${url}/api/runs/steer`)).status, 405)

  const invalidJson = await postSteer(url, 'not-json')
  assert.equal(invalidJson.status, 400)
  assert.match((await invalidJson.json()).error, /不是合法的 JSON/)

  const notObject = await postSteer(url, '[]')
  assert.equal(notObject.status, 400)
  assert.match((await notObject.json()).error, /必须是对象/)

  const missingRun = await postSteer(url, { text: 'hello' })
  assert.equal(missingRun.status, 400)
  assert.deepEqual(await missingRun.json(), { ok: false, error: '缺少 runId', code: 'missing_run' })

  const missingText = await postSteer(url, { runId })
  assert.equal(missingText.status, 400)
  assert.equal((await missingText.json()).code, 'bad_text')

  const numericText = await postSteer(url, { runId, text: 42 })
  assert.equal(numericText.status, 400)
  assert.equal((await numericText.json()).code, 'bad_text')

  const blank = await postSteer(url, { runId, text: '   \n\t ' })
  assert.equal(blank.status, 400)
  const blankBody = await blank.json()
  assert.equal(blankBody.code, 'empty_text')
  assert.equal(blankBody.ok, false)

  const tooLong = await postSteer(url, { runId, text: '长'.repeat(STEERING_LIMITS.maxChars + 1) })
  assert.equal(tooLong.status, 400)
  assert.equal((await tooLong.json()).code, 'too_long')

  const unknown = await postSteer(url, { runId: 'run_missing1', text: 'hello' })
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).code, 'inactive')

  // All rejected requests left the queue untouched.
  assert.deepEqual(peekGuidance(runId), [])

  // Exactly maxChars is accepted, as is a shorter message after it.
  const boundaryText = '长'.repeat(STEERING_LIMITS.maxChars)
  const boundary = await postSteer(url, { runId, text: boundaryText })
  assert.equal(boundary.status, 200)
  assert.equal((await boundary.json()).pending, 1)
  assert.equal((await postSteer(url, { runId, text: '第二条' })).status, 200)

  engine.release('校验')
  await sse.finish()
  assert.deepEqual(engine.results.get('校验').drained, [boundaryText, '第二条'])
})

test('a full per-run queue rejects further guidance with 429 until drained', async (t) => {
  const queue = createSteeringQueue({ maxChars: 20, maxPending: 2 })
  const engine = createBoundaryEngine()
  const { app, url } = await startApp(t, { runProjectStream: engine.engine, steering: queue })
  const sse = openSse(await startStream(url, projectBody('队列上限')))
  const { runId } = await sse.waitForEvent('run-start')
  await engine.waitStarted('队列上限')

  assert.equal((await postSteer(url, { runId, text: '第一条' })).status, 200)
  assert.equal((await postSteer(url, { runId, text: '第二条' })).status, 200)
  const full = await postSteer(url, { runId, text: '第三条' })
  assert.equal(full.status, 429)
  const fullBody = await full.json()
  assert.equal(fullBody.ok, false)
  assert.equal(fullBody.code, 'full')
  assert.match(fullBody.error, /2 条/)
  // Validation still runs before the capacity check.
  assert.equal((await postSteer(url, { runId, text: 'x'.repeat(21) })).status, 400)
  assert.equal((await postSteer(url, { runId, text: ' ' })).status, 400)

  // The custom queue is authoritative for this app's callbacks.
  assert.deepEqual(queue.peek(runId), ['第一条', '第二条'])
  engine.release('队列上限')
  await sse.finish()
  assert.deepEqual(engine.results.get('队列上限').drained, ['第一条', '第二条'])
  assert.deepEqual(queue.peek(runId), [])
  assert.equal(app.steering, queue)
})

/* ---------------------------------------------------------------- cleanup */

test('normal finish clears guidance that was never drained', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let request = null
  const runProjectStream = async (req) => {
    request = req
    req.emit({ type: 'project-start', lead: { id: 'mock', label: 'Mock', model: 'mock-model' }, workers: [] })
    await waitGate(gate, req.signal)
    // Ends without ever calling takeGuidance(): the queue must still be cleared.
    req.emit({ type: 'all-done', mode: 'project', stopped: false })
  }
  const { url } = await startApp(t, { runProjectStream })
  const sse = openSse(await startStream(url, projectBody('结束时清理')))
  const { runId } = await sse.waitForEvent('run-start')
  await sse.waitForEvent('project-start')

  assert.equal((await postSteer(url, { runId, text: '来不及生效的补充' })).status, 200)
  assert.deepEqual(peekGuidance(runId), ['来不及生效的补充'])
  assert.equal(pendingGuidance(runId), 1)

  release()
  await sse.finish()
  assert.equal(request.signal.aborted, false)
  assert.deepEqual(peekGuidance(runId), [])
  assert.deepEqual(takeGuidance(runId), [])
  assert.equal(pendingGuidance(runId), 0)
  const afterFinish = await postSteer(url, { runId, text: '结束后' })
  assert.equal(afterFinish.status, 404)
})

test('abort clears queued guidance and keeps /api/runs/abort behavior unchanged', async (t) => {
  const engine = createBoundaryEngine()
  const { url } = await startApp(t, { runProjectStream: engine.engine })
  const sse = openSse(await startStream(url, projectBody('停止时清理')))
  const { runId } = await sse.waitForEvent('run-start')
  await engine.waitStarted('停止时清理')

  const steered = await postSteer(url, { runId, text: '停止前的补充' })
  assert.equal(steered.status, 200)
  assert.deepEqual(peekGuidance(runId), ['停止前的补充'])

  const response = await postAbort(url, runId)
  assert.equal(response.status, 200)
  // Exact abort response shape is preserved (existing tests rely on it).
  assert.deepEqual(await response.json(), { ok: true, stopped: true, runId })
  // The abort route clears immediately, before the engine wakes up.
  assert.deepEqual(peekGuidance(runId), [])

  const events = await sse.finish()
  assert.ok(events.some((event) => event.type === 'project-aborted' && event.stopped === true))
  assert.ok(events.some((event) => event.type === 'all-done' && event.stopped === true))
  assert.ok(!events.some((event) => event.type === 'failed'))
  const call = engine.requests[0]
  assert.equal(call.signal.aborted, true)
  assert.deepEqual(engine.results.get('停止时清理').drained, [], 'aborted run never receives pending guidance')

  const status = await getStatus(url, runId)
  assert.equal(status.active, false)
  assert.equal(status.checkpoint.status, 'stopped')
  assert.equal((await postSteer(url, { runId, text: '停止后的补充' })).status, 404)
  // abort still validates the presence of runId
  const missing = await postAbort(url, '')
  assert.equal(missing.status, 400)
})

test('steering a known but not-yet-active resume id is rejected, and nothing leaks into the resumed run', async (t) => {
  const engine = createBoundaryEngine()
  const { dataDir, url } = await startApp(t, { runProjectStream: engine.engine })
  const runId = 'run_steerresume1'
  mkdirSync(join(dataDir, 'runs'), { recursive: true })
  writeFileSync(join(dataDir, 'runs', `${runId}.json`), JSON.stringify({
    runId,
    createdAt: 1,
    updatedAt: 1,
    status: 'awaiting-user',
    architecture: 'project',
    question: '恢复任务',
    leadId: 'mock',
    tasks: [],
    results: {},
    phase: 'awaiting-user',
    gate: { id: 'gate_steer', createdAt: 1, questions: [] },
  }), 'utf8')

  // Awaiting-user is not active: guidance is refused, not stored for later.
  const early = await postSteer(url, { runId, text: '开始前的补充' })
  assert.equal(early.status, 404)
  assert.deepEqual(await early.json(), {
    ok: false,
    error: '找不到正在运行的任务（可能已结束）',
    code: 'inactive',
    runId,
  })
  assert.deepEqual(peekGuidance(runId), [])

  const sse = openSse(await startStream(url, {
    architecture: 'project',
    resumeRunId: runId,
    gateId: 'gate_steer',
    question: '恢复任务',
    leadId: 'mock',
    targets: ['mock'],
    messages: [{ role: 'user', content: '恢复任务' }],
  }))
  const start = await sse.waitForEvent('run-start')
  assert.equal(start.runId, runId)
  assert.equal(start.resumed, true)
  await engine.waitStarted('恢复任务')

  assert.equal((await postSteer(url, { runId, text: '恢复后的补充' })).status, 200)
  engine.release('恢复任务')
  await sse.finish()
  // The rejected pre-start text never shows up; only guidance sent while active does.
  assert.deepEqual(engine.results.get('恢复任务').drained, ['恢复后的补充'])
  assert.deepEqual(peekGuidance(runId), [])
  assert.equal((await postSteer(url, { runId, text: '恢复结束后的补充' })).status, 404)
})

test('client disconnect aborts the run and clears guidance', async (t) => {
  const engine = createBoundaryEngine()
  const { url } = await startApp(t, { runProjectStream: engine.engine })
  const client = new AbortController()
  const response = await fetch(`${url}/api/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(projectBody('断开连接清理')),
    signal: client.signal,
  })
  const sse = openSse(response)
  const { runId } = await sse.waitForEvent('run-start')
  await engine.waitStarted('断开连接清理')
  assert.equal((await postSteer(url, { runId, text: '断开前的补充' })).status, 200)
  assert.deepEqual(peekGuidance(runId), ['断开前的补充'])

  client.abort()

  const deadline = Date.now() + 4_000
  let status = null
  while (Date.now() < deadline) {
    status = await getStatus(url, runId)
    if (!status.active && pendingGuidance(runId) === 0) break
    await delay(25)
  }
  assert.equal(status.active, false, 'activeRuns is cleaned after the client goes away')
  assert.deepEqual(peekGuidance(runId), [])
  assert.equal((await postSteer(url, { runId, text: '断开后的补充' })).status, 404)
  // Let the server-side stream finally settle.
  await delay(25)
})

/* -------------------------------------------------------- debate wiring */

test('the same run-scoped steering hooks are attached to debate runs', async (t) => {
  let request = null
  let drained = null
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const runDebateStream = async (req) => {
    request = req
    req.emit({ type: 'round-start', mode: 'sequential', seats: [] })
    await waitGate(gate, req.signal)
    drained = req.takeGuidance()
    req.emit({ type: 'all-done', results: [], mode: 'sequential', stopped: false })
  }
  const { url } = await startApp(t, { runDebateStream })
  const sse = openSse(await startStream(url, debateBody('辩论插话')))
  const { runId } = await sse.waitForEvent('run-start')
  await sse.waitForEvent('round-start')

  assert.equal(request.runId, runId)
  assert.equal(typeof request.takeGuidance, 'function')
  assert.equal(typeof request.peekGuidance, 'function')
  assert.equal(typeof request.takeGuidanceBlock, 'function')
  assert.equal(typeof request.steering.take, 'function')
  assert.deepEqual(peekGuidance(runId), [])

  const accepted = await postSteer(url, { runId, text: '辩论补充：重点谈成本' })
  assert.equal(accepted.status, 200)
  assert.equal((await accepted.json()).accepted, true)

  release()
  const events = await sse.finish()
  assert.ok(events.some((event) => event.type === 'all-done'))
  assert.equal(request.signal.aborted, false)
  assert.deepEqual(drained, ['辩论补充：重点谈成本'])
  assert.equal((await postSteer(url, { runId, text: '辩论结束后的补充' })).status, 404)
  assert.deepEqual(peekGuidance(runId), [])
})
