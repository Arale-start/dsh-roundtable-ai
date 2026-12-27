// The roster: which AIs sit at the round table.
//
// Unlike the first version, the seats are not hard-coded. The user owns the
// list — adds, edits and removes seats, up to `LIMITS.max` and never below
// `LIMITS.min`. This module holds every rule about that list and nothing about
// HTTP or files, so the dev server and the future DSH plugin share it.

import { canonicalEndpoint } from './endpoints.js'
import { resolveCapacity } from './model-capacity.js'

/** How many seats a table may have. Sessions pick at most `MAX_MEMBERS` of them. */
export const LIMITS = Object.freeze({ min: 1, max: 17 })

/** Per-seat context capacity defaults (used when the user leaves them blank). */
export const CAPACITY_DEFAULTS = Object.freeze({ contextWindow: 131072, maxTokens: 4096 })
export const CAPACITY_LIMITS = Object.freeze({
  minWindow: 2048,
  maxWindow: 4_000_000,
  minTokens: 128,
  maxTokens: 131072,
})

/** Accent colours handed out to new seats, in order, recycling when exhausted. */
export const COLORS = Object.freeze([
  '#4d6bfe', '#10a37f', '#1f2329', '#d97706', '#7c3aed', '#0ea5e9', '#e11d48',
])

/**
 * Starter seats for a fresh install. Endpoints are the OpenAI-compatible chat
 * completions URL of each vendor; the user may point them anywhere.
 */
export const DEFAULT_PROVIDERS = Object.freeze([
  {
    id: 'deepseek',
    label: 'DeepSeek',
    model: 'deepseek-flash',
    endpoint: 'https://api.deepseek.com/chat/completions',
  },
  {
    id: 'openai',
    label: 'GPT',
    model: 'gpt-4o-mini',
    endpoint: 'https://api.openai.com/v1/chat/completions',
  },
  {
    id: 'xai',
    label: 'Grok',
    model: 'grok-3-mini',
    endpoint: 'https://api.x.ai/v1/chat/completions',
  },
])

/** @typedef {{ id: string, label: string, endpoint: string, model: string, key: string, color: string, contextWindow: number, maxTokens: number }} Provider */

