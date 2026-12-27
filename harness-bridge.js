// Host-side bridge that lets roundtable members call the tools available to the
// DSH Agent that invoked `roundtable_ask`. The external roundtable app talks to
// this route over loopback with a per-invocation bearer token. Tool calls run
// under the initiating Agent and the normal DSH tool pipeline (scopes, guards,
// approvals, sandbox), but the bridge deliberately omits the root tool log.
//
// Kept dependency-free so it can be smoke-tested outside DSH with stubs.

import { randomBytes, randomUUID } from 'node:crypto'

export const HARNESS_MODES = Object.freeze(['off', 'readonly', 'workflow', 'all', 'native'])

const READONLY_NAMES = new Set([
  'read',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'load_workspace_dependencies',
])

const WORKFLOW_NAMES = new Set([...READONLY_NAMES, 'workflow'])

// The native roundtable panel only needs work tools. Keeping this list small
// makes every model request cheaper, avoids exposing session/subagent/schedule
// management to external models, and removes tools that caused tool-loop
// distraction (roundtable recursion, workflow orchestration, etc.).
const NATIVE_NAMES = new Set([
  ...READONLY_NAMES,
  'write',
  'edit',
  'apply_patch',
  'pwsh',
  'read_image',
])

// 'all' still must not let an external model control the DSH session, the
// plugin inventory, the user's schedules, or asynchronous subagent inboxes.
const ALL_DENY = new Set([
  'plugin_manager',
  'present',
  'todo_write',
  'schedule_create',
  'schedule_edit',
  'schedule_list',
  'schedule_view',
  'subagent',
  'subagent_fork',
  'list_agents',
  'send_message',
  'wait_agent',
  'list_subagent_models',
  'get_goal',
  'update_goal',
  'create_goal',
  'ask_user_question',
  'computer_use',
  'browser_use',
  'run_code',
])
const ALL_DENY_PREFIXES = ['roundtable_', 'cua_']

const MODE_LIMITS = Object.freeze({
  readonly: { maxCalls: 32, maxToolRounds: 8 },
  workflow: { maxCalls: 64, maxToolRounds: 12 },
  all: { maxCalls: 256, maxToolRounds: 16 },
  session: { maxCalls: 256, maxToolRounds: 16 },
  native: { maxCalls: 256, maxToolRounds: 16 },
})

const BRIDGE_TTL_MS = 310_000
const MAX_BODY_BYTES = 3_000_000
const MAX_CALLS_PER_REQUEST = 16
const MAX_RESULT_TEXT = 12_000

function textLimit(value) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  return text.length > MAX_RESULT_TEXT
    ? `${text.slice(0, MAX_RESULT_TEXT)}\n…（工具输出已截断）`
    : text
}

function bridgeJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('请求体过大'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function bearerOf(req) {
  const value = req && req.headers && req.headers.authorization
  if (typeof value !== 'string') return ''
  const match = /^Bearer\s+(.+)$/i.exec(value.trim())
  return match ? match[1].trim() : ''
}

export function normalizeHarnessMode(value) {
  if (value === undefined || value === null || value === '') return 'readonly'
  const mode = String(value)
  return HARNESS_MODES.includes(mode) ? mode : null
}

export function toOpenAITool(tool) {
  if (!tool || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name) return null
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters: tool.parameters && typeof tool.parameters === 'object'
        ? tool.parameters
        : { type: 'object', properties: {} },
    },
  }
}

/**
 * @param {readonly any[]} allTools
 * @param {string} mode
 */
export function selectHarnessTools(allTools, mode) {
  if (mode === 'off') return []
  const selected = []
  for (const tool of Array.isArray(allTools) ? allTools : []) {
    if (!tool || typeof tool.name !== 'string' || !tool.name) continue
    const name = tool.name
    let allowed = false
    if (mode === 'session') allowed = true
    else if (mode === 'readonly') allowed = READONLY_NAMES.has(name)
    else if (mode === 'workflow') allowed = WORKFLOW_NAMES.has(name)
    else if (mode === 'native') allowed = NATIVE_NAMES.has(name)
    else if (mode === 'all') {
      allowed = !ALL_DENY.has(name) && !ALL_DENY_PREFIXES.some((prefix) => name.startsWith(prefix))
    }
    if (!allowed) continue
    const converted = toOpenAITool(tool)
    if (converted) selected.push({ name, schema: converted })
  }
  return selected
}

/**
 * Turn one DSH tool batch result entry into the narrow shape sent back to the
 * external model. Only text and an error flag cross the bridge.
 */
