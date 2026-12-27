import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { it } from 'node:test'
import { createHarnessBridge } from '../harness-bridge.js'
import { prepareHarness } from '../app/src/harness-bridge.js'

function fixture(t, run) {
  const agent = { id: 'mock' }
  const log = []
  const services = {
    agents: {
      get: () => agent,
      withInitiator(initiator, callback) {
        assert.equal(initiator, agent)
        return callback()
      },
    },
    tools: {
      getAll: () => [{ name: 'read' }, { name: 'grep' }, { name: 'write' }],
      execute(input) {
        assert.equal(input.agent, agent)
        log.push(input)
        if (run) return run(input)
        return { results: input.calls.map(call => ({
          callId: call.id, result: { content: [{ type: 'text', text: call.name }] },
        })).reverse() }
      },
    },
  }
  const host = createHarnessBridge(services)
  host.setOrigin('http://127.0.0.1:50001')
  const session = host.open({ agent, mode: 'readonly' })
  t.after(() => host.dispose())
  const make = (overrides = {}) => prepareHarness(
    { ...session.descriptor, ...overrides },
    () => { throw new Error('unexpected HTTP retry') },
    undefined,
    host.executeCalls,
  ).toolExecutor
  return { host, log, session, make, services }
}

it('runs an in-process batch with one DSH pipeline call, preserving order and the allowlist', async t => {
  const { make, session, log } = fixture(t)
  const tool = make()
  const results = await tool.batch([
    { id: 'repeat', name: 'read' }, { id: 'repeat', name: 'write' }, { id: 'repeat', name: 'grep' },
  ])
  assert.deepEqual(results.map(x => x.isError), [false, true, false])
  assert.deepEqual([results[0].text, results[2].text], ['read', 'grep'])
  assert.equal(log.length, 1)
  assert.equal(session.stats().calls, 2)
  assert.deepEqual(log[0].calls.map(x => x.name), ['read', 'grep'])
})

it('keeps the app counter and host budget shared across concurrent reads', async t => {
  const { make, session } = fixture(t)
  const tool = make({ maxCalls: 2 })
  const call = { name: 'read' }
  const [results, extra] = await Promise.all([tool.batch([call, call, call]), tool(call)])
  assert.deepEqual(results.map(x => x.isError), [false, false, true])
  assert.equal(extra.isError, true)
  assert.equal(session.stats().calls, 2)
  const another = make({ maxCalls: 500 })
  for (let n = 0; n < 2; n++) await another.batch(Array(16).fill(call))
  assert.equal(session.stats().calls, 32)
  assert.match((await another(call)).text, /安全上限/)
})

it('checks token, size, liveness and close even when execution stays in the process', async t => {
  const { make, services, session, log } = fixture(t)
  const call = { name: 'read' }
  assert.match((await make({ token: 'x'.repeat(32) })(call)).text, /token/)
  assert.match((await make()({ ...call, arguments: 'x'.repeat(3_000_000) })).text, /过大/)
  assert.match((await make().batch(Array(17).fill(call)))[0].text, /too many/)
  services.agents.get = () => undefined
  assert.match((await make()(call)).text, /Agent/)
  session.close()
  assert.match((await make()(call)).text, /token/)
  assert.equal(log.length, 0)
})

it('an aborted tool releases the caller even if the host takes time to cancel', { timeout: 1500 }, async t => {
  const { make, log } = fixture(t, () => new Promise(() => {}))
  const controller = new AbortController()
  const result = make()({ name: 'read' }, { signal: controller.signal })
  assert.equal(log.length, 1)
  controller.abort()
  assert.equal((await result).isError, true)
  assert.equal(log[0].signal.aborted, true)
})

it('a rejected DSH operation is never replayed via HTTP or another batch', async t => {
  const { make, log } = fixture(t, () => { throw new Error('approval denied') })
  const reply = await make()({ name: 'read' })
  assert.equal(log.length, 1)
  assert.match(reply.text, /approval denied/)
})

