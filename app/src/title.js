// Model-written conversation titles.
//
// The client asks for a title once a session gets its first answer. This module
// turns the question + answer digest into one short, concrete, human-sounding
// title through the same provider path the round table already uses: one plain
// non-streaming chat completion with no tools and a short timeout.
//
// Kept free of HTTP so it can be unit-tested with a fake `fetch` and reused by
// the standalone server (and any future plugin wrapper). The server route only
// maps the outcome to a status code; upstream error bodies and keys never leave
// this module.
//
//   generateTitle({ roster, targetId?, question, answer?, fetchImpl?, timeoutMs? })
//     → { ok: true, title } | { ok: false, status, error }

import { callProvider } from './chat.js'

/** Short on purpose: a title is a nice-to-have, never worth blocking a reply. */
export const TITLE_TIMEOUT_MS = 12_000

/** Hard cap after cleaning; Chinese titles usually land well below this. */
export const TITLE_MAX_CHARS = 30

/** Inputs are clipped before they reach the prompt (the client already clips). */
export const TITLE_QUESTION_MAX = 4_000
export const TITLE_ANSWER_MAX = 6_000

/** Minimum title length guidance the prompt asks the model for. */
export const TITLE_GUIDANCE = Object.freeze({
  chineseMin: 6,
  chineseMax: 18,
  englishMaxWords: 7,
})

export const TITLE_SYSTEM_PROMPT = [
  '你是会话标题生成助手。请根据用户的问题和助手回答的摘要，为这段对话写一个标题。',
  '要求：',
  '1. 简洁、具体、像人写的标题，直接点出话题、任务或结论，例如“排查串口丢包原因”“对比两套部署方案”。',
  '2. 中文标题约 6–18 个字；英文标题不超过 7 个词；标题语言跟随用户问题的主要语言。',
  '3. 只输出标题本身：不要引号、书名号、括号、句号、序号或解释，不要换行，也不要“标题：”之类的前缀。',
  '4. 不要用“会话”“对话”“请求”“问题”“助手”“聊天”这类空泛词。',
  '5. 只依据给出的问题和回答，不要编造没有出现的事实、数字或结论。',
].join('\n')