export function bridgeResultFromEntry(entry) {
  const result = entry && typeof entry === 'object' ? (entry.result || entry) : null
  if (!result || typeof result !== 'object') {
    return { isError: true, text: '工具没有返回结果。' }
  }
  const isError = result.isError === true
  const content = Array.isArray(result.content) ? result.content : []
  const text = content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
  if (text.trim()) return { isError, text: textLimit(text) }
  if (isError && result.error && typeof result.error.message === 'string') {
    return { isError: true, text: textLimit(result.error.message) }
  }
  if (result.value !== undefined) {
    try {
      return { isError, text: textLimit(JSON.stringify(result.value)) }
    } catch {
      /* fall through */
    }
  }
  if (content.length) {
    return {
      isError,
      text: `（工具返回了 ${content.map((block) => (block && block.type) || 'unknown').join(', ')} 内容）`,
    }
  }
  return { isError, text: isError ? '工具调用失败。' : '（工具没有返回文本。）' }
}

function sanitizeWorkflowArguments(args) {
  try {
    const parsed = JSON.parse(args)
    if (parsed && typeof parsed === 'object' && parsed.run_in_background === true) {
      parsed.run_in_background = false
      return JSON.stringify(parsed)
    }
  } catch {
    /* let DSH report invalid arguments to the model */
  }
  return args
}

/**
 * @param {{ tools: any, agents: any }} services
 */
