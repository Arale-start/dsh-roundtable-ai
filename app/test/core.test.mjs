import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { ask, callProvider, normalizeUsage, sanitizeMessages } from '../src/index.js'
import { askStream, streamProvider } from '../src/stream.js'
import { messagesForSeat, roundMessages, roundTableSystemPrompt } from '../src/roundtable.js'
import { canonicalEndpoint } from '../src/endpoints.js'
import { fetchModels, modelsUrlFor, parseModelList } from '../src/models.js'
import {
  COLORS,
  LIMITS as ROSTER_LIMITS,
  addProvider,
  defaultRoster,
  describe as describeRoster,
  normalizeRoster,
  removeProvider,
  updateProvider,
  validateProviderFields,
} from '../src/roster.js'
import { createConfigStore } from '../src/config.js'
import { createApp } from '../src/server.js'

/* --------------------------------------------------------------- helpers */

function seat(overrides = {}) {
  return {
    id: overrides.id || `seat_${Math.random().toString(36).slice(2, 10)}`,
    label: 'Seat',
    endpoint: 'https://example.test/v1/chat/completions',
    model: 'model-a',
    key: 'sk-test',
    color: COLORS[0],
    ...overrides,
  }
}

/** Every request the fake upstream saw, for assertions about headers and URLs. */
const fetchLog = []