/** Clamp one capacity number, falling back to the default when absent/invalid. */
export function normalizeCapacity(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** The two capacity fields of a seat, clamped to sane ranges. */
export function capacityOf(raw = {}) {
  return {
    contextWindow: normalizeCapacity(raw.contextWindow, CAPACITY_DEFAULTS.contextWindow, CAPACITY_LIMITS.minWindow, CAPACITY_LIMITS.maxWindow),
    maxTokens: normalizeCapacity(raw.maxTokens, CAPACITY_DEFAULTS.maxTokens, CAPACITY_LIMITS.minTokens, CAPACITY_LIMITS.maxTokens),
  }
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'

function randomId(existing) {
  const taken = new Set(existing.map((provider) => provider.id))
  for (let attempt = 0; attempt < 50; attempt += 1) {
    let suffix = ''
    for (let index = 0; index < 8; index += 1) {
      suffix += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]
    }
    const id = `seat_${suffix}`
    if (!taken.has(id)) return id
  }
  return `seat_${Date.now().toString(36)}`
}

function pickColor(roster) {
  const used = new Set(roster.map((provider) => provider.color))
  const free = COLORS.find((color) => !used.has(color))
  return free || COLORS[roster.length % COLORS.length]
}

/** `sk-ab…cd12` so a stored key is recognisable without being readable. */
export function keyHintFor(key) {
  if (!key) return ''
  if (key.length <= 10) return '已配置'
  return `${key.slice(0, 5)}…${key.slice(-4)}`
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/**
 * Validate the fields a user typed. Endpoint must be an absolute http(s) URL:
 * loopback and LAN addresses are legitimate for local models.
 *
 * @param {{label?: string, endpoint?: string, model?: string}} input
 * @returns {{ ok: true, value: {label: string, endpoint: string, model: string} } | { ok: false, error: string }}
 */
export function validateProviderFields(input) {
  const label = text(input && input.label, 40)
  const model = text(input && input.model, 120)
  const endpoint = text(input && input.endpoint, 500)

  if (!label) return { ok: false, error: '名称不能为空' }
  if (!model) return { ok: false, error: '模型名不能为空' }
  if (!endpoint) return { ok: false, error: '接口地址不能为空' }

  let url
  try {
    url = new URL(endpoint)
  } catch {
    return { ok: false, error: '接口地址不是合法的 URL' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: '接口地址要以 http:// 或 https:// 开头' }
  }
  // Repair the usual paste: a relay's base URL ("…/v1") needs the endpoint path.
  return { ok: true, value: { label, endpoint: canonicalEndpoint(endpoint), model } }
}

/** @param {unknown} raw */
function normalizeModelCapacities(raw) {
  const map = {}
  if (!raw || typeof raw !== 'object') return map
  for (const [id, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object') continue
    const window = Number(value.contextWindow)
    const tokens = Number(value.maxTokens)
    if (!Number.isFinite(window) || window <= 0) continue
    map[id.slice(0, 120)] = {
      contextWindow: Math.round(window),
      maxTokens: Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 4096,
    }
    if (Object.keys(map).length >= 200) break
  }
  return map
}

/**
 * Normalize whatever was on disk into a usable roster: missing ids, colours and
 * keys are filled in; entries that are not objects are dropped. An unusable
 * roster (empty, or below the minimum) falls back to the starter seats so the
 * table always has someone at it.
 *
 * @param {unknown} raw
 * @returns {Provider[]}
 */
export function normalizeRoster(raw) {
  const list = Array.isArray(raw) ? raw : []
  /** @type {Provider[]} */
  const roster = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const label = text(item.label, 40) || '未命名'
    const endpoint = text(item.endpoint, 500)
    const model = text(item.model, 120)
    if (!endpoint || !model) continue
    const modelCapacities = normalizeModelCapacities(item.modelCapacities)
    roster.push({
      id: text(item.id, 60) || `seat_${roster.length + 1}`,
      label,
      endpoint,
      model,
      key: typeof item.key === 'string' ? item.key.trim() : '',
      color: text(item.color, 20) || COLORS[roster.length % COLORS.length],
      modelCapacities,
      ...resolveCapacity(model, modelCapacities),
    })
  }
  if (roster.length < LIMITS.min) return defaultRoster()
  return roster.slice(0, LIMITS.max)
}

/** A fresh table with the starter seats and no keys. */
export function defaultRoster() {
  return DEFAULT_PROVIDERS.map((provider, index) => ({
    id: provider.id,
    label: provider.label,
    endpoint: provider.endpoint,
    model: provider.model,
    key: '',
    color: COLORS[index % COLORS.length],
    modelCapacities: {},
    ...resolveCapacity(provider.model),
  }))
}

/**
 * @param {Provider[]} roster
 * @param {{label?: string, endpoint?: string, model?: string, key?: string}} input
 */
export function addProvider(roster, input) {
  if (roster.length >= LIMITS.max) {
    return { ok: false, error: `最多 ${LIMITS.max} 个 API，先删掉一个再添加`, roster }
  }
  const checked = validateProviderFields(input)
  if (!checked.ok) return { ok: false, error: checked.error, roster }

  const provider = {
    id: randomId(roster),
    label: checked.value.label,
    endpoint: checked.value.endpoint,
    model: checked.value.model,
    key: typeof input.key === 'string' ? input.key.trim() : '',
    color: pickColor(roster),
    modelCapacities: {},
    ...resolveCapacity(checked.value.model),
  }
  return { ok: true, roster: [...roster, provider], provider }
}

/**
 * Patch one seat. Fields that are absent stay as they are; an empty key clears
 * the stored key, which is how the UI's 「清除」 works.
 *
 * @param {Provider[]} roster
 * @param {string} id
 * @param {{label?: string, endpoint?: string, model?: string, key?: string}} patch
 */
export function updateProvider(roster, id, patch) {
  const index = roster.findIndex((provider) => provider.id === id)
  if (index < 0) return { ok: false, error: '找不到这个 API', roster }

  const current = roster[index]
  const merged = {
    label: patch.label === undefined ? current.label : patch.label,
    endpoint: patch.endpoint === undefined ? current.endpoint : patch.endpoint,
    model: patch.model === undefined ? current.model : patch.model,
  }
  const checked = validateProviderFields(merged)
  if (!checked.ok) return { ok: false, error: checked.error, roster }

  const changed = canonicalEndpoint(current.endpoint) !== checked.value.endpoint
  if (changed && current.key && patch.key === undefined) {
    return { ok: false, error: '接口已改变，请重新填写 API Key 或明确清除旧 Key', roster }
  }
  const modelCapacities = changed ? {} : current.modelCapacities
  const key = patch.key === undefined ? current.key : String(patch.key).trim()
  // 容量不接收手动值：按「/models 元数据 > 名称表 > 默认」自动解析。
  const capacities = resolveCapacity(checked.value.model, modelCapacities)
  const next = roster.slice()
  next[index] = { ...current, ...checked.value, key, modelCapacities, ...capacities }
  return { ok: true, roster: next, provider: next[index] }
}

/**
 * Merge capacities returned by the provider's /models into one seat.
 *
 * @param {Provider[]} roster
 * @param {string} id
 * @param {Record<string, {contextWindow: number, maxTokens: number}>} capacities
 */
export function mergeModelCapacities(roster, id, capacities) {
  const index = roster.findIndex((provider) => provider.id === id)
  if (index < 0) return { ok: false, roster }
  const current = roster[index]
  const merged = { ...normalizeModelCapacities(current.modelCapacities), ...normalizeModelCapacities(capacities) }
  const next = roster.slice()
  next[index] = {
    ...current,
    modelCapacities: merged,
    ...resolveCapacity(current.model, merged),
  }
  return { ok: true, roster: next, provider: next[index] }
}

/**
 * @param {Provider[]} roster
 * @param {string} id
 */
export function removeProvider(roster, id) {
  if (roster.length <= LIMITS.min) {
    return { ok: false, error: `至少保留 ${LIMITS.min} 个 API`, roster }
  }
  if (!roster.some((provider) => provider.id === id)) {
    return { ok: false, error: '找不到这个 API', roster }
  }
  return { ok: true, roster: roster.filter((provider) => provider.id !== id) }
}

/**
 * What the browser is allowed to know: everything except the key itself.
 *
 * @param {Provider[]} roster
 */
export function describe(roster) {
  return {
    ok: true,
    limits: { min: LIMITS.min, max: LIMITS.max },
    providers: roster.map((provider) => ({
      id: provider.id,
      label: provider.label,
      endpoint: provider.endpoint,
      model: provider.model,
      color: provider.color,
      contextWindow: provider.contextWindow ?? CAPACITY_DEFAULTS.contextWindow,
      maxTokens: provider.maxTokens ?? CAPACITY_DEFAULTS.maxTokens,
      hasKey: Boolean(provider.key),
      keyHint: keyHintFor(provider.key),
    })),
  }
}

/**
 * Seats a request asked for, in roster order. Unknown ids are dropped rather
 * than failing the round.
 *
 * @param {Provider[]} roster
 * @param {string[] | undefined} targets
 */
export function selectProviders(roster, targets) {
  if (!Array.isArray(targets) || targets.length === 0) return roster
  const wanted = new Set(targets)
  return roster.filter((provider) => wanted.has(provider.id))
}
