import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callProvider } from '../src/chat.js'
import { streamProvider } from '../src/stream.js'


const provider = { id: 'mock', label: 'mock', key: 'fake', model: 'test', endpoint: 'https://mock.invalid' }
const tool = (name, id) => ({ id: 'id' + id, type: 'function', function: { name, arguments: '{}' } })
const json = message => Response.json({ choices: [{ message }], usage: { total_tokens: 3 } })
const sse = frames => new Response(
  frames.map(delta => 'data: ' + JSON.stringify({ choices: [{ delta }] })).join('\n\n') + '\n\ndata: [DONE]',
  { headers: { 'content-type': 'text/event-stream' } },
)

test('split tool markup is blocked even across long spaces, tool calls and reasoning frames', async () => {
  for (const field of ['content', 'reasoning_content']) {
    for (const tag of ['||DSML|| calls>', '｜tool▁calls_begin｜>', 'tool_call>', 'function_call name="a">', 'invoke name="a">']) {
      const raw = '<' + ' '.repeat(170) + tag
      const frames = [...raw].map(piece => ({ [field]: piece }))
      frames.push({ tool_calls: [tool('write', 0)] })
      let executed = false
      const result = await streamProvider(provider, {
        tools: [tool('write', 0)], toolExecutor: async () => { executed = true },
        fetchImpl: async () => sse(frames),
      })
      assert.equal(result.errorKind, 'protocol', field + tag)
      assert.equal(executed, false)
    }
  }
})

test('split UTF-8 and ordinary HTML survive fragmented SSE lines and trailing EOF', async () => {
  const content = '   <p>段落</p>'.repeat(100)
  const bytes = new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }))
  const emitted = []
  const result = await streamProvider(provider, {
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.subarray(i, i + 7))
        controller.close()
      },
    }), { headers: { 'content-type': 'text/event-stream' } }),
    onDelta: piece => emitted.push(piece),
  })
  assert.equal(result.text, content)
  assert.equal(emitted.join(''), content)
})

test('a relay rejecting stream_options gets only one retry for a multi-hop call, never shared with other calls', async () => {
  const requested = []
  for (let run = 0; run < 2; run++) {
    let successes = 0
    const result = await streamProvider(provider, {
      tools: [tool('read', 0)], toolExecutor: async () => ({ text: 'ok' }),
      fetchImpl: async (_, { body }) => {
        const include = Boolean(JSON.parse(body).stream_options)
        requested.push(include)
        if (include) return new Response('unsupported stream_options', { status: 400 })
        return ++successes === 3 ? json({ content: 'ok' }) : json({ tool_calls: [tool('read', successes)] })
      },
    })
    assert.equal(result.usage.total, 9)
    assert.equal(result.toolCalls, 2)
  }
  assert.deepEqual(requested, [true, false, false, false, true, false, false, false])
})

for (const run of [streamProvider, callProvider]) {
  const request = (names, toolExecutor, extra = {}) => {
    const calls = names.map(tool)
    const bodies = []
    return run(provider, {
      tools: [tool('read', 0)], toolExecutor, ...extra,
      fetchImpl: async (_, { body }) => {
        bodies.push(JSON.parse(body))
        if (bodies.length > 1) return json({ content: 'complete' })
        return run === streamProvider ? sse([{ tool_calls: calls }]) : json({ tool_calls: calls })
      },
    }).then(result => ({ bodies, result }))
  }

  test(run.name + ' batches adjacent reads only, preserving write, network and dependency barriers', async () => {
    const names = ['read', 'read_image', 'glob', 'grep', 'write', 'grep', 'glob', 'edit',
      'pwsh', 'read', 'web_fetch', 'load_workspace_dependencies', 'read', 'read']
    const groups = []
    const execute = async call => {
      groups.push([call.name])
      return { text: call.id }
    }
    execute.batch = async calls => {
      groups.push(calls.map(call => call.name))
      return calls.map(call => ({ text: call.id }))
    }
    const { bodies, result } = await request(names, execute)
    assert.deepEqual(groups, [
      ['read', 'read_image', 'glob'], ['grep'], ['write'], ['grep', 'glob'], ['edit'],
      ['pwsh'], ['read'], ['web_fetch'], ['load_workspace_dependencies'], ['read', 'read'],
    ])
    assert.equal(result.toolCalls, names.length)
    const history = bodies[1].messages.filter(message => message.role === 'tool')
    assert.deepEqual(history.map(m => m.content), names.map((_, i) => 'id' + i))
    assert.deepEqual(history.map(m => m.tool_call_id), names.map((_, i) => 'id' + i))
  })

  test(run.name + ' preserves the turn limit with batches and reports each denied read', async () => {
    const seen = []
    const execute = async call => { seen.push(call.id); return { text: 'ok' } }
    execute.batch = calls => Promise.all(calls.map(execute))
    const { bodies, result } = await request(Array(18).fill('read'), execute)
    assert.equal(seen.length, 16)
    assert.equal(result.toolCalls, 16)
    assert.match(bodies[1].messages.at(-2).content, /安全上限/)
    assert.match(bodies[1].messages.at(-1).content, /安全上限/)
  })

  test(run.name + ' forwards cancellation to the batch and skips subsequent writes', async () => {
    const controller = new AbortController()
    const calls = []
    const execute = async call => { calls.push(call.name); return { text: 'unexpected' } }
    execute.batch = async (batch, { signal }) => {
      calls.push(signal)
      controller.abort()
      return batch.map(() => ({ isError: true }))
    }
    const { result, bodies } = await request(['read', 'grep', 'write'], execute, { signal: controller.signal })
    assert.deepEqual(calls, [controller.signal])
    assert.equal(result.aborted, true)
    assert.equal(bodies.length, 1)
  })

  test(run.name + ' a stop from the first tool callback leaves no unmatched end events', async () => {
    const controller = new AbortController()
    const calls = []
    const execute = async () => { calls.push('executed') }
    execute.batch = execute
    const { result } = await request(['read', 'read'], execute, {
      signal: controller.signal,
      onToolStart: info => { calls.push('start ' + info.id); controller.abort() },
      onToolEnd: info => calls.push('end ' + info.id),
    })
    assert.deepEqual(calls, ['start id0', 'end id0'])
    assert.equal(result.aborted, true)
  })

  test(run.name + ' a malformed batch response is not replayed or paired with the wrong call', async () => {
    const execute = async () => ({ text: 'unexpected' })
    execute.batch = async () => [{ text: 'ambiguous' }]
    const { bodies } = await request(['read', 'grep'], execute)
    assert.match(bodies[1].messages.at(-2).content, /结果数量不匹配/)
    assert.match(bodies[1].messages.at(-1).content, /结果数量不匹配/)
  })
}