const okFetch = () => async (url, init) => {
  const method = (init && init.method) || 'POST'
  fetchLog.push({ url: String(url), method, auth: init && init.headers ? init.headers.authorization : undefined })
  if (method === 'GET') {
    return new Response(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  const body = JSON.parse(init.body)
  return new Response(JSON.stringify({
    model: body.model,
    choices: [{ message: { role: 'assistant', content: `echo(${url.split('/')[2]}|${body.model}): ${body.messages.at(-1).content}` } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

/* --------------------------------------------------------------- roster */

describe('roster limits', () => {
  it('starts with three seats, no keys, distinct colours', () => {
    const roster = defaultRoster()
    assert.equal(roster.length, 3)
    assert.ok(roster.every((provider) => provider.key === ''))
    assert.equal(new Set(roster.map((provider) => provider.color)).size, 3)
  })

  it('refuses to grow past the maximum', () => {
    let roster = defaultRoster()
    for (let index = roster.length; index < ROSTER_LIMITS.max; index += 1) {
      const result = addProvider(roster, { label: `S${index}`, endpoint: 'https://x.test/v1/chat/completions', model: 'm' })
      assert.equal(result.ok, true)
      roster = result.roster
    }
    assert.equal(roster.length, ROSTER_LIMITS.max)
    const overflow = addProvider(roster, { label: 'too many', endpoint: 'https://x.test/v1', model: 'm' })
    assert.equal(overflow.ok, false)
    assert.match(overflow.error, new RegExp(`最多 ${ROSTER_LIMITS.max} 个`))
    assert.equal(overflow.roster.length, ROSTER_LIMITS.max)
  })

  it('refuses to shrink below the minimum', () => {
    let roster = defaultRoster()
    while (roster.length > ROSTER_LIMITS.min) {
      const result = removeProvider(roster, roster[0].id)
      assert.equal(result.ok, true)
      roster = result.roster
    }
    assert.equal(roster.length, ROSTER_LIMITS.min)
    const refused = removeProvider(roster, roster[0].id)
    assert.equal(refused.ok, false)
    assert.match(refused.error, new RegExp(`至少保留 ${ROSTER_LIMITS.min} 个`))
    assert.equal(refused.roster.length, ROSTER_LIMITS.min)
  })

  it('gives a new seat a fresh id and an unused colour', () => {
    const roster = defaultRoster()
    const result = addProvider(roster, { label: 'Custom', endpoint: 'https://x.test/v1', model: 'm' })
    assert.equal(result.ok, true)
    const added = result.provider
    assert.ok(!roster.some((provider) => provider.id === added.id))
    assert.ok(!roster.some((provider) => provider.color === added.color))
  })

  it('refuses duplicates only when asked to remove an unknown id', () => {
    const roster = defaultRoster()
    const unknown = removeProvider(roster, 'seat_nope')
    assert.equal(unknown.ok, false)
    assert.match(unknown.error, /找不到/)
  })
})

describe('roster validation', () => {
  it('requires name, model and endpoint', () => {
    assert.match(validateProviderFields({ model: 'm', endpoint: 'https://x.test' }).error, /名称/)
    assert.match(validateProviderFields({ label: 'a', endpoint: 'https://x.test' }).error, /模型名/)
    assert.match(validateProviderFields({ label: 'a', model: 'm' }).error, /接口地址/)
  })

  it('rejects non-http endpoints and bad URLs', () => {
    assert.match(validateProviderFields({ label: 'a', model: 'm', endpoint: 'ftp://x.test' }).error, /http/)
    assert.match(validateProviderFields({ label: 'a', model: 'm', endpoint: 'not a url' }).error, /URL/)
  })

  it('accepts http loopback and LAN addresses for local models', () => {
    assert.equal(validateProviderFields({ label: 'a', model: 'm', endpoint: 'http://127.0.0.1:8080/v1/chat/completions' }).ok, true)
    assert.equal(validateProviderFields({ label: 'a', model: 'm', endpoint: 'http://192.168.1.9:11434/v1/chat/completions' }).ok, true)
  })

  it('trims values and caps the model name', () => {
    const checked = validateProviderFields({
      label: '  GPT  ',
      model: '  m  ',
      endpoint: '  https://x.test/v1/chat/completions  ',
    })
    assert.equal(checked.ok, true)
    assert.equal(checked.value.label, 'GPT')
    assert.equal(checked.value.model, 'm')
    assert.equal(checked.value.endpoint, 'https://x.test/v1/chat/completions')
  })

  it('repairs the usual paste: a relay base URL instead of the chat endpoint', () => {
    const checked = validateProviderFields({
      label: 'relay',
      model: 'gpt-4o-mini',
      endpoint: 'https://yuangeluyou.com/v1',
    })
    assert.equal(checked.ok, true)
    assert.equal(checked.value.endpoint, 'https://yuangeluyou.com/v1/chat/completions')
  })
})

describe('roster updates', () => {
  it('edits label, model, endpoint and key in place', () => {
    const roster = defaultRoster()
    const target = roster[1]
    const result = updateProvider(roster, target.id, {
      label: '我的 GPT',
      model: 'gpt-4o',
      endpoint: 'https://proxy.test/v1/chat/completions',
      key: 'sk-new',
    })
    assert.equal(result.ok, true)
    const updated = result.roster.find((provider) => provider.id === target.id)
    assert.equal(updated.label, '我的 GPT')
    assert.equal(updated.model, 'gpt-4o')
    assert.equal(updated.key, 'sk-new')
    assert.equal(result.roster.length, roster.length)
  })

  it('keeps fields that were not part of the patch', () => {
    const roster = defaultRoster()
    const target = roster[0]
    const result = updateProvider(roster, target.id, { model: 'deepseek-reasoner' })
    const updated = result.roster.find((provider) => provider.id === target.id)
    assert.equal(updated.label, target.label)
    assert.equal(updated.endpoint, target.endpoint)
    assert.equal(updated.key, target.key)
  })

  it('clears the key when an empty key is sent', () => {
    const roster = [seat({ key: 'sk-old' }), seat()]
    const result = updateProvider(roster, roster[0].id, { key: '' })
    assert.equal(result.ok, true)
    assert.equal(result.roster[0].key, '')
  })

  it('rejects an invalid patch and an unknown id', () => {
    const roster = defaultRoster()
    assert.equal(updateProvider(roster, roster[0].id, { endpoint: 'ftp://x' }).ok, false)
    assert.equal(updateProvider(roster, 'seat_nope', { model: 'm' }).ok, false)
  })
})

describe('roster description', () => {
  it('never exposes a key, only presence and a hint', () => {
    const roster = [
      seat({ id: 'a', label: 'A', key: 'sk-verysecretvalue123' }),
      seat({ id: 'b', label: 'B', key: '' }),
    ]
    const payload = describeRoster(roster)
    const text = JSON.stringify(payload)
    assert.ok(!text.includes('sk-verysecretvalue123'))
    assert.deepEqual(payload.limits, { min: ROSTER_LIMITS.min, max: ROSTER_LIMITS.max })
    const first = payload.providers.find((provider) => provider.id === 'a')
    assert.equal(first.hasKey, true)
    assert.equal(first.keyHint, 'sk-ve…e123')
    assert.equal(payload.providers.find((provider) => provider.id === 'b').hasKey, false)
  })
})

describe('roster normalization', () => {
  it('fills ids and colours, drops junk, caps at the maximum', () => {
    const normalized = normalizeRoster([
      { label: 'A', endpoint: 'https://a.test', model: 'm' },
      null,
      { label: 'B', endpoint: '', model: 'm' },
      ...Array.from({ length: 20 }, (_, index) => ({ label: `C${index}`, endpoint: 'https://c.test', model: 'm' })),
    ])
    assert.equal(normalized.length, ROSTER_LIMITS.max)
    assert.ok(normalized.every((provider) => provider.id && provider.color && provider.key === ''))
  })

  it('falls back to the starters when the saved roster is unusable', () => {
    assert.equal(normalizeRoster([]).length, 3)
    assert.equal(normalizeRoster('nope').length, 3)
    // One valid seat is allowed now that the minimum is 1.
    assert.equal(normalizeRoster([{ label: 'only one', endpoint: 'https://a.test', model: 'm' }]).length, 1)
  })
})

/* ----------------------------------------------------------------- chat */

describe('sanitizeMessages', () => {
  it('keeps well-formed turns and drops junk', () => {
    const result = sanitizeMessages([
      { role: 'user', content: '你好' },
      { role: 'system', content: 'ignored' },
      { role: 'assistant', content: '' },
      null,
      { role: 'assistant', content: '在' },
    ])
    assert.equal(result.ok, true)
    assert.deepEqual(result.messages, [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '在' },
    ])
  })

  it('rejects a non-array or an empty conversation', () => {
    assert.equal(sanitizeMessages('hi').ok, false)
    assert.equal(sanitizeMessages([]).ok, false)
  })

  it('truncates overly long messages', () => {
    const result = sanitizeMessages([{ role: 'user', content: 'x'.repeat(20000) }])
    assert.equal(result.messages[0].content.length, 16000)
  })
})

describe('callProvider', () => {
  it('reports a missing key without touching the network', async () => {
    let called = false
    const result = await callProvider(seat({ key: '' }), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => { called = true; throw new Error('should not run') },
    })
    assert.equal(called, false)
    assert.equal(result.ok, false)
    assert.match(result.error, /API Key/)
  })

  it('sends the custom model and endpoint', async () => {
    let seenUrl = ''
    let seenBody = null
    const result = await callProvider(seat({ model: 'my-model', endpoint: 'http://127.0.0.1:9/v1/chat' }), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async (url, init) => {
        seenUrl = url
        seenBody = JSON.parse(init.body)
        return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
      },
    })
    assert.equal(result.ok, true)
    assert.equal(seenUrl, 'http://127.0.0.1:9/v1/chat')
    assert.equal(seenBody.model, 'my-model')
  })

  it('turns an HTTP error into a result instead of throwing', async () => {
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /HTTP 401: bad key/)
  })

  it('turns an empty answer into a failure', async () => {
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '  ' } }] }), { status: 200 }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /空内容/)
  })

  it('turns a network throw into a result', async () => {
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /ECONNREFUSED/)
  })

  it('aborts a hanging request and says so', async () => {
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 25,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /超时/)
  })

  it('classifies HTTP 503 as a fatal provider error', async () => {
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => new Response('Service Unavailable', { status: 503 }),
    })
    assert.equal(result.ok, false)
    assert.equal(result.apiError, true)
    assert.equal(result.fatal, true)
    assert.equal(result.errorKind, 'http')
    assert.equal(result.httpStatus, 503)
    assert.match(result.error, /HTTP 503/)
  })

  it('rejects raw DSML content as a protocol failure instead of returning it as text', async () => {
    const raw = '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="pwsh"><｜｜DSML｜｜ parameter name="command" string="true">Get-ChildItem</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>'
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: raw } }] }), { status: 200 }),
    })
    assert.equal(result.ok, false)
    assert.equal(result.text, '')
    assert.equal(result.errorKind, 'protocol')
    assert.equal(result.apiError, true)
    assert.match(result.error, /DSML/)
    assert.doesNotMatch(result.error, /<｜｜DSML/)
    assert.doesNotMatch(result.text, /DSML/)
  })

  it('honours an external abort signal before touching the upstream', async () => {
    let called = false
    const controller = new AbortController()
    controller.abort()
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      signal: controller.signal,
      fetchImpl: async () => {
        called = true
        throw new Error('should not run')
      },
    })
    assert.equal(called, false)
    assert.equal(result.ok, false)
    assert.equal(result.apiError, false)
    assert.equal(result.aborted, true)
    assert.equal(result.errorKind, 'aborted')
  })

  it('explains network failures instead of only saying fetch failed', async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    const error = new Error('fetch failed')
    error.cause = cause
    const result = await callProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => { throw error },
    })
    assert.equal(result.ok, false)
    assert.equal(result.errorKind, 'network')
    assert.match(result.error, /网络请求失败/)
    assert.match(result.error, /ECONNREFUSED/)
  })
})

