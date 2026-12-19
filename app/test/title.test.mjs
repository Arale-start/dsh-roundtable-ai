import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp } from '../src/server.js'
import { createConfigStore } from '../src/config.js'
import {
  TITLE_ANSWER_MAX,
  TITLE_MAX_CHARS,
  TITLE_QUESTION_MAX,
  TITLE_SYSTEM_PROMPT,
  TITLE_TIMEOUT_MS,
  buildTitleMessages,
  cleanTitle,
  generateTitle,
  pickTitleProvider,
} from '../src/title.js'

const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json' },
})

const chatReply = (content) => jsonResponse({
  model: 'mock-model',
  choices: [{ message: { role: 'assistant', content } }],
  usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 },
})

const SEAT_A = {
  id: 'seat-a',
  label: '甲',
  color: '#111111',
  endpoint: 'https://a.provider.test/v1/chat/completions',
  model: 'model-a',
  key: 'sk-aaa-secret-key',
  modelCapacities: {},
  contextWindow: 131072,
  maxTokens: 4096,
}

const SEAT_B = {
  id: 'seat-b',
  label: '乙',
  color: '#222222',
  endpoint: 'https://b.provider.test/v1/chat/completions',
  model: 'model-b',
  key: 'sk-bbb-secret-key',
  modelCapacities: {},
  contextWindow: 131072,
  maxTokens: 4096,
}

/** Fake fetch that records the outgoing provider request. */
function captureFetch(handler, requests) {
  return async (url, init) => {
    const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : null
    requests.push({ url: String(url), init, body, headers: (init && init.headers) || {} })
    return typeof handler === 'function' ? handler(url, init, body) : handler
  }
}

const unreachableFetch = async () => {
  throw new Error('测试里不应该发出上游请求')
}