export function createHarnessBridge(services) {
  const sessions = new Map()
  let origin = ''
  let disposed = false

  const setOrigin = (value) => {
    origin = typeof value === 'string' ? value.replace(/\/+$/, '') : ''
  }
  const available = () => !disposed
    && Boolean(origin)
    && Boolean(services && services.tools && services.tools.getAll)
    && Boolean(services && services.agents && services.agents.get && services.agents.withInitiator)

  function close(token) {
    const session = sessions.get(token)
    if (!session) return
    sessions.delete(token)
    clearTimeout(session.timer)
    session.parent?.removeEventListener('abort', session.onAbort)
    session.ownController.abort()
  }

  function open({ agent, mode, signal, ttlMs } = {}) {
    if (!available() || mode === 'off' || !agent || signal?.aborted) return null
    if (services.agents.get(agent.id) !== agent) return null
    let allTools
    try {
      allTools = services.tools.getAll(agent)
    } catch {
      return null
    }
    const selected = selectHarnessTools(allTools, mode)
    if (!selected.length) return null
    const limits = MODE_LIMITS[mode] || MODE_LIMITS.readonly
    const token = randomBytes(32).toString('hex')
    const ownController = new AbortController()
    const session = {
      agent,
      mode,
      signal: ownController.signal,
      parent: signal,
      ownController,
      allowed: new Set(selected.map((item) => item.name)),
      calls: 0,
      maxCalls: limits.maxCalls,
      expiresAt: Date.now() + (Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : BRIDGE_TTL_MS),
      onAbort: () => close(token),
    }
    session.timer = setTimeout(session.onAbort, Math.max(0, session.expiresAt - Date.now()))
    session.timer.unref?.()
    signal?.addEventListener('abort', session.onAbort, { once: true })
    sessions.set(token, session)
    return {
      descriptor: {
        url: `${origin}/roundtable-ai/harness-bridge`,
        token,
        tools: selected.map((item) => item.schema),
        maxCalls: session.maxCalls,
        maxToolRounds: limits.maxToolRounds,
      },
      stats: () => ({ calls: session.calls }),
      close: () => close(token),
    }
  }

  async function handleRequest(req, res) {
    if (disposed) return bridgeJson(res, 503, { ok: false, error: 'Harness bridge 已关闭' })
    if (req.method !== 'POST') return bridgeJson(res, 405, { ok: false, error: 'method not allowed' })
    const token = bearerOf(req)
    if (!token) return bridgeJson(res, 401, { ok: false, error: 'missing bearer token' })
    const session = sessions.get(token)
    if (!session) return bridgeJson(res, 401, { ok: false, error: 'invalid or expired bridge token' })
    if (Date.now() > session.expiresAt) {
      close(token)
      return bridgeJson(res, 401, { ok: false, error: 'bridge token expired' })
    }
    if (session.signal && session.signal.aborted) {
      close(token)
      return bridgeJson(res, 409, { ok: false, error: 'roundtable tool call was cancelled' })
    }
    if (!services.tools || typeof services.tools.execute !== 'function') {
      return bridgeJson(res, 503, { ok: false, error: 'DSH tools are unavailable' })
    }

    let raw = ''
    try {
      raw = await readBody(req)
    } catch (error) {
      return bridgeJson(res, error.status || 400, { ok: false, error: String((error && error.message) || error) })
    }
    // A session may close while a request body is being received.
    if (sessions.get(token) !== session || session.signal.aborted || Date.now() >= session.expiresAt || res.destroyed) {
      close(token)
      return bridgeJson(res, 409, { ok: false, error: 'roundtable tool call was cancelled' })
    }
    let data
    try {
      data = raw ? JSON.parse(raw) : null
    } catch {
      return bridgeJson(res, 400, { ok: false, error: 'invalid json' })
    }
    const clientGone = new AbortController()
    const abortCall = () => clientGone.abort()
    res.once?.('close', abortCall)
    try {
      const result = await executeCalls(token, data?.calls, clientGone.signal)
      return bridgeJson(res, result.status || 200, result)
    } finally {
      res.removeListener?.('close', abortCall)
    }
  }

  // The embedded engine and HTTP adapter share identity, allowlist, budget,
  // cancellation and the DSH execution pipeline. Never retry via another
  // transport: the tool may have already had effects.
  async function executeCalls(token, calls, signal) {
    const fail = (status, error) => ({ ok: false, status, error })
    if (disposed) return fail(503, 'Harness bridge 已关闭')
    const session = sessions.get(token)
    if (!session || Date.now() >= session.expiresAt) {
      close(token)
      return fail(401, 'invalid or expired bridge token')
    }
    if (session.signal.aborted || signal?.aborted) return fail(409, 'roundtable tool call was cancelled')
    if (typeof services.tools?.execute !== 'function') return fail(503, 'DSH tools are unavailable')
    if (!Array.isArray(calls) || !calls.length) return fail(400, 'calls must be a non-empty array')
    if (calls.length > MAX_CALLS_PER_REQUEST) return fail(400, `too many calls in one batch (max ${MAX_CALLS_PER_REQUEST})`)
    if (Buffer.byteLength(JSON.stringify({ calls })) > MAX_BODY_BYTES) return fail(413, '请求体过大')
    if (services.agents.get(session.agent.id) !== session.agent) {
      close(token)
      return fail(409, 'the calling DSH Agent is no longer live')
    }

    const outputs = new Array(calls.length).fill(null)
    const pending = []
    let remaining = Math.max(0, session.maxCalls - session.calls)
    for (let index = 0; index < calls.length; index += 1) {
      const rawCall = calls[index]
      const callId = rawCall && typeof rawCall === 'object' ? String(rawCall.id ?? `call_${index}`) : `call_${index}`
      if (!rawCall || typeof rawCall !== 'object') {
        outputs[index] = { callId, isError: true, text: 'invalid tool call' }
        continue
      }
      const name = typeof rawCall.name === 'string' ? rawCall.name : ''
      if (!name || !session.allowed.has(name)) {
        outputs[index] = { callId, isError: true, text: `工具「${name || '未命名'}」不在本轮的 Harness 工具允许列表中。` }
        continue
      }
      if (remaining <= 0) {
        outputs[index] = {
          callId,
          isError: true,
          text: `本轮 Harness 工具调用安全上限（${session.maxCalls} 次）已用完；这不是模型账户额度。可以重试或把任务拆小。`,
        }
        continue
      }
      remaining -= 1
      let args = typeof rawCall.arguments === 'string' ? rawCall.arguments : JSON.stringify(rawCall.arguments ?? {})
      if (name === 'workflow') args = sanitizeWorkflowArguments(args)
      pending.push({
        index,
        callId,
        block: { type: 'tool-call', id: `rtbridge_${randomUUID()}`, name, arguments: args },
      })
    }

    if (pending.length) {
      session.calls += pending.length
      const runSignal = signal ? AbortSignal.any([session.signal, signal]) : session.signal
      // HTTP fetch previously unblocked the caller immediately on abort, even
      // when a tool takes time to release its own resources.
      let abortCall
      const cancelled = new Promise((_, reject) => {
        abortCall = () => reject(runSignal.reason || new Error('本轮已停止'))
        runSignal.addEventListener('abort', abortCall, { once: true })
      })
      let batch = null
      try {
        const execution = services.agents.withInitiator(
          session.agent,
          () => services.tools.execute({
            calls: pending.map((item) => item.block),
            agent: session.agent,
            signal: runSignal,
          }),
        )
        batch = await Promise.race([execution, cancelled])
      } catch (error) {
        for (const item of pending) {
          const cause = error && error.cause
          outputs[item.index] = {
            callId: item.callId,
            isError: true,
            text: `Harness 工具执行失败：${String((error && error.message) || error)}${
              cause ? `（${String((cause && cause.message) || cause)}）` : ''
            }`,
          }
        }
      } finally {
        runSignal.removeEventListener('abort', abortCall)
      }
      if (batch) {
        const entries = Array.isArray(batch.results) ? batch.results : []
        const byId = new Map()
        for (const entry of entries) {
          if (entry && entry.callId) byId.set(entry.callId, entry)
        }
        for (const item of pending) {
          const entry = byId.get(item.block.id)
          outputs[item.index] = {
            callId: item.callId,
            ...bridgeResultFromEntry(entry),
          }
        }
      }
    }

    const results = outputs.map((item, index) => item || {
      callId: 'call_' + index,
      isError: true,
      text: 'Harness bridge did not produce a result.',
    })
    return { ok: true, results }
  }

  return {
    available,
    setOrigin,
    open,
    close,
    handleRequest,
    executeCalls,
    dispose() {
      disposed = true
      for (const token of sessions.keys()) close(token)
    },
  }
}