describe('usage accounting', () => {
  it('normalizes the provider usage shapes', () => {
    assert.deepEqual(
      normalizeUsage({ prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, prompt_tokens_details: { cached_tokens: 64 } }),
      { input: 120, output: 30, total: 150, cacheRead: 64 },
    )
    assert.deepEqual(
      normalizeUsage({ input_tokens: 10, output_tokens: 5 }),
      { input: 10, output: 5, total: 15, cacheRead: 0 },
    )
    // DeepSeek reports cache hits at the top level.
    assert.deepEqual(
      normalizeUsage({ prompt_tokens: 200, completion_tokens: 20, total_tokens: 220, prompt_cache_hit_tokens: 128 }),
      { input: 200, output: 20, total: 220, cacheRead: 128 },
    )
    // Some relays use the Anthropic-style field (top level or nested).
    assert.deepEqual(
      normalizeUsage({ input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 32 }),
      { input: 50, output: 5, total: 55, cacheRead: 32 },
    )
    assert.deepEqual(
      normalizeUsage({ prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cache_read_tokens: 16 } }),
      { input: 50, output: 5, total: 55, cacheRead: 16 },
    )
    assert.equal(normalizeUsage(null), null)
    assert.equal(normalizeUsage({}), null)
  })

  it('keeps usage on the answer result', async () => {
    const result = await callProvider(seat(), {
      messages: [],
      fetchImpl: async () => new Response(JSON.stringify({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 7, completion_tokens: 3 },
      }), { status: 200 }),
    })
    assert.deepEqual(result.usage, { input: 7, output: 3, total: 10, cacheRead: 0 })
  })
})

describe('ask', () => {
  it('answers from every seat on the roster', async () => {
    const result = await ask({
      messages: [{ role: 'user', content: '你好' }],
      roster: [seat({ id: 'a', label: 'A' }), seat({ id: 'b', label: 'B' }), seat({ id: 'c', label: 'C' })],
      fetchImpl: okFetch(),
    })
    assert.equal(result.ok, true)
    assert.equal(result.results.length, 3)
    assert.ok(result.results.every((item) => item.ok))
  })

  it('honours targets', async () => {
    const result = await ask({
      messages: [{ role: 'user', content: '你好' }],
      targets: ['b'],
      roster: [seat({ id: 'a' }), seat({ id: 'b' })],
      fetchImpl: okFetch(),
    })
    assert.equal(result.results.length, 1)
    assert.equal(result.results[0].id, 'b')
  })

  it('keeps healthy answers when one seat has no key', async () => {
    const result = await ask({
      messages: [{ role: 'user', content: '你好' }],
      roster: [seat({ id: 'a' }), seat({ id: 'b', key: '' })],
      fetchImpl: okFetch(),
    })
    const byId = Object.fromEntries(result.results.map((item) => [item.id, item]))
    assert.equal(byId.a.ok, true)
    assert.equal(byId.b.ok, false)
  })

  it('rejects an empty conversation and an empty roster', async () => {
    assert.equal((await ask({ messages: [], roster: defaultRoster(), fetchImpl: okFetch() })).ok, false)
    assert.equal((await ask({ messages: [{ role: 'user', content: 'hi' }], roster: [], fetchImpl: okFetch() })).ok, false)
  })
})

