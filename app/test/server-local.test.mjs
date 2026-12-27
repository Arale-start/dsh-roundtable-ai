import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/server.js'
import { updateProvider } from '../src/roster.js'

async function start(t, options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'rt-local-'))
  const app = createApp({ dataDir, fetchImpl: async () => { throw Error('unexpected upstream') }, ...options })
  const { url } = await app.start(0)
  t.after(async () => {
    await app.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const post = (path, body) => fetch(url + '/api/' + path, { method: 'POST', body: JSON.stringify(body) })
  const status = async id => (await fetch(url + '/api/runs/status?runId=' + id)).json()
  return { ...app, url, post, status }
}

test('internal server requires host header, obsolete headless route stays closed', async t => {
  const { url } = await start(t, { internalToken: 'test-only' })
  const headers = { 'x-roundtable-internal': 'test-only' }
  assert.equal((await fetch(url + '/api/status')).status, 403)
  assert.equal((await fetch(url + '/api/status', { headers })).status, 200)
  assert.equal((await fetch(url + '/api/harness/run', { headers, method: 'POST' })).status, 404)
})

test('do not replace unreadable config with a starter roster', async t => {
  const { store } = await start(t)
  writeFileSync(store.file, '{invalid')
  assert.throws(() => store.write(store.read()), /已保留/)
  assert.equal(readFileSync(store.file, 'utf8'), '{invalid')
})

test('endpoint changes require a new or explicitly cleared key, and drop stale capacities', async t => {
  let calls = 0
  const { post, store } = await start(t, { fetchImpl: async () => { calls++; return Response.json([]) } })
  const seat = { ...store.read()[0], key: 'test-key', modelCapacities: { m: { contextWindow: 256 } } }
  store.write([seat])
  const body = { id: seat.id, endpoint: 'https://other.invalid/v1' }
  assert.equal((await post('models', body)).status, 400)
  assert.equal((await post('providers/update', body)).status, 400)
  assert.equal(calls, 0)
  const { provider } = updateProvider([seat], seat.id, { ...body, key: '' })
  assert.equal(provider.key, '')
  assert.deepEqual(provider.modelCapacities, {})
})

test('late model list cannot update another backend', async t => {
  const { store, post } = await start(t, { fetchImpl: async () => {
    const [seat] = store.read()
    store.write([{ ...seat, endpoint: 'https://next.invalid/v1' }])
    return Response.json({ data: [{ id: 'foreign', context_window: 65536 }] })
  } })
  assert.equal((await post('models', { id: 'deepseek' })).status, 200)
  assert.deepEqual(store.read()[0].modelCapacities, {})
})

test('memory numbering keeps dates, negative values and decimals, no stale seat fallback', async t => {
  const { store, post } = await start(t, { fetchImpl: async () =>
    Response.json({ choices: [{ message: { content: '2026年上线\n1. 价格 20\n3.14\n-10°C' } }] }) })
  store.write([{ ...store.read()[0], key: 'test-only' }])
  for (const route of ['memories', 'summarize']) {
    assert.equal((await post(route, { targetId: 'gone', text: 'q' })).status, 400)
  }
  const result = await (await post('memories', { text: 'q' })).json()
  assert.deepEqual(result.memories, ['2026年上线', '价格 20', '3.14', '-10°C'])
})

test('debate checkpoints keep completed speeches without token fragments', async t => {
  const { post, status } = await start(t, { runDebateStream: async ({ emit }) => {
    for (const type of ['round-start', 'delta', 'seat-context', 'seat-done', 'host-start', 'host-delta', 'host-context', 'host-done', 'all-done']) emit({ type })
  } })
  const response = await (await post('ask/stream', { architecture: 'debate' })).text()
  const id = response.match(/"runId":"(run_\w+)"/)[1]
  const { active, checkpoint } = await status(id)
  assert.equal(active, false)
  assert.equal(checkpoint.status, 'done')
  assert.deepEqual(
    checkpoint.events.map(e => e.type),
    ['round-start', 'seat-context', 'seat-done', 'host-start', 'host-context', 'host-done', 'all-done'],
  )
})

test('a confirmation is consumed once, failed verdict remains failed', async t => {
  let calls = 0
  const { post, status } = await start(t, { runProjectStream: async ({ onCheckpoint }) => {
    if (++calls === 1) {
      onCheckpoint({ phase: 'awaiting-user', gate: { id: 'g' } })
      return { awaitingUser: true }
    }
    onCheckpoint({ phase: 'done', final: { ok: false, error: 'verification failed' } })
  } })
  const run = async data => (await post('ask/stream', { architecture: 'project', ...data })).text()
  const resumeRunId = (await run({})).match(/"runId":"(run_\w+)"/)[1]
  assert.match(await run({ resumeRunId, gateId: 'old' }), /失效/)
  await run({ resumeRunId, gateId: 'g' })
  assert.match(await run({ resumeRunId, gateId: 'g' }), /失效/)
  assert.equal(calls, 2)
  assert.equal((await status(resumeRunId)).checkpoint.status, 'failed')
})

test('failed moderator does not produce a successful checkpoint', async t => {
  const { post, status } = await start(t, { runDebateStream: async ({ emit }) => {
    emit({ type: 'host-done', result: { ok: false, error: 'no speakers' } })
    emit({ type: 'all-done' })
  } })
  const response = await (await post('ask/stream', { architecture: 'debate' })).text()
  const { checkpoint } = await status(response.match(/"runId":"(run_\w+)"/)[1])
  assert.equal(checkpoint.status, 'failed')
  assert.equal(checkpoint.error, 'no speakers')
})

test('duplicate confirmation during execution never takes ownership', async t => {
  let release
  const wait = new Promise(resolve => { release = resolve })
  let calls = 0
  const { post, status } = await start(t, { runProjectStream: async ({ onCheckpoint, signal }) => {
    if (++calls === 1) {
      onCheckpoint({ phase: 'awaiting-user', gate: { id: 'g' } })
      return { awaitingUser: true }
    }
    await wait
    assert.equal(signal.aborted, false)
    onCheckpoint({ phase: 'done', final: { ok: true, text: 'kept' } })
  } })
  const run = data => post('ask/stream', { architecture: 'project', ...data })
  const resumeRunId = (await (await run({})).text()).match(/"runId":"(run_\w+)"/)[1]
  const first = await run({ resumeRunId })
  try {
    assert.match(await (await run({ resumeRunId })).text(), /失效/)
    assert.equal((await status(resumeRunId)).active, true)
  } finally { release() }
  await first.text()
  assert.equal(calls, 2)
  assert.equal((await status(resumeRunId)).checkpoint.final.text, 'kept')
})
