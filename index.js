// 圆桌ai — Host half of the DeepSeek Harness plugin.
//
// The plugin runs the native panel's API backend on a loopback HTTP server and
// exposes the roundtable operations as Host tools. There is no standalone web
// UI or classic panel: the native panel reads API/assets through the DSH-origin
// proxy routes below.
//
// Routes (registered through ctx.webServer):
//   GET /roundtable-ai/workspace       -> list a scope of the side Agent's artifact workspace
//   GET /roundtable-ai/workspace/file  -> preview/download one artifact (text JSON, images raw)
//   GET /roundtable-ai/workspace/preview -> inline HTML/PDF/image preview; Office via DSH officeKit -> PDF
//   POST /roundtable-ai/workspace/open -> reveal an artifact folder/file in Explorer

import { existsSync, mkdirSync, readFileSync, realpathSync, lstatSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

import { createApp } from './app/src/server.js'
import { createHarnessBridge, normalizeHarnessMode, selectHarnessTools } from './harness-bridge.js'
import { PRESET_SKILLS, SKILL_LIMITS } from './app/src/skills.js'
import { createWorkspaceHost, mimeTypeForName } from './workspace.js'

export const name = 'roundtable-ai'
export const inject = ['tools', 'agents']

const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url))
const APP_PUBLIC_DIR = join(PLUGIN_ROOT, 'app', 'public')
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const DATA_DIR = process.env.ROUNDTABLE_AI_DATA_DIR || join(DSH_HOME, 'data', 'roundtable-ai')
const AGENTS_HOME = process.env.DSH_AGENTS_HOME || join(homedir(), '.agents')
const USER_SKILL_ROOTS = Object.freeze([join(DSH_HOME, 'skills'), join(AGENTS_HOME, 'skills')])
const SKILL_OVERRIDE_FILE = join(DATA_DIR, 'skill-overrides.json')
const PREFERRED_PORT = Number.isInteger(Number(process.env.ROUNDTABLE_AI_PORT))
  ? Number(process.env.ROUNDTABLE_AI_PORT)
  : 4400
const MAX_PROXY_BODY = 40 * 1024 * 1024
const OFFICE_PREVIEW_TIMEOUT_MS = 90_000

const textResult = (text) => [{ type: 'text', text }]

function harnessNote(value) {
  if (!value || !value.harnessTools || value.harnessTools === 'off') return ''
  if (value.harnessTools === 'unavailable') return '\n\n（本次没有接入 Harness 工具层。）'
  const calls = Number.isFinite(value.harnessToolCalls) ? `，工具调用 ${value.harnessToolCalls} 次` : ''
  return `\n\n（Harness 工具层：${value.harnessTools}${calls}）`
}

function asText(value) {
  return typeof value === 'string' ? value : ''
}

function errorText(error) {
  return String((error && error.message) || error || 'unknown error')
}

// A compatible-looking status response does not prove that a server belongs
// to this plugin or profile. Only communicate with our own embedded instance.
function createService(executeHarnessCalls) {
  const internalToken = randomUUID()
  let closed = false
  let state = {
    status: 'starting',
    url: '',
    external: false,
    app: null,
    error: '',
  }

  const ready = (async () => {
    mkdirSync(DATA_DIR, { recursive: true })
    const newApp = () => createApp({ publicDir: APP_PUBLIC_DIR, dataDir: DATA_DIR, internalToken, executeHarnessCalls })
    let app = newApp()
    let url
    try {
      ({ url } = await app.start(PREFERRED_PORT, '127.0.0.1'))
    } catch (error) {
      if (error?.code !== 'EADDRINUSE') throw error
      app = newApp()
      ;({ url } = await app.start(0, '127.0.0.1'))
    }

    if (closed) {
      await app.close().catch(() => {})
      throw new Error('圆桌ai 插件已卸载')
    }
    state = { ...state, status: 'ready', url, external: false, app, internalToken }
    return state
  })()

  ready.catch((error) => {
    state = { ...state, status: 'error', error: errorText(error) }
  })

  return {
    ready,
    getState: () => state,
    async close() {
      closed = true
      await ready.catch(() => {})
      const app = state.app
      state = { ...state, app: null }
      if (app) await app.close().catch(() => {})
    },
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/* ------------------------------------------------------------------ tools */

const SEAT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    label: { type: 'string' },
    model: { type: 'string' },
    endpoint: { type: 'string' },
    hasKey: { type: 'boolean' },
  },
  required: ['id', 'label', 'model', 'endpoint', 'hasKey'],
}

const LIST_SEATS_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    seats: { type: 'array', items: SEAT_SCHEMA },
    limits: {
      type: 'object',
      additionalProperties: false,
      properties: {
        min: { type: 'number' },
        max: { type: 'number' },
      },
      required: ['min', 'max'],
    },
  },
  required: ['seats', 'limits'],
}

const ONE_SEAT_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: { seat: SEAT_SCHEMA },
  required: ['seat'],
}

const ASK_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    architecture: { type: 'string', enum: ['project', 'debate'] },
    answer: { type: 'string' },
    error: { type: 'string' },
    aborted: { type: 'boolean' },
    seatIds: { type: 'array', items: { type: 'string' } },
    harnessTools: { type: 'string', enum: ['off', 'readonly', 'workflow', 'all', 'unavailable'] },
    harnessToolCalls: { type: 'number' },
  },
  required: ['ok', 'architecture', 'answer', 'error', 'seatIds'],
}

const ASK_EACH_RESULT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    label: { type: 'string' },
    model: { type: 'string' },
    ok: { type: 'boolean' },
    text: { type: 'string' },
    error: { type: 'string' },
  },
  required: ['id', 'label', 'model', 'ok', 'text', 'error'],
}

const ASK_EACH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    results: { type: 'array', items: ASK_EACH_RESULT },
    harnessTools: { type: 'string', enum: ['off', 'readonly', 'workflow', 'all', 'unavailable'] },
    harnessToolCalls: { type: 'number' },
  },
  required: ['ok', 'error', 'results'],
}

const HARNESS_TOOLS_PARAMETER = {
  type: 'string',
  enum: ['off', 'readonly', 'workflow', 'all'],
  description: '可选，默认 readonly：让圆桌成员通过调用本工具的 DSH Agent 使用 Harness 工具层。off 关闭；readonly 仅只读检索（read/glob/grep/web_search/web_fetch/load_workspace_dependencies）；workflow 额外允许同步 workflow 多代理；all 允许当前 Agent 的其他工具（排除圆桌递归、会话/目标/调度/插件管理和异步 subagent）。工具执行受当前 Agent 的权限、审批与沙箱约束。',
}

const MODELS_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    models: { type: 'array', items: { type: 'string' } },
    truncated: { type: 'boolean' },
  },
  required: ['id', 'models', 'truncated'],
}

function requireNonEmptyString(args, key) {
  const value = args[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${key} 必须是非空字符串`)
  }
  return value.trim()
}

function optionalString(args, key) {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${key} 必须是字符串`)
  return value.trim()
}

function optionalStringArray(args, key) {
  const value = args[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${key} 必须是非空字符串数组`)
  }
  return [...new Set(value.map((item) => item.trim()))]
}

function seatPayload(provider) {
  return {
    id: asText(provider && provider.id),
    label: asText(provider && provider.label),
    model: asText(provider && provider.model),
    endpoint: asText(provider && provider.endpoint),
    hasKey: provider && provider.hasKey === true,
  }
}

async function statusOf(service, signal) {
  const svc = await service.ready
  const response = await fetch(`${svc.url}/api/status`, { signal, headers: { 'x-roundtable-internal': svc.internalToken }, redirect: 'error' })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data || !Array.isArray(data.providers)) {
    throw new Error(asText(data && data.error) || `圆桌服务返回 HTTP ${response.status}`)
  }
  return data
}

async function postJson(service, path, payload, signal) {
  const svc = await service.ready
  const response = await fetch(`${svc.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-roundtable-internal': svc.internalToken },
    redirect: 'error',
    body: JSON.stringify(payload),
    signal,
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data || data.ok === false) {
    throw new Error(asText(data && data.error) || `圆桌服务返回 HTTP ${response.status}`)
  }
  return data
}

async function readEventStream(stream, onEvent) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let boundary
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      for (const line of frame.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (!payload) continue
        try {
          onEvent(JSON.parse(payload))
        } catch {
          // Ignore a malformed debug frame; the real roundtable events are JSON.
        }
      }
    }
  }
}