/* --------------------------------------------------------- config store */

describe('config store', () => {
  let dir
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-config-'))
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  it('round-trips the roster as version 2 JSON', () => {
    const file = join(dir, 'nested', 'config.json')
    const store = createConfigStore(file)
    const roster = [seat({ id: 'a', label: 'A', key: 'sk-1' }), seat({ id: 'b', label: 'B', model: 'my-model' })]
    store.write(roster)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(saved.version, 2)
    assert.equal(saved.providers.length, 2)
    assert.equal(saved.providers[0].key, 'sk-1')
    assert.equal(store.read()[1].model, 'my-model')
  })

  it('migrates a v1 file and keeps its keys and overrides', () => {
    const file = join(dir, 'legacy.json')
    writeFileSync(file, JSON.stringify({
      keys: { openai: 'sk-legacy' },
      models: { xai: 'grok-9' },
      endpoints: { openai: 'https://proxy.test/v1/chat/completions' },
    }), 'utf8')
    const roster = createConfigStore(file).read()
    assert.equal(roster.length, 3)
    const openai = roster.find((provider) => provider.id === 'openai')
    assert.equal(openai.key, 'sk-legacy')
    assert.equal(openai.endpoint, 'https://proxy.test/v1/chat/completions')
    assert.equal(roster.find((provider) => provider.id === 'xai').model, 'grok-9')
  })

  it('falls back to the starters on a corrupt or missing file', () => {
    const corrupt = join(dir, 'corrupt.json')
    writeFileSync(corrupt, '{ not json', 'utf8')
    assert.equal(createConfigStore(corrupt).read().length, 3)
    assert.equal(createConfigStore(join(dir, 'missing.json')).read().length, 3)
  })
})

/* --------------------------------------------------------------- endpoints */

