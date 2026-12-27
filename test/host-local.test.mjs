import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { it } from 'node:test'
import { createHarnessBridge } from '../harness-bridge.js'
import { prepareHarness } from '../app/src/harness-bridge.js'
import { runHarnessAgent } from '../app/src/harness.js'
import { readWorkspaceFile, validateSessionId } from '../workspace.js'

const directory = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-host-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

it('skips spawning a pre-cancelled headless task', async () => {
  const result = await runHarnessAgent({ signal: AbortSignal.abort() })
  assert.equal(result.ok, false)
  assert.match(result.error, /已停止/)
})

it('sizes downloads to actual bytes and truncates text at UTF-8 boundaries', async (t) => {
  const dir = await directory(t)
  await writeFile(join(dir, 'file.txt'), '甲乙丙')
  const download = await readWorkspaceFile(dir, 'file.txt', { download: true })
  assert.equal(download.body.buffer.byteLength, 9)
  const preview = await readWorkspaceFile(dir, 'file.txt', { limits: { textBytes: 5 } })
  assert.equal(preview.truncated, true)
  assert.equal(preview.text, '甲')
  assert.throws(() => validateSessionId('NUL'))
})

it('cancels bridge requests on close, including an external non-aborted parent signal', async () => {
  const parent = new AbortController()
  const agent = { id: 'agent' }
  let called = 0
  let runSignal
  const bridge = createHarnessBridge({
    tools: {
      getAll: () => [{ name: 'read' }],
      execute({ signal }) { called++; runSignal = signal; return { results: [] } },
    },
    agents: { get: () => agent, withInitiator: (_, run) => run() },
  })
  bridge.setOrigin('http://127.0.0.1:5')
  const open = () => bridge.open({ agent, mode: 'readonly', signal: parent.signal })
  const request = (handle) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ calls: [{ name: 'read' }] }))])
    req.method = 'POST'
    req.headers = { authorization: 'Bearer ' + handle.descriptor.token }
    return bridge.handleRequest(req, { writeHead() {}, end() {} })
  }
  const first = open()
  const reading = request(first)
  first.close()
  await reading
  assert.equal(called, 0)
  const second = open()
  await request(second)
  assert.equal(called, 1)
  bridge.dispose()
  assert.ok(runSignal.aborted)
  assert.ok(!parent.signal.aborted)
})

it('passes engine cancellation to bridge fetch and ignores arbitrary local endpoints', async () => {
  const controller = new AbortController()
  const descriptor = {
    url: 'http://127.0.0.1:5/roundtable-ai/harness-bridge',
    token: 't'.repeat(32), tools: [{ name: 'read' }],
  }
  assert.equal(prepareHarness({ ...descriptor, url: 'http://localhost/status' }), null)
  const bridge = prepareHarness(descriptor, async (_, init) => {
    assert.equal(init.redirect, 'error')
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('cancelled'))))
  })
  const result = bridge.toolExecutor({ name: 'read' }, { signal: controller.signal })
  controller.abort()
  assert.match((await result).text, /cancelled/)
})

async function listen(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return 'http://127.0.0.1:' + server.address().port
}

