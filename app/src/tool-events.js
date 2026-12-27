// Tool-call progress events for the rolling execution summary.
//
// The browser wants to show "读取 / 编辑 / 执行 / 搜索 / 思考" lines while a seat
// works, not just raw tool names. Everything here is pure and shared by
// `callProvider` (non-streaming), `streamProvider` and `project.js`, so the SSE
// shape stays identical no matter which path ran the tool.

/** Category keys the UI maps to labels. */
export const TOOL_CATEGORY_KEYS = Object.freeze(['read', 'edit', 'exec', 'web', 'think', 'tool'])

const READ_NAMES = new Set([
  'read', 'read_image', 'read_file', 'file_read', 'view', 'open_file', 'cat',
  'glob', 'grep', 'list', 'ls', 'list_dir', 'list_directory', 'list_files',
  'load_workspace_dependencies',
])

const EDIT_NAMES = new Set([
  'edit', 'apply_patch', 'patch', 'multi_edit', 'replace', 'str_replace',
  'write', 'write_file', 'file_write', 'create_file', 'create',
  'delete', 'delete_file', 'remove', 'move', 'rename', 'mkdir', 'make_dir',
])

const EXEC_NAMES = new Set([
  'pwsh', 'powershell', 'bash', 'shell', 'sh', 'zsh', 'cmd', 'exec', 'execute',
  'execute_command', 'run', 'run_command', 'run_code', 'terminal', 'command',
  'start_process', 'computer_use', 'python', 'node',
  'job_list', 'job_output', 'job_kill',
])

const WEB_NAMES = new Set([
  'web_search', 'web_fetch', 'search_web', 'fetch', 'browser_use', 'browser',
  'crawl', 'http_get', 'http_request',
])

const THINK_NAMES = new Set([
  'workflow', 'todo_write', 'plan', 'think', 'reasoning',
  'create_goal', 'get_goal', 'update_goal',
  'subagent', 'subagent_fork', 'list_agents', 'send_message', 'wait_agent', 'list_subagent_models',
  'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view',
  'ask_user_question', 'skill', 'plugin_manager', 'cordis_inspect',
  'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
])

function categoryOf(lower) {
  if (READ_NAMES.has(lower)) return 'read'
  if (EDIT_NAMES.has(lower)) return 'edit'
  if (EXEC_NAMES.has(lower)) return 'exec'
  if (WEB_NAMES.has(lower)) return 'web'
  if (THINK_NAMES.has(lower)) return 'think'
  // Best-effort heuristics for MCP / vendor tool names we have not seen.
  if (/^(read|view|open|list|glob|grep|search|find|inspect)/.test(lower) || /(_read|_view|_list|_get_file)$/.test(lower)) return 'read'
  if (/^(write|edit|patch|create|delete|remove|move|rename|mkdir)/.test(lower) || /(_write|_edit|_patch|_delete)$/.test(lower)) return 'edit'
  if (/^(exec|shell|bash|pwsh|powershell|terminal|run|command|spawn)/.test(lower) || /(_exec|_shell|_run|_command)$/.test(lower)) return 'exec'
  if (/^(web|http|fetch|browser|crawl)/.test(lower) || /(_search|_fetch)$/.test(lower)) return 'web'
  if (/^(workflow|plan|think|agent|subagent|schedule|goal)/.test(lower)) return 'think'
  return 'tool'
}

function parseArgs(argumentsText) {
  if (argumentsText && typeof argumentsText === 'object') return argumentsText
  const text = typeof argumentsText === 'string' ? argumentsText : ''
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    return { _raw: text }
  } catch {
    return { _raw: text }
  }
}

function pick(args, keys, limit = 48) {
  for (const key of keys) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim().replace(/\s+/g, ' ').slice(0, limit)
    if (Array.isArray(value) && value.length) {
      const joined = value.filter((item) => typeof item === 'string' && item.trim()).join(', ')
      if (joined) return joined.slice(0, limit)
    }
  }
  return ''
}

