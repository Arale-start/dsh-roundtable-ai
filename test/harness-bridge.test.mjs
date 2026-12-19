import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'

import {
  createHarnessBridge,
  normalizeHarnessMode,
  selectHarnessTools,
} from '../harness-bridge.js'

const agent = { id: 'session-test' }

const fakeToolList = [
  { name: 'read', description: 'read', parameters: { type: 'object', properties: {} } },
  { name: 'glob', description: 'glob', parameters: { type: 'object', properties: {} } },
  { name: 'grep', description: 'grep', parameters: { type: 'object', properties: {} } },
  { name: 'web_search', description: 'web', parameters: { type: 'object', properties: {} } },
  { name: 'web_fetch', description: 'fetch', parameters: { type: 'object', properties: {} } },
  { name: 'load_workspace_dependencies', description: 'paths', parameters: { type: 'object', properties: {} } },
  { name: 'workflow', description: 'workflow', parameters: { type: 'object', properties: {} } },
  { name: 'write', description: 'write', parameters: { type: 'object', properties: {} } },
  { name: 'pwsh', description: 'pwsh', parameters: { type: 'object', properties: {} } },
  { name: 'roundtable_ask', description: 'self', parameters: { type: 'object', properties: {} } },
  { name: 'plugin_manager', description: 'plugin', parameters: { type: 'object', properties: {} } },
  { name: 'subagent', description: 'subagent', parameters: { type: 'object', properties: {} } },
  { name: 'send_message', description: 'message', parameters: { type: 'object', properties: {} } },
  { name: 'schedule_create', description: 'schedule', parameters: { type: 'object', properties: {} } },
  { name: 'todo_write', description: 'todo', parameters: { type: 'object', properties: {} } },
  { name: 'run_code', description: 'code', parameters: { type: 'object', properties: {} } },
  { name: 'cua_click', description: 'cua', parameters: { type: 'object', properties: {} } },
]

function makeServices() {
  const called = []
  const services = {
    tools: {
      getAll: () => fakeToolList,
      async execute(input) {
        called.push(input)
        return {
          results: input.calls.map((call) => ({
            callId: call.id,
            result: {
              isError: false,
              content: [{ type: 'text', text: `ran ${call.name}` }],
            },
          })),
        }
      },
    },
    agents: {
      get: (id) => (id === agent.id ? agent : undefined),
      withInitiator: async (scope, operation) => {
        assert.equal(scope, agent)
        return operation()
      },
    },
  }
  return { services, called }
}

function request(body, token) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.method = 'POST'
  req.headers = token ? { authorization: `Bearer ${token}` } : {}
  return req
}

function response() {
  return {
    statusCode: 0,
    body: '',
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers
    },
    end(chunk) {
      this.body = String(chunk || '')
      this.writableEnded = true
    },
  }
}

describe('harness bridge selection', () => {
  it('defaults to readonly and rejects unknown modes', () => {
    assert.equal(normalizeHarnessMode(undefined), 'readonly')
    assert.equal(normalizeHarnessMode('off'), 'off')
    assert.equal(normalizeHarnessMode('all'), 'all')
    assert.equal(normalizeHarnessMode('surprise'), null)
  })

  it('keeps readonly and workflow narrow while all excludes session controls', () => {
    const readonly = selectHarnessTools(fakeToolList, 'readonly').map((item) => item.name)
    assert.deepEqual(readonly, ['read', 'glob', 'grep', 'web_search', 'web_fetch', 'load_workspace_dependencies'])
    const workflow = selectHarnessTools(fakeToolList, 'workflow').map((item) => item.name)
    assert.ok(workflow.includes('workflow'))
    assert.ok(!workflow.includes('write'))
    const all = selectHarnessTools(fakeToolList, 'all').map((item) => item.name)
    assert.ok(all.includes('write'))
    assert.ok(all.includes('pwsh'))
    assert.ok(all.includes('workflow'))
    for (const blocked of ['roundtable_ask', 'plugin_manager', 'subagent', 'send_message', 'schedule_create', 'todo_write', 'run_code', 'cua_click']) {
      assert.ok(!all.includes(blocked), `${blocked} must not be exposed to an external model`)
    }
  })

  it('session mode matches a normal Harness session tool set', () => {
    const all = selectHarnessTools(fakeToolList, 'session').map((item) => item.name)
    assert.equal(all.length, fakeToolList.length)
    for (const exposed of ['plugin_manager', 'roundtable_ask', 'subagent', 'send_message', 'schedule_create', 'run_code', 'cua_click']) {
      assert.ok(all.includes(exposed), `${exposed} must remain available to a session-mode roundtable`)
    }
  })

  it('native mode exposes only work tools and keeps web access', () => {
    const native = selectHarnessTools(fakeToolList, 'native').map((item) => item.name)
    for (const exposed of ['read', 'glob', 'grep', 'web_search', 'web_fetch', 'load_workspace_dependencies', 'write', 'pwsh']) {
      assert.ok(native.includes(exposed), `${exposed} should be available to native roundtable workers`)
    }
    for (const blocked of ['workflow', 'roundtable_ask', 'plugin_manager', 'subagent', 'send_message', 'schedule_create', 'todo_write', 'run_code', 'cua_click']) {
      assert.ok(!native.includes(blocked), `${blocked} must not be exposed in native mode`)
    }
  })
})