it('keeps the native proxy private to the owned server and isolates permission changes', async (t) => {
  const dir = await directory(t)
  let otherRequests = 0
  const other = await listen(t, (_req, res) => {
    otherRequests++
    res.end(JSON.stringify({ providers: [] }))
  })
  const routes = new Map()
  const tools = new Map()
  const activeAgent = { id: 'side-agent' }
  const origin = await listen(t, (req, res) => {
    const route = routes.get(req.url) || routes.get('/roundtable-ai/api')
    return route.handler(req, res)
  })
  const presets = []
  const folder = join(dir, 'skills', 'fixture')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), 'test')
  await writeFile(join(folder, 'reference.txt'), 'keep')
  const services = {
    agentPresets: { resolve: () => ({ id: 'default' }), mount() {} },
    permissionPresets: {
      catalog: () => ({ options: ['read-only', 'workspace-write', 'custom-new'].map(value => ({ value })) }),
      async setPreset({ preset }) {
        await new Promise(resolve => setTimeout(resolve, 15))
        presets.push(preset)
      },
    },
    skills: {
      list: () => [],
      get: () => ({ path: join(folder, 'SKILL.md'), name: 'fixture', source: 'user-dsh' }),
    },
  }
  const disposers = []
  const ctx = {
    get: key => services[key],
    tools: { getAll: () => [{ name: 'read' }], register: tool => tools.set(tool.name, tool) },
    agents: {
      create: () => ({ agent: activeAgent, async dispose() {} }),
      get: () => activeAgent, withInitiator: (_, run) => run(),
    },
    effect: callback => disposers.push(callback()),
    inject: (_, register) => register(ctx),
    webServer: { getOrigin: () => origin, register(route) { routes.set(route.path, route) } },
  }
  const env = { DSH_HOME: dir, ROUNDTABLE_AI_PORT: new URL(other).port, ROUNDTABLE_AI_DATA_DIR: dir }
  const previous = { ...process.env }
  Object.assign(process.env, env)
  try {
    const { apply } = await import('../index.js?local-host-test')
    apply(ctx)
  } finally {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    t.after(async () => { for (const dispose of disposers.reverse()) await dispose?.() })
  }

  const request = (path, body, headers) => fetch(origin + '/roundtable-ai/' + path, {
    method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  assert.equal((await request('api/status', undefined, { origin: 'https://example.test' })).status, 403)
  assert.equal((await request('api/status', undefined, { origin: 'dsh-app://app' })).status, 200)
  assert.equal((await request('api/status', undefined, { origin: 'dsh-app://other' })).status, 403)
  const status = await (await request('api/status')).json()
  assert.ok(status.providers.length > 0)
  assert.equal(otherRequests, 0)
  const open = permission => request('harness/open', { permission })
  assert.equal((await open('custom-new')).status, 400)
  const simultaneous = await Promise.all([open('read-only'), open('workspace-write')])
  assert.deepEqual(simultaneous.map(response => response.status).sort(), [200, 409])
  const { bridge, permission } = await simultaneous.find(response => response.ok).json()
  const same = await (await open(permission)).json()
  assert.ok(same.bridge.token !== bridge.token)
  assert.deepEqual(presets, [permission])
  await request('harness/close', { token: same.bridge.token })
  // Even validation failures release the claimed bridge without waiting for the browser.
  const invalid = await request('api/ask', { rounds: [], question: '', harnessBridge: bridge })
  assert.equal(invalid.status, 400)
  const next = permission === 'read-only' ? 'workspace-write' : 'read-only'
  assert.ok((await open(next)).ok)
  assert.deepEqual(presets, [permission, next])
  assert.ok((await request('skills/delete', { name: 'fixture' })).ok)
  assert.equal(await readFile(join(folder, 'reference.txt'), 'utf8'), 'keep')
  await assert.rejects(readFile(join(folder, 'SKILL.md')), { code: 'ENOENT' })

  const model = await listen(t, async (req, res) => {
    for await (const _ of req) { /* drain model input */ }
    res.setHeader('content-type', 'application/json')
    const content = JSON.stringify({ mode: 'clarify', questions: [{
      title: '选择环境', blocking: true, impact: 'environment', options: [{ label: '本机' }, { label: '容器' }],
    }] })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }))
  })
  const call = (name, args) => tools.get(name).execute(args, { signal: AbortSignal.timeout(5000) })
  const added = await call('roundtable_add_seat', {
    label: 'Mock', endpoint: model + '/v1/chat/completions', model: 'mock', apiKey: 'dummy',
  })
  const result = await call('roundtable_ask', { question: '部署项目', seatIds: [added.seat.id] })
  assert.equal(result.ok, true, result.error)
  assert.match(result.answer, /选择环境（本机 \/ 容器）/)
})