async function askRoundtable(service, args, exec, harnessBridge) {
  const question = requireNonEmptyString(args, 'question')
  const architecture = args.architecture === undefined ? 'project' : args.architecture
  if (architecture !== 'project' && architecture !== 'debate') {
    throw new Error('architecture 只能是 project 或 debate')
  }
  const requestedHarnessMode = normalizeHarnessMode(args.harnessTools)
  if (!HARNESS_TOOLS_PARAMETER.enum.includes(requestedHarnessMode)) {
    throw new Error('harnessTools 只能是 off、readonly、workflow 或 all')
  }
  const requested = optionalStringArray(args, 'seatIds')
  const status = await statusOf(service, exec.signal)
  const providers = status.providers || []
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  const configuredIds = providers.map((provider) => provider.id)
  const max = architecture === 'project' ? 5 : 4
  let seatIds = requested ? requested.slice() : configuredIds.slice(0, max)

  if (!seatIds.length) {
    return {
      ok: false,
      architecture,
      answer: '',
      error: '还没有配置 API 座位。请先在「圆桌ai」面板或 roundtable_add_seat 里添加座位。',
      seatIds: [],
    }
  }
  if (seatIds.length > max) {
    return {
      ok: false,
      architecture,
      answer: '',
      error: `${architecture === 'project' ? '项目组' : '辩论会'}最多 ${max} 个座位`,
      seatIds,
    }
  }
  const unknown = seatIds.find((id) => !byId.has(id))
  if (unknown) {
    return {
      ok: false,
      architecture,
      answer: '',
      error: `找不到座位 id：${unknown}（先用 roundtable_list_seats 查看可用 id）`,
      seatIds,
    }
  }

  const requestedLeader = architecture === 'project'
    ? optionalString(args, 'leadId')
    : optionalString(args, 'hostId')
  const leader = requestedLeader || seatIds[0]
  if (architecture === 'debate' && seatIds.length < 3) {
    return {
      ok: false,
      architecture,
      answer: '',
      error: '辩论会至少需要 1 位主持人和 2 位成员（共 3 个座位）',
      seatIds,
    }
  }
  if (!seatIds.includes(leader)) {
    return {
      ok: false,
      architecture,
      answer: '',
      error: `${architecture === 'project' ? 'leadId' : 'hostId'} 必须是所选座位之一`,
      seatIds,
    }
  }

  const appSupportsHarness = Array.isArray(status.capabilities)
    && status.capabilities.includes('harness-tools')
  const harnessHandle = requestedHarnessMode !== 'off' && appSupportsHarness && harnessBridge && exec.agent
    ? harnessBridge.open({
      agent: exec.agent,
      mode: requestedHarnessMode,
      signal: exec.signal,
    })
    : null
  const harnessTools = harnessHandle
    ? requestedHarnessMode
    : (requestedHarnessMode === 'off' ? 'off' : 'unavailable')
  const harnessFields = () => ({
    harnessTools,
    ...(harnessHandle ? { harnessToolCalls: harnessHandle.stats().calls } : {}),
  })

  const body = architecture === 'project'
    ? {
      architecture: 'project',
      question,
      targets: seatIds,
      leadId: leader,
      cards: {},
      rounds: [],
      summary: '',
      memories: [],
      ...(harnessHandle ? { harnessBridge: harnessHandle.descriptor } : {}),
    }
    : {
      architecture: 'peer',
      question,
      targets: seatIds,
      hostId: leader,
      cards: {},
      mode: 'sequential',
      answerStyle: 'concise',
      rounds: [],
      summary: '',
      memories: [],
      ...(harnessHandle ? { harnessBridge: harnessHandle.descriptor } : {}),
    }

  try {
  const svc = await service.ready
  const response = await fetch(`${svc.url}/api/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-roundtable-internal': svc.internalToken },
    redirect: 'error',
    body: JSON.stringify(body),
    signal: exec.signal,
  })
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null)
    return {
      ok: false,
      architecture,
      answer: '',
      error: asText(data && data.error) || `圆桌服务返回 HTTP ${response.status}`,
      seatIds,
      ...harnessFields(),
    }
  }
  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('text/event-stream')) {
    const data = await response.json().catch(() => null)
    return {
      ok: false,
      architecture,
      answer: '',
      error: asText(data && data.error) || '圆桌服务没有返回事件流',
      seatIds,
      ...harnessFields(),
    }
  }

  let direct = null
  let synthesis = null
  let hostResult = null
  let questions = null
  let abortedEvent = null
  let lastError = ''
  await readEventStream(response.body, (event) => {
    if (!event || typeof event !== 'object') return
    if (event.type === 'failed') lastError = asText(event.error) || lastError
    if (architecture === 'project') {
      if (event.type === 'project-direct') direct = event
      if (event.type === 'project-question') questions = event.gate?.questions
      if (event.type === 'synthesis-done') synthesis = event.result || null
      if (event.type === 'project-aborted') abortedEvent = event
    } else if (event.type === 'host-done') {
      hostResult = event.result || null
    }
  })

  let answer = ''
  let ok = false
  let error = ''
  // The host tool is single-shot. Return the actual clarification to the
  // calling agent so it can ask the user and resubmit with the decision.
  if (Array.isArray(questions) && questions.length && !abortedEvent) {
    const choices = questions.map((q) => q.title + '（' + q.options.map((o) => o.label).join(' / ') + '）')
    return {
      ok: true, architecture, seatIds, error: '', ...harnessFields(),
      answer: '主管需要用户确认后再执行，请将决定补充到原问题中重新提交：\n' + choices.join('\n'),
    }
  }
  if (architecture === 'project' && abortedEvent) {
    const report = asText(abortedEvent.report) || '本轮已中止，没有返回最终答案。'
    return {
      ok: false,
      architecture,
      answer: '',
      error: report,
      aborted: true,
      seatIds,
      ...harnessFields(),
    }
  }
  if (architecture === 'project') {
    const result = synthesis && (asText(synthesis.text) || asText(synthesis.error)) ? synthesis : direct
    ok = Boolean(result && result.ok !== false && asText(result.text).trim())
    answer = ok ? asText(result.text).trim() : ''
    error = ok ? '' : (asText(result && result.error) || lastError || '项目组没有返回答案')
  } else {
    ok = Boolean(hostResult && hostResult.ok !== false && asText(hostResult.text).trim())
    answer = ok ? asText(hostResult.text).trim() : ''
    error = ok ? '' : (asText(hostResult && hostResult.error) || lastError || '主持人没有返回答案')
  }
  if (answer.length > 16_000) answer = `${answer.slice(0, 16_000)}\n…（已截断）`
  return { ok, architecture, answer, error, seatIds, ...harnessFields() }
  } finally {
    if (harnessHandle) harnessHandle.close()
  }
}

async function askEachSeat(service, args, exec, harnessBridge) {
  const question = requireNonEmptyString(args, 'question')
  const requestedHarnessMode = normalizeHarnessMode(args.harnessTools)
  if (!HARNESS_TOOLS_PARAMETER.enum.includes(requestedHarnessMode)) {
    throw new Error('harnessTools 只能是 off、readonly、workflow 或 all')
  }
  const requested = optionalStringArray(args, 'seatIds')
  const status = await statusOf(service, exec.signal)
  const providers = status.providers || []
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  const seatIds = requested || providers.slice(0, 5).map((provider) => provider.id)
  if (!seatIds.length) {
    return { ok: false, error: '还没有配置 API 座位', results: [] }
  }
  const unknown = seatIds.find((id) => !byId.has(id))
  if (unknown) {
    return { ok: false, error: `找不到座位 id：${unknown}`, results: [] }
  }
  // /api/ask validates either `rounds` + `question` or `messages`; sending an
  // empty rounds array makes it run one fresh round.
  const appSupportsHarness = Array.isArray(status.capabilities)
    && status.capabilities.includes('harness-tools')
  const harnessHandle = requestedHarnessMode !== 'off' && appSupportsHarness && harnessBridge && exec.agent
    ? harnessBridge.open({
      agent: exec.agent,
      mode: requestedHarnessMode,
      signal: exec.signal,
    })
    : null
  const harnessTools = harnessHandle
    ? requestedHarnessMode
    : (requestedHarnessMode === 'off' ? 'off' : 'unavailable')
  try {
    const data = await postJson(service, '/api/ask', {
      rounds: [],
      question,
      targets: seatIds,
      ...(harnessHandle ? { harnessBridge: harnessHandle.descriptor } : {}),
    }, exec.signal)
    const results = (Array.isArray(data.results) ? data.results : []).map((result) => {
      const provider = byId.get(result.id) || {}
      let text = asText(result.text)
      if (text.length > 6000) text = `${text.slice(0, 6000)}\n…（已截断）`
      return {
        id: asText(result.id) || asText(provider.id),
        label: asText(result.label) || asText(provider.label),
        model: asText(provider.model),
        ok: result.ok === true,
        text,
        error: asText(result.error),
      }
    })
    const anySuccess = results.some((result) => result.ok)
    return {
      ok: data.ok !== false && anySuccess,
      error: asText(data.error) || (anySuccess ? '' : results.map((r) => r.label + '：' + r.error).join('；') || '没有座位返回答案'),
      results,
      harnessTools,
      ...(harnessHandle ? { harnessToolCalls: harnessHandle.stats().calls } : {}),
    }
  } finally {
    if (harnessHandle) harnessHandle.close()
  }
}

/* Tool definitions are plain JSON-Schema ToolDefinition records so the host
   bundle does not need to resolve any DSH package at install time. Each tool
   validates its own parameters and returns a canonical JSON value. */
function createTools(service, harnessBridge) {
  const listSeats = {
    name: 'roundtable_list_seats',
    description: '列出圆桌配置的 API 座位（名称、模型、接口地址及是否已配置 Key）。返回的 id 可用于 roundtable_ask、roundtable_update_seat、roundtable_remove_seat。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: LIST_SEATS_OUTPUT,
      render: (_args, value) => {
        if (!value.seats.length) return textResult('圆桌还没有配置 API 座位。')
        return textResult(value.seats.map((seat) => `${seat.hasKey ? '●' : '○'} ${seat.label} — ${seat.model} · id=${seat.id}${seat.hasKey ? '' : ' · 未配置 Key'}`).join('\n'))
      },
    },
    timeoutMs: 30_000,
    async execute(_args, exec) {
      const status = await statusOf(service, exec.signal)
      return {
        seats: (status.providers || []).map(seatPayload),
        limits: {
          min: Number(status.limits && status.limits.min) || 0,
          max: Number(status.limits && status.limits.max) || 0,
        },
      }
    },
  }

  const addSeat = {
    name: 'roundtable_add_seat',
    description: '向圆桌添加一个 OpenAI 兼容的 API 座位。Key 只保存在本机，不会返回。',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '座位显示名，例如 DeepSeek 或 GPT。' },
        endpoint: { type: 'string', description: 'OpenAI 兼容的 chat completions 地址。' },
        model: { type: 'string', description: '模型 id，例如 deepseek-chat。' },
        apiKey: { type: 'string', description: '可选；保存在本机 data 目录，不会出现在工具返回值中。' },
      },
      required: ['label', 'endpoint', 'model'],
      additionalProperties: false,
    },
    output: {
      schema: ONE_SEAT_OUTPUT,
      render: (_args, value) => textResult(`已添加座位「${value.seat.label}」（${value.seat.model}），id：${value.seat.id}。${value.seat.hasKey ? 'Key 已保存。' : '尚未配置 Key。'}`),
    },
    timeoutMs: 30_000,
    async execute(args, exec) {
      const label = requireNonEmptyString(args, 'label')
      const endpoint = requireNonEmptyString(args, 'endpoint')
      const model = requireNonEmptyString(args, 'model')
      const apiKey = optionalString(args, 'apiKey')
      const data = await postJson(service, '/api/providers/add', {
        label,
        endpoint,
        model,
        key: apiKey || '',
      }, exec.signal)
      const added = (data.providers || []).find((provider) => provider.id === data.added)
      if (!added) throw new Error('座位已添加，但服务没有返回新座位')
      return { seat: seatPayload(added) }
    },
  }

  const updateSeat = {
    name: 'roundtable_update_seat',
    description: '按 id 修改一个圆桌 API 座位；没有传的字段保持不变。传 apiKey 可更换 Key（空字符串表示清除）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'roundtable_list_seats 返回的座位 id。' },
        label: { type: 'string', description: '新的显示名。' },
        endpoint: { type: 'string', description: '新的 chat completions 地址。' },
        model: { type: 'string', description: '新的模型 id。' },
        apiKey: { type: 'string', description: '新的 API Key；空字符串清除已保存的 Key。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: ONE_SEAT_OUTPUT,
      render: (_args, value) => textResult(`已更新座位「${value.seat.label}」（${value.seat.model}），id：${value.seat.id}。`),
    },
    timeoutMs: 30_000,
    async execute(args, exec) {
      const id = requireNonEmptyString(args, 'id')
      const payload = { id }
      let changes = 0
      for (const [argKey, bodyKey] of [['label', 'label'], ['endpoint', 'endpoint'], ['model', 'model'], ['apiKey', 'key']]) {
        const value = optionalString(args, argKey)
        if (value !== undefined) {
          payload[bodyKey] = value
          changes += 1
        }
      }
      if (!changes) throw new Error('至少提供 label、endpoint、model、apiKey 中的一项')
      const data = await postJson(service, '/api/providers/update', payload, exec.signal)
      const updated = (data.providers || []).find((provider) => provider.id === data.updated)
      if (!updated) throw new Error('座位已更新，但服务没有返回该座位')
      return { seat: seatPayload(updated) }
    },
  }

  const removeSeat = {
    name: 'roundtable_remove_seat',
    description: '删除一个圆桌 API 座位及其保存的 Key。至少保留一个座位；删除后依赖它的座位会失效。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'roundtable_list_seats 返回的座位 id。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { removedId: { type: 'string' } },
        required: ['removedId'],
      },
      render: (_args, value) => textResult(`已删除座位 id：${value.removedId}。`),
    },
    timeoutMs: 30_000,
    async execute(args, exec) {
      const id = requireNonEmptyString(args, 'id')
      const data = await postJson(service, '/api/providers/remove', { id }, exec.signal)
      return { removedId: asText(data.removed) || id }
    },
  }

  const listModels = {
    name: 'roundtable_list_models',
    description: '从指定圆桌座位的接口拉取模型列表（最多返回前 200 个），并更新本机模型容量缓存。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'roundtable_list_seats 返回的座位 id。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: {
      schema: MODELS_OUTPUT,
      render: (_args, value) => textResult(value.models.length
        ? `${value.models.join('\n')}${value.truncated ? '\n…（还有更多模型，已截断）' : ''}`
        : '该接口没有返回模型列表。'),
    },
    timeoutMs: 45_000,
    async execute(args, exec) {
      const id = requireNonEmptyString(args, 'id')
      const data = await postJson(service, '/api/models', { id }, exec.signal)
      const models = Array.isArray(data.models) ? data.models.map((item) => asText(item)).filter(Boolean) : []
      const visible = models.slice(0, 200)
      return { id, models: visible, truncated: models.length > visible.length }
    },
  }

  const ask = {
    name: 'roundtable_ask',
    description: '让 AI 圆桌回答一个问题。architecture=project（默认）：一个主管规划、成员执行、主管汇总；architecture=debate：必须至少 1 位主持人 + 2 位成员，按轮流发言后由主持人汇总。seatIds 不传时沿用前 5 个（项目组）/前 4 个（辩论会）已配置座位。问题会发送到所选座位的模型接口；默认 readonly 让成员通过当前 DSH Agent 使用只读工具，harnessTools 可调整或关闭。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要问圆桌的问题。' },
        architecture: {
          type: 'string',
          enum: ['project', 'debate'],
          description: 'project（默认）或 debate。',
        },
        seatIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选；参与本次圆桌的座位 id，先用 roundtable_list_seats 查看。',
        },
        leadId: { type: 'string', description: '可选；项目组的主管座位 id，默认选中座位中的第一个。' },
        hostId: { type: 'string', description: '可选；辩论会的主持人座位 id，默认选中座位中的第一个。' },
        harnessTools: HARNESS_TOOLS_PARAMETER,
      },
      required: ['question'],
      additionalProperties: false,
    },
    output: {
      schema: ASK_OUTPUT,
      render: (_args, value) => textResult((value.ok ? value.answer : `圆桌调用失败：${value.error}`) + harnessNote(value)),
    },
    timeoutMs: 300_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      return askRoundtable(service, args, exec, harnessBridge)
    },
  }

  const askEach = {
    name: 'roundtable_ask_each',
    description: '让多个圆桌座位独立并行回答同一个问题，返回每个座位的回答。seatIds 不传时使用前 5 个已配置座位；默认 readonly 让成员通过当前 DSH Agent 使用只读工具，harnessTools 可调整或关闭。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要问各座位的问题。' },
        seatIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选；座位 id 列表，先用 roundtable_list_seats 查看。',
        },
        harnessTools: HARNESS_TOOLS_PARAMETER,
      },
      required: ['question'],
      additionalProperties: false,
    },
    output: {
      schema: ASK_EACH_OUTPUT,
      render: (_args, value) => {
        if (!value.ok) return textResult(`圆桌调用失败：${value.error || '没有返回结果'}${harnessNote(value)}`)
        if (!value.results.length) return textResult(`没有座位返回答案。${harnessNote(value)}`)
        return textResult(value.results.map((result) => `### ${result.label || result.id}\n${result.ok ? result.text : `（失败：${result.error || '没有回答'}）`}`).join('\n\n') + harnessNote(value))
      },
    },
    timeoutMs: 300_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      return askEachSeat(service, args, exec, harnessBridge)
    },
  }

  return [listSeats, addSeat, updateSeat, removeSeat, listModels, ask, askEach]
}