describe('canonicalEndpoint', () => {
  it('appends /chat/completions to a bare origin or a /v1 base', () => {
    assert.equal(canonicalEndpoint('https://relay.test/v1'), 'https://relay.test/v1/chat/completions')
    assert.equal(canonicalEndpoint('https://relay.test'), 'https://relay.test/v1/chat/completions')
    assert.equal(canonicalEndpoint('https://relay.test/v1/'), 'https://relay.test/v1/chat/completions')
    assert.equal(
      canonicalEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1'),
      'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    )
  })

  it('leaves a real chat endpoint or a custom gateway path alone', () => {
    assert.equal(canonicalEndpoint('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/chat/completions')
    assert.equal(
      canonicalEndpoint('https://ark.cn-beijing.volces.com/api/v3/chat/completions'),
      'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
    )
    assert.equal(canonicalEndpoint('http://127.0.0.1:11434/v1/chat/completions'), 'http://127.0.0.1:11434/v1/chat/completions')
  })

  it('returns empty or unparsable input unchanged', () => {
    assert.equal(canonicalEndpoint(''), '')
    assert.equal(canonicalEndpoint('not a url'), 'not a url')
  })
})

/* ---------------------------------------------------------------- models */

describe('modelsUrlFor', () => {
  it('derives /models from chat completion endpoints', () => {
    assert.equal(modelsUrlFor('https://api.openai.com/v1/chat/completions').href, 'https://api.openai.com/v1/models')
    assert.equal(modelsUrlFor('https://api.deepseek.com/chat/completions').href, 'https://api.deepseek.com/models')
    assert.equal(modelsUrlFor('http://127.0.0.1:11434/v1/chat/completions').href, 'http://127.0.0.1:11434/v1/models')
    assert.equal(modelsUrlFor('https://gateway.test/v1/completions').href, 'https://gateway.test/v1/models')
    assert.equal(modelsUrlFor('https://relay.test/v1').href, 'https://relay.test/v1/models')
  })

  it('accepts a bare base URL and ignores query strings and fragments', () => {
    assert.equal(modelsUrlFor('https://api.openai.com/v1').href, 'https://api.openai.com/v1/models')
    // A bare origin is repaired to the OpenAI default first, so /v1 is included.
    assert.equal(modelsUrlFor('https://api.openai.com').href, 'https://api.openai.com/v1/models')
    assert.equal(modelsUrlFor('https://x.test/v1/chat/completions?foo=1#bar').href, 'https://x.test/v1/models')
  })
})

describe('parseModelList', () => {
  it('reads the OpenAI shape', () => {
    assert.deepEqual(parseModelList({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4o-mini' }] }), ['gpt-4o', 'gpt-4o-mini'])
  })

  it('reads bare arrays, string arrays and the other common keys', () => {
    assert.deepEqual(parseModelList(['a', 'b']), ['a', 'b'])
    assert.deepEqual(parseModelList({ models: ['a', { name: 'b' }] }), ['a', 'b'])
    assert.deepEqual(parseModelList({ items: [{ model: 'c' }] }), ['c'])
  })

  it('dedupes, trims and ignores junk', () => {
    assert.deepEqual(parseModelList({ data: [{ id: ' a ' }, { id: 'a' }, { id: '' }, {}, null, 5] }), ['a'])
    assert.deepEqual(parseModelList(null), [])
    assert.deepEqual(parseModelList('nope'), [])
  })
})

describe('fetchModels', () => {
  it('GETs the models URL with the key as a bearer token', async () => {
    fetchLog.length = 0
    const result = await fetchModels({
      endpoint: 'https://api.openai.com/v1/chat/completions',
      key: 'sk-models-test',
      fetchImpl: okFetch(),
    })
    assert.equal(result.ok, true)
    assert.deepEqual(result.models, ['model-a', 'model-b'])
    assert.equal(fetchLog[0].method, 'GET')
    assert.equal(fetchLog[0].url, 'https://api.openai.com/v1/models')
    assert.equal(fetchLog[0].auth, 'Bearer sk-models-test')
  })

  it('works without a key for local servers', async () => {
    fetchLog.length = 0
    const result = await fetchModels({
      endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
      fetchImpl: okFetch(),
    })
    assert.equal(result.ok, true)
    assert.equal(fetchLog[0].auth, undefined)
  })

  it('reports an HTTP failure without throwing', async () => {
    const result = await fetchModels({
      endpoint: 'https://x.test/v1/chat/completions',
      key: 'sk-bad',
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /HTTP 401: invalid key/)
    assert.equal(result.url, 'https://x.test/v1/models')
  })

  it('treats unreadable JSON as an empty list and reports network errors', async () => {
    const badJson = await fetchModels({
      endpoint: 'https://x.test/v1/chat/completions',
      fetchImpl: async () => new Response('not json', { status: 200 }),
    })
    assert.equal(badJson.ok, true)
    assert.deepEqual(badJson.models, [])

    const network = await fetchModels({
      endpoint: 'https://x.test/v1/chat/completions',
      fetchImpl: async () => { throw new Error('ENOTFOUND') },
    })
    assert.equal(network.ok, false)
    assert.match(network.error, /ENOTFOUND/)
  })

  it('aborts a hanging request', async () => {
    const result = await fetchModels({
      endpoint: 'https://x.test/v1/chat/completions',
      timeoutMs: 20,
      fetchImpl: (url, init) => new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }),
    })
    assert.equal(result.ok, false)
    assert.match(result.error, /超时/)
  })
})

/* ------------------------------------------------------------- round table */

describe('round table prompt', () => {
  it('names the table and the speaker, and says [X] turns are other members', () => {
    const roster = [seat({ id: 'a', label: 'A' }), seat({ id: 'b', label: 'B' })]
    const prompt = roundTableSystemPrompt(roster, roster[0])
    assert.match(prompt, /辩论会/)
    assert.match(prompt, /你代表「A」/)
    assert.match(prompt, /其他成员是：B/)
    assert.match(prompt, /\[成员名\]/)
    assert.match(prompt, /Markdown/)
    assert.match(prompt, /加粗/)
  })

  it('fixes debate answers to concise (架构规则，不再有详略开关)', () => {
    const roster = [seat({ id: 'a', label: 'A' })]
    const prompt = roundTableSystemPrompt(roster, roster[0], { answerStyle: 'detailed' })
    assert.match(prompt, /辩论会/)
    assert.match(prompt, /200 字/)
    assert.doesNotMatch(prompt, /详细档|600–1000 字/)
  })

  it('prepends the system message to the shared transcript', () => {
    const roster = [seat({ id: 'a', label: 'A' })]
    const messages = messagesForSeat([{ role: 'user', content: 'hi' }], roster, roster[0])
    assert.equal(messages[0].role, 'system')
    assert.equal(messages[1].content, 'hi')
  })

  it('caps the number of history rounds and says what was dropped', () => {
    const roster = [seat({ id: 'a', label: 'A' }), seat({ id: 'b', label: 'B' })]
    const rounds = Array.from({ length: 10 }, (_, index) => ({
      content: `Q${index}`,
      answers: [
        { id: 'a', label: 'A', ok: true, text: `A${index}` },
        { id: 'b', label: 'B', ok: true, text: `B${index}` },
      ],
    }))
    const messages = roundMessages({ rounds, question: 'now', roster, self: roster[0] })
    const text = messages.map((message) => String(message.content)).join('\n')
    assert.doesNotMatch(text, /Q0/)
    assert.match(text, /Q9/)
    assert.match(text, /更早的 \d+ 轮对话/)
  })

  it('stops adding older rounds once the history budget is spent', () => {
    const roster = [seat({ id: 'a', label: 'A' })]
    const rounds = Array.from({ length: 5 }, () => ({
      content: 'x'.repeat(14_000),
      answers: [{ id: 'a', label: 'A', ok: true, text: 'y'.repeat(14_000) }],
    }))
    const messages = roundMessages({ rounds, question: 'now', roster, self: roster[0] })
    const historyChars = messages.slice(1).reduce((total, message) => total + String(message.content).length, 0)
    // 40k budget + the newest round is always kept + a short omission note.
    assert.ok(historyChars < 40_000 + 16_000 + 200, String(historyChars))
  })
})

describe('table modes', () => {
  it('parallel: seats answer without seeing each other in the same round', async () => {
    const calls = []
    const roster = [seat({ id: 'a', label: 'A', model: 'ma' }), seat({ id: 'b', label: 'B', model: 'mb' })]
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push(body.messages)
      return new Response(JSON.stringify({ choices: [{ message: { content: `answer-${body.model}` } }] }), { status: 200 })
    }
    const result = await ask({ messages: [{ role: 'user', content: 'hi' }], roster, fetchImpl })
    assert.equal(result.mode, 'parallel')
    assert.equal(calls.length, 2)
    assert.ok(calls.every((messages) => !messages.some((message) => message.role === 'assistant')))
    assert.ok(calls.every((messages) => messages[0].role === 'system'))
  })

  it('sequential: later seats see the earlier answers from the same round', async () => {
    const calls = []
    const roster = [seat({ id: 'a', label: 'A', model: 'ma' }), seat({ id: 'b', label: 'B', model: 'mb' })]
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ model: body.model, messages: body.messages })
      return new Response(JSON.stringify({ choices: [{ message: { content: `answer-${body.model}` } }] }), { status: 200 })
    }
    const result = await ask({ messages: [{ role: 'user', content: 'hi' }], roster, mode: 'sequential', fetchImpl })
    assert.equal(result.ok, true)
    assert.equal(result.mode, 'sequential')
    assert.equal(calls.length, 2)
    assert.equal(calls[0].model, 'ma')
    assert.equal(calls[1].model, 'mb')
    // Peers are framed as user-side notes, never as this seat's own assistant turns.
    assert.ok(
      calls[1].messages.some((message) => message.role === 'user' && message.content.includes('[A] answer-ma')),
      JSON.stringify(calls[1].messages),
    )
    assert.ok(!calls[1].messages.some((message) => message.role === 'assistant'))
  })

  it('structured rounds tell peers from self in the transcript', async () => {
    const calls = []
    const roster = [seat({ id: 'a', label: 'A', model: 'ma' }), seat({ id: 'b', label: 'B', model: 'mb' })]
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      calls.push({ model: body.model, messages: body.messages })
      return new Response(JSON.stringify({ choices: [{ message: { content: 'fresh' } }] }), { status: 200 })
    }
    await ask({
      rounds: [{
        content: '第一问',
        answers: [
          { id: 'a', label: 'A', ok: true, text: 'A 说过的话' },
          { id: 'b', label: 'B', ok: true, text: 'B 说过的话' },
        ],
      }],
      question: '第二问',
      roster,
      fetchImpl,
    })

    const aMessages = calls.find((call) => call.model === 'ma').messages
    const bMessages = calls.find((call) => call.model === 'mb').messages

    // Own answer comes back as assistant; the peer's as a user-side note.
    assert.ok(aMessages.some((message) => message.role === 'assistant' && message.content === 'A 说过的话'))
    assert.ok(aMessages.some((message) => message.role === 'user' && message.content.includes('[B] B 说过的话')))
    assert.ok(bMessages.some((message) => message.role === 'assistant' && message.content === 'B 说过的话'))
    assert.ok(bMessages.some((message) => message.role === 'user' && message.content.includes('[A] A 说过的话')))

    assert.equal(aMessages.at(-1).content, '第二问')
    assert.equal(aMessages[0].role, 'system')
  })

  it('rejects structured rounds without a question', async () => {
    const result = await ask({ rounds: [], question: '  ', roster: [seat()], fetchImpl: okFetch() })
    assert.equal(result.ok, false)
    assert.match(result.error, /没有问题内容/)
  })

  it('sends images as vision content parts', async () => {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    }
    await ask({
      rounds: [],
      question: '这张图画了什么？',
      images: [{ dataUrl: 'data:image/png;base64,AAAA' }],
      roster: [seat({ id: 'a', label: 'A' })],
      fetchImpl,
    })
    const message = calls[0].messages.at(-1)
    assert.equal(message.role, 'user')
    assert.ok(Array.isArray(message.content))
    assert.equal(message.content[0].type, 'text')
    assert.equal(message.content[1].type, 'image_url')
    assert.ok(message.content[1].image_url.url.startsWith('data:image/png'))
  })

  it('ignores bogus image entries', async () => {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    }
    await ask({
      rounds: [],
      question: '没有图',
      images: [{ dataUrl: 'javascript:alert(1)' }, {}],
      roster: [seat({ id: 'a', label: 'A' })],
      fetchImpl,
    })
    assert.equal(typeof calls[0].messages.at(-1).content, 'string')
  })
})