function clipLine(text, limit = 80) {
  const value = String(text || '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

/**
 * Work out a human-readable category + one-line summary for a tool call.
 *
 * @param {string} name
 * @param {string} [argumentsText] raw JSON arguments (or plain text for apply_patch)
 * @returns {{ category: string, summary: string }}
 */
export function describeToolCall(name, argumentsText) {
  const toolName = typeof name === 'string' ? name.trim() : ''
  const lower = toolName.toLowerCase()
  const args = parseArgs(argumentsText)
  const category = categoryOf(lower)
  const raw = typeof args._raw === 'string' ? args._raw : ''
  let summary = ''

  if (category === 'read') {
    if (lower === 'glob') {
      const pattern = pick(args, ['pattern', 'glob', 'query', 'q'])
      const where = pick(args, ['path', 'dir', 'directory', 'cwd'])
      summary = `查找文件 ${pattern || where || ''}`.trim()
    } else if (lower === 'grep') {
      const pattern = pick(args, ['pattern', 'query', 'q', 'regex'])
      const where = pick(args, ['path', 'dir', 'directory', 'glob'])
      summary = `搜索 ${pattern || where || ''}`.trim()
    } else if (lower === 'load_workspace_dependencies') {
      summary = '加载工作区依赖'
    } else if (lower === 'read_image') {
      summary = `查看图片 ${pick(args, ['file_path', 'path', 'file', 'target', 'url']) || ''}`.trim()
    } else {
      summary = `读取 ${pick(args, ['file_path', 'path', 'file', 'files', 'target', 'url']) || ''}`.trim()
    }
  } else if (category === 'edit') {
    if (lower === 'apply_patch' || lower === 'patch') {
      const patchText = typeof args.patch === 'string' ? args.patch : raw
      const match = /\*\*\*\s*(?:Update|Add|Delete)\s+File:\s*(.+)/.exec(patchText)
      summary = match ? `修改 ${match[1].trim()}` : '应用代码补丁'
    } else {
      const where = pick(args, ['file_path', 'path', 'file', 'files', 'target'])
      const verb = /^(delete|remove)/.test(lower) ? '删除' : /^(write|create|mkdir)/.test(lower) ? '写入' : '编辑'
      summary = `${verb} ${where || ''}`.trim()
    }
  } else if (category === 'exec') {
    if (lower === 'computer_use') {
      summary = `操作界面 ${pick(args, ['action', 'instruction', 'task', 'description']) || ''}`.trim()
    } else {
      summary = `执行 ${pick(args, ['command', 'cmd', 'script', 'code', 'input', 'task'], 60) || ''}`.trim()
    }
  } else if (category === 'web') {
    if (lower.includes('search')) {
      summary = `搜索 ${pick(args, ['query', 'queries', 'q', 'keyword']) || ''}`.trim()
    } else if (lower === 'browser_use' || lower === 'browser') {
      summary = `浏览网页 ${pick(args, ['action', 'instruction', 'url', 'task', 'description']) || ''}`.trim()
    } else {
      summary = `抓取 ${pick(args, ['url', 'uri', 'link'], 60) || ''}`.trim()
    }
  } else if (category === 'think') {
    if (lower === 'workflow') {
      summary = `运行工作流 ${pick(args, ['name', 'title', 'description', 'task']) || ''}`.trim()
    } else if (lower === 'subagent' || lower === 'subagent_fork') {
      summary = `委派子代理 ${pick(args, ['description', 'name', 'task']) || ''}`.trim()
    } else if (lower === 'todo_write') {
      summary = '更新待办清单'
    } else if (lower === 'skill') {
      summary = `加载技能 ${pick(args, ['name', 'skill']) || ''}`.trim()
    } else if (lower.startsWith('schedule_')) {
      summary = '调整定时任务'
    } else if (lower === 'ask_user_question') {
      summary = '向用户确认问题'
    } else if (lower === 'plan') {
      summary = '规划执行步骤'
    } else {
      summary = `思考/编排：${toolName}`
    }
  }

  if (!summary) {
    const hint = pick(args, ['path', 'file_path', 'url', 'query', 'q', 'command', 'description', 'name', 'task'])
    summary = hint ? `${toolName}：${hint}` : `调用 ${toolName || '工具'}`
  }
  return { category, summary: clipLine(summary, 80) }
}

/**
 * Normalize one tool call for callbacks and SSE events.
 *
 * @param {{ id?: string, name?: string, arguments?: string }} call
 * @returns {{ id: string, name: string, arguments: string, category: string, summary: string }}
 */
export function toolCallInfo(call) {
  const id = call && typeof call.id === 'string' && call.id ? call.id : ''
  const name = call && typeof call.name === 'string' ? call.name : ''
  const rawArguments = call && call.arguments
  const args = typeof rawArguments === 'string'
    ? rawArguments
    : JSON.stringify(rawArguments && typeof rawArguments === 'object' ? rawArguments : {})
  const { category, summary } = describeToolCall(name, args)
  return { id, name, arguments: args, category, summary }
}

// Only group adjacent read-only tools on executors that explicitly support
// batching. DSH determines concurrency within a batch. Every other operation
// (including shell, network, writes and dependency loading) is a barrier.
const BATCH_READS = new Set(['read', 'read_image', 'glob', 'grep'])
const MAX_READ_BATCH = 3
const MAX_CALLS_PER_TURN = 16

export async function appendToolResults(calls, {
  toolExecutor, signal, onToolStart, onToolEnd, messages, toolLog,
}) {
  let used = 0
  for (let i = 0; i < calls.length && !signal?.aborted;) {
    let end = i + 1
    if (typeof toolExecutor.batch === 'function' && BATCH_READS.has(calls[i].name)) {
      const limit = Math.min(i + MAX_READ_BATCH, MAX_CALLS_PER_TURN, calls.length)
      while (end < limit && BATCH_READS.has(calls[end].name)) {
        if (calls.slice(i, end).some(item => item.id === calls[end].id)) break
        end++
      }
    }
    const batch = calls.slice(i, end)
    const infos = []
    for (const call of batch) {
      const info = toolCallInfo(call)
      infos.push(info)
      onToolStart(info)
      if (signal?.aborted) break
    }
    const started = Date.now()
    let results
    if (signal?.aborted) {
      results = infos.map(() => ({ isError: true, text: '本轮已停止，后续调用已取消。' }))
    } else if (i >= MAX_CALLS_PER_TURN) {
      results = [{
        isError: true,
        text: `本轮单次回复的工具调用已达到安全上限（每次回复最多 ${MAX_CALLS_PER_TURN} 次），本次未执行；这是本次回复的调用数量安全上限，不是模型账户额度。`,
      }]
    } else {
      used += batch.length
      try {
        results = batch.length === 1
          ? [await toolExecutor(batch[0], { signal })]
          : await toolExecutor.batch(batch, { signal })
        if (!Array.isArray(results) || results.length !== batch.length) {
          throw new Error('批量工具返回的结果数量不匹配')
        }
      } catch (error) {
        results = infos.map(() => ({ isError: true, text: '工具执行失败：' + String(error?.message || error) }))
      }
    }
    const ms = Date.now() - started
    for (const [j, info] of infos.entries()) {
      let result = results[j]
      if (!result || typeof result !== 'object') result = { isError: false, text: String(result ?? '') }
      onToolEnd({ ...info, ms }, result)
      const text = String(result.text || (result.isError ? '工具调用失败' : '（工具没有返回文本）'))
      toolLog.push({ name: info.name, isError: Boolean(result.isError), text })
      messages.push({ role: 'tool', tool_call_id: info.id, name: info.name, content: text.slice(0, 16_000) })
    }
    i = end
  }
  return used
}

function clipText(value, limit) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  return text.length > limit ? `${text.slice(0, limit)}\n…（已截断）` : text
}

function safeInfo(info) {
  // Calls from appendToolResults are already classified. Do not parse large
  // JSON arguments again for each start and finish event.
  const base = info && typeof info.id === 'string' && typeof info.name === 'string'
    && typeof info.arguments === 'string' && typeof info.summary === 'string' && info.summary
    && typeof info.category === 'string' && info.category
    ? info : toolCallInfo(info)
  return {
    ...base,
    id: (info && typeof info.id === 'string' && info.id) || base.id,
    arguments: typeof (info && info.arguments) === 'string' ? info.arguments : base.arguments,
    category: (info && typeof info.category === 'string' && info.category) || base.category,
    summary: (info && typeof info.summary === 'string' && info.summary) || base.summary,
    ms: info && Number.isFinite(Number(info.ms)) ? Math.max(0, Math.round(Number(info.ms))) : null,
  }
}

export const TOOL_EVENT_LIMITS = Object.freeze({
  arguments: 4_000,
  text: 4_000,
  error: 1_000,
})

/**
 * Build `onToolStart` / `onToolEnd` callbacks that emit SSE events.
 *
 * `tool-call`   { type, ...extra, toolCallId, name, category, summary, arguments }
 * `tool-result` { type, ...extra, toolCallId, name, category, summary, arguments,
 *                 ok, error, text, ms }
 *
 * @param {(event: object) => void} emit
 * @param {{ phase?: string, taskId?: string, seatId?: string }} [extra]
 */
export function createToolEventReporter(emit, extra = {}) {
  const report = typeof emit === 'function' ? emit : () => {}
  const starts = new Map()
  const context = extra && typeof extra === 'object' ? extra : {}
  return {
    onToolStart(info) {
      const safe = safeInfo(info)
      if (safe.id) starts.set(safe.id, Date.now())
      report({
        type: 'tool-call',
        ...context,
        toolCallId: safe.id,
        name: safe.name,
        category: safe.category,
        summary: safe.summary,
        arguments: clipText(safe.arguments, TOOL_EVENT_LIMITS.arguments),
      })
    },
    onToolEnd(info, result) {
      const safe = safeInfo(info)
      const startedAt = safe.id ? starts.get(safe.id) : 0
      if (safe.id) starts.delete(safe.id)
      const ms = safe.ms !== null ? safe.ms : (startedAt ? Math.max(0, Date.now() - startedAt) : 0)
      const isError = Boolean(result && result.isError === true)
      const text = String((result && result.text) || '')
      report({
        type: 'tool-result',
        ...context,
        toolCallId: safe.id,
        name: safe.name,
        category: safe.category,
        summary: safe.summary,
        arguments: clipText(safe.arguments, TOOL_EVENT_LIMITS.arguments),
        ok: !isError,
        error: isError ? clipText(text, TOOL_EVENT_LIMITS.error) : '',
        text: clipText(text, TOOL_EVENT_LIMITS.text),
        ms,
      })
    },
  }
}