describe('harness bridge runtime', () => {
  it('executes allowed tools via the initiating DSH Agent without root tool logging', async () => {
    const { services, called } = makeServices()
    const bridge = createHarnessBridge(services)
    bridge.setOrigin('http://127.0.0.1:50217')
    const handle = bridge.open({ agent, mode: 'readonly', signal: new AbortController().signal })
    assert.ok(handle)
    assert.equal(handle.descriptor.tools.length, 6)
    assert.match(handle.descriptor.url, /^http:\/\/127\.0\.0\.1:50217\/roundtable-ai\/harness-bridge$/)

    const req = request({
      calls: [{ id: 'provider-call-1', name: 'read', arguments: '{"file_path":"a.txt"}' }],
    }, handle.descriptor.token)
    const res = response()
    await bridge.handleRequest(req, res)
    assert.equal(res.statusCode, 200)
    const data = JSON.parse(res.body)
    assert.equal(data.results[0].callId, 'provider-call-1')
    assert.equal(data.results[0].isError, false)
    assert.equal(data.results[0].text, 'ran read')
    assert.equal(called.length, 1)
    assert.equal(called[0].agent, agent)
    assert.equal(called[0].calls[0].type, 'tool-call')
    assert.equal(called[0].calls[0].name, 'read')
    assert.equal('log' in called[0], false)
    assert.equal('toolStep' in called[0], false)
    assert.equal(handle.stats().calls, 1)
    handle.close()
  })

  it('supplies an abort signal when a native bridge opens without one', async () => {
    const { services, called } = makeServices()
    const bridge = createHarnessBridge(services)
    bridge.setOrigin('http://127.0.0.1:50217')
    const handle = bridge.open({ agent, mode: 'session' })
    assert.ok(handle)
    const req = request({
      calls: [{ id: 'native-1', name: 'read', arguments: '{"file_path":"a.txt"}' }],
    }, handle.descriptor.token)
    const res = response()
    await bridge.handleRequest(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(called.length, 1)
    assert.equal(called[0].signal instanceof AbortSignal, true)
    handle.close()
  })

  it('rejects bad tokens, disallowed tools, and a dead Agent', async () => {
    const { services, called } = makeServices()
    const bridge = createHarnessBridge(services)
    bridge.setOrigin('http://127.0.0.1:50217')
    const handle = bridge.open({ agent, mode: 'workflow', signal: new AbortController().signal })
    assert.ok(handle)

    const unauthorized = response()
    await bridge.handleRequest(request({ calls: [] }, 'not-the-token'), unauthorized)
    assert.equal(unauthorized.statusCode, 401)

    const blocked = response()
    await bridge.handleRequest(request({
      calls: [{ id: 'c1', name: 'plugin_manager', arguments: '{}' }],
    }, handle.descriptor.token), blocked)
    assert.equal(blocked.statusCode, 200)
    assert.equal(JSON.parse(blocked.body).results[0].isError, true)
    assert.equal(called.length, 0)

    services.agents.get = () => undefined
    const dead = response()
    await bridge.handleRequest(request({
      calls: [{ id: 'c2', name: 'read', arguments: '{}' }],
    }, handle.descriptor.token), dead)
    assert.equal(dead.statusCode, 409)
    handle.close()
  })

  it('forces workflow calls into the foreground', async () => {
    const { services, called } = makeServices()
    const bridge = createHarnessBridge(services)
    bridge.setOrigin('http://127.0.0.1:50217')
    const handle = bridge.open({ agent, mode: 'workflow', signal: new AbortController().signal })
    const req = request({
      calls: [{
        id: 'wf-1',
        name: 'workflow',
        arguments: JSON.stringify({ script: 'return 1', meta: { name: 'x', description: 'y' }, run_in_background: true }),
      }],
    }, handle.descriptor.token)
    const res = response()
    await bridge.handleRequest(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(JSON.parse(res.body).results[0].isError, false)
    assert.equal(JSON.parse(called[0].calls[0].arguments).run_in_background, false)
    handle.close()
  })
})