/* --------------------------------------------------------------- streaming */

describe('streamProvider', () => {
  const sseResponse = (chunks) => new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })

  it('folds SSE deltas and reports them in order', async () => {
    const seen = []
    const result = await streamProvider(seat(), {
      messages: [{ role: 'user', content: 'hi' }],
      fetchImpl: async () => sseResponse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
      onDelta: (text) => seen.push(text),
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, '你好')
    assert.deepEqual(seen, ['你', '好'])
  })

  it('handles a chunk split across two reads', async () => {
    const result = await streamProvider(seat(), {
      messages: [],
      fetchImpl: async () => sseResponse([
        'data: {"choices":[{"delta":{"content":"he',
        'llo"}}]}\n\ndata: [DONE]\n\n',
      ]),
    })
    assert.equal(result.text, 'hello')
  })

  it('picks up the trailing usage chunk', async () => {
    const result = await streamProvider(seat(), {
      messages: [],
      fetchImpl: async () => sseResponse([
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":1,"total_tokens":10}}\n\n',
        'data: [DONE]\n\n',
      ]),
    })
    assert.equal(result.ok, true)
    assert.deepEqual(result.usage, { input: 9, output: 1, total: 10, cacheRead: 0 })
  })

  it('falls back when the provider ignores stream:true', async () => {
    const result = await streamProvider(seat(), {
      messages: [],
      fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'plain' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    })
    assert.equal(result.ok, true)
    assert.equal(result.text, 'plain')
  })

  it('reports HTTP failures and missing keys', async () => {
    const failed = await streamProvider(seat(), {
      messages: [],
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 401 }),
    })
    assert.equal(failed.ok, false)
    assert.match(failed.error, /HTTP 401: nope/)

    const noKey = await streamProvider(seat({ key: '' }), { messages: [] })
    assert.equal(noKey.ok, false)
    assert.match(noKey.error, /API Key/)
  })
})