it('legacy HTTP transport also pairs out-of-order results in one batch', async t => {
  const { session } = fixture(t)
  let count = 0
  const { toolExecutor } = prepareHarness(session.descriptor, async (_, init) => {
    count++
    const calls = JSON.parse(init.body).calls
    return Response.json({ results: calls.map(call => ({ callId: call.id, text: call.name })).reverse() })
  })
  const answers = await toolExecutor.batch([{ name: 'read' }, { name: 'grep' }])
  assert.deepEqual(answers.map(x => x.text), ['read', 'grep'])
  assert.equal(count, 1)
})

it('wires the embedded API to the local executor and bounds skill reads without reordering', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-tools-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { services, log } = fixture(t)
  const agent = services.agents.get()
  services.agents.create = () => ({ agent, async dispose() {} })
  const disposers = []
  const routes = new Map()
  const registered = new Map()
  let requests = 0
  let modelCalls = 0
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/chat/completions') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      modelCalls++
      const message = modelCalls === 1
        ? { role: 'assistant', content: '', tool_calls: [
          { id: 'read1', type: 'function', function: { name: 'read', arguments: '{}' } },
        ] }
        : { role: 'assistant', content: body.messages.at(-1).content }
      res.setHeader('content-type', 'application/json')
      return res.end(JSON.stringify({ choices: [{ message }] }))
    }
    if (req.url === '/roundtable-ai/harness-bridge') requests++
    const route = routes.get(req.url) || routes.get('/roundtable-ai/api')
    return route.handler(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const origin = 'http://127.0.0.1:' + server.address().port
  let live = 0
  let peak = 0
  const summaries = Array.from({ length: 10 }, (_, i) => ({ name: 'f' + i }))
  const hostServices = {
    agentPresets: { resolve: () => ({ id: 'test' }), mount() {} },
    permissionPresets: { catalog: () => ({ options: [{ value: 'read-only' }] }), setPreset() {} },
    skills: {
      list: () => summaries,
      async get(name) {
        peak = Math.max(++live, peak)
        await setImmediate()
        if (name === 'f0') await setImmediate()
        live--
        if (name === 'f1') throw new Error('removed')
        return { name, content: 'sample' }
      },
    },
  }
  const ctx = {
    ...services,
    tools: { ...services.tools, register(tool) { registered.set(tool.name, tool) } },
    get: key => hostServices[key],
    inject: (_, setup) => setup(ctx),
    effect: setup => disposers.push(setup()),
    webServer: { getOrigin: () => origin, register(route) { routes.set(route.path, route) } },
  }
  const env = { DSH_HOME: dir, ROUNDTABLE_AI_DATA_DIR: dir, ROUNDTABLE_AI_PORT: '0' }
  const previous = { ...process.env }
  try {
    Object.assign(process.env, env)
    const { apply } = await import('../index.js?speed-test')
    apply(ctx)
  } finally {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    t.after(async () => {
      for (const dispose of disposers.reverse()) if (typeof dispose === 'function') await dispose()
    })
  }
  const request = async (path, body) => {
    const response = await fetch(origin + '/roundtable-ai/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.equal(response.ok, true, String(response.status))
    return response.json()
  }
  const skills = (await request('skills')).skills.filter(s => s.kind === 'harness')
  assert.deepEqual(skills.map(s => s.name), summaries.map(s => s.name))
  assert.equal(skills[1].instructions, '')
  assert.ok(peak > 1 && peak <= 4)
  const added = await registered.get('roundtable_add_seat').execute({
    label: 'Mock', endpoint: origin + '/v1/chat/completions', model: 'mock', apiKey: 'dummy',
  }, { signal: AbortSignal.timeout(5000) })
  const { bridge } = await request('harness/open', { permission: 'read-only' })
  const answer = await request('api/ask', {
    rounds: [], question: 'q', targets: [added.seat.id], harnessBridge: { token: bridge.token },
  })
  assert.equal(answer.results[0].text, 'read')
  assert.equal(log.length, 1)
  assert.equal(modelCalls, 2)
  assert.equal(requests, 0)
})