/* ------------------------------------------------------------------- apply */

const NATIVE_AGENT_FILE = join(DATA_DIR, 'harness-agent.json')
const NATIVE_BRIDGE_TTL_MS = 30 * 60 * 1000
const MAX_JSON_BODY_BYTES = 64 * 1024

async function readLimitedBody(req, limit) {
  const chunks = []
  let size = 0
  // Drain oversized requests without buffering them or destroying the socket
  // before the caller can send a 413.
  const tooLarge = () => {
    req.resume?.()
    throw Object.assign(new Error('请求体过大'), { status: 413 })
  }
  if (Number(req.headers?.['content-length']) > limit) tooLarge()
  for await (const chunk of req.iterator?.({ destroyOnReturn: false }) ?? req) {
    size += chunk.length
    if (size > limit) tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function readJsonRequest(req, limit = MAX_JSON_BODY_BYTES) {
  const raw = (await readLimitedBody(req, limit)).toString('utf8')
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw Object.assign(new Error('invalid json'), { status: 400 })
  }
}

function readNativeAgentFile() {
  try {
    if (!existsSync(NATIVE_AGENT_FILE)) return null
    const data = JSON.parse(readFileSync(NATIVE_AGENT_FILE, 'utf8'))
    if (!data || typeof data.sessionId !== 'string' || !data.sessionId) return null
    return {
      sessionId: data.sessionId,
      agentPreset: typeof data.agentPreset === 'string' ? data.agentPreset : '',
    }
  } catch {
    return null
  }
}

function writeNativeAgentFile(sessionId, agentPreset) {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(NATIVE_AGENT_FILE, `${JSON.stringify({ sessionId, agentPreset }, null, 2)}\n`)
  } catch {
    /* The hidden tool agent still works for this activation; it is recreated next time. */
  }
}