describe('askStream', () => {
  it('emits round-start, deltas, seat-done and all-done', async () => {
    const events = []
    await askStream({
      messages: [{ role: 'user', content: 'hi' }],
      roster: [seat({ id: 'a', label: 'A' }), seat({ id: 'b', label: 'B' })],
      emit: (event) => events.push(event),
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'))
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    })

    const types = events.map((event) => event.type)
    assert.ok(types.includes('round-start'))
    assert.ok(types.includes('seat-start'))
    assert.ok(types.includes('delta'))
    assert.ok(types.includes('seat-done'))
    assert.ok(types.includes('all-done'))
    const roundStart = events.find((event) => event.type === 'round-start')
    assert.equal(roundStart.seats.length, 2)
    const done = events.find((event) => event.type === 'all-done')
    assert.equal(done.results.length, 2)
    assert.ok(done.results.every((result) => result.ok && result.text === 'ok'))
  })

  it('reports a bad conversation without calling anyone', async () => {
    const events = []
    let called = false
    await askStream({
      messages: [],
      roster: [seat()],
      emit: (event) => events.push(event),
      fetchImpl: async () => { called = true; throw new Error('should not run') },
    })
    assert.equal(called, false)
    assert.equal(events[0].type, 'failed')
  })
})

/* ------------------------------------------------------------- dev server */

