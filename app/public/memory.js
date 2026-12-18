// 长期记忆（浏览器端，纯函数）：存储归一化、合并去重、关键词检索打分。
// 不碰 DOM、不发请求，方便直接跑测试。

export const MEMORY_STORE_LIMITS = Object.freeze({
  perEntry: 200,
  maxEntries: 120,
  injectEntries: 3,
  injectChars: 120,
})

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/** 归一化键：只按文本去重。 */
export function memoryKey(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

/** @param {unknown} raw */
export function normalizeMemories(raw) {
  const list = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const memories = []
  for (const item of list) {
    const entry = text(item && item.text, MEMORY_STORE_LIMITS.perEntry)
    if (!entry) continue
    const key = memoryKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    memories.push({
      id: text(item && item.id, 80) || `m_${memories.length + 1}_${Date.now().toString(36)}`,
      text: entry,
      at: Number.isFinite(item && item.at) ? item.at : Date.now(),
      round: Number.isFinite(item && item.round) ? Math.max(0, Math.round(item.round)) : 0,
      hits: Number.isFinite(item && item.hits) ? Math.max(0, Math.round(item.hits)) : 0,
    })
    if (memories.length >= MEMORY_STORE_LIMITS.maxEntries) break
  }
  return memories
}

/**
 * Merge newly extracted lines into the store: dedupe, refresh round, evict the
 * least useful (fewer hits, then older) when over capacity.
 *
 * @param {any[]} memories existing store
 * @param {unknown} rawLines new lines
 * @param {number} round the round these lines came from
 * @param {number} [at]
 */
export function mergeMemories(memories, rawLines, round, at = Date.now()) {
  const store = normalizeMemories(memories)
  const byKey = new Map(store.map((memory) => [memoryKey(memory.text), memory]))
  for (const line of Array.isArray(rawLines) ? rawLines : []) {
    const entry = text(line, MEMORY_STORE_LIMITS.perEntry)
    if (!entry || /^(无|none)$/i.test(entry)) continue
    const key = memoryKey(entry)
    const existing = byKey.get(key)
    if (existing) {
      existing.round = Math.max(existing.round, round)
      existing.at = Math.max(existing.at, at)
      continue
    }
    const memory = {
      id: `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      text: entry,
      at,
      round,
      hits: 0,
    }
    byKey.set(key, memory)
    store.push(memory)
  }
  if (store.length > MEMORY_STORE_LIMITS.maxEntries) {
    store.sort((a, b) => (a.hits - b.hits) || (a.at - b.at))
    store.splice(0, store.length - MEMORY_STORE_LIMITS.maxEntries)
  }
  store.sort((a, b) => (b.hits - a.hits) || (b.at - a.at))
  return store
}

/** Query tokens: CJK 2-grams + ASCII words, lower-cased. */
export function queryTokens(value) {
  const query = memoryKey(value)
  if (!query) return []
  const tokens = []
  const cjk = query.replace(/[\x00-\x7f]+/g, ' ')
  for (let index = 0; index < cjk.length - 1; index += 1) {
    const pair = cjk.slice(index, index + 2)
    if (!pair.includes(' ')) tokens.push(pair)
  }
  const ascii = query.match(/[a-z0-9]+/g) || []
  tokens.push(...ascii, query)
  return tokens
}

/** Score = matched query tokens / query tokens; tie-break by hits then recency. */
export function scoreMemories(memories, query, limit = MEMORY_STORE_LIMITS.injectEntries) {
  const store = normalizeMemories(memories)
  const tokens = queryTokens(query)
  if (!tokens.length) return []
  const scored = store.map((memory) => {
    const hay = memoryKey(memory.text)
    const matched = tokens.filter((token) => hay.includes(token)).length
    return { memory, score: matched / tokens.length }
  })
  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => (b.score - a.score) || (b.memory.hits - a.memory.hits) || (b.memory.at - a.memory.at))
    .slice(0, limit)
    .map((item) => item.memory)
}