describe('cleanTitle', () => {
  it('keeps a plain, already-clean title unchanged', () => {
    assert.equal(cleanTitle('排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('Compare two deployment plans'), 'Compare two deployment plans')
  })

  it('strips surrounding quotes, CJK brackets, book-title marks, markdown bold and periods', () => {
    const cases = [
      ['"排查串口丢包原因"', '排查串口丢包原因'],
      ["'排查串口丢包原因'", '排查串口丢包原因'],
      ['`排查串口丢包原因`', '排查串口丢包原因'],
      ['“排查串口丢包原因”', '排查串口丢包原因'],
      ['「排查串口丢包原因」', '排查串口丢包原因'],
      ['『排查串口丢包原因』', '排查串口丢包原因'],
      ['《排查串口丢包原因》', '排查串口丢包原因'],
      ['**排查串口丢包原因**', '排查串口丢包原因'],
      ['排查串口丢包原因。', '排查串口丢包原因'],
      ['排查串口丢包原因.', '排查串口丢包原因'],
      ['  「排查串口丢包原因」。  ', '排查串口丢包原因'],
      ['“「排查串口丢包原因」。”', '排查串口丢包原因'],
    ]
    for (const [raw, expected] of cases) {
      assert.equal(cleanTitle(raw), expected, `raw=${JSON.stringify(raw)}`)
    }
  })

  it('strips redundant labels and list/heading markers', () => {
    assert.equal(cleanTitle('标题：排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('会话标题: 排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('1. 排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('- 排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('## 排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('**标题：排查串口丢包原因**'), '排查串口丢包原因')
  })

  it('keeps punctuation inside the title, including version dots and question marks', () => {
    assert.equal(cleanTitle('修复 v0.08.2 的标题生成'), '修复 v0.08.2 的标题生成')
    assert.equal(cleanTitle('为什么串口总丢包？'), '为什么串口总丢包？')
    assert.equal(cleanTitle('升级到 v0.08。'), '升级到 v0.08')
  })

  it('uses only the first non-empty line when the model adds explanation', () => {
    assert.equal(cleanTitle('排查串口丢包原因\n说明：用户问的是串口丢包，回答给了排查步骤。'), '排查串口丢包原因')
    assert.equal(cleanTitle('排查串口丢包原因\r\n解释：……\r\n第三行'), '排查串口丢包原因')
    assert.equal(cleanTitle('\n\n  「排查串口丢包原因」  \n\n说明：……'), '排查串口丢包原因')
    assert.equal(cleanTitle('「排查串口丢包原因」\n1. 解释一\n2. 解释二'), '排查串口丢包原因')
  })

  it('falls through a bare label line to the title on the next line', () => {
    assert.equal(cleanTitle('标题：\n排查串口丢包原因'), '排查串口丢包原因')
    assert.equal(cleanTitle('标题：\n\n「排查串口丢包原因」\n说明：……'), '排查串口丢包原因')
  })

  it('does not turn an explanation into a title when the first line is only decoration', () => {
    assert.equal(cleanTitle('「」。\n说明：这只是解释。'), '')
    assert.equal(cleanTitle('“”。\n解释……'), '')
  })

  it('caps the title at 30 characters counted by code point', () => {
    const long = cleanTitle('超'.repeat(45))
    assert.equal(long, '超'.repeat(TITLE_MAX_CHARS))
    assert.equal(Array.from(long).length, 30)

    const emoji = cleanTitle('😀'.repeat(35))
    assert.equal(Array.from(emoji).length, TITLE_MAX_CHARS)
    assert.equal(emoji, '😀'.repeat(TITLE_MAX_CHARS))
    assert.equal(emoji.length, 60)

    // A trailing period is removed before the length check, so no dangling dot.
    assert.equal(cleanTitle(`${'长'.repeat(30)}。`), '长'.repeat(30))
  })

  it('returns an empty string for blank or non-string input', () => {
    for (const raw of ['', '   ', '\n\n\t', '「」', '“”。', '。。。', '  。  ']) {
      assert.equal(cleanTitle(raw), '', `raw=${JSON.stringify(raw)}`)
    }
    for (const raw of [null, undefined, 42, {}, []]) {
      assert.equal(cleanTitle(raw), '')
    }
  })
})

describe('title prompt and messages', () => {
  it('states the title rules in the system prompt', () => {
    assert.match(TITLE_SYSTEM_PROMPT, /简洁/)
    assert.match(TITLE_SYSTEM_PROMPT, /具体/)
    assert.match(TITLE_SYSTEM_PROMPT, /像人写的/)
    assert.match(TITLE_SYSTEM_PROMPT, /6[–—~-]18/)
    assert.match(TITLE_SYSTEM_PROMPT, /7 个词/)
    assert.match(TITLE_SYSTEM_PROMPT, /引号/)
    assert.match(TITLE_SYSTEM_PROMPT, /句号/)
    assert.match(TITLE_SYSTEM_PROMPT, /会话/)
    assert.match(TITLE_SYSTEM_PROMPT, /对话/)
    assert.match(TITLE_SYSTEM_PROMPT, /请求/)
    assert.match(TITLE_SYSTEM_PROMPT, /空泛词/)
    assert.match(TITLE_SYSTEM_PROMPT, /编造/)
    assert.match(TITLE_SYSTEM_PROMPT, /只输出标题/)
  })

  it('builds a system + user pair containing the question and the answer digest', () => {
    const messages = buildTitleMessages({
      question: '串口每隔几秒丢一包，怎么排查？',
      answer: '先看波特率与中断优先级，再抓日志比对时间戳。',
    })
    assert.equal(messages.length, 2)
    assert.deepEqual(messages[0], { role: 'system', content: TITLE_SYSTEM_PROMPT })
    assert.equal(messages[1].role, 'user')
    assert.match(messages[1].content, /串口每隔几秒丢一包，怎么排查？/)
    assert.match(messages[1].content, /先看波特率与中断优先级，再抓日志比对时间戳。/)
    assert.match(messages[1].content, /只输出一个标题/)
  })

  it('handles an absent answer and an absent question', () => {
    const noAnswer = buildTitleMessages({ question: '如何排查串口丢包？' })
    assert.match(noAnswer[1].content, /如何排查串口丢包？/)
    assert.doesNotMatch(noAnswer[1].content, /助手回答摘要/)

    const noQuestion = buildTitleMessages({ answer: '先检查接线，再看波特率。' })
    assert.match(noQuestion[1].content, /未提供/)
    assert.match(noQuestion[1].content, /先检查接线，再看波特率。/)
  })

  it('clips long question and answer inputs before they reach the model', () => {
    const messages = buildTitleMessages({
      question: '问'.repeat(5_000),
      answer: '答'.repeat(7_000),
    })
    const user = messages[1].content
    assert.ok(user.includes('问'.repeat(TITLE_QUESTION_MAX)))
    assert.ok(!user.includes('问'.repeat(TITLE_QUESTION_MAX + 1)))
    assert.ok(user.includes('答'.repeat(TITLE_ANSWER_MAX)))
    assert.ok(!user.includes('答'.repeat(TITLE_ANSWER_MAX + 1)))
    assert.ok(user.length < 11_000)
  })
})

describe('pickTitleProvider', () => {
  it('returns the requested seat when it exists', () => {
    assert.equal(pickTitleProvider([SEAT_A, SEAT_B], 'seat-b'), SEAT_B)
    assert.equal(pickTitleProvider([SEAT_A, SEAT_B], ' seat-a '), SEAT_A)
  })

  it('falls back to the first seat for unknown, empty or non-string targetId', () => {
    assert.equal(pickTitleProvider([SEAT_A, SEAT_B], 'ghost'), SEAT_A)
    assert.equal(pickTitleProvider([SEAT_A, SEAT_B], ''), SEAT_A)
    assert.equal(pickTitleProvider([SEAT_A, SEAT_B], undefined), SEAT_A)
    assert.equal(pickTitleProvider([SEAT_A, SEAT_B], 123), SEAT_A)
  })

  it('returns null when there is no usable seat', () => {
    assert.equal(pickTitleProvider([], 'seat-a'), null)
    assert.equal(pickTitleProvider(undefined, 'seat-a'), null)
    assert.equal(pickTitleProvider([null, undefined, 'x'], 'seat-a'), null)
  })
})

describe('generateTitle', () => {
  it('sends one non-streaming, tool-free chat request and cleans the reply', async () => {
    const requests = []
    const fetchImpl = captureFetch(
      chatReply('「排查串口丢包原因」。\n说明：用户问的是串口丢包，回答给了排查步骤。'),
      requests,
    )
    const result = await generateTitle({
      roster: [SEAT_A],
      targetId: 'seat-a',
      question: '串口每隔几秒丢一包，怎么排查？',
      answer: '先看波特率与中断优先级，再抓日志比对时间戳。',
      fetchImpl,
    })
    assert.deepEqual(result, { ok: true, title: '排查串口丢包原因' })
    assert.equal(requests.length, 1)

    const request = requests[0]
    assert.equal(request.url, SEAT_A.endpoint)
    assert.equal(request.init.method, 'POST')
    assert.equal(request.init.headers['content-type'], 'application/json')
    assert.equal(request.init.headers.authorization, 'Bearer sk-aaa-secret-key')
    assert.equal(request.body.model, 'model-a')
    assert.equal(request.body.stream, false)
    assert.equal('tools' in request.body, false)
    assert.equal('tool_choice' in request.body, false)
    assert.equal(request.body.messages.length, 2)
    assert.equal(request.body.messages[0].role, 'system')
    assert.equal(request.body.messages[0].content, TITLE_SYSTEM_PROMPT)
    assert.equal(request.body.messages[1].role, 'user')
    assert.match(request.body.messages[1].content, /串口每隔几秒丢一包，怎么排查？/)
    assert.match(request.body.messages[1].content, /先看波特率与中断优先级，再抓日志比对时间戳。/)
    assert.ok(Object.keys(request.body).sort().every((key) => ['messages', 'model', 'stream'].includes(key)))
  })

  it('cleans quotes, multi-line explanations and overlong output end to end', async () => {
    const cases = [
      { raw: '「排查串口丢包原因」', expected: '排查串口丢包原因' },
      { raw: '"排查串口丢包原因".', expected: '排查串口丢包原因' },
      { raw: '排查串口丢包原因。\n解释：用户问的是串口丢包。', expected: '排查串口丢包原因' },
      { raw: '超'.repeat(45), expected: '超'.repeat(TITLE_MAX_CHARS) },
      { raw: '😀'.repeat(35), expected: '😀'.repeat(TITLE_MAX_CHARS) },
    ]
    for (const item of cases) {
      const requests = []
      const result = await generateTitle({
        roster: [SEAT_A],
        question: 'q',
        fetchImpl: captureFetch(chatReply(item.raw), requests),
      })
      assert.deepEqual(result, { ok: true, title: item.expected }, `raw=${JSON.stringify(item.raw)}`)
    }
  })

  it('uses the seat named by targetId, and falls back to the first seat otherwise', async () => {
    const requests = []
    const fetchImpl = captureFetch(() => chatReply('排查串口丢包原因'), requests)

    const picked = await generateTitle({ roster: [SEAT_A, SEAT_B], targetId: 'seat-b', question: 'q', fetchImpl })
    assert.deepEqual(picked, { ok: true, title: '排查串口丢包原因' })
    assert.equal(requests[0].url, SEAT_B.endpoint)
    assert.equal(requests[0].body.model, 'model-b')
    assert.equal(requests[0].headers.authorization, 'Bearer sk-bbb-secret-key')

    await generateTitle({ roster: [SEAT_A, SEAT_B], targetId: 'ghost', question: 'q', fetchImpl })
    assert.equal(requests[1].url, SEAT_A.endpoint)
    assert.equal(requests[1].body.model, 'model-a')
    assert.equal(requests[1].headers.authorization, 'Bearer sk-aaa-secret-key')

    await generateTitle({ roster: [SEAT_A, SEAT_B], question: 'q', fetchImpl })
    assert.equal(requests[2].url, SEAT_A.endpoint)
    assert.equal(requests[2].body.model, 'model-a')
  })

  it('returns 503 without calling upstream when there are no seats', async () => {
    const result = await generateTitle({ roster: [], question: 'q', fetchImpl: unreachableFetch })
    assert.equal(result.ok, false)
    assert.equal(result.status, 503)
    assert.match(result.error, /座位/)

    const missing = await generateTitle({ roster: undefined, question: 'q', fetchImpl: unreachableFetch })
    assert.equal(missing.status, 503)
  })

  it('returns 503 naming the chosen seat when it has no key (no silent fallback to a keyed seat)', async () => {
    const keyless = { ...SEAT_A, key: '' }
    const blank = { ...SEAT_A, key: '   ' }
    const result = await generateTitle({
      roster: [keyless, SEAT_B],
      targetId: 'seat-a',
      question: 'q',
      fetchImpl: unreachableFetch,
    })
    assert.equal(result.ok, false)
    assert.equal(result.status, 503)
    assert.match(result.error, /甲/)
    assert.match(result.error, /API Key/)
    assert.ok(!result.error.includes('sk-'))

    const blankResult = await generateTitle({ roster: [blank], question: 'q', fetchImpl: unreachableFetch })
    assert.equal(blankResult.status, 503)
    assert.match(blankResult.error, /API Key/)

    // The keyed seat still works when it is the one requested.
    const requests = []
    const ok = await generateTitle({
      roster: [keyless, SEAT_B],
      targetId: 'seat-b',
      question: 'q',
      fetchImpl: captureFetch(chatReply('排查串口丢包原因'), requests),
    })
    assert.deepEqual(ok, { ok: true, title: '排查串口丢包原因' })
    assert.equal(requests[0].headers.authorization, 'Bearer sk-bbb-secret-key')
  })

  it('returns 503 when the chosen seat is missing endpoint or model', async () => {
    const result = await generateTitle({
      roster: [{ ...SEAT_A, endpoint: '' }],
      question: 'q',
      fetchImpl: unreachableFetch,
    })
    assert.equal(result.ok, false)
    assert.equal(result.status, 503)
    assert.match(result.error, /没有配置完整/)

    const noModel = await generateTitle({
      roster: [{ ...SEAT_A, model: '  ' }],
      question: 'q',
      fetchImpl: unreachableFetch,
    })
    assert.equal(noModel.status, 503)
  })

  it('returns 400 when neither question nor answer has content', async () => {
    for (const [question, answer] of [['', ''], ['   ', '\n\t'], [undefined, undefined], [null, null]]) {
      const result = await generateTitle({ roster: [SEAT_A], question, answer, fetchImpl: unreachableFetch })
      assert.equal(result.ok, false, `question=${JSON.stringify(question)}`)
      assert.equal(result.status, 400)
      assert.match(result.error, /缺少问题/)
    }
  })

  it('accepts an answer-only request and labels the missing question', async () => {
    const requests = []
    const result = await generateTitle({
      roster: [SEAT_A],
      question: '',
      answer: '先检查接线，再看波特率配置。',
      fetchImpl: captureFetch(chatReply('排查串口丢包原因'), requests),
    })
    assert.deepEqual(result, { ok: true, title: '排查串口丢包原因' })
    assert.match(requests[0].body.messages[1].content, /未提供/)
    assert.match(requests[0].body.messages[1].content, /先检查接线，再看波特率配置。/)
  })

  it('never echoes upstream error bodies or the seat key to the caller', async () => {
    const leak = 'invalid key sk-aaa-secret-key; prompt excerpt: 用户隐私问题'
    const authFailure = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: captureFetch(jsonResponse({ error: { message: leak } }, 401), []),
    })
    assert.equal(authFailure.ok, false)
    assert.equal(authFailure.status, 502)
    assert.match(authFailure.error, /上游 HTTP 401/)
    assert.ok(!authFailure.error.includes('sk-aaa-secret-key'))
    assert.ok(!authFailure.error.includes('用户隐私问题'))
    assert.ok(!authFailure.error.includes('invalid key'))

    const rawFailure = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: captureFetch(new Response(`internal boom ${SEAT_A.key} 用户隐私问题`, { status: 500 }), []),
    })
    assert.equal(rawFailure.status, 502)
    assert.match(rawFailure.error, /上游 HTTP 500/)
    assert.ok(!rawFailure.error.includes('sk-aaa-secret-key'))
    assert.ok(!rawFailure.error.includes('用户隐私问题'))
    assert.ok(!rawFailure.error.includes('internal boom'))

    const networkFailure = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:443')
      },
    })
    assert.equal(networkFailure.ok, false)
    assert.equal(networkFailure.status, 502)
    assert.equal(networkFailure.error, '标题生成失败（上游服务暂时不可用）')
    assert.ok(!networkFailure.error.includes('10.0.0.5'))

    // An upstream error body that happens to say "超时" is still an HTTP
    // failure (502), not our own timeout (504).
    const misleading = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: captureFetch(jsonResponse({ error: { message: '上游请求超时' } }, 500), []),
    })
    assert.equal(misleading.ok, false)
    assert.equal(misleading.status, 502)
    assert.match(misleading.error, /上游 HTTP 500/)
  })

  it('returns 502 when upstream returns empty or unusable content', async () => {
    const empty = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: captureFetch(chatReply(''), []),
    })
    assert.equal(empty.ok, false)
    assert.equal(empty.status, 502)
    assert.match(empty.error, /标题内容/)

    const whitespace = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: captureFetch(chatReply('   \n  '), []),
    })
    assert.equal(whitespace.status, 502)
    assert.match(whitespace.error, /标题内容/)

    const decoration = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      fetchImpl: captureFetch(chatReply('「」。\n说明：这只是解释。'), []),
    })
    assert.equal(decoration.ok, false)
    assert.equal(decoration.status, 502)
    assert.match(decoration.error, /可用的标题/)
  })

  it('returns 504 when the upstream call times out', async () => {
    const hangingFetch = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('This operation was aborted')
        error.name = 'AbortError'
        reject(error)
      })
    })
    const startedAt = Date.now()
    const result = await generateTitle({
      roster: [SEAT_A],
      question: 'q',
      timeoutMs: 25,
      fetchImpl: hangingFetch,
    })
    assert.equal(result.ok, false)
    assert.equal(result.status, 504)
    assert.match(result.error, /超时/)
    assert.ok(Date.now() - startedAt < 2_000, 'timeout override should fire quickly in tests')
  })

  it('uses a short default timeout for titles', () => {
    assert.equal(TITLE_TIMEOUT_MS, 12_000)
    assert.ok(TITLE_TIMEOUT_MS <= 15_000)
  })
})