// Characters stripped from both ends of a model-written title: whitespace,
// ASCII/curly quotes, CJK corner brackets and book-title marks, markdown bold.
const EDGE_CHARS = /^[\s"'`“”‘’「」『』《》〈〉*]+|[\s"'`“”‘’「」『』《》〈〉*]+$/g
// "1. ", "- ", "• ", "## " — list/heading decoration a model sometimes adds.
const LEADING_MARKERS = /^(?:#{1,6}\s+|[-*•·]\s+|\d+[.、)）]\s+)/u
// A redundant label in front of the actual title.
const TITLE_LABEL = /^(?:会话标题|标题|题目)\s*[:：]\s*/u
// Sentence-ending dots only; interior dots such as "v0.08" stay untouched.
const TRAILING_PERIODS = /[。．.]+$/u

/** Trim then cap without splitting a surrogate pair (Array.from counts code points). */
function clipInput(raw, limit) {
  if (typeof raw !== 'string') return ''
  const text = raw.trim()
  if (text.length <= limit) return text
  return Array.from(text.slice(0, limit * 2)).slice(0, limit).join('').trim()
}

/**
 * Clean one line of model output: strip a label/list marker, surrounding
 * quotes and brackets, trailing periods and surrounding whitespace, then cap at
 * TITLE_MAX_CHARS code points.
 *
 * @param {string} line
 * @returns {string}
 */
function cleanTitleLine(line) {
  let title = line
  for (let pass = 0; pass < 6; pass += 1) {
    const before = title
    title = title.replace(TITLE_LABEL, '')
    title = title.replace(LEADING_MARKERS, '')
    title = title.replace(EDGE_CHARS, '').trim()
    title = title.replace(TRAILING_PERIODS, '').trim()
    if (title === before) break
  }
  title = title.replace(/\s+/g, ' ').trim()
  if (Array.from(title).length > TITLE_MAX_CHARS) {
    title = Array.from(title).slice(0, TITLE_MAX_CHARS).join('')
    // Truncation may leave a dangling quote/period; clean the new edge once.
    title = title.replace(EDGE_CHARS, '').replace(TRAILING_PERIODS, '').trim()
  }
  return title
}

/**
 * Turn raw model output into a title the UI can show. Only the first non-empty
 * line is used: anything after it is explanation, not part of the title. The
 * one exception is a first line that is only a label ("标题：") or a list
 * marker — then the next non-empty line is the title. Purely decorative first
 * lines ("「」。") are not skipped, so an unusable answer fails instead of
 * turning the model's explanation into a title.
 * Returns '' when nothing usable is left (callers report an error then).
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function cleanTitle(raw) {
  if (typeof raw !== 'string') return ''
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (!lines.length) return ''
  const first = lines[0]
  const cleaned = cleanTitleLine(first)
  if (cleaned) return cleaned
  if (TITLE_LABEL.test(first) || LEADING_MARKERS.test(first)) {
    for (const line of lines.slice(1)) {
      const next = cleanTitleLine(line)
      if (next) return next
    }
  }
  return ''
}

/**
 * System + user messages for the title request. The question and the answer
 * digest are clipped; an absent question is labelled instead of omitted so the
 * model never sees a dangling "answer" block.
 *
 * @param {{ question?: unknown, answer?: unknown }} [input]
 * @returns {{ role: 'system'|'user', content: string }[]}
 */
export function buildTitleMessages(input = {}) {
  const question = clipInput(input.question, TITLE_QUESTION_MAX)
  const answer = clipInput(input.answer, TITLE_ANSWER_MAX)
  const parts = [`【用户的问题】\n${question || '（未提供）'}`]
  if (answer) parts.push(`【助手回答摘要】\n${answer}`)
  parts.push('请只输出一个标题，不要任何解释。')
  return [
    { role: 'system', content: TITLE_SYSTEM_PROMPT },
    { role: 'user', content: parts.join('\n\n') },
  ]
}

/**
 * Pick the seat that writes the title: the requested one when it exists,
 * use the first seat only when no target was specified. No key fallback — the caller decides that in a
 * later check so the error can name the seat the user picked.
 *
 * @param {unknown} roster
 * @param {unknown} targetId
 * @returns {any | null}
 */
export function pickTitleProvider(roster, targetId) {
  const seats = Array.isArray(roster) ? roster.filter((seat) => seat && typeof seat === 'object') : []
  if (!seats.length) return null
  const wanted = typeof targetId === 'string' ? targetId.trim() : ''
  if (wanted) {
    const found = seats.find((seat) => seat.id === wanted)
    return found || null
  }
  return seats[0]
}

/** Display-safe seat name for error messages (never includes the key). */
function seatLabel(provider) {
  const label = typeof provider.label === 'string' ? provider.label.trim() : ''
  return (label || '所选座位').slice(0, 40)
}

/**
 * Ask one seat for a session title.
 *
 * Status mapping (the server forwards it verbatim):
 *   400 — no question and no answer to work from
 *   502 — upstream failed, had no content, or returned nothing usable
 *   503 — no seat, seat without a key, or incomplete seat configuration
 *   504 — upstream timed out
 *
 * Upstream error bodies are deliberately not echoed: providers sometimes put
 * request content or key fragments in them.
 *
 * @param {{
 *   roster?: unknown,
 *   targetId?: unknown,
 *   question?: unknown,
 *   answer?: unknown,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 * @returns {Promise<{ ok: true, title: string } | { ok: false, status: number, error: string }>}
 */
export async function generateTitle(options = {}) {
  const question = clipInput(options.question, TITLE_QUESTION_MAX)
  const answer = clipInput(options.answer, TITLE_ANSWER_MAX)
  if (!question && !answer) {
    return { ok: false, status: 400, error: '缺少问题内容' }
  }

  const provider = pickTitleProvider(options.roster, options.targetId)
  if (!provider && options.targetId && options.roster?.length) {
    return { ok: false, status: 400, error: '指定的标题座位已不存在，请重新选择' }
  }
  if (!provider) {
    return { ok: false, status: 503, error: '没有可用的座位，请先添加一个 API' }
  }

  const key = typeof provider.key === 'string' ? provider.key.trim() : ''
  if (!key) {
    return { ok: false, status: 503, error: `座位「${seatLabel(provider)}」还没有配置 API Key` }
  }
  if (typeof provider.endpoint !== 'string' || !provider.endpoint.trim()
    || typeof provider.model !== 'string' || !provider.model.trim()) {
    return { ok: false, status: 503, error: `座位「${seatLabel(provider)}」的接口地址或模型没有配置完整` }
  }

  const requestedTimeout = Number(options.timeoutMs)
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? requestedTimeout
    : TITLE_TIMEOUT_MS

  let result
  try {
    result = await callProvider(provider, {
      messages: buildTitleMessages({ question, answer }),
      timeoutMs,
      fetchImpl: options.fetchImpl,
    })
  } catch {
    return { ok: false, status: 502, error: '标题生成失败（上游服务暂时不可用）' }
  }

  if (!result || !result.ok) {
    const upstream = String((result && result.error) || '')
    // HTTP statuses are checked first: an upstream error body may itself
    // mention "超时" or "空内容" and must not be misread as a local timeout.
    const httpStatus = /^HTTP (\d{3})/.exec(upstream)
    if (httpStatus) {
      return { ok: false, status: 502, error: `标题生成失败（上游 HTTP ${httpStatus[1]}）` }
    }
    if (/超时/.test(upstream)) {
      return { ok: false, status: 504, error: '标题生成超时，请稍后再试' }
    }
    if (/空内容/.test(upstream)) {
      return { ok: false, status: 502, error: '模型没有返回标题内容' }
    }
    return { ok: false, status: 502, error: '标题生成失败（上游服务暂时不可用）' }
  }

  const title = cleanTitle(result.text)
  if (!title) {
    return { ok: false, status: 502, error: '模型没有返回可用的标题' }
  }
  return { ok: true, title }
}