/**
 * Present only the permission presets a native roundtable session may use.
 * The experimental auto-review integration and the derived `custom` value are
 * intentionally not switch targets.
 *
 * @param {{ options?: Array<{ value: string, name?: string, description?: string }>, defaultPreset?: string }} catalog
 */
export function filterNativePermissionCatalog(catalog) {
  const options = (Array.isArray(catalog?.options) ? catalog.options : [])
    .filter((option) => option && typeof option.value === 'string'
      && ['read-only', 'workspace-write', 'danger-full-access'].includes(option.value))
    .map((option) => ({
      value: option.value,
      name: typeof option.name === 'string' ? option.name : option.value,
      ...(typeof option.description === 'string' ? { description: option.description } : {}),
    }))
  const defaultPreset = options.some((option) => option.value === catalog?.defaultPreset)
    ? catalog.defaultPreset
    : (options[0]?.value || '')
  return { options, defaultPreset }
}

function isPathWithin(filePath, rootPath) {
  try {
    const target = resolve(String(filePath))
    const root = resolve(String(rootPath))
    return target === root || target.startsWith(root + sep)
  } catch {
    return false
  }
}

function editableSkillRoot(filePath) {
  try {
    const root = USER_SKILL_ROOTS.find((item) => isPathWithin(filePath, item))
    if (!root || !/\.md$/i.test(filePath) || !lstatSync(filePath).isFile()) return ''
    if (!isPathWithin(realpathSync(filePath), realpathSync(root))) return ''
    return root
  } catch {
    return ''
  }
}

