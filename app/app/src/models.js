// Model discovery: ask the provider what models it serves.
//
// The model field stays free text — gateways rename models, and some hide the
// list — but a seat can also pull the list from its endpoint (the OpenAI
// `/models` convention) and offer it as autocomplete. Everything here is pure
// except `fetchModels`, which takes its `fetch` as an argument like the rest of
// the core.

import { canonicalEndpoint } from './endpoints.js'

const MAX_MODELS = 500

/**
 * Derive the models URL from a chat-completions endpoint. A base URL pasted by
 * the user is canonicalized first, so "https://host/v1" still works.
 *
 *   …/v1/chat/completions → …/v1/models
 *   …/chat/completions    → …/models
 *   …/v1                  → …/v1/models
 *
 * @param {string} endpoint
 * @returns {URL}
 */
export function modelsUrlFor(endpoint) {
  const url = new URL(canonicalEndpoint(endpoint))
  let path = url.pathname.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(path)) path = path.replace(/\/chat\/completions$/i, '')
  else if (/\/completions$/i.test(path)) path = path.replace(/\/completions$/i, '')
  url.pathname = `${path}/models`
  url.search = ''
  url.hash = ''
  return url
}

/**
 * Read the ids out of whatever the endpoint returned. Accepts the OpenAI shape
 * (`{data:[{id}]}`), a bare list, and the looser `{models:[…]}` variants some
 * gateways use.
 *
 * @param {unknown} payload
 * @returns {string[]}
 */
export function parseModelList(payload) {
  const collect = (value) => {
    if (typeof value === 'string') return value.trim() ? [value.trim()] : []
    if (value && typeof value === 'object') {
      const id = value.id || value.name || value.model
      return typeof id === 'string' && id.trim() ? [id.trim()] : []
    }
    return []
  }

  let raw = []
  if (Array.isArray(payload)) raw = payload
  else if (payload && typeof payload === 'object') {
    for (const key of ['data', 'models', 'items', 'results']) {
      if (Array.isArray(payload[key])) {
        raw = payload[key]
        break
      }
    }
  }

  const seen = new Set()
  const models = []
  for (const item of raw) {
    for (const id of collect(item)) {
      if (seen.has(id)) continue
      seen.add(id)
      models.push(id)
      if (models.length >= MAX_MODELS) return models
    }
  }
  return models
}

/**
 * Read the per-model capacity metadata out of the same payload, when the
 * provider reports it (OpenAI's /models returns `context_window` and
 * `max_output_tokens`). Everything else is ignored.
 *
 * @param {unknown} payload
 * @returns {Record<string, {contextWindow: number, maxTokens: number}>}
 */
export function parseModelCapacities(payload) {
  let raw = []
  if (Array.isArray(payload)) raw = payload
  else if (payload && typeof payload === 'object') {
    for (const key of ['data', 'models', 'items', 'results']) {
      if (Array.isArray(payload[key])) {
        raw = payload[key]
        break
      }
    }
  }
  const capacities = {}
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const id = item.id || item.name || item.model
    if (typeof id !== 'string' || !id.trim()) continue
    const window = Number(
      item.context_window ?? item.contextWindow ?? item.context_length ?? item.max_context_length,
    )
    const tokens = Number(
      item.max_output_tokens ?? item.maxTokens ?? item.maxOutputTokens ?? item.max_completion_tokens,
    )
    if (!Number.isFinite(window) || window <= 0) continue
    capacities[id.trim()] = {
      contextWindow: Math.round(window),
      maxTokens: Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 4096,
    }
  }
  return capacities
}

/**
 * GET the provider's model list.
 *
 * Always resolves: a failure is a result the UI can show next to the seat.
 *
 * @param {{ endpoint: string, key?: string, timeoutMs?: number, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ ok: true, models: string[], url: string } | { ok: false, error: string, url: string }>}
 */
export async function fetchModels(options) {
  const url = modelsUrlFor(options.endpoint)
  const key = typeof options.key === 'string' ? options.key.trim() : ''
  const timeoutMs = options.timeoutMs || 20_000
  const doFetch = options.fetchImpl || globalThis.fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    /** @type {Record<string,string>} */
    const headers = { accept: 'application/json' }
    if (key) headers.authorization = `Bearer ${key}`

    const response = await doFetch(url.href, { method: 'GET', headers, signal: controller.signal })
    const raw = await response.text()
    /** @type {any} */
    let parsed = null
    try {
      parsed = raw ? JSON.parse(raw) : null
    } catch {
      parsed = null
    }

    if (!response.ok) {
      const detail =
        (parsed && parsed.error && (parsed.error.message || parsed.error.type)) ||
        raw.slice(0, 200) ||
        `HTTP ${response.status}`
      return { ok: false, error: `HTTP ${response.status}: ${detail}`, url: url.href }
    }

    const models = parseModelList(parsed)
    const capacities = parseModelCapacities(parsed)
    return { ok: true, models, capacities, url: url.href }
  } catch (error) {
    const aborted = error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
    return {
      ok: false,
      error: aborted ? `拉取超时（${Math.round(timeoutMs / 1000)} 秒）` : String((error && error.message) || error),
      url: url.href,
    }
  } finally {
    clearTimeout(timer)
  }
}
