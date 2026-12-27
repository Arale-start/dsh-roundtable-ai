// Harness 执行后端：把一次「带工具的 agent 任务」交给 DeepSeek Harness 的
// headless profile 子进程，解析它的 NDJSON 事件，映射成我们统一的结果形状。
//
// 约定（见 docs/architecture.md §3，SeatBackend 的 harness 实现）：
//   - 每个任务/座位 spawn 一个 `dsh --profile headless --json` 子进程；
//   - cwd 即该 agent 的工作区（Harness 的 sandbox.workspaceRoot = process.cwd()）；
//   - 默认 workspace-write 沙箱；危险权限由调用方显式传 permissionMode；
//   - API Key 走 DEEPSEEK_API_KEY 环境变量；模型走 --patch 覆盖 agent-default-model。
//
// 纯函数（parseHarnessLine / summarizeHarnessEvents）单独导出，方便单测。

import { spawn } from 'node:child_process'
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const DSH_ROOT = process.env.DSH_ROOT || join(process.env.LOCALAPPDATA || '', 'Programs', 'DeepSeek Harness')
export const DSH_EXE = process.env.DSH_EXE || join(DSH_ROOT, 'DeepSeek Harness.exe')
export const DSH_CLI = process.env.DSH_CLI || join(DSH_ROOT, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
export const DSH_PROVIDER = process.env.DSH_PROVIDER || 'deepseek-official'

/** 解析一行 NDJSON（可能是空行/诊断，容错返回 null）。 */
export function parseHarnessLine(line) {
  const text = String(line || '').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * 把一整段 Harness 事件归约成 { ok, text, usage, error, cwd }。
 * - 最终答案取最后一个 `final.text`；
 * - 用量取最后一个带 usage 的 `status`（inputTokens/outputTokens/totalTokens/cacheReadTokens）；
 * - 错误取 `status.phase === 'turn_end'` 且 `reason.kind === 'error'` 的 message。
 *
 * @param {unknown[]} events
 */
export function summarizeHarnessEvents(events) {
  let text = ''
  let usage = null
  let error = ''
  let cwd = ''
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object') continue
    if (event.type === 'session' && typeof event.cwd === 'string') cwd = event.cwd
    if (event.type === 'final' && typeof event.text === 'string') text = event.text
    if (event.type === 'status' && event.usage && typeof event.usage === 'object') {
      usage = {
        input: Number(event.usage.inputTokens) || 0,
        output: Number(event.usage.outputTokens) || 0,
        total: Number(event.usage.totalTokens) || 0,
        cacheRead: Number(event.usage.cacheReadTokens) || 0,
      }
    }
    if (event.type === 'status' && event.phase === 'turn_end' && event.reason && event.reason.kind === 'error') {
      const reason = event.reason.error || {}
      error = reason.message || reason.code || 'agent error'
    }
  }
  const ok = text.trim() !== '' && !error
  return {
    ok,
    text,
    usage,
    error: ok ? '' : (error || '没有返回答案'),
    cwd,
  }
}

/** 生成一个只覆盖 agent-default-model.model 的 --patch YAML 文件，返回文件路径。 */
export function writeModelPatch(model, provider = DSH_PROVIDER) {
  // Preserve simple model IDs, quote values with YAML syntax or line breaks.
  const scalar = value => /^[A-Za-z][A-Za-z0-9_.-]*$/.test(value)
    && !/^(?:null|yes|no|true|false|on|off)$/i.test(value) ? value : JSON.stringify(String(value))
  const dir = mkdtempSync(join(tmpdir(), 'ai-roundtable-dsh-'))
  const file = join(dir, 'model.patch.yml')
  const yaml = [
    '# AI圆桌 harness adapter — model override',
    '- id: agent-default-model',
    `  name: '@deepseek-ai/dsh-agent-default-model'`,
    '  config:',
    `    provider: ${scalar(provider)}`,
    `    model: ${scalar(model)}`,
    '',
  ].join('\n')
  writeFileSync(file, yaml, 'utf8')
  return file
}

/**
 * 跑一个 Harness agent 任务。
 *
 * @param {{
 *   task: string,
 *   cwd: string,
 *   model: string,
 *   apiKey?: string,
 *   permissionMode?: 'workspace-write' | 'read-only' | 'danger-full-access',
 *   provider?: string,
 *   onEvent?: (event: object) => void,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<{ok:boolean, text:string, usage:any, error:string, cwd:string, events:any[]}>}
 */
export function runHarnessAgent(options) {
  const {
    task,
    cwd,
    model,
    apiKey = '',
    permissionMode = 'workspace-write',
    provider = DSH_PROVIDER,
    onEvent,
    signal,
    timeoutMs = 300_000,
  } = options
  const failure = error => ({ ok: false, text: '', usage: null, error, cwd })
  if (signal?.aborted) return Promise.resolve({ ...failure('Harness agent 已停止'), events: [] })
  return new Promise((resolve) => {
    const patchFile = writeModelPatch(model, provider)
    const args = ['--expose-internals', DSH_CLI, '--profile', 'headless', '--patch', patchFile, '--json', task]
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_PERMISSION_MODE: permissionMode,
    }
    if (apiKey) env.DEEPSEEK_API_KEY = apiKey

    const events = []
    let settled = false
    let timer
    let child
    const settle = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try {
        unlinkSync(patchFile)
        rmdirSync(dirname(patchFile))
      } catch {
        /* Do not remove unrelated files if the temporary directory changed. */
      }
      resolve({ ...result, events })
    }
    const stop = (message) => {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
      settle(failure(message))
    }
    const onAbort = () => stop('Harness agent 已停止')
    try {
      child = spawn(DSH_EXE, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      settle(failure(String(error.message || error)))
      return
    }
    timer = setTimeout(() => stop('Harness agent 超时'), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })

    let buffer = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (settled) return
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() || ''
      for (const line of lines) {
        const event = parseHarnessLine(line)
        if (event) {
          events.push(event)
          if (onEvent) onEvent(event)
        }
      }
    })
    // Harness 把诊断打到 stderr，忽略即可；真正状态在 stdout 的 JSON 流里。
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', () => {})

    child.on('error', (error) => {
      clearTimeout(timer)
      settle({ ok: false, text: '', usage: null, error: String((error && error.message) || error), cwd })
    })
    child.on('close', (code) => {
      if (settled) return
      clearTimeout(timer)
      const tail = parseHarnessLine(buffer)
      if (tail) {
        events.push(tail)
        if (onEvent) onEvent(tail)
      }
      const summary = summarizeHarnessEvents(events)
      settle(summary.ok ? summary : { ...summary, error: summary.error || `agent 退出码 ${code}` })
    })

  })
}