function readSkillOverrides() {
  try {
    if (!existsSync(SKILL_OVERRIDE_FILE)) return {}
    const data = JSON.parse(readFileSync(SKILL_OVERRIDE_FILE, 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

function writeSkillOverrides(overrides) {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(SKILL_OVERRIDE_FILE, `${JSON.stringify(overrides, null, 2)}\n`)
}

function roundtableSkillEntries(overrides = readSkillOverrides()) {
  return PRESET_SKILLS.map((skill) => {
    const saved = overrides && overrides[skill.id] && typeof overrides[skill.id] === 'object'
      ? overrides[skill.id]
      : null
    return {
      id: skill.id,
      command: skill.id,
      name: saved && typeof saved.name === 'string' ? saved.name : skill.name,
      description: saved && typeof saved.description === 'string' ? saved.description : skill.description,
      instructions: saved && typeof saved.instructions === 'string' ? saved.instructions : skill.instructions,
      emoji: skill.emoji,
      kind: 'roundtable',
      source: 'roundtable',
      provider: 'roundtable',
      invocation: { modelInvocable: true, userInvocable: true },
      modelInvocable: true,
      userInvocable: true,
      editable: true,
      removable: false,
      overridden: Boolean(saved),
      path: '',
    }
  })
}

function splitSkillMarkdown(raw) {
  const source = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = source.split('\n')
  if (lines[0] !== '---') return { header: [], body: source }
  let end = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === '---') {
      end = index
      break
    }
  }
  if (end === -1) return { header: [], body: source }
  return {
    header: lines.slice(1, end),
    body: lines.slice(end + 1).join('\n').replace(/^\n+/, ''),
  }
}

function replaceTopLevelField(header, key, value) {
  const start = header.findIndex((line) => line.startsWith(`${key}:`) || line.match(new RegExp(`^${key}\\s*:`)))
  if (start === -1) {
    if (value !== undefined) header.push(`${key}: ${value}`)
    return
  }
  let end = start + 1
  while (end < header.length && /^\s/.test(header[end])) end += 1
  if (value === undefined) header.splice(start, end - start)
  else header.splice(start, end - start, `${key}: ${value}`)
}

function buildSkillMarkdown(skill, existingRaw = '') {
  const existing = splitSkillMarkdown(existingRaw)
  const header = existing.header.slice()
  if (!existing.header.length) {
    header.push(`name: ${skill.name}`)
  }
  replaceTopLevelField(header, 'name', skill.name)
  replaceTopLevelField(header, 'description', JSON.stringify(skill.description || ''))
  replaceTopLevelField(header, 'disable-model-invocation', skill.modelInvocable === false ? 'true' : 'false')
  replaceTopLevelField(header, 'user-invocable', skill.userInvocable === false ? 'false' : 'true')
  return `---\n${header.join('\n')}\n---\n\n${String(skill.instructions || '').trim()}\n`
}

function clampSkillText(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function dshSkillEntry(summary, definition) {
  const path = typeof definition?.path === 'string'
    ? definition.path
    : (typeof summary?.path === 'string' ? summary.path : '')
  const invocation = summary?.invocation || definition?.invocation || {}
  const modelInvocable = invocation.modelInvocable !== false
  const userInvocable = invocation.userInvocable !== false
  const editable = ['user-dsh', 'user-agents'].includes(summary?.source) && Boolean(path && editableSkillRoot(path))
  return {
    id: summary.name,
    command: summary.name,
    name: summary.name,
    description: typeof summary.description === 'string'
      ? summary.description
      : (typeof definition?.description === 'string' ? definition.description : ''),
    instructions: typeof definition?.content === 'string' ? definition.content : '',
    emoji: '🧩',
    kind: 'harness',
    source: typeof summary.source === 'string' ? summary.source : 'harness',
    provider: typeof summary.provider === 'string' ? summary.provider : 'skill',
    invocation: { modelInvocable, userInvocable },
    modelInvocable,
    userInvocable,
    editable,
    removable: editable,
    overridden: false,
    path,
    ...(summary.whenToUse ? { whenToUse: summary.whenToUse } : {}),
  }
}

/**
 * Native/standalone roundtable conversations run outside a DSH turn. Give them
 * a hidden side-session Agent holding the deployment's default preset and the
 * same tool registry a normal Harness session sees. The permission preset is
 * switched on that Agent before every bridged run.
 */
function createNativeHarnessHost(ctx, harnessBridge) {
  let handle = null
  let pending = null
  let disposed = false
  let activePreset = ''
  const activeBridges = new Map()

  const service = (name) => {
    try {
      return ctx.get(name)
    } catch {
      return undefined
    }
  }

  const modelOptions = () => {
    const selection = service('agentDefaultModel')?.currentSelection?.()
    if (!selection || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
    }
  }

  const presetServices = () => {
    const presets = service('agentPresets')
    if (!presets || typeof presets.resolve !== 'function' || typeof presets.mount !== 'function') {
      throw new Error('当前 DSH profile 未启用 Agent preset 服务')
    }
    return presets
  }

  const permissionServices = () => {
    const permission = service('permissionPresets')
    if (!permission || typeof permission.catalog !== 'function' || typeof permission.setPreset !== 'function') {
      throw new Error('当前 DSH profile 未启用权限 preset 服务')
    }
    return permission
  }

  const permissionCatalog = async () => {
    const permission = permissionServices()
    const catalog = await permission.catalog()
    const { options, defaultPreset } = filterNativePermissionCatalog(catalog)
    return { permission, options, defaultPreset }
  }

  const ensureAgent = () => {
    if (disposed) return Promise.reject(new Error('圆桌ai 插件已卸载'))
    if (handle) return Promise.resolve(handle)
    if (pending) return pending
    pending = (async () => {
      const presets = presetServices()
      const resolved = await presets.resolve()
      const presetId = resolved && typeof resolved.id === 'string' ? resolved.id : ''
      if (!presetId) throw new Error('当前没有可用的默认 Agent preset')
      if (resolved.broken) throw new Error(`默认 Agent preset 不可用：${resolved.broken}`)
      const agentOptions = modelOptions()
      const mount = async (agentCtx) => {
        await presets.mount(agentCtx, presetId)
      }
      const stored = readNativeAgentFile()
      if (stored && stored.sessionId && stored.agentPreset === presetId) {
        try {
          const resumed = await ctx.agents.resume({
            resumeSessionId: stored.sessionId,
            ...(agentOptions ? { agentOptions } : {}),
            setup: mount,
          })
          if (disposed) {
            await resumed.dispose().catch(() => {})
            throw new Error('圆桌ai 插件已卸载')
          }
          handle = resumed
          activePreset = presetId
          return resumed
        } catch (error) {
          if (disposed) throw error
          /* Missing or incompatible persisted side session: create a fresh one. */
        }
      }
      const working = service('workingDirectory')
      const cwd = typeof working?.defaultDirectory === 'string' ? working.defaultDirectory : ''
      const create = async (withCwd) => ctx.agents.create({
        sessionId: `session-${randomUUID()}`,
        meta: {
          ...(withCwd && cwd ? { cwd } : {}),
          origin: 'side',
          agentPreset: presetId,
        },
        ...(agentOptions ? { agentOptions } : {}),
        setup: mount,
      })
      let created
      try {
        created = await create(Boolean(cwd))
      } catch (error) {
        if (!cwd) throw error
        created = await create(false)
      }
      if (disposed) {
        await created.dispose().catch(() => {})
        throw new Error('圆桌ai 插件已卸载')
      }
      handle = created
      activePreset = presetId
      writeNativeAgentFile(created.agent.id, presetId)
      return created
    })()
    pending.then(
      () => { pending = null },
      () => { pending = null },
    )
    return pending
  }

  const skillsService = () => {
    const skills = service('skills')
    if (!skills || typeof skills.list !== 'function' || typeof skills.get !== 'function') return null
    return skills
  }

  const skillViewOptions = async () => {
    try {
      const agentHandle = await ensureAgent()
      const working = service('workingDirectory')
      let cwd = ''
      try {
        cwd = working?.get?.(agentHandle.agent.session) || working?.defaultDirectory || ''
      } catch {
        cwd = typeof working?.defaultDirectory === 'string' ? working.defaultDirectory : ''
      }
      return {
        scope: agentHandle.agent,
        ...(cwd ? { cwd } : {}),
      }
    } catch {
      const working = service('workingDirectory')
      const cwd = typeof working?.defaultDirectory === 'string' ? working.defaultDirectory : ''
      return cwd ? { cwd } : {}
    }
  }

  const loadHarnessSkills = async () => {
    const skills = skillsService()
    if (!skills) return { skills: [], error: '当前 DSH profile 未启用 skills 服务' }
    const options = await skillViewOptions()
    const summaries = await skills.list(options)
    // skills.get reads one definition from disk. Keep the provider's order
    // and cap in-flight reads so a large library cannot flood the host.
    const entries = (Array.isArray(summaries) ? summaries : [])
      .filter(summary => typeof summary?.name === 'string' && summary.name)
    const result = new Array(entries.length)
    let next = 0
    const load = async () => {
      while (next < entries.length && !disposed) {
        const index = next++
        const summary = entries[index]
        let definition = null
        try {
          definition = await skills.get(summary.name, options)
        } catch {
          /* a provider can withdraw between list and get */
        }
        result[index] = dshSkillEntry(summary, definition)
      }
    }
    await Promise.all(Array.from({ length: Math.min(entries.length, 4) }, load))
    if (disposed) throw new Error('圆桌ai 插件已卸载')
    return { skills: result, options, error: '' }
  }

  const listSkills = async () => {
    const overrides = readSkillOverrides()
    const builtins = roundtableSkillEntries(overrides)
    const { skills: harnessSkills, error } = await loadHarnessSkills()
    const used = new Set(builtins.map((entry) => entry.id))
    const merged = [...builtins]
    for (const entry of harnessSkills) {
      if (used.has(entry.id)) entry.id = `harness:${entry.id}`
      used.add(entry.id)
      merged.push(entry)
    }
    return {
      ok: true,
      perCard: SKILL_LIMITS.perCard,
      harnessAvailable: !error,
      ...(error ? { error } : {}),
      skills: merged,
    }
  }

  const findHarnessSkill = async (name) => {
    const skills = skillsService()
    if (!skills) throw Object.assign(new Error('当前 DSH profile 未启用 skills 服务'), { status: 503 })
    const options = await skillViewOptions()
    const definition = await skills.get(name, options)
    if (!definition) throw Object.assign(new Error(`找不到 skill：${name}`), { status: 404 })
    return { definition, options, skills }
  }

  const saveRoundtableSkill = (payload) => {
    const id = typeof payload.id === 'string' ? payload.id : ''
    const current = PRESET_SKILLS.find((skill) => skill.id === id)
    if (!current) throw Object.assign(new Error(`找不到圆桌内置 skill：${id}`), { status: 404 })
    const overrides = readSkillOverrides()
    if (payload.reset === true) {
      delete overrides[id]
      writeSkillOverrides(overrides)
      return { ok: true, skill: roundtableSkillEntries(overrides).find((entry) => entry.id === id) }
    }
    const name = clampSkillText(payload.name, SKILL_LIMITS.name) || current.name
    const description = clampSkillText(payload.description, SKILL_LIMITS.description)
    const instructions = clampSkillText(payload.instructions, SKILL_LIMITS.instructions)
    if (!instructions) throw Object.assign(new Error('skill 的说明不能为空'), { status: 400 })
    overrides[id] = { name, description, instructions }
    writeSkillOverrides(overrides)
    return { ok: true, skill: roundtableSkillEntries(overrides).find((entry) => entry.id === id) }
  }

  const saveHarnessSkill = async (payload) => {
    const name = typeof payload.name === 'string' ? payload.name.trim() : ''
    if (!name) throw Object.assign(new Error('缺少 skill 名称'), { status: 400 })
    const { definition } = await findHarnessSkill(name)
    const source = typeof definition.source === 'string' ? definition.source : ''
    const path = typeof definition.path === 'string' ? definition.path : ''
    if (source !== 'user-dsh' && source !== 'user-agents') {
      throw Object.assign(new Error('这个 skill 来自内置或项目目录，不能在这里修改'), { status: 403 })
    }
    if (!path || !editableSkillRoot(path)) {
      throw Object.assign(new Error('这个 skill 不在可写的全局目录中'), { status: 403 })
    }
    const description = typeof payload.description === 'string'
      ? payload.description.trim().slice(0, 2_000)
      : (definition.description || '')
    const instructions = typeof payload.instructions === 'string'
      ? payload.instructions.trim()
      : (definition.content || '')
    if (!description) throw Object.assign(new Error('skill 的 description 不能为空'), { status: 400 })
    if (!instructions) throw Object.assign(new Error('skill 的说明不能为空'), { status: 400 })
    const currentInvocation = definition.invocation || {}
    const modelInvocable = typeof payload.modelInvocable === 'boolean'
      ? payload.modelInvocable
      : currentInvocation.modelInvocable !== false
    const userInvocable = typeof payload.userInvocable === 'boolean'
      ? payload.userInvocable
      : currentInvocation.userInvocable !== false
    const raw = readFileSync(path, 'utf8')
    writeFileSync(path, buildSkillMarkdown({
      name: definition.name,
      description,
      instructions,
      modelInvocable,
      userInvocable,
    }, raw))
    return {
      ok: true,
      skill: dshSkillEntry({
        ...definition,
        description,
        invocation: { modelInvocable, userInvocable },
      }, {
        ...definition,
        content: instructions,
        description,
      }),
    }
  }

  const createHarnessSkill = async (payload) => {
    const name = typeof payload.name === 'string' ? payload.name.trim() : ''
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      throw Object.assign(new Error('skill 名称必须是 kebab-case（小写字母、数字、连字符）'), { status: 400 })
    }
    if (name.length > 80) throw Object.assign(new Error('skill 名称过长'), { status: 400 })
    const description = typeof payload.description === 'string' ? payload.description.trim().slice(0, 2_000) : ''
    const instructions = typeof payload.instructions === 'string' ? payload.instructions.trim() : ''
    if (!description) throw Object.assign(new Error('skill 的 description 不能为空'), { status: 400 })
    if (!instructions) throw Object.assign(new Error('skill 的说明不能为空'), { status: 400 })
    const skills = skillsService()
    if (skills) {
      const options = await skillViewOptions()
      const existing = await skills.get(name, options)
      if (existing) throw Object.assign(new Error(`skill 已存在：${name}`), { status: 409 })
    }
    const root = join(DSH_HOME, 'skills')
    const dir = join(root, name)
    const path = join(dir, 'SKILL.md')
    if (existsSync(dir) || existsSync(join(root, `${name}.md`))) {
      throw Object.assign(new Error(`skill 文件已存在：${name}`), { status: 409 })
    }
    const modelInvocable = payload.modelInvocable !== false
    const userInvocable = payload.userInvocable !== false
    mkdirSync(root, { recursive: true })
    mkdirSync(dir)
    writeFileSync(path, buildSkillMarkdown({
      name,
      description,
      instructions,
      modelInvocable,
      userInvocable,
    }), { flag: 'wx' })
    return {
      ok: true,
      skill: dshSkillEntry({
        name,
        description,
        source: 'user-dsh',
        provider: 'filesystem',
        invocation: { modelInvocable, userInvocable },
        path,
      }, {
        name,
        description,
        content: instructions,
        path,
      }),
    }
  }

  const deleteHarnessSkill = async (payload) => {
    const name = typeof payload.name === 'string' ? payload.name.trim() : ''
    if (!name) throw Object.assign(new Error('缺少 skill 名称'), { status: 400 })
    const { definition } = await findHarnessSkill(name)
    const source = typeof definition.source === 'string' ? definition.source : ''
    const path = typeof definition.path === 'string' ? definition.path : ''
    if (source !== 'user-dsh' && source !== 'user-agents') {
      throw Object.assign(new Error('这个 skill 来自内置或项目目录，不能在这里删除'), { status: 403 })
    }
    const root = editableSkillRoot(path)
    if (!root) throw Object.assign(new Error('这个 skill 不在可写的全局目录中'), { status: 403 })
    // Deleting a definition must never recursively remove sibling files.
    unlinkSync(path)
    const parent = dirname(path)
    if (/(?:^|[\\/])SKILL\.md$/i.test(path) && resolve(parent) !== resolve(root)) {
      try { rmdirSync(parent) } catch { /* preserve non-empty skill directories */ }
    }
    return { ok: true, removed: name }
  }

  // The hidden side Agent's artifact workspace. Mirrors `inspect()`: the
  // Agent's session cwd wins, then workingDirectory.defaultDirectory. The
  // artifacts routes call this per request and surface a 503 when neither is
  // available, so they keep working even if the Agent cannot be created yet.
  const workspaceBase = async () => {
    const working = service('workingDirectory')
    const defaultDirectory = typeof working?.defaultDirectory === 'string' ? working.defaultDirectory.trim() : ''
    const cwdOf = (agentHandle) => {
      try {
        const cwd = working?.get?.(agentHandle?.agent?.session)
        return typeof cwd === 'string' ? cwd.trim() : ''
      } catch {
        return ''
      }
    }
    let cwd = handle ? cwdOf(handle) : ''
    if (!cwd) {
      try {
        cwd = cwdOf(await ensureAgent())
      } catch {
        /* No preset/model available yet; the default directory still works. */
      }
    }
    if (!cwd) cwd = defaultDirectory
    if (!cwd) {
      throw Object.assign(new Error('无法确定圆桌工具工作区：当前 DSH profile 未提供 workingDirectory.defaultDirectory'), { status: 503 })
    }
    return cwd
  }

  const inspect = async () => {
    const agentHandle = await ensureAgent()
    const { options, defaultPreset } = await permissionCatalog()
    const presets = presetServices()
    const resolved = await presets.resolve(activePreset || undefined)
    const allTools = typeof ctx.tools.getAll === 'function' ? ctx.tools.getAll(agentHandle.agent) : []
    const tools = selectHarnessTools(allTools, 'native').map((tool) => tool.name)
    const working = service('workingDirectory')
    let workspace = ''
    try {
      workspace = working?.get?.(agentHandle.agent.session) || working?.defaultDirectory || ''
    } catch {
      workspace = typeof working?.defaultDirectory === 'string' ? working.defaultDirectory : ''
    }
    return {
      ok: true,
      available: true,
      agentPreset: {
        id: typeof resolved?.id === 'string' ? resolved.id : activePreset,
        name: typeof resolved?.name === 'string' ? resolved.name : '',
      },
      permissions: { options, defaultPreset },
      tools,
      toolCount: tools.length,
      workspace,
    }
  }

  // Native conversations share one hidden Agent and therefore one mutable
  // DSH permission preset. Serialize acquisition, not execution.
  let opening = Promise.resolve()
  const openSession = (permission) => {
    const next = opening.then(() => acquireSession(permission))
    opening = next.catch(() => {})
    return next
  }
  const acquireSession = async (permission) => {
    const agentHandle = await ensureAgent()
    const { permission: permissionService, options } = await permissionCatalog()
    const preset = typeof permission === 'string' ? permission : ''
    if (!options.some((option) => option.value === preset)) {
      throw Object.assign(new Error('请选择一个可用的 Harness 权限 preset'), { status: 400 })
    }
    if (disposed) throw new Error('圆桌ai 插件已卸载')
    const active = activeBridges.values().next().value
    if (active && active.preset !== preset) {
      throw Object.assign(new Error('另一个圆桌任务正在使用不同的工具权限。请选择相同权限，或等该任务结束后重试。'), { status: 409 })
    }
    if (!active) await permissionService.setPreset({ sessionId: agentHandle.agent.id, preset })
    if (disposed) throw new Error('圆桌ai 插件已卸载')
    const opened = harnessBridge.open({
      agent: agentHandle.agent,
      mode: 'native',
      ttlMs: NATIVE_BRIDGE_TTL_MS,
    })
    if (!opened) throw Object.assign(new Error('当前没有可用的 Harness 工具'), { status: 503 })
    const token = opened.descriptor.token
    const timer = setTimeout(() => closeSession(token), NATIVE_BRIDGE_TTL_MS)
    timer.unref?.()
    activeBridges.set(token, { opened, timer, preset, claimed: false })
    return {
      ok: true,
      permission: preset,
      bridge: opened.descriptor,
    }
  }

  const closeSession = (token) => {
    if (typeof token !== 'string' || !token) return
    const current = activeBridges.get(token)
    if (!current) return
    activeBridges.delete(token)
    clearTimeout(current.timer)
    try {
      current.opened.close()
    } catch {
      /* already expired */
    }
  }

  const saveSkill = async (payload) => {
    const kind = payload && payload.kind
    if (kind === 'roundtable') return saveRoundtableSkill(payload)
    if (kind === 'harness') return saveHarnessSkill(payload)
    throw Object.assign(new Error('未知的 skill 类型'), { status: 400 })
  }

  return {
    inspect,
    openSession,
    closeSession,
    claimSession(token) {
      const current = activeBridges.get(token)
      if (!current || current.claimed) throw Object.assign(new Error('工具会话已过期或已在运行，请重新发送。'), { status: 409 })
      current.claimed = true
      return current.opened.descriptor
    },
    listSkills,
    saveSkill,
    createSkill: createHarnessSkill,
    deleteSkill: deleteHarnessSkill,
    workspaceBase,
    async dispose() {
      disposed = true
      for (const [token, current] of activeBridges) {
        activeBridges.delete(token)
        clearTimeout(current.timer)
        try {
          current.opened.close()
        } catch {
          /* ignore */
        }
      }
      await opening
      await pending?.catch(() => {})
      const current = handle
      handle = null
      if (current) await current.dispose().catch(() => {})
    },
  }
}

export function apply(ctx) {
  const harnessBridge = createHarnessBridge({ tools: ctx.tools, agents: ctx.agents })
  const service = createService(harnessBridge.executeCalls)
  ctx.effect(() => () => service.close(), 'roundtable-ai: embedded app server')
  ctx.effect(() => () => harnessBridge.dispose(), 'roundtable-ai: harness tool bridge')
  const nativeHarness = createNativeHarnessHost(ctx, harnessBridge)
  ctx.effect(() => () => nativeHarness.dispose(), 'roundtable-ai: native hidden harness agent')

  // Office previews go through DSH's optional `officeKit` service (backed by the
  // bundled LibreOffice). Read it per call so the route keeps working when the
  // service is absent: workspace.js converts the throw below into a clear 503.
  const convertOfficePreview = async ({ extension, source }) => {
    let officeKit
    try {
      officeKit = typeof ctx.get === 'function' ? ctx.get('officeKit') : undefined
    } catch {
      officeKit = undefined
    }
    if (!officeKit || typeof officeKit.convert !== 'function') {
      throw Object.assign(new Error('当前 DSH 缺少 Office 预览引擎'), { status: 503, available: false })
    }
    let result
    try {
      result = await officeKit.convert(
        { extension, priority: 'foreground', source },
        AbortSignal.timeout(OFFICE_PREVIEW_TIMEOUT_MS),
      )
    } catch (error) {
      if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new Error(`Office 预览转换超时（${Math.round(OFFICE_PREVIEW_TIMEOUT_MS / 1000)} 秒）`)
      }
      throw error
    }
    const pdf = result && result.pdf
    if (!pdf || typeof pdf.length !== 'number' || !pdf.length) {
      throw new Error('Office 引擎没有返回 PDF 内容')
    }
    return pdf
  }

  const workspaceHost = createWorkspaceHost({
    getBase: () => nativeHarness.workspaceBase(),
    readJsonRequest,
    sendJson,
    convertOffice: convertOfficePreview,
  })

  for (const tool of createTools(service, harnessBridge)) {
    ctx.tools.register(tool)
  }

  ctx.inject(['webServer'], (web) => {
    let origin = ''
    let originHost = ''
    try {
      const url = new URL(web.webServer.getOrigin())
      origin = url.origin
      originHost = url.host
    } catch {
      // A carrier without a local origin can still serve the UI without tools.
    }
    harnessBridge.setOrigin(origin)
    const register = (route) => web.webServer.register({
      ...route,
      handler(req, res) {
        const headers = req.headers || {}
        const site = headers['sec-fetch-site']
        const localHost = headers.host && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(headers.host)
        const localOrigin = localHost && headers.origin === 'http://' + headers.host
        // The desktop renderer uses dsh-app://app/ and forwards relative URLs
        // through the local HTTP carrier, which can rewrite Fetch Metadata.
        const desktop = headers.origin === 'dsh-app://app'
        const appHost = headers.host === 'app' && (desktop || site === 'same-origin')
        if ((site && site !== 'same-origin' && site !== 'none' && !desktop)
          || (headers.origin !== undefined && headers.origin !== origin && !localOrigin && !desktop)
          || (headers.host && headers.host !== originHost && !localHost && !appHost)) {
          return sendJson(res, 403, { ok: false, error: '仅允许 Harness 同源请求' })
        }
        if (req.method === 'POST' && req.headers && !/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '')) {
          return sendJson(res, 415, { ok: false, error: '需要 application/json' })
        }
        return route.handler(req, res)
      },
    })
    web.effect(() => register({
      kind: 'exact',
      path: '/roundtable-ai/harness-bridge',
      auth: 'anonymous',
      handler: (req, res) => harnessBridge.handleRequest(req, res),
    }), 'roundtable-ai: harness tool bridge route')
    web.effect(() => register({
      kind: 'exact',
      path: '/roundtable-ai/harness-info',
      auth: 'anonymous',
      async handler(req, res) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        try {
          sendJson(res, 200, await nativeHarness.inspect())
        } catch (error) {
          sendJson(res, 503, { ok: false, available: false, error: errorText(error) })
        }
      },
    }), 'roundtable-ai: native harness info route')
    web.effect(() => register({
      kind: 'exact',
      path: '/roundtable-ai/harness/open',
      auth: 'anonymous',
      async handler(req, res) {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        try {
          const body = await readJsonRequest(req)
          const result = await nativeHarness.openSession(body.permission)
          if (res.destroyed) return nativeHarness.closeSession(result.bridge.token)
          res.once?.('close', () => {
            if (!res.writableFinished) nativeHarness.closeSession(result.bridge.token)
          })
          sendJson(res, 200, result)
        } catch (error) {
          sendJson(res, error && error.status ? error.status : 503, {
            ok: false,
            error: errorText(error),
          })
        }
      },
    }), 'roundtable-ai: native harness open route')
    web.effect(() => register({
      kind: 'exact',
      path: '/roundtable-ai/harness/close',
      auth: 'anonymous',
      async handler(req, res) {
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        try {
          const body = await readJsonRequest(req)
          nativeHarness.closeSession(body.token)
          sendJson(res, 200, { ok: true })
        } catch (error) {
          sendJson(res, error && error.status ? error.status : 400, {
            ok: false,
            error: errorText(error),
          })
        }
      },
    }), 'roundtable-ai: native harness close route')
    web.effect(() => register({
      kind: 'exact',
      path: '/roundtable-ai/skills',
      auth: 'anonymous',
      async handler(req, res) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        try {
          sendJson(res, 200, await nativeHarness.listSkills())
        } catch (error) {
          sendJson(res, 503, { ok: false, error: errorText(error), skills: [] })
        }
      },
    }), 'roundtable-ai: native skill catalog route')
    for (const [path, action] of [
      ['/roundtable-ai/skills/save', 'saveSkill'],
      ['/roundtable-ai/skills/create', 'createSkill'],
      ['/roundtable-ai/skills/delete', 'deleteSkill'],
    ]) {
      web.effect(() => register({
        kind: 'exact',
        path,
        auth: 'anonymous',
        async handler(req, res) {
          if (req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const body = await readJsonRequest(req)
            sendJson(res, 200, await nativeHarness[action](body))
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 503, {
              ok: false,
              error: errorText(error),
            })
          }
        },
      }), `roundtable-ai: native skill ${action} route`)
    }
    // P0 artifact workspace for roundtable sessions: list, preview/download,
    // and reveal in Explorer. Writes stay confined to the hidden side Agent's
    // workspace (read-only routes; only the session artifact directory is
    // created on demand).
    for (const [path, handler, label] of [
      ['/roundtable-ai/workspace', 'handleList', 'workspace list'],
      ['/roundtable-ai/workspace/file', 'handleFile', 'workspace file'],
      ['/roundtable-ai/workspace/preview', 'handlePreview', 'workspace preview'],
      ['/roundtable-ai/workspace/open', 'handleOpen', 'workspace open'],
    ]) {
      web.effect(() => register({
        kind: 'exact',
        path,
        auth: 'anonymous',
        handler: (req, res) => workspaceHost[handler](req, res),
      }), `roundtable-ai: ${label} route`)
    }
    // Native panel modules are served from the DSH origin so the React app can
    // reuse the same pure data modules without an iframe or cross-origin ESM.
    web.effect(() => register({
      kind: 'prefix',
      path: '/roundtable-ai/shared',
      auth: 'anonymous',
      async handler(req, res) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
          return
        }
        const url = new URL(req.url || '/', 'http://localhost')
        let relative
        try { relative = decodeURIComponent(url.pathname.replace(/^\/roundtable-ai\/shared\/?/, '')) }
        catch { return sendJson(res, 400, { ok: false, error: '资源路径编码无效' }) }
        if (!relative || !/^(?:[a-z0-9_.-]+\.js|assets\/[a-z0-9_./-]+)$/i.test(relative)) {
          sendJson(res, 404, { ok: false, error: 'not found' })
          return
        }
        const target = normalize(join(APP_PUBLIC_DIR, relative))
        if (!target.startsWith(APP_PUBLIC_DIR + sep)) {
          sendJson(res, 403, { ok: false, error: 'forbidden' })
          return
        }
        try {
          const body = await readFile(target)
          res.writeHead(200, {
            'content-type': relative.endsWith('.js')
              ? 'text/javascript; charset=utf-8'
              : mimeTypeForName(relative),
            'cache-control': 'no-store',
            'content-length': body.length,
          })
          res.end(req.method === 'HEAD' ? undefined : body)
        } catch {
          sendJson(res, 404, { ok: false, error: 'not found' })
        }
      },
    }), 'roundtable-ai: shared native modules')
    // The Web UI's CSP is connect-src 'self'. The native panel therefore reads
    // the roundtable API and assets through DSH-origin proxy routes instead of
    // calling the loopback app origin from browser JavaScript.
    for (const [prefix, targetPrefix] of [
      ['/roundtable-ai/api', '/api'],
      ['/roundtable-ai/assets', '/assets'],
    ]) {
      web.effect(() => register({
        kind: 'prefix',
        path: prefix,
        auth: 'anonymous',
        async handler(req, res) {
          if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
            sendJson(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          const controller = new AbortController()
          req.once('aborted', () => controller.abort())
          res.once('close', () => {
            if (!res.writableEnded) controller.abort()
          })
          let bridgeToken
          try {
            const state = await service.ready
            const url = new URL(req.url || '/', 'http://localhost')
            const suffix = url.pathname.slice(prefix.length)
            const upstreamUrl = state.url + targetPrefix + suffix + url.search
            // Never forward DSH credentials, cookies or client-provided internal headers.
            const headers = { 'x-roundtable-internal': state.internalToken }
            let body
            if (req.method === 'POST') {
              headers['content-type'] = 'application/json'
              if (targetPrefix === '/api' && (suffix === '/ask' || suffix === '/ask/stream')) {
                const payload = await readJsonRequest(req, MAX_PROXY_BODY)
                if (payload?.harnessBridge) {
                  const descriptor = nativeHarness.claimSession(payload.harnessBridge.token)
                  bridgeToken = descriptor.token
                  payload.harnessBridge = descriptor
                }
                body = JSON.stringify(payload)
              } else {
                body = await readLimitedBody(req, MAX_PROXY_BODY)
              }
            }
            if (res.destroyed || controller.signal.aborted) return
            const upstream = await fetch(upstreamUrl, {
              method: req.method, headers, body, redirect: 'error', signal: controller.signal,
            })
            res.statusCode = upstream.status
            for (const header of ['content-type', 'cache-control']) {
              const value = upstream.headers.get(header)
              if (value) res.setHeader(header, value)
            }
            if (!upstream.body) return res.end()
            await pipeline(upstream.body, res, { signal: controller.signal })
          } catch (error) {
            if (!res.headersSent && !res.destroyed) {
              sendJson(res, error.status || 502, { ok: false, error: errorText(error) })
            } else if (!res.destroyed) {
              res.destroy()
            }
          } finally {
            if (bridgeToken) nativeHarness.closeSession(bridgeToken)
          }
        },
      }), `roundtable-ai: ${targetPrefix} proxy`)
    }
  })
}