describe('dev server', () => {
  let app
  let base
  let dir

  function seed(roster) {
    createConfigStore(join(dir, 'config.json')).write(roster)
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-server-'))
    seed([seat({ id: 'a', label: 'A' }), seat({ id: 'b', label: 'B' }), seat({ id: 'c', label: 'C' })])
    app = createApp({ dataDir: dir, fetchImpl: okFetch() })
    const started = await app.start(0)
    base = started.url
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const post = (path, body) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  it('does not serve a standalone web page', async () => {
    const response = await fetch(`${base}/`)
    assert.equal(response.status, 404)
  })

  it('still serves static assets for the native panel', async () => {
    const response = await fetch(`${base}/assets/cards/member-back.svg`)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/)
  })

  it('reports run status and the persisted checkpoint', async () => {
    const runsDir = join(dir, 'runs')
    mkdirSync(runsDir, { recursive: true })
    writeFileSync(join(runsDir, 'run_status1.json'), JSON.stringify({
      runId: 'run_status1',
      status: 'done',
      phase: 'done',
      final: { text: 'ok', ok: true },
    }), 'utf8')
    const missing = await fetch(`${base}/api/runs/status`)
    assert.equal(missing.status, 400)
    const response = await fetch(`${base}/api/runs/status?runId=run_status1`)
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.equal(data.ok, true)
    assert.equal(data.active, false)
    assert.equal(data.checkpoint.status, 'done')
    assert.equal(data.checkpoint.final.text, 'ok')
  })

  it('reports seats, limits and never the keys', async () => {
    const response = await fetch(`${base}/api/status`)
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(data.limits, { min: 1, max: 17 })
    assert.equal(data.providers.length, 3)
    assert.ok(data.providers.every((provider) => provider.hasKey))
    assert.ok(!JSON.stringify(data).includes('sk-test'))
  })

  it('lists the built-in card skills', async () => {
    const response = await fetch(`${base}/api/skills`)
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.equal(data.perCard, 3)
    assert.ok(data.skills.some((skill) => skill.id === 'skill-in-your-own-words'))
    assert.ok(data.skills.some((skill) => skill.id === 'skill-requirement-translation'))
    assert.ok(data.skills.every((skill) => !('instructions' in skill)))
  })

  it('allows local native-panel origins and rejects remote origins', async () => {
    const local = await fetch(`${base}/api/status`, {
      headers: { origin: 'http://127.0.0.1:50217' },
    })
    assert.equal(local.headers.get('access-control-allow-origin'), 'http://127.0.0.1:50217')
    assert.match(local.headers.get('vary') || '', /Origin/i)
    const preflight = await fetch(`${base}/api/status`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://127.0.0.1:50217',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type',
      },
    })
    assert.equal(preflight.status, 204)
    const remote = await fetch(`${base}/api/status`, {
      headers: { origin: 'https://example.com' },
    })
    assert.equal(remote.headers.get('access-control-allow-origin'), null)
  })

  it('lists models for a seat using its saved key', async () => {
    fetchLog.length = 0
    const status = await (await fetch(`${base}/api/status`)).json()
    const target = status.providers[0]
    const response = await post('/api/models', { id: target.id })
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(data.models, ['model-a', 'model-b'])
    assert.match(data.url, /\/models$/)
    assert.equal(fetchLog[0].auth, 'Bearer sk-test')
  })

  it('lets a typed key override the saved one, and rejects bad endpoints', async () => {
    fetchLog.length = 0
    const status = await (await fetch(`${base}/api/status`)).json()
    const typed = await post('/api/models', { id: status.providers[0].id, key: 'sk-typed' })
    assert.equal(typed.status, 200)
    assert.equal(fetchLog[0].auth, 'Bearer sk-typed')

    assert.equal((await post('/api/models', { endpoint: 'ftp://x.test' })).status, 400)
    assert.equal((await post('/api/models', { endpoint: 'not a url' })).status, 400)
    assert.equal((await post('/api/models', {})).status, 400)
  })

  it('adds a seat with a custom name and model', async () => {
    const response = await post('/api/providers/add', {
      label: '自定义',
      endpoint: 'https://custom.test/v1/chat/completions',
      model: 'my-own-model',
      key: 'sk-custom-123456',
    })
    const data = await response.json()
    assert.equal(response.status, 201)
    assert.equal(data.providers.length, 4)
    const added = data.providers.find((provider) => provider.label === '自定义')
    assert.equal(added.model, 'my-own-model')
    assert.ok(!JSON.stringify(data).includes('sk-custom-123456'))
  })

  it('rejects an invalid seat and an unknown id', async () => {
    assert.equal((await post('/api/providers/add', { label: 'x', endpoint: 'ftp://x', model: 'm' })).status, 400)
    assert.equal((await post('/api/providers/add', { label: '', endpoint: 'https://x.test/v1', model: 'm' })).status, 400)
    assert.equal((await post('/api/providers/update', { id: 'seat_nope', model: 'm' })).status, 400)
    assert.equal((await post('/api/providers/remove', { id: 'seat_nope' })).status, 400)
  })

  it('stores a pasted base URL as a full chat endpoint', async () => {
    const response = await post('/api/providers/add', {
      label: 'Relay',
      endpoint: 'https://relay.test/v1',
      model: 'gpt-4o-mini',
    })
    const data = await response.json()
    assert.equal(response.status, 201)
    const added = data.providers.find((provider) => provider.label === 'Relay')
    assert.equal(added.endpoint, 'https://relay.test/v1/chat/completions')
    // Back to four seats for the limit tests that follow.
    await post('/api/providers/remove', { id: added.id })
  })

  it('enforces the maximum of 17', async () => {
    for (let index = 4; index < 17; index += 1) {
      const response = await post('/api/providers/add', {
        label: `S${index}`,
        endpoint: 'https://x.test/v1',
        model: 'm',
      })
      assert.equal(response.status, 201)
    }
    const overflow = await post('/api/providers/add', {
      label: 'one too many',
      endpoint: 'https://x.test/v1',
      model: 'm',
    })
    assert.equal(overflow.status, 409)
    const body = await overflow.json()
    assert.match(body.error, /最多 17 个/)
  })

  it('updates a seat and clears its key', async () => {
    const status = await (await fetch(`${base}/api/status`)).json()
    const target = status.providers[0]
    const updated = await post('/api/providers/update', { id: target.id, model: 'renamed-model', key: '' })
    const data = await updated.json()
    const seatAfter = data.providers.find((provider) => provider.id === target.id)
    assert.equal(seatAfter.model, 'renamed-model')
    assert.equal(seatAfter.hasKey, false)
  })

  it('enforces the minimum of 1', async () => {
    let status = await (await fetch(`${base}/api/status`)).json()
    while (status.providers.length > 1) {
      const victim = status.providers[status.providers.length - 1]
      const response = await post('/api/providers/remove', { id: victim.id })
      assert.equal(response.status, 200)
      status = await response.json()
    }
    assert.equal(status.providers.length, 1)
    const refused = await post('/api/providers/remove', { id: status.providers[0].id })
    assert.equal(refused.status, 400)
    assert.match((await refused.json()).error, /至少保留 1 个/)
  })

  it('answers a round from every remaining seat', async () => {
    const status = await (await fetch(`${base}/api/status`)).json()
    for (const provider of status.providers) {
      const restored = await post('/api/providers/update', { id: provider.id, key: 'sk-restored' })
      assert.equal(restored.status, 200)
    }
    const response = await post('/api/ask', { messages: [{ role: 'user', content: '你好' }] })
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.equal(data.results.length, 1)
    assert.ok(data.results.every((item) => item.ok))
  })

  it('extracts text from an uploaded file', async () => {
    const data = Buffer.from('hello 文件内容', 'utf8').toString('base64')
    const response = await post('/api/extract', { name: 'a.txt', data })
    const body = await response.json()
    assert.equal(response.status, 200)
    assert.equal(body.ok, true)
    assert.match(body.text, /hello/)
    assert.match(body.text, /文件内容/)
  })

  it('rejects an unsupported upload', async () => {
    const data = Buffer.from([0, 1, 2, 3]).toString('base64')
    const response = await post('/api/extract', { name: 'x.bin', data })
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /暂不支持/)
  })

  it('rejects bad input with 400', async () => {
    assert.equal((await post('/api/ask', { messages: [] })).status, 400)
    const badJson = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    })
    assert.equal(badJson.status, 400)
  })

  it('does not serve files outside public/', async () => {
    const response = await fetch(`${base}/../src/server.js`)
    assert.ok([403, 404].includes(response.status), `unexpected ${response.status}`)
    assert.ok(!(await response.text()).includes('createApp'))
  })

  it('returns 404 for unknown api routes and files', async () => {
    assert.equal((await fetch(`${base}/api/nope`)).status, 404)
    assert.equal((await fetch(`${base}/missing.js`)).status, 404)
  })
})