describe('POST /api/title', () => {
  let app
  let base
  let dir
  let requests
  let handler

  const postTitle = (body, raw = false) => fetch(`${base}/api/title`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: raw ? String(body) : JSON.stringify(body),
  })

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'roundtable-title-server-'))
    createConfigStore(join(dir, 'config.json')).write([SEAT_A, SEAT_B])
    requests = []
    handler = async () => chatReply('排查串口丢包原因')
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push({ url: String(url), init, body })
      return handler(url, init, body)
    }
    app = createApp({ dataDir: dir, fetchImpl })
    const started = await app.start(0)
    base = started.url
  })

  beforeEach(() => {
    requests.length = 0
    handler = async () => chatReply('排查串口丢包原因')
  })

  after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns { ok: true, title } from the requested seat', async () => {
    const response = await postTitle({
      targetId: 'seat-b',
      question: '串口每隔几秒丢一包，怎么排查？',
      answer: '先看波特率与中断优先级，再抓日志比对时间戳。',
    })
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /application\/json/)
    assert.deepEqual(data, { ok: true, title: '排查串口丢包原因' })
    assert.deepEqual(Object.keys(data).sort(), ['ok', 'title'])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, SEAT_B.endpoint)
    assert.equal(requests[0].body.model, 'model-b')
    assert.equal(requests[0].init.headers.authorization, 'Bearer sk-bbb-secret-key')
    assert.equal(requests[0].body.stream, false)
    assert.equal('tools' in requests[0].body, false)
    assert.match(requests[0].body.messages[1].content, /串口每隔几秒丢一包，怎么排查？/)
    assert.match(requests[0].body.messages[1].content, /先看波特率与中断优先级/)
  })

  it('falls back to the first seat for an unknown or missing targetId', async () => {
    const unknown = await postTitle({ targetId: 'ghost', question: 'q' })
    assert.equal(unknown.status, 200)
    assert.deepEqual(await unknown.json(), { ok: true, title: '排查串口丢包原因' })
    assert.equal(requests[0].url, SEAT_A.endpoint)
    assert.equal(requests[0].body.model, 'model-a')

    const omitted = await postTitle({ question: 'q' })
    assert.equal(omitted.status, 200)
    assert.equal(requests[1].url, SEAT_A.endpoint)
  })

  it('cleans a model reply with quotes and multiple lines over HTTP', async () => {
    handler = async () => chatReply('“排查串口丢包原因”。\n说明：这一段不应该出现在标题里。')
    const response = await postTitle({ targetId: 'seat-a', question: 'q' })
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(data, { ok: true, title: '排查串口丢包原因' })
  })

  it('returns 400 { ok: false, error } when there is nothing to title', async () => {
    const response = await postTitle({ question: '   ', answer: '' })
    const data = await response.json()
    assert.equal(response.status, 400)
    assert.equal(data.ok, false)
    assert.match(data.error, /缺少问题/)
    assert.deepEqual(Object.keys(data).sort(), ['error', 'ok'])
    assert.equal(requests.length, 0)
  })

  it('returns 405 for non-POST methods', async () => {
    const response = await fetch(`${base}/api/title`)
    assert.equal(response.status, 405)
    assert.deepEqual(await response.json(), { ok: false, error: 'method not allowed' })
  })

  it('returns 400 { ok: false, error } for a non-object JSON body', async () => {
    const response = await postTitle('[]', true)
    const data = await response.json()
    assert.equal(response.status, 400)
    assert.equal(data.ok, false)
    assert.match(data.error, /请求体必须是对象/)
    assert.equal(requests.length, 0)
  })

  it('returns 400 { ok: false, error } for malformed JSON', async () => {
    const response = await postTitle('{not json', true)
    const data = await response.json()
    assert.equal(response.status, 400)
    assert.equal(data.ok, false)
    assert.equal(data.error, '请求体不是合法的 JSON')
    assert.equal(requests.length, 0)
  })

  it('returns 502 with a sanitized error when upstream rejects the title call', async () => {
    handler = async () => jsonResponse({
      error: { message: 'bad key sk-bbb-secret-key; prompt excerpt: 用户机密问题' },
    }, 403)
    const response = await postTitle({ targetId: 'seat-b', question: 'q' })
    const data = await response.json()
    assert.equal(response.status, 502)
    assert.equal(data.ok, false)
    assert.match(data.error, /上游 HTTP 403/)
    const serialized = JSON.stringify(data)
    assert.ok(!serialized.includes('sk-bbb-secret-key'))
    assert.ok(!serialized.includes('sk-'))
    assert.ok(!serialized.includes('用户机密问题'))
    assert.equal(requests.length, 1)
  })

  it('returns 502 when the model returns only decoration', async () => {
    handler = async () => chatReply('「」。\n说明：这只是解释。')
    const response = await postTitle({ question: 'q' })
    const data = await response.json()
    assert.equal(response.status, 502)
    assert.equal(data.ok, false)
    assert.match(data.error, /可用的标题/)
    assert.equal(requests.length, 1)
  })

  it('returns 503 when the chosen seat has no API key', async () => {
    const original = app.store.read()
    try {
      app.store.write([{ ...SEAT_A, key: '' }, SEAT_B])
      const response = await postTitle({ targetId: 'seat-a', question: 'q' })
      const data = await response.json()
      assert.equal(response.status, 503)
      assert.equal(data.ok, false)
      assert.match(data.error, /甲/)
      assert.match(data.error, /API Key/)
      assert.equal(requests.length, 0)
    } finally {
      app.store.write(original)
    }
  })

  it('returns 503 for a fresh roster with no configured keys', async () => {
    const original = app.store.read()
    try {
      app.store.write([])
      const response = await postTitle({ targetId: 'deepseek', question: 'q' })
      const data = await response.json()
      assert.equal(response.status, 503)
      assert.equal(data.ok, false)
      assert.match(data.error, /DeepSeek/)
      assert.match(data.error, /API Key/)
      assert.equal(requests.length, 0)
    } finally {
      app.store.write(original)
    }
  })

  it('leaves the status route intact', async () => {
    const response = await fetch(`${base}/api/status`)
    const data = await response.json()
    assert.equal(response.status, 200)
    assert.equal(data.ok, true)
    assert.equal(data.providers.length, 2)
    assert.equal(data.providers[0].hasKey, true)
    assert.ok(!JSON.stringify(data).includes('sk-aaa-secret-key'))
  })
})
