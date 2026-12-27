// Native DSH panel for 圆桌ai.
//
// The module is intentionally framework-agnostic: the Host plugin passes the
// running Client's React in, and this file returns a React component. It reuses
// the same pure session/card/normalization modules as the standalone page, so
// an existing workspace can be loaded with the same storage shape.

import {
  draftFor, prepareAttachments, isComposing, roundIsRunning, elapsedOfRound,
  applyLiveCheckpointToRound, applyCheckpointToRound, finishRound, recoverInterrupted, replayDebate,
} from './session-runtime.js'
import {
  applyAutoSessionTitle,
  createSession,
  effectiveSeatIds,
  formatTokenCount,
  isDefaultSessionTitle,
  loadSessions,
  memberLimitFor,
  nextDefaultSessionTitle,
  saveSessions,
  sessionSummary,
} from './sessions.js'
import {
  CARD_LIMITS,
  PRESET_ROLES,
  STAR_COVERS,
  cardNamePresentation,
  createCard,
  effectiveCardIds,
  isPresetCardId,
  isStarCoverId,
  loadCards,
  normalizeCard,
  saveCards,
  summarizeCardOutputs,
  summarizeCardPrompt,
} from './roles.js'
import { formatCost, roundUsage, sessionUsage } from './usage.js'
import { contextOccupancyOfSession } from './compact.js'
import { STAR_ICON_GLYPHS } from './icons.js'
import styles from './native-app.styles.js'
import legacyStyles from './native-legacy.styles.js'
import onboardingStyles from './onboarding.styles.js?v=20261221-onboarding4'
import starStyles from './star-hall.styles.js'
import cardCoverStyles from './card-covers.styles.js'
import { createDebateSeatPicker } from './native-seat-picker.js'
import { RAW_TOOL_MARKUP_NOTICE, looksLikeRawToolMarkup } from './tool-markup.js'
import { createOnboardingGuide, shouldShowOnboarding, markOnboardingSeen } from './onboarding.js?v=20261228-firstrun'
import {
  applyProviderRemove,
  applyProviderSave,
  providerHasPendingChanges,
  toProviderDraft,
} from './provider-settings.js'
import {
  basenameOf,
  collectDeliverableFiles,
  collectFileHints,
  fileUrlToPath,
  parentDirectoryOf,
  resolveLinkTarget,
  tokenizeInline,
} from './links.js'

const contextTotalOf = (value) => Math.max(0, Number(value && value.total) || 0)
const peakContextOf = (previous, next) => {
  if (!next) return previous || null
  if (!previous) return next
  return contextTotalOf(next) >= contextTotalOf(previous) ? next : previous
}
const contextSourceLabel = (source) => {
  const value = String(source || '')
  if (value === 'plan') return '规划'
  if (value === 'verify') return '验收'
  if (value === 'final') return '汇总'
  if (value === 'host') return '主持'
  if (value === 'answer') return '发言'
  if (value.startsWith('task:')) return `任务 ${value.slice(5)}`
  return value || '请求'
}

const ACTIVE_KEY = 'ai-roundtable:active'
const SIDEBAR_KEY = 'ai-roundtable:sidebar'
const DEBATE_KEY = 'ai-roundtable:debate-open'
const THEME_KEY = 'ai-roundtable:ui-theme'
const HARNESS_PERMISSION_KEY = 'ai-roundtable:harness-permissions:v1'
const HARNESS_PERMISSION_LABELS = Object.freeze({
  'read-only': '仅可查看',
  'workspace-write': '工作区内修改',
  'danger-full-access': '完全权限',
})

function baseOf(value) {
  return typeof value === 'string' ? value.replace(/\/+$/, '') : ''
}

function seconds(ms) {
  if (!ms && ms !== 0) return ''
  const total = Math.max(0, Number(ms) || 0)
  if (total < 60_000) return `${(total / 1000).toFixed(1)}s`
  const totalSeconds = Math.floor(total / 1000)
  const secondsPart = totalSeconds % 60
  const minutes = Math.floor(totalSeconds / 60)
  if (minutes < 60) return `${minutes}分${secondsPart}秒`
  const hours = Math.floor(minutes / 60)
  return `${hours}时${minutes % 60}分${secondsPart}秒`
}

function formatBytes(value) {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const MAX_IMAGE_EDGE = 1280
const MAX_QUESTION_CHARS = 40_000

function attachmentId() {
  return `att_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片打不开'))
    image.src = src
  })
}

async function prepareImageFile(file) {
  const dataUrl = await readFileAsDataUrl(file)
  try {
    const image = await loadImage(dataUrl)
    const edge = Math.max(image.width, image.height)
    if (edge <= MAX_IMAGE_EDGE && dataUrl.length < 900_000) {
      return { id: attachmentId(), kind: 'image', name: file.name || '图片', dataUrl }
    }
    const scale = Math.min(1, MAX_IMAGE_EDGE / edge)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.width * scale))
    canvas.height = Math.max(1, Math.round(image.height * scale))
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return { id: attachmentId(), kind: 'image', name: file.name || '图片', dataUrl: canvas.toDataURL('image/jpeg', 0.82) }
  } catch {
    return { id: attachmentId(), kind: 'image', name: file.name || '图片', dataUrl }
  }
}

function toRounds(rounds) {
  return rounds.map((round) => ({
    content: round.content,
    answers: (round.answers || [])
      .filter((answer) => answer && answer.ok && typeof answer.text === 'string' && answer.text)
      .map((answer) => ({ id: answer.id, label: answer.label, text: answer.text, ok: true })),
    project: round.project
      ? {
        final: round.project.final && round.project.final.text
          ? { text: round.project.final.text, ok: round.project.final.ok !== false }
          : null,
        leadLabel: round.project.leadLabel || '',
      }
      : null,
  }))
}

/** Does a session match a keyword (title or anything said in it)? */
function sessionMatches(session, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return true
  if (String(session.title || '').toLowerCase().includes(needle)) return true
  return (session.rounds || []).some((round) =>
    String(round.content || '').toLowerCase().includes(needle) ||
    String(round.host?.text || '').toLowerCase().includes(needle) ||
    (round.attachments || []).some((item) => String(item.name || '').toLowerCase().includes(needle)) ||
    (round.answers || []).some((answer) => String(answer.text || '').toLowerCase().includes(needle)) ||
    String(round.project?.final?.text || '').toLowerCase().includes(needle),
  )
}

async function readEvents(response, onEvent) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    const frames = buffer.split('\n\n')
    buffer = frames.pop() || ''
    for (const frame of frames) {
      for (const line of frame.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (!payload) continue
        try {
          onEvent(JSON.parse(payload))
        } catch {
          /* ignore malformed frame */
        }
      }
    }
  }
}

/**
 * Build the `dsh-resource://file/session/<sessionId>/<path>` address that the
 * Harness document preview claims (0.2.21). Mirrors `sessionFileAddress()` /
 * `fileAddressFor()` from `@deepseek-ai/dsh-util-workspace-path`: the path may
 * be absolute or relative to the Session workspace, backslashes become `/`,
 * leading `./` segments are dropped, every segment is URI-component-encoded
 * and a Windows drive colon stays literal.
 */
export function dshFileAddressFor(sessionId, filePath) {
  const id = String(sessionId || '').trim()
  const rawPath = String(filePath || '').trim()
  if (!id || !rawPath) return ''
  const normalized = rawPath.replace(/\\/gu, '/').replace(/^(?:\.\/)+/u, '')
  const encodeSegment = (segment) => encodeURIComponent(segment).replace(/%3A/giu, ':')
  const encodedPath = normalized.split('/').map(encodeSegment).join('/')
  return `dsh-resource://file/session/${encodeSegment(id)}/${encodedPath}`
}

/**
 * Absolute local path carried by a clicked link, including paths outside the
 * roundtable workspace roots. `resolveLinkTarget` rejects those; the Harness
 * document preview reads any absolute path through the Session. Relative
 * paths, bare names and drive-less prose are never guessed here.
 */
export function absoluteLinkPath(raw) {
  let text = String(raw || '').trim().replace(/^<|>$/gu, '')
  if (!text) return ''
  if (/^file:\/\//iu.test(text)) text = fileUrlToPath(text)
  if (/^[A-Za-z]:[\\/]/u.test(text) || /^\\\\[^\\]/u.test(text)) return text
  if (/^\/[^/]/u.test(text)) {
    const last = text.split('/').filter(Boolean).pop() || ''
    if (/\.[A-Za-z0-9]{1,12}$/u.test(last) || text.endsWith('/')) return text
  }
  return ''
}

/**
 * Resolve a clicked link to the absolute file target that Harness's native
 * preview should open. `resolved` is the `resolveLinkTarget` result; when it
 * is `ok` its `absolute` is used, otherwise an absolute raw target still
 * opens natively. Returns null for URLs and unresolvable relative paths.
 */
export function nativeFileTargetOf(raw, resolved) {
  const rawText = String(raw || '').trim().replace(/^<|>$/gu, '')
  if (resolved && resolved.kind === 'file' && resolved.ok) {
    const absolute = String(resolved.absolute || '').trim()
    if (!absolute) return null
    return {
      path: absolute,
      name: basenameOf(absolute) || basenameOf(resolved.path || '') || rawText,
      scope: resolved.scope === 'root' ? 'root' : 'session',
      relativePath: String(resolved.path || ''),
    }
  }
  const absolute = absoluteLinkPath(rawText)
  if (!absolute) return null
  return { path: absolute, name: basenameOf(absolute) || rawText, scope: '', relativePath: '' }
}

export function createNativeApp(React, options = {}) {
  const h = React.createElement
  const { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useContext } = React
  const OnboardingGuide = createOnboardingGuide(React)
  const apiBase = baseOf(options.apiBase)
  const assetBase = baseOf(options.assetBase ?? options.apiBase)
  const storage = options.storage || window.localStorage
  // 0.2.21: Harness-native browser / document preview bridge from client.js.
  // Absent in older clients and tests: callers fall back to window.open and
  // the existing /workspace/open Explorer route.
  const nativeBridge = options.nativeBridge && typeof options.nativeBridge === 'object'
    ? options.nativeBridge
    : {}
  // Markdown anchors get their click handler from this context so the renderer
  // never reaches into module globals or window.
  const LinkContext = React.createContext(null)

  const CARD_ART_BY_PRESET = {
    'preset-host': 'host.webp',
    'preset-analyst': 'accountant.webp',
    'preset-critic': 'challenger.webp',
    'preset-engineer': 'engineer.webp',
    'preset-researcher': 'manager.webp',
    'preset-scribe': 'court-clerk.webp',
  }
  const CARD_ART_FALLBACK = 'member-back.svg'
  // 0.2.17: the six SVG originals (0.2.16) are 8–12 MB vector exports; rendering
  // all six in the deck plus a blurred editor backdrop was the card-UI jank.
  // Display art is now a 1024×1536 WebP rendered from the same 2:3 source; the
  // SVG originals and the old jpg/png stay as ordered failure fallbacks.
  const CARD_ART_FALLBACK_CHAIN = {
    'host.webp': ['host.svg', 'host.jpg'],
    'accountant.webp': ['accountant.svg', 'accountant.png'],
    'challenger.webp': ['challenger.svg', 'challenger.jpg'],
    'engineer.webp': ['engineer.svg', 'engineer.jpg'],
    'manager.webp': ['manager.svg', 'manager.jpg'],
    'court-clerk.webp': ['court-clerk.svg', 'court-clerk.png'],
  }
  // Small pre-blurred backdrops (480×720) so opening/typing in the editor does
  // not run a 24px blur over a huge full-resolution image.
  const CARD_ART_BLUR_BY_FILE = {
    'host.webp': 'host-blur.webp',
    'accountant.webp': 'accountant-blur.webp',
    'challenger.webp': 'challenger-blur.webp',
    'engineer.webp': 'engineer-blur.webp',
    'manager.webp': 'manager-blur.webp',
    'court-clerk.webp': 'court-clerk-blur.webp',
  }
  const CARD_ART_RULES = [
    [/manager|主管|经理|项目管理/i, 'manager.webp'],
    [/clerk|scribe|书记|记录员|记录|整理/i, 'court-clerk.webp'],
    [/accountant|会计|财务|分析|analyst/i, 'accountant.webp'],
    [/challenger|critic|质疑|挑战|批评/i, 'challenger.webp'],
    [/engineer|工程师|工程|研发|开发/i, 'engineer.webp'],
    [/host|主持/i, 'host.webp'],
    [/研究员|research/i, 'manager.webp'],
  ]
  // Star covers are a separate pool for cards the user creates. Built-in
  // presets always map through CARD_ART_BY_PRESET above and never enter this
  // pool; old custom cards without a cover keep their legacy art mapping.
  const starCoverOf = (card) => STAR_COVERS.find((cover) => cover.id === card?.coverId) || null

  const TRACE_KIND_LABELS = Object.freeze({
    think: '思考',
    read: '读取',
    edit: '编辑',
    exec: '执行',
    web: '联网',
    tool: '工具',
  })

  function traceKindOf(name, category) {
    if (category && TRACE_KIND_LABELS[category]) return category
    const value = String(name || '').toLowerCase()
    if (!value) return 'tool'
    if (value === 'read' || value === 'read_image') return 'read'
    if (value === 'write' || value === 'edit' || value === 'apply_patch') return 'edit'
    if (value === 'pwsh' || value === 'run_code' || value.startsWith('job_') || value === 'workflow') return 'exec'
    if (value === 'web_search' || value === 'web_fetch') return 'web'
    if (value === 'glob' || value === 'grep') return 'read'
    return 'tool'
  }

  function TraceKindIcon({ kind = 'tool', className = 'rtn-trace-icon' }) {
    const common = {
      className,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.65,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    }
    if (kind === 'think') {
      return h('svg', common,
        h('circle', { cx: 12, cy: 12, r: 2.2 }),
        h('ellipse', { cx: 12, cy: 12, rx: 9, ry: 3.8 }),
        h('ellipse', { cx: 12, cy: 12, rx: 9, ry: 3.8, transform: 'rotate(60 12 12)' }),
        h('ellipse', { cx: 12, cy: 12, rx: 9, ry: 3.8, transform: 'rotate(120 12 12)' }),
      )
    }
    if (kind === 'read') {
      return h('svg', common,
        h('path', { d: 'M6.5 3.8h7.2L18 8.1v12.1H6.5z' }),
        h('path', { d: 'M13.6 3.8v4.4H18M9.2 12h5.6M9.2 15.2h5.6' }),
      )
    }
    if (kind === 'edit') {
      return h('svg', common,
        h('path', { d: 'M4.5 19.5h4.2L19.2 9 15 4.8 4.5 15.3z' }),
        h('path', { d: 'm13.9 5.9 4.2 4.2M4.5 19.5l.7-4.2' }),
      )
    }
    if (kind === 'exec') {
      return h('svg', common,
        h('rect', { x: 3.2, y: 4.5, width: 17.6, height: 15, rx: 2.4 }),
        h('path', { d: 'm7 9.2 3 2.8-3 2.8M12.4 15h4.6' }),
      )
    }
    if (kind === 'web') {
      return h('svg', common,
        h('circle', { cx: 12, cy: 12, r: 8.6 }),
        h('path', { d: 'M3.6 12h16.8M12 3.4c2.4 2.4 3.5 5.4 3.5 8.6S14.4 18.2 12 20.6C9.6 18.2 8.5 15.2 8.5 12S9.6 5.8 12 3.4Z' }),
      )
    }
    return h('svg', common,
      h('path', { d: 'M14.4 6.3a4.2 4.2 0 0 0-5.6 5.2L4 16.3v3.5h3.6l4.8-4.8a4.2 4.2 0 0 0 5.2-5.6l-2.7 2.7-2.4-2.4 2-2.4Z' }),
    )
  }

  function shortTraceText(value, limit = 96) {
    const text = String(value || '').replace(/\s+/g, ' ').trim()
    if (!text) return ''
    const chars = Array.from(text)
    return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : text
  }

  function lastLineOf(value, limit = 110) {
    const lines = String(value || '')
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    return shortTraceText(lines[lines.length - 1] || '', limit)
  }

  function planTitlesOf(text) {
    const titles = []
    const pattern = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g
    let match = pattern.exec(String(text || ''))
    while (match) {
      const raw = match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim()
      if (raw && !titles.includes(raw)) titles.push(raw)
      match = pattern.exec(String(text || ''))
      if (titles.length >= 5) break
    }
    return titles
  }

  function sessionWorkspacePath(base, sessionId) {
    const root = String(base || '').trim().replace(/[\\/]+$/u, '')
    const id = String(sessionId || '').replace(/[^A-Za-z0-9_-]/gu, '').slice(0, 80)
    if (!root || !id) return ''
    const separator = root.includes('\\') || /^[A-Za-z]:/u.test(root) ? '\\' : '/'
    return `${root}${separator}roundtable${separator}${id}`
  }

  function latestStepOf(steps) {
    const list = Array.isArray(steps) ? steps : []
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (list[index] && list[index].status === 'running') return list[index]
    }
    return list.length ? list[list.length - 1] : null
  }

  function planRollingSummary(project, tasks = []) {
    if (Array.isArray(tasks) && tasks.length) {
      const titles = tasks.map((task) => task && task.title).filter(Boolean).slice(0, 3)
      if (titles.length) return `拆解：${titles.join(' / ')}`
    }
    const titles = planTitlesOf(project && project.planText)
    if (titles.length) return `拆解：${titles.join(' / ')}`
    const reasoning = lastLineOf(project && project.planReasoning, 130)
    if (reasoning) return reasoning
    const step = latestStepOf(project && project.planSteps)
    if (step) return `${TRACE_KIND_LABELS[step.kind || 'tool'] || '工具'} · ${step.summary || step.name || ''}`
    return '主管正在理解需求并拆解'
  }

  function projectLatestActivity(project) {
    if (!project) return null
    if (project.direct) return { kind: 'think', text: '主管正在直接回答' }
    const tasks = Array.isArray(project.tasks) ? project.tasks : []
    // Once tasks exist the plan is done; never keep saying "主管正在拆解"
    // just because a refetch lost the transient phase field.
    if (project.phase === 'planning' && !tasks.length) {
      return { kind: 'think', text: planRollingSummary(project, tasks) }
    }
    if (project.phase === 'synthesizing') {
      const step = latestStepOf(project.synthesisSteps)
      return step
        ? { kind: step.kind || 'tool', text: step.summary || step.name || '主管正在汇总' }
        : { kind: 'think', text: '主管正在汇总裁决' }
    }
    if (project.phase === 'verifying') {
      const step = latestStepOf(project.verifySteps)
      return step
        ? { kind: step.kind || 'tool', text: step.summary || step.name || '主管正在验收' }
        : { kind: 'think', text: '主管正在验收' }
    }
    for (const task of tasks) {
      if (task.status === 'running') {
        const step = latestStepOf(task.steps)
        if (step) return { kind: step.kind || 'tool', text: step.summary || step.name || '' }
        if (task.reasoning) return { kind: 'think', text: lastLineOf(task.reasoning, 120) }
      }
    }
    for (const task of tasks) {
      if (task.status !== 'pending') continue
      const waiting = taskWaitingReason(task, tasks)
      if (waiting) return { kind: 'think', text: `${task.workerLabel || '成员'} ${waiting}` }
    }
    for (let index = tasks.length - 1; index >= 0; index -= 1) {
      const task = tasks[index]
      const step = latestStepOf(task.steps)
      if (step) return { kind: step.kind || 'tool', text: step.summary || step.name || '' }
    }
    const step = latestStepOf(project.planSteps)
    if (step) return { kind: step.kind || 'tool', text: step.summary || step.name || '' }
    return null
  }

  function taskRollingSummary(task) {
    if (!task) return ''
    if (task.status !== 'running' && task.retry) {
      const error = task.retry.error ? ` · ${shortTraceText(task.retry.error, 70)}` : ''
      return `${retryDelayText(task.retry)}${error}`
    }
    if (task.status === 'pending' && task.reassign) {
      return `${taskReassignLabel(task)}，等待 ${task.workerLabel || '新成员'} 执行`
    }
    if (task.status === 'running' && task.retrying) {
      return `重试执行中（第 ${task.attempts || 2} 次）${task.retryError ? ` · ${shortTraceText(task.retryError, 60)}` : ''}`
    }
    const step = latestStepOf(task.steps)
    if (step) return `${TRACE_KIND_LABELS[step.kind || 'tool'] || '工具'} · ${step.summary || step.name || ''}`
    if (task.currentTool) return `工具 · ${task.currentTool}`
    const reasoning = lastLineOf(task.reasoning, 120)
    if (reasoning) return reasoning
    if (task.status === 'pending') return task.feedback ? '等待返工' : '等待开始'
    const lines = String(task.text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    return shortTraceText(lines[lines.length - 1] || '', 110)
  }

  /** Why a pending task has not started yet: dependency, rework, retry or reassignment. */
  function taskWaitingReason(task, tasks) {
    if (!task || task.status !== 'pending') return ''
    if (task.retry) return `${retryDelayText(task.retry)}${task.retry.error ? ` · ${shortTraceText(task.retry.error, 60)}` : ''}`
    if (task.reassign) return `${taskReassignLabel(task)}，等待 ${task.workerLabel || '新成员'} 执行`
    if (task.feedback) return `等待返工${task.feedback ? ` · ${shortTraceText(task.feedback, 80)}` : ''}`
    const pending = (Array.isArray(task.dependsOn) ? task.dependsOn : [])
      .filter((id) => {
        const dependency = (Array.isArray(tasks) ? tasks : []).find((item) => item.id === id)
        return !dependency || (dependency.status !== 'done' && !(dependency.verdict && dependency.verdict.pass))
      })
    if (pending.length) return `等待 ${pending.join('、')} 完成`
    return '准备执行'
  }

  function taskTraceStatus(task) {
    if (!task) return ''
    if (task.status === 'running') {
      return task.attempts > 1 ? `执行中… · 第 ${task.attempts} 次` : '执行中…'
    }
    if (task.status === 'error' || task.ok === false) return '失败'
    if (task.status === 'pending') {
      if (task.retry) return retryDelayText(task.retry)
      if (task.reassign) return task.reassign.actor === 'lead' ? '等待主管执行' : '已改派 · 等待执行'
      if (task.verdict && task.verdict.pass === false) return '未通过 · 等待返工'
      return task.feedback ? '等待返工' : '等待'
    }
    if (task.verdict) return task.verdict.pass === false ? '需返工' : '通过'
    return task.ms ? seconds(task.ms) : '完成'
  }

  /** Local wall-clock `HH:MM` used by the round end-time meta (no prefix). */
  function formatClock(value) {
    const time = Number(value)
    if (!Number.isFinite(time) || time <= 0) return ''
    const date = new Date(time)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }

  /** "5s 后重试" for a `task-retry` payload; short delays stay in ms. */
  function retryDelayText(retry) {
    const delay = Number(retry && retry.delayMs) || 0
    if (delay <= 0) return '即将重试'
    if (delay < 1000) return `${Math.max(1, Math.round(delay))}ms 后重试`
    return `${Math.round(delay / 1000)}s 后重试`
  }

  function taskReassignLabel(task) {
    if (!task || !task.reassign) return ''
    return task.reassign.actor === 'lead' || task.takenOverByLead ? '主管接管' : '改派'
  }

  function taskFormatLabel(task) {
    if (!task) return ''
    const format = String(task.format || '').trim().toLowerCase()
    if (format && format !== 'other' && format !== 'file') return format.toUpperCase()
    if (task.deliverable === 'file') return '文件'
    return ''
  }

  function pushMemberFailure(project, entry) {
    if (!project || !entry) return
    const list = Array.isArray(project.memberFailures) ? project.memberFailures.slice() : []
    const keyOf = (item) => [
      item.workerId || '',
      item.taskId || '',
      item.errorKind || '',
      item.error || '',
    ].join('|')
    const key = keyOf(entry)
    if (!list.some((item) => keyOf(item) === key)) list.push(entry)
    project.memberFailures = list.slice(-20)
  }

  function normalizeFailedMembers(event) {
    const raw = Array.isArray(event && event.failedMembers) ? event.failedMembers : []
    const seen = new Set()
    const result = []
    for (const item of raw) {
      const id = typeof item === 'string' ? item.trim() : ''
      if (!id || seen.has(id)) continue
      seen.add(id)
      result.push(id)
      if (result.length >= 12) break
    }
    return result
  }

  function appendToolStep(target, event) {
    if (!target || !event) return null
    const steps = Array.isArray(target.steps) ? target.steps : []
    const step = {
      id: event.toolCallId || `tool_${Date.now()}_${steps.length}`,
      taskId: event.taskId || '',
      kind: traceKindOf(event.name, event.category),
      name: event.name || '',
      summary: event.summary || event.name || '工具调用',
      arguments: typeof event.arguments === 'string' ? event.arguments.slice(0, 2000) : JSON.stringify(event.arguments ?? {}).slice(0, 2000),
      status: 'running',
      ok: true,
      error: '',
      text: '',
      ms: 0,
      at: Date.now(),
    }
    target.steps = [...steps, step].slice(-80)
    return step
  }

  function finishToolStep(target, event) {
    if (!target || !event) return null
    const steps = Array.isArray(target.steps) ? target.steps : []
    let step = steps.find((item) => item?.status === 'running' && item.id === event.toolCallId)
    if (!step) {
      step = [...steps].reverse().find((item) => item && item.status === 'running'
        && item.name === event.name && (!event.taskId || item.taskId === event.taskId))
    }
    if (!step) {
      step = appendToolStep(target, event)
      if (!step) return null
    }
    step.status = 'done'
    step.ok = event.ok !== false
    step.error = event.error || ''
    step.text = typeof event.text === 'string' ? event.text : ''
    step.ms = Number.isFinite(Number(event.ms)) ? Number(event.ms) : 0
    if (event.summary) step.summary = event.summary
    return step
  }

  function cardArtFile(card) {
    const preset = card && CARD_ART_BY_PRESET[card.id]
    if (preset) return preset
    const cover = starCoverOf(card)
    if (cover) return `covers/${cover.file}`
    const haystack = `${(card && card.name) || ''} ${(card && card.title) || ''} ${(card && card.prompt) || ''}`.toLowerCase()
    const match = CARD_ART_RULES.find(([pattern]) => pattern.test(haystack))
    return match ? match[1] : CARD_ART_FALLBACK
  }

  function cardArtUrl(card) {
    return `${assetBase}/assets/cards/${cardArtFile(card)}`
  }

  function cardArtFallbackChain(card) {
    const file = cardArtFile(card)
    if (CARD_ART_FALLBACK_CHAIN[file]) return CARD_ART_FALLBACK_CHAIN[file]
    if (file.startsWith('covers/')) return [CARD_ART_FALLBACK]
    return []
  }

  function cardArtFallbackUrl(card, step = 0) {
    const chain = cardArtFallbackChain(card)
    const file = chain[Math.min(Math.max(0, Number(step) || 0), Math.max(0, chain.length - 1))]
    return file ? `${assetBase}/assets/cards/${file}` : ''
  }

  function cardArtBlurUrl(card) {
    const file = cardArtFile(card)
    const blur = CARD_ART_BLUR_BY_FILE[file]
    return blur ? `${assetBase}/assets/cards/${blur}` : ''
  }

  function fallbackCardArt(event, card) {
    const node = event && event.currentTarget
    if (!node || !node.dataset) return
    const chain = cardArtFallbackChain(card)
    const step = Math.max(0, Number(node.dataset.artFallback) || 0)
    if (step >= chain.length) return
    node.dataset.artFallback = String(step + 1)
    node.src = `${assetBase}/assets/cards/${chain[step]}`
  }

  async function requestJson(path, body, signal) {
    const response = await fetch(`${apiBase}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      cache: 'no-store',
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || !data) {
      throw new Error((data && data.error) || `HTTP ${response.status}`)
    }
    return data
  }

  // Read the error text of a failed stream (SSE) response. The run handlers
  // below throw it before `readEvents` starts.
  async function responseError(response) {
    try {
      const data = await response.json()
      if (data && typeof data.error === 'string' && data.error) return data.error
    } catch {
      /* not JSON */
    }
    return `HTTP ${response.status}`
  }

  function readStored(key, fallback = '') {
    try {
      return storage.getItem(key) ?? fallback
    } catch {
      return fallback
    }
  }

  function writeStored(key, value) {
    try {
      if (value === null || value === '') storage.removeItem(key)
      else storage.setItem(key, value)
    } catch {
      /* storage may be unavailable; the in-memory UI still works */
    }
  }

  function readStoredJson(key, fallback) {
    try {
      const raw = storage.getItem(key)
      if (!raw) return fallback
      const value = JSON.parse(raw)
      return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback
    } catch {
      return fallback
    }
  }

  function normalizeSkillEntries(data) {
    const list = Array.isArray(data) ? data : (Array.isArray(data?.skills) ? data.skills : [])
    const result = []
    const seen = new Set()
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const id = String(raw.id || raw.name || '').trim()
      if (!id || seen.has(id)) continue
      const invocation = raw.invocation && typeof raw.invocation === 'object' ? raw.invocation : {}
      const modelInvocable = raw.modelInvocable !== undefined
        ? raw.modelInvocable !== false
        : invocation.modelInvocable !== false
      const userInvocable = raw.userInvocable !== undefined
        ? raw.userInvocable !== false
        : invocation.userInvocable !== false
      seen.add(id)
      result.push({
        id,
        command: typeof raw.command === 'string' && raw.command ? raw.command : id,
        name: typeof raw.name === 'string' && raw.name ? raw.name : id,
        description: typeof raw.description === 'string' ? raw.description : '',
        instructions: typeof raw.instructions === 'string' ? raw.instructions : '',
        emoji: typeof raw.emoji === 'string' ? raw.emoji : '',
        kind: raw.kind === 'harness' ? 'harness' : 'roundtable',
        source: typeof raw.source === 'string' ? raw.source : (raw.kind === 'harness' ? 'harness' : 'roundtable'),
        provider: typeof raw.provider === 'string' ? raw.provider : '',
        whenToUse: typeof raw.whenToUse === 'string' ? raw.whenToUse : '',
        modelInvocable,
        userInvocable,
        editable: raw.editable === true,
        removable: raw.removable === true,
        overridden: raw.overridden === true,
        path: typeof raw.path === 'string' ? raw.path : '',
      })
    }
    return result
  }

  function skillSourceLabel(skill) {
    if (!skill || skill.kind !== 'harness') return '圆桌内置'
    switch (skill.source) {
      case 'user-dsh': return 'Harness 全局'
      case 'user-agents': return 'Agents 全局'
      case 'bundled': return 'Harness 内置'
      case 'custom': return 'Harness 预设'
      case 'project-dsh': return '项目'
      case 'project-agents': return '项目 Agents'
      default: return 'Harness'
    }
  }

  function readInitialSessions() {
    const loaded = loadSessions(storage)
    if (loaded.length) return loaded
    const session = createSession({ title: '默认课题组', seatIds: [], architecture: 'project' })
    saveSessions(storage, [session])
    return [session]
  }

  // The 星图厅 icon set is a single 24-unit line system. Keep the glyphs in
  // icons.js (also mirrored as standalone SVGs under assets/icons/) and render
  // them inline so they follow currentColor in every host theme.
  function StarIcon({ name, className = 'star-icon' } = {}) {
    const glyph = STAR_ICON_GLYPHS[name]
    if (!glyph) return null
    return h('svg', {
      className: className ? `star-icon ${className}` : 'star-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: name === 'dots' ? 3 : 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    }, h('path', { d: glyph }))
  }

  function BrandMark({ className = 'rtn-brand-mark' }) {
    return h(StarIcon, { name: 'logo', className })
  }

  function SendIcon({ className = 'star-icon' } = {}) {
    return h(StarIcon, { name: 'up', className })
  }

  function FileIcon({ className = 'ui-icon' } = {}) {
    return h(StarIcon, { name: 'paper', className })
  }

  function ArtifactIcon({ className = 'rtn-artifact-glyph' } = {}) {
    return h(StarIcon, { name: 'folder', className })
  }

  function OpenFolderIcon({ className = 'rtn-artifact-glyph' } = {}) {
    return h(StarIcon, { name: 'folder', className })
  }

  function StopIcon({ className = 'rtn-artifact-glyph' } = {}) {
    return h(StarIcon, { name: 'stop', className })
  }

  function PermissionIcon({ value, className = 'rtn-permission-icon' }) {
    const mode = value === 'read-only'
      ? 'read'
      : value === 'workspace-write'
        ? 'workspace'
        : value === 'danger-full-access'
          ? 'full'
          : 'unknown'
    return h('svg', {
      className,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('path', { d: 'M12 3.2 5 6.1v5c0 4.2 2.8 7.8 7 9.1 4.2-1.3 7-4.9 7-9.1v-5L12 3.2Z' }),
      mode === 'read'
        ? h('path', { d: 'm8.8 11.8 2.1 2.1 4.3-4.5' })
        : mode === 'workspace'
          ? h('path', { d: 'm8.5 14.7 5.7-5.7 1.6 1.6-5.7 5.7-2.2.5.6-2.1Z' })
          : mode === 'full'
            ? [h('path', { key: 'line', d: 'M12 7.6v4.8' }), h('circle', { key: 'dot', cx: 12, cy: 15.6, r: 0.9, fill: 'currentColor', stroke: 'none' })]
            : null,
    )
  }

  function MicIcon({ className = 'ui-icon' } = {}) {
    return h('svg', {
      className,
      viewBox: '0 0 24 24',
      'aria-hidden': true,
    },
      h('rect', { x: 9, y: 3, width: 6, height: 11, rx: 3 }),
      h('path', { d: 'M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v4M9 21h6' }),
    )
  }

  function UsageIcon({ className = 'rtn-usage-icon' } = {}) {
    return h(StarIcon, { name: 'chart', className })
  }

  function CoinIcon() {
    return h('svg', {
      className: 'rtn-usage-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    },
      h('circle', { cx: 12, cy: 12, r: 8 }),
      h('path', { d: 'M12 7.5v9M10 9.8c.6-.8 1.5-1.2 2.5-1.2 1.4 0 2.4.8 2.4 1.9 0 1.1-1 1.7-2.4 1.7s-2.4.6-2.4 1.7c0 1.1 1 1.9 2.4 1.9 1 0 1.9-.4 2.5-1.2' }),
    )
  }

  function CardsIcon({ className = 'rtn-side-icon' } = {}) {
    return h(StarIcon, { name: 'cards', className })
  }

  function SettingsIcon({ className = 'ui-icon' } = {}) {
    return h(StarIcon, { name: 'gear', className })
  }

  function ProjectIcon({ className = 'rtn-side-icon' } = {}) {
    return h(StarIcon, { name: 'team', className })
  }

  function DebateIcon({ className = 'rtn-side-icon' } = {}) {
    return h(StarIcon, { name: 'talk', className })
  }

  function PanelIcon({ className = 'rtn-rail-icon' } = {}) {
    return h(StarIcon, { name: 'side', className })
  }

  function SearchIcon({ className = 'rtn-rail-icon' } = {}) {
    return h(StarIcon, { name: 'search', className })
  }

  function PlusIcon({ className = 'rtn-debate-plus' } = {}) {
    return h(StarIcon, { name: 'add', className })
  }

  function ChevronIcon() {
    return h('svg', {
      className: 'rtn-debate-caret-icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': true,
    }, h('path', { d: 'm6 9 6 6 6-6' }))
  }

  function renderInlineTokens(tokens, keyPrefix, openLink) {
    const nodes = []
    for (const [index, token] of (Array.isArray(tokens) ? tokens : []).entries()) {
      if (!token) continue
      const key = `${keyPrefix}-${index}`
      if (token.type === 'text') {
        nodes.push(token.text)
        continue
      }
      if (token.type === 'bold') {
        nodes.push(h('strong', { key }, ...renderInlineTokens(token.children, key, openLink)))
        continue
      }
      if (token.type === 'code') {
        nodes.push(h('code', { key }, token.text))
        continue
      }
      if (token.type !== 'link') continue
      if (token.kind === 'unknown') {
        nodes.push(token.label || token.target || '')
        continue
      }
      const url = token.kind === 'url' ? token.target : ''
      const isCode = token.source === 'code'
      const rawLabel = token.label || token.target
      const fileLabel = token.kind === 'file' && /[\\/]/u.test(rawLabel)
        ? basenameOf(rawLabel.replace(/[\\/]+$/u, '')) || rawLabel
        : rawLabel
      const content = token.kind === 'file'
        ? fileLabel
        : (isCode ? h('code', null, rawLabel) : rawLabel)
      nodes.push(h('a', {
        key,
        className: `rtn-link${isCode && token.kind !== 'file' ? ' rtn-link-code' : ''}${url ? ' is-url' : ' is-file'}`,
        href: url || '#',
        target: url ? '_blank' : undefined,
        rel: url ? 'noopener noreferrer' : undefined,
        title: url ? `在 Harness 浏览器中打开网页：${url}` : `用 Harness 原生预览打开文件：${token.target}`,
        'data-link-kind': token.kind,
        'data-link-source': token.source,
        onClick: (event) => {
          const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
          // Ctrl/Cmd-click on a URL keeps the browser's "open in new tab" behavior;
          // file links always go to the preview sidebar.
          if (url && modified) return
          event.preventDefault()
          event.stopPropagation()
          if (typeof openLink === 'function') openLink(token.target, token.kind)
          else if (url) window.open(url, '_blank', 'noopener,noreferrer')
        },
      }, content))
    }
    return nodes
  }

  /** Minimal markdown renderer for model answers; URLs and file paths become anchors. */
  function Markdown({ text }) {
    const rawToolMarkup = useMemo(() => looksLikeRawToolMarkup(text), [text])
    const linkContext = useContext(LinkContext)
    const openLink = linkContext && typeof linkContext.openLink === 'function' ? linkContext.openLink : null
    const nodes = useMemo(() => {
      const source = typeof text === 'string' ? text : ''
      if (!source.trim()) return []
      if (rawToolMarkup) return []

      const inline = (value, keyPrefix) => renderInlineTokens(tokenizeInline(value), keyPrefix, openLink)

      const result = []
      const lines = source.split(/\r?\n/)
      let cursor = 0
      while (cursor < lines.length) {
        const line = lines[cursor]
        const trimmed = line.trim()
        if (!trimmed) {
          cursor += 1
          continue
        }
        if (trimmed.startsWith('```')) {
          const code = []
          cursor += 1
          while (cursor < lines.length && !lines[cursor].trim().startsWith('```')) {
            code.push(lines[cursor])
            cursor += 1
          }
          cursor += 1
          result.push(h('pre', { key: `pre-${cursor}` }, h('code', null, code.join('\n'))))
          continue
        }
        const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
        if (heading) {
          const level = Math.min(4, Math.max(3, heading[1].length + 2))
          result.push(h(`h${level}`, { key: `h-${cursor}` }, ...inline(heading[2], `h-${cursor}`)))
          cursor += 1
          continue
        }
        if (/^[-*]\s+/.test(trimmed)) {
          const items = []
          while (cursor < lines.length && /^[-*]\s+/.test(lines[cursor].trim())) {
            items.push(h('li', { key: `li-${cursor}` }, ...inline(lines[cursor].trim().replace(/^[-*]\s+/, ''), `li-${cursor}`)))
            cursor += 1
          }
          result.push(h('ul', { key: `ul-${cursor}` }, ...items))
          continue
        }
        if (/^\d+\.\s+/.test(trimmed)) {
          const items = []
          while (cursor < lines.length && /^\d+\.\s+/.test(lines[cursor].trim())) {
            items.push(h('li', { key: `li-${cursor}` }, ...inline(lines[cursor].trim().replace(/^\d+\.\s+/, ''), `li-${cursor}`)))
            cursor += 1
          }
          result.push(h('ol', { key: `ol-${cursor}` }, ...items))
          continue
        }
        if (trimmed.startsWith('>')) {
          result.push(h('blockquote', { key: `q-${cursor}` }, ...inline(trimmed.replace(/^>\s?/, ''), `q-${cursor}`)))
          cursor += 1
          continue
        }
        const paragraph = []
        while (cursor < lines.length) {
          const next = lines[cursor].trim()
          if (!next || next.startsWith('```') || /^#{1,4}\s+/.test(next) || /^[-*]\s+/.test(next) || /^\d+\.\s+/.test(next) || next.startsWith('>')) break
          paragraph.push(next)
          cursor += 1
        }
        result.push(h('p', { key: `p-${cursor}` }, ...inline(paragraph.join(' '), `p-${cursor}`)))
      }
      return result
    }, [text, rawToolMarkup, openLink])
    if (rawToolMarkup) {
      return h('div', { className: 'rtn-raw-tool-warning', role: 'alert' },
        h('strong', null, '未解析的工具调用标记已隐藏'),
        h('p', null, RAW_TOOL_MARKUP_NOTICE),
      )
    }
    return nodes.length ? h('div', { className: 'rtn-md' }, ...nodes) : null
  }

  function GateCard({ gate, busy, onSubmit }) {
    const [answers, setAnswers] = useState(() => {
      const initial = {}
      for (const question of gate.questions) {
        const recommended = question.options
          .filter((option) => option.recommended)
          .map((option) => option.id)
        initial[question.id] = {
          optionIds: question.multi ? recommended : recommended.slice(0, 1),
          custom: '',
        }
      }
      return initial
    })
    const [formError, setFormError] = useState('')
    const update = (questionId, value) => {
      setAnswers((current) => ({ ...current, [questionId]: value }))
    }
    const toggle = (question, optionId, checked) => {
      const current = answers[question.id] || { optionIds: [], custom: '' }
      let optionIds
      if (question.multi) {
        optionIds = checked
          ? [...new Set([...current.optionIds, optionId])]
          : current.optionIds.filter((id) => id !== optionId)
      } else {
        optionIds = checked ? [optionId] : []
      }
      update(question.id, { ...current, optionIds })
    }
    const submit = () => {
      if (busy) return
      let missing = ''
      for (const question of gate.questions) {
        const answer = answers[question.id]
        if (question.required && !(answer && (answer.optionIds.length || answer.custom.trim()))) {
          missing = question.title
          break
        }
      }
      if (missing) {
        setFormError(`请先回答「${missing}」`)
        return
      }
      setFormError('')
      onSubmit(answers)
    }

    const impactLabels = { direction: '方向', architecture: '架构', environment: '环境' }
    return h('section', { className: 'clarify-gate', 'aria-label': '主管需要你先确认' },
      h('div', { className: 'clarify-head' },
        h('div', { className: 'clarify-head-top' },
          h('span', { className: 'clarify-kicker' }, '主管确认'),
          h('span', { className: 'clarify-count' }, `${gate.questions.length} 个问题`),
        ),
        h('h3', { className: 'clarify-title' }, '开始执行前，先确认一下方向'),
        h('p', { className: 'clarify-subtitle' }, '这些回答会直接影响任务拆分、执行路径与验收标准；确认后继续，不会重复询问。'),
      ),
      h('div', { className: 'clarify-questions' },
        ...gate.questions.map((question) => {
          const answer = answers[question.id] || { optionIds: [], custom: '' }
          return h('div', { className: 'clarify-question', key: question.id },
            h('div', { className: 'clarify-q-title' },
              h('span', { className: 'clarify-tag impact' }, impactLabels[question.impact] || '关键'),
              question.required ? h('span', { className: 'clarify-tag required' }, '必答') : null,
              question.multi ? h('span', { className: 'clarify-tag' }, '可多选') : null,
              h('span', { className: 'clarify-q-text' }, question.title),
            ),
            question.why ? h('p', { className: 'clarify-why' }, question.why) : null,
            h('div', { className: 'clarify-options' },
              ...question.options.map((option) => {
                const checked = answer.optionIds.includes(option.id)
                return h('label', { className: 'clarify-option', key: option.id },
                  h('input', {
                    type: question.multi ? 'checkbox' : 'radio',
                    name: `gate-${gate.id}-${question.id}`,
                    value: option.id,
                    checked,
                    disabled: busy,
                    onChange: (event) => toggle(question, option.id, event.target.checked),
                  }),
                  h('span', { className: 'clarify-option-body' },
                    h('span', { className: 'clarify-option-label' },
                      option.label,
                      option.recommended ? h('em', { className: 'clarify-recommended' }, '推荐') : null,
                    ),
                    option.description ? h('span', { className: 'clarify-option-desc' }, option.description) : null,
                  ),
                )
              }),
            ),
            question.allowCustom === false ? null : h('label', { className: 'clarify-custom' },
              h('span', null, '自定义'),
              h('input', {
                className: 'clarify-custom-input',
                type: 'text',
                value: answer.custom,
                maxLength: 600,
                disabled: busy,
                placeholder: '其他 / 补充说明',
                onChange: (event) => update(question.id, { ...answer, custom: event.target.value }),
              }),
            ),
          )
        }),
      ),
      formError ? h('p', { className: 'clarify-error', role: 'alert' }, formError) : null,
      h('div', { className: 'clarify-actions' },
        h('button', {
          type: 'button',
          className: 'primary clarify-submit',
          disabled: busy,
          onClick: submit,
        }, busy ? '正在继续…' : '确认并继续'),
      ),
    )
  }

  function CardLibrary({ cards, skills, onClose, onSave, onDelete, onRestorePresets }) {
    const [draft, setDraft] = useState(null)
    const [titleAuto, setTitleAuto] = useState(false)
    const [outputsAuto, setOutputsAuto] = useState(false)
    const [error, setError] = useState('')
    const editingNew = Boolean(draft && !cards.some((card) => card.id === draft.id))

    useEffect(() => {
      if (modalOpen) return undefined
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        if (draft) setDraft(null)
        else onClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [draft, onClose])

    const openCard = (card) => {
      setError('')
      setDraft({ ...card, skillIds: Array.isArray(card.skillIds) ? [...card.skillIds] : [] })
      setTitleAuto(!card.title)
      setOutputsAuto(!card.outputs)
    }
    const openNew = () => {
      setError('')
      setDraft(createCard({ name: '新成员', prompt: '' }))
      setTitleAuto(true)
      setOutputsAuto(true)
    }
    const patch = (value) => setDraft((current) => (current ? { ...current, ...value } : current))
    const onPrompt = (value) => {
      setDraft((current) => {
        if (!current) return current
        const next = { ...current, prompt: value }
        if (titleAuto) next.title = summarizeCardPrompt(value)
        if (outputsAuto) next.outputs = summarizeCardOutputs(value)
        return next
      })
    }
    const toggleSkill = (id) => {
      if (!draft) return
      const current = Array.isArray(draft.skillIds) ? draft.skillIds : []
      if (current.includes(id)) {
        setError('')
        patch({ skillIds: current.filter((item) => item !== id) })
        return
      }
      const skill = skills.find((item) => item.id === id)
      if (skill && skill.modelInvocable === false) {
        setError('这个 skill 仅支持 / 指令，可在 skill管理里开启模型调用')
        return
      }
      if (current.length >= CARD_LIMITS.skillsPerCard) {
        setError(`每张卡最多启用 ${CARD_LIMITS.skillsPerCard} 个技能`)
        return
      }
      setError('')
      patch({ skillIds: [...current, id] })
    }
    const saveDraft = () => {
      if (!draft) return
      if (!draft.name.trim() || !draft.prompt.trim()) {
        setError('成员卡至少需要名称和角色提示词')
        return
      }
      const ok = onSave({ ...draft, title: draft.title.trim(), outputs: draft.outputs.trim(), name: draft.name.trim() })
      if (!ok) {
        setError('保存失败')
        return
      }
      setDraft(null)
      setError('')
    }
    const removeDraft = () => {
      if (!draft || editingNew) return
      if (!window.confirm(`删除成员卡「${draft.name || '未命名成员'}」？所有课题组都会移除对它的引用。`)) return
      const ok = onDelete(draft.id)
      if (!ok) {
        setError('删除失败')
        return
      }
      setDraft(null)
      setError('')
    }

    const closeLayer = (event) => {
      if (event.target !== event.currentTarget) return
      if (draft) {
        setDraft(null)
        setError('')
      } else {
        onClose()
      }
    }

    const header = h('div', { className: 'rtn-dialog-head' },
      h('div', { className: 'rtn-dialog-heading' },
        h('h2', { className: 'rtn-dialog-title' }, draft ? (editingNew ? '新建成员卡' : '编辑成员卡') : '成员卡'),
        h('p', { className: 'rtn-dialog-sub' },
          draft
            ? '成员卡定义这个成员是谁、负责什么、产出什么，以及启用哪些方法包。'
            : '点击一张卡编辑；技能会随卡片一起进入请求，成员卡不会改变固定座位拓扑。',
        ),
      ),
      h('div', { className: 'rtn-dialog-tools' },
        draft
          ? null
          : h('button', {
            type: 'button',
            className: 'rtn-button',
            onClick: () => {
              setError('')
              setDraft(null)
              onRestorePresets()
            },
          }, '补全预设'),
        draft
          ? null
          : h('button', { type: 'button', className: 'rtn-button primary', onClick: openNew }, '新建成员卡'),
        h('button', {
          type: 'button',
          className: 'rtn-icon-button',
          'aria-label': '关闭',
          title: '关闭',
          onClick: onClose,
        }, '×'),
      ),
    )

    if (draft) {
      const selected = new Set(Array.isArray(draft.skillIds) ? draft.skillIds : [])
      const form = h('div', { className: 'rtn-card-editor' },
        h('div', { className: 'rtn-card-preview' },
        h('img', {
          src: cardArtUrl(draft),
          alt: '',
          draggable: false,
          decoding: 'async',
          onError: (event) => fallbackCardArt(event, draft),
        }),
        ),
        h('div', { className: 'rtn-card-form' },
          h('label', { className: 'rtn-field' },
            h('span', null, '名称'),
            h('input', {
              className: 'rtn-field-input',
              value: draft.name || '',
              maxLength: CARD_LIMITS.name,
              onChange: (event) => patch({ name: event.target.value }),
            }),
          ),
          h('label', { className: 'rtn-field' },
            h('span', null, '定位'),
            h('input', {
              className: 'rtn-field-input',
              value: draft.title || '',
              maxLength: CARD_LIMITS.title,
              placeholder: '根据角色提示词自动生成，可手动修改',
              onChange: (event) => {
                setTitleAuto(false)
                patch({ title: event.target.value })
              },
            }),
          ),
          h('label', { className: 'rtn-field' },
            h('span', null, '角色提示词'),
            h('textarea', {
              className: 'rtn-field-textarea',
              rows: 5,
              value: draft.prompt || '',
              maxLength: CARD_LIMITS.prompt,
              placeholder: '这个成员是谁、负责什么、怎么配合',
              onChange: (event) => onPrompt(event.target.value),
            }),
          ),
          h('label', { className: 'rtn-field' },
            h('span', null, '产出契约'),
            h('input', {
              className: 'rtn-field-input',
              value: draft.outputs || '',
              maxLength: CARD_LIMITS.outputs,
              placeholder: '结论 / 依据 / 风险',
              onChange: (event) => {
                setOutputsAuto(false)
                patch({ outputs: event.target.value })
              },
            }),
          ),
          h('div', { className: 'rtn-field' },
            h('span', null, '成员卡技能'),
            h('div', { className: 'rtn-skill-picker' },
              skills.length
                ? skills.map((skill) => {
                  const input = h('input', {
                    type: 'checkbox',
                    checked: selected.has(skill.id),
                    onChange: () => toggleSkill(skill.id),
                  })
                  return h('label', {
                    key: skill.id,
                    className: 'rtn-skill-chip',
                    title: skill.description || '',
                  }, input, h('span', null, skill.name))
                })
                : h('span', { className: 'rtn-field-hint' }, '技能目录暂不可用；已有技能会保留。'),
            ),
            h('small', { className: 'rtn-field-hint' },
              `最多 ${CARD_LIMITS.skillsPerCard} 个；架构自动技能仍会叠加。`,
            ),
          ),
          error ? h('p', { className: 'rtn-form-error', role: 'alert' }, error) : null,
          h('div', { className: 'rtn-dialog-actions' },
            editingNew
              ? null
              : h('button', { type: 'button', className: 'rtn-button danger', onClick: removeDraft }, '删除'),
            h('span', { className: 'rtn-dialog-spacer' }),
            h('button', {
              type: 'button',
              className: 'rtn-button rtn-card-back',
              onClick: () => {
                setDraft(null)
                setError('')
              },
            }, h(StarIcon, { name: 'back', className: 'rtn-back-icon' }), '返回'),
            h('button', { type: 'button', className: 'rtn-button primary', onClick: saveDraft }, '保存'),
          ),
        ),
      )
      return h('div', { className: 'rtn-overlay', onClick: closeLayer },
        h('div', { className: 'rtn-dialog rtn-card-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '成员卡' },
          header,
          form,
        ),
      )
    }

    const grid = h('div', { className: 'rtn-card-library' },
      ...cards.map((card) => h('button', {
        type: 'button',
        key: card.id,
        className: 'rtn-card-tile',
        onClick: () => openCard(card),
      },
        h('div', { className: 'rtn-card-tile-art' },
        h('img', {
          src: cardArtUrl(card),
          alt: '',
          draggable: false,
          decoding: 'async',
          onError: (event) => fallbackCardArt(event, card),
        }),
        ),
        h('div', { className: 'rtn-card-tile-meta' },
          h('strong', null, card.name),
          h('span', null, card.title || '未填写定位'),
          (card.skillIds || []).length
            ? h('small', null, `${(card.skillIds || []).length} 个技能`)
            : null,
        ),
      )),
    )
    return h('div', { className: 'rtn-overlay', onClick: closeLayer },
      h('div', { className: 'rtn-dialog rtn-card-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '成员卡' },
        header,
        grid,
        error ? h('p', { className: 'rtn-form-error', role: 'alert' }, error) : null,
      ),
    )
  }

  /**
   * Native React port of the classic member-card deck and editor. The markup
   * keeps the classic class names so the generated legacy stylesheet (scoped
   * under .rtn-legacy-ui) can reproduce the original tarot look exactly.
   */
  function LegacyCardLibrary({
    cards,
    skills,
    initialDeckIndex = 0,
    onDeckIndexChange,
    onClose,
    onSave,
    onDelete,
    onOpenSkillManager,
    modalOpen = false,
  }) {
    const [draft, setDraft] = useState(null)
    const [dirty, setDirty] = useState(false)
    const [titleAuto, setTitleAuto] = useState(false)
    const [outputsAuto, setOutputsAuto] = useState(false)
    const [error, setError] = useState('')
    const [pickerOpen, setPickerOpen] = useState(false)
    const [confirmLeave, setConfirmLeave] = useState(false)
    const [pendingDeckId, setPendingDeckId] = useState('')
    const [skillPickerOpen, setSkillPickerOpen] = useState(false)
    const [skillPickerPos, setSkillPickerPos] = useState(null)
    const [coverPickerOpen, setCoverPickerOpen] = useState(false)
    const [coverPickerStart, setCoverPickerStart] = useState('')
    const [coverPickerDirtyStart, setCoverPickerDirtyStart] = useState(false)
    const [deckIndex, setDeckIndex] = useState(() => (
      cards.length
        ? Math.min(Math.max(0, Number(initialDeckIndex) || 0), cards.length - 1)
        : 0
    ))
    const dragRef = useRef(null)
    const suppressClickRef = useRef(false)
    const skillFieldRef = useRef(null)
    const coverPickerRef = useRef(null)

    const editingNew = Boolean(draft && !cards.some((card) => card.id === draft.id))

    useEffect(() => {
      setDeckIndex((current) => (cards.length ? Math.min(current, cards.length - 1) : 0))
    }, [cards.length])

    useEffect(() => {
      if (!pendingDeckId) return
      const index = cards.findIndex((card) => card.id === pendingDeckId)
      if (index < 0) return
      setDeckIndex(index)
      setPendingDeckId('')
    }, [cards, pendingDeckId])

    useEffect(() => {
      onDeckIndexChange?.(deckIndex)
    }, [deckIndex, onDeckIndexChange])

    const shiftDeck = (delta) => {
      if (cards.length < 2) return
      setDeckIndex((current) => (current + delta + cards.length) % cards.length)
    }

    const resetCoverPicker = () => {
      setCoverPickerOpen(false)
      setCoverPickerStart('')
      setCoverPickerDirtyStart(false)
    }

    const closeEditor = () => {
      setDraft(null)
      setDirty(false)
      setConfirmLeave(false)
      setSkillPickerOpen(false)
      setSkillPickerPos(null)
      resetCoverPicker()
      setError('')
    }

    const openCoverPicker = () => {
      if (!draft || isPresetCardId(draft.id)) return
      setCoverPickerStart(draft.coverId || '')
      setCoverPickerDirtyStart(dirty)
      setSkillPickerOpen(false)
      setSkillPickerPos(null)
      setCoverPickerOpen(true)
    }

    const chooseCover = (coverId) => {
      if (!draft || isPresetCardId(draft.id) || !isStarCoverId(coverId)) return
      if ((draft.coverId || '') === coverId) return
      setDraft((current) => (current ? { ...current, coverId } : current))
      setDirty(coverId !== coverPickerStart ? true : coverPickerDirtyStart)
    }

    const cancelCoverPicker = () => {
      setDraft((current) => (current ? { ...current, coverId: coverPickerStart } : current))
      setDirty(coverPickerDirtyStart)
      setCoverPickerOpen(false)
    }

    const finishCoverPicker = () => {
      setCoverPickerOpen(false)
    }

    const requestCloseEditor = () => {
      setSkillPickerOpen(false)
      setSkillPickerPos(null)
      if (coverPickerOpen) {
        cancelCoverPicker()
        return
      }
      if (confirmLeave) {
        setConfirmLeave(false)
        return
      }
      if (dirty) {
        setConfirmLeave(true)
        return
      }
      closeEditor()
    }

    const openCard = (card) => {
      setError('')
      setConfirmLeave(false)
      setSkillPickerOpen(false)
      setSkillPickerPos(null)
      resetCoverPicker()
      setDraft({
        ...card,
        skillIds: Array.isArray(card.skillIds) ? [...card.skillIds] : [],
      })
      setTitleAuto(!card.title)
      setOutputsAuto(!card.outputs)
      setDirty(false)
    }

    const openNew = () => {
      setError('')
      setConfirmLeave(false)
      setPickerOpen(false)
      setSkillPickerOpen(false)
      setSkillPickerPos(null)
      resetCoverPicker()
      // A new custom card starts with a random star cover and an empty bottom
      // name: no placeholder or auto-generated English name is shown.
      const fresh = createCard({ name: '新成员', prompt: '' })
      setDraft({ ...fresh, name: '' })
      setTitleAuto(true)
      setOutputsAuto(true)
      setDirty(false)
    }

    const patch = (value) => {
      setDirty(true)
      setDraft((current) => (current ? { ...current, ...value } : current))
    }

    const onPrompt = (value) => {
      setDirty(true)
      setDraft((current) => {
        if (!current) return current
        const next = { ...current, prompt: value }
        if (titleAuto) next.title = summarizeCardPrompt(value)
        if (outputsAuto) next.outputs = summarizeCardOutputs(value)
        return next
      })
    }

    const toggleSkill = (id) => {
      if (!draft) return
      const current = Array.isArray(draft.skillIds) ? draft.skillIds : []
      if (current.includes(id)) {
        setError('')
        patch({ skillIds: current.filter((item) => item !== id) })
        return
      }
      if (current.length >= CARD_LIMITS.skillsPerCard) {
        setError(`每张卡最多启用 ${CARD_LIMITS.skillsPerCard} 个技能`)
        return
      }
      setError('')
      patch({ skillIds: [...current, id] })
    }

    const saveDraft = () => {
      if (!draft) return
      if (!draft.name.trim()) {
        setError('成员卡至少要有名称')
        return
      }
      if (!draft.prompt.trim()) {
        setError('角色提示词不能为空')
        return
      }
      const wasNew = editingNew
      const ok = onSave({
        ...draft,
        name: draft.name.trim(),
        title: draft.title.trim(),
        prompt: draft.prompt,
        outputs: draft.outputs.trim(),
        skillIds: Array.isArray(draft.skillIds) ? [...draft.skillIds] : [],
      })
      if (!ok) {
        setError('保存失败')
        return
      }
      if (wasNew) setPendingDeckId(draft.id)
      setDraft(null)
      setDirty(false)
      setConfirmLeave(false)
      setSkillPickerOpen(false)
      setSkillPickerPos(null)
      resetCoverPicker()
      setError('')
    }

    const removeDraft = () => {
      if (!draft || editingNew) return
      if (!window.confirm(`删除成员卡「${draft.name || '未命名成员'}」？所有课题组都会移除这张卡。`)) return
      const ok = onDelete(draft.id)
      if (!ok) {
        setError('删除失败')
        return
      }
      setDirty(false)
      closeEditor()
    }

    const addPreset = (preset) => {
      const next = normalizeCard(preset)
      if (!next) return
      const ok = onSave(next)
      if (!ok) {
        setError('保存失败')
        return
      }
      setPendingDeckId(next.id)
      setPickerOpen(false)
      setError('')
    }

    const openSkillPicker = (focusId = '') => {
      if (skillPickerOpen) {
        setSkillPickerOpen(false)
        setSkillPickerPos(null)
        return
      }
      const field = skillFieldRef.current
      const editor = field?.closest('.card-editor')
      if (!field || !editor) return
      const fieldRect = field.getBoundingClientRect()
      const editorRect = editor.getBoundingClientRect()
      const width = Math.min(360, Math.max(260, editorRect.width - 24))
      const left = Math.max(12, Math.min(fieldRect.left - editorRect.left, editorRect.width - width - 12))
      const spaceAbove = fieldRect.top - editorRect.top - 12
      const spaceBelow = editorRect.bottom - fieldRect.bottom - 12
      const below = spaceBelow > spaceAbove
      const maxHeight = Math.max(160, Math.min(420, below ? spaceBelow : spaceAbove))
      setSkillPickerPos({
        width,
        left,
        maxHeight,
        ...(below
          ? { top: fieldRect.bottom - editorRect.top + 8 }
          : { bottom: editorRect.bottom - fieldRect.top + 8 }),
      })
      setSkillPickerOpen(true)
      if (focusId) {
        requestAnimationFrame(() => {
          const popover = document.querySelector('.card-skill-popover')
          const target = [...(popover?.querySelectorAll('.card-skill-option') || [])]
            .find((node) => node.dataset.skillId === focusId)
          if (target) target.scrollIntoView({ block: 'nearest' })
        })
      }
    }

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        if (confirmLeave) {
          setConfirmLeave(false)
          return
        }
        if (coverPickerOpen) {
          setDraft((current) => (current ? { ...current, coverId: coverPickerStart } : current))
          setDirty(coverPickerDirtyStart)
          setCoverPickerOpen(false)
          return
        }
        if (pickerOpen) {
          setPickerOpen(false)
          return
        }
        if (skillPickerOpen) {
          setSkillPickerOpen(false)
          setSkillPickerPos(null)
          return
        }
        if (draft) {
          requestCloseEditor()
          return
        }
        onClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [confirmLeave, coverPickerOpen, coverPickerStart, coverPickerDirtyStart, pickerOpen, skillPickerOpen, draft, dirty, onClose, modalOpen])

    useEffect(() => {
      if (!coverPickerOpen) return undefined
      const frame = requestAnimationFrame(() => {
        const root = coverPickerRef.current
        const target = root?.querySelector('.card-cover-option.is-current')
          || root?.querySelector('.card-cover-option')
          || root?.querySelector('.card-cover-picker-close')
        target?.focus?.()
      })
      return () => cancelAnimationFrame(frame)
    }, [coverPickerOpen])

    useEffect(() => {
      if (!skillPickerOpen) return undefined
      const onPointerDown = (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest('.card-skill-popover') || target.closest('.card-skill-field')) return
        setSkillPickerOpen(false)
        setSkillPickerPos(null)
      }
      document.addEventListener('pointerdown', onPointerDown)
      return () => document.removeEventListener('pointerdown', onPointerDown)
    }, [skillPickerOpen])

    useEffect(() => {
      if (draft || pickerOpen || modalOpen) return undefined
      const onKeyDown = (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        shiftDeck(event.key === 'ArrowRight' ? 1 : -1)
      }
      window.addEventListener('keydown', onKeyDown)
      return () => window.removeEventListener('keydown', onKeyDown)
    }, [draft, pickerOpen, cards.length, modalOpen])

    useEffect(() => {
      if (draft || pickerOpen || modalOpen) return undefined
      const onPointerUp = (event) => {
        const start = dragRef.current
        if (!start) return
        dragRef.current = null
        const dx = event.clientX - start.x
        const dy = event.clientY - start.y
        if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          suppressClickRef.current = true
          setTimeout(() => { suppressClickRef.current = false }, 0)
          shiftDeck(dx < 0 ? 1 : -1)
        }
      }
      const onPointerCancel = () => { dragRef.current = null }
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
      return () => {
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('pointercancel', onPointerCancel)
      }
    }, [draft, pickerOpen, cards.length, modalOpen])

    const activeDeckIndex = cards.length ? Math.min(deckIndex, cards.length - 1) : 0
    const deckCardStyle = (index) => {
      const count = cards.length
      let offset = (index - activeDeckIndex + count) % count
      if (offset > count / 2) offset -= count
      const distance = Math.abs(offset)
      const direction = Math.sign(offset) || 1
      let x = 0
      let scale = 1
      let opacity = 1
      let zIndex = 5
      let shade = 0
      if (distance === 1) {
        x = 0.72 * direction
        scale = 0.84
        opacity = 0.78
        zIndex = 4
        shade = 0.32
      } else if (distance === 2) {
        x = 1.27 * direction
        scale = 0.69
        opacity = 0.3
        zIndex = 3
        shade = 0.55
      } else if (distance > 2) {
        x = 1.6 * direction
        scale = 0.6
        opacity = 0
        zIndex = 2
        shade = 0.7
      }
      return {
        style: {
          '--x': String(x),
          '--scale': String(scale),
          '--shade': String(shade),
          opacity,
          zIndex,
          pointerEvents: opacity > 0.05 ? 'auto' : 'none',
        },
        className: [
          'deck-card',
          distance === 0 ? 'is-center' : '',
          distance === 1 ? 'is-near' : '',
          distance >= 2 ? 'is-far' : '',
          offset < 0 ? 'is-left' : '',
          offset > 0 ? 'is-right' : '',
        ].filter(Boolean).join(' '),
        center: distance === 0,
      }
    }

    const onDeckPointerDown = (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return
      dragRef.current = { x: event.clientX, y: event.clientY }
    }

    const currentCard = cards[activeDeckIndex] || null
    const currentArt = currentCard ? cardArtUrl(currentCard) : ''
    const missingPresets = PRESET_ROLES.filter((preset) => !cards.some((card) => card.id === preset.id))

    const deckView = h('div', {
      className: 'cards-overlay',
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose()
      },
    },
      h('div', {
        className: 'cards-dialog cards-deck-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '成员卡',
        tabIndex: -1,
      },
        h('div', { className: 'cards-dialog-head' },
          h('div', null,
            h('h2', { className: 'cards-dialog-title' }, '成员卡'),
            h('p', { className: 'hint' }, '左右滑动或点箭头翻阅；点击中间的卡牌打开设置。'),
          ),
          h('div', { className: 'cards-actions' },
            h('button', {
              type: 'button',
              className: 'ghost',
              onClick: () => {
                setError('')
                if (onOpenSkillManager) onOpenSkillManager()
                else setPickerOpen(true)
              },
            }, 'skill管理'),
            h('button', { type: 'button', className: 'primary', onClick: openNew }, '＋ 新建成员卡'),
          ),
        ),
        h('div', { className: 'card-deck', 'aria-roledescription': 'carousel', 'aria-label': '成员卡牌组' },
          h('button', {
            type: 'button',
            className: 'card-deck-arrow prev',
            'aria-label': '上一张',
            title: '上一张',
            disabled: cards.length < 2,
            onClick: () => shiftDeck(-1),
          }, h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d: 'M15 5 8 12l7 7' }))),
          h('div', {
            className: 'card-deck-stage',
            role: 'group',
            'aria-live': 'polite',
            onPointerDown: onDeckPointerDown,
          },
            cards.length
              ? cards.map((card, index) => {
                const metric = deckCardStyle(index)
                const art = cardArtUrl(card)
                const isFallback = art.includes('member-back.svg')
                const starCover = starCoverOf(card)
                const faceName = cardNamePresentation(card.name)
                return h('button', {
                  type: 'button',
                  className: `${metric.className}${starCover ? ' is-star-cover' : ''}`,
                  key: card.id,
                  style: metric.style,
                  title: metric.center ? '点击编辑成员卡' : `点击把「${card.name || ''}」移到中间`,
                  'aria-label': metric.center ? `编辑成员卡：${card.name || ''}` : `${card.name || ''}，点击移到中间`,
                  'aria-current': metric.center ? 'true' : 'false',
                  onClick: () => {
                    if (suppressClickRef.current) return
                    if (index !== activeDeckIndex) {
                      setDeckIndex(index)
                      return
                    }
                    openCard(card)
                  },
                }, 
                  h('img', {
                    className: 'deck-card-img',
                    src: art,
                    alt: '',
                    draggable: false,
                    decoding: 'async',
                    onError: (event) => fallbackCardArt(event, card),
                  }),
                  starCover
                    ? (faceName.text
                      ? h('span', {
                        className: `card-cover-name is-${faceName.fit}`,
                        title: card.name,
                      }, faceName.text)
                      : null)
                    : h('span', { className: 'deck-card-chip' }, card.name),
                  isFallback
                    ? h('span', { className: 'deck-card-fallback' },
                      card.title ? h('span', { className: 'deck-card-fallback-title' }, card.title) : null,
                    )
                    : null,
                )
              })
              : h('div', { className: 'card-deck-empty' },
                h('span', null, '还没有成员卡，点击右上角「＋ 新建成员卡」开始。'),
              ),
          ),
          h('button', {
            type: 'button',
            className: 'card-deck-arrow next',
            'aria-label': '下一张',
            title: '下一张',
            disabled: cards.length < 2,
            onClick: () => shiftDeck(1),
          }, h('svg', { viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d: 'M9 5l7 7-7 7' }))),
        ),
        h('div', { className: 'card-deck-meta' },
          h('div', { className: 'card-deck-caption' },
            currentCard
              ? `${currentCard.name}${currentCard.title ? ` · ${currentCard.title}` : ''}`
              : '还没有成员卡',
          ),
          h('div', { className: 'card-deck-counter' }, currentCard ? `${activeDeckIndex + 1} / ${cards.length}` : ''),
        ),
      ),
    )

    let editorView = null
    if (draft) {
      const selected = new Set(Array.isArray(draft.skillIds) ? draft.skillIds : [])
      const selectedIds = Array.isArray(draft.skillIds) ? draft.skillIds : []
      const skillById = new Map(skills.map((skill) => [skill.id, skill]))
      const selectedSkills = selectedIds.map((id) => (
        skillById.get(id) || { id, name: id, description: '技能目录中未找到这个技能' }
      ))
      const unknownSelected = selectedIds
        .filter((id) => !skillById.has(id))
        .map((id) => ({ id, name: id, description: '技能目录中未找到这个技能' }))
      const pickerById = new Map()
      for (const skill of [...skills, ...unknownSelected]) {
        if (!pickerById.has(skill.id)) pickerById.set(skill.id, skill)
      }
      const pickerSkills = [...pickerById.values()]
      const maxSkills = CARD_LIMITS.skillsPerCard || 3
      const art = cardArtUrl(draft)
      const artFallback = cardArtFallbackUrl(draft)
      const blurArt = cardArtBlurUrl(draft)
      const starCover = starCoverOf(draft)
      const faceName = cardNamePresentation(draft.name)
      const canSwapCover = !isPresetCardId(draft.id)
      const skillPopover = skillPickerOpen
        ? h('div', {
          className: 'card-skill-popover',
          role: 'dialog',
          'aria-label': '成员卡技能',
          style: skillPickerPos || undefined,
        },
          h('div', { className: 'card-skill-popover-list' },
            pickerSkills.length
              ? pickerSkills.map((skill) => {
                const on = selected.has(skill.id)
                const full = selectedIds.length >= maxSkills
                const manualOnly = skill.modelInvocable === false
                return h('div', {
                  className: `card-skill-option${on ? ' is-on' : ''}`,
                  key: skill.id,
                  'data-skill-id': skill.id,
                },
                  h('div', { className: 'card-skill-option-text' },
                    h('span', { className: 'card-skill-option-head' },
                      h('span', { className: 'card-skill-option-name' }, skill.name),
                      skill.kind === 'harness'
                        ? h('span', { className: 'card-skill-source-tag' }, skillSourceLabel(skill))
                        : null,
                      manualOnly
                        ? h('span', { className: 'card-skill-manual-tag' }, '仅 / 指令')
                        : null,
                    ),
                    skill.description
                      ? h('span', { className: 'card-skill-option-desc' }, skill.description)
                      : null,
                  ),
                  h('button', {
                    type: 'button',
                    className: `card-skill-option-toggle${on ? ' is-on' : ''}`,
                    disabled: !on && (full || manualOnly),
                    title: on
                      ? '移除技能'
                      : (manualOnly
                        ? '仅支持 / 指令，可在 skill管理里开启模型调用'
                        : (full ? `最多 ${maxSkills} 个技能` : '添加技能')),
                    'aria-label': on ? `移除 ${skill.name}` : `添加 ${skill.name}`,
                    onClick: () => toggleSkill(skill.id),
                  }, on ? '✓' : '＋'),
                )
              })
              : h('div', { className: 'card-skill-popover-empty' }, '技能目录暂不可用'),
          ),
        )
        : null
      const coverPicker = coverPickerOpen
        ? h('div', {
          className: 'card-cover-picker',
          onClick: (event) => {
            if (event.target === event.currentTarget) cancelCoverPicker()
          },
        },
          h('div', {
            className: 'card-cover-panel',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '更换封面',
            ref: coverPickerRef,
          },
            h('div', { className: 'card-cover-head' },
              h('div', null,
                h('h3', { className: 'card-cover-title' }, '更换封面'),
                h('p', { className: 'card-cover-hint' }, '点击缩略图即时预览；保存成员卡后生效。取消不会应用本次换图。'),
              ),
              h('button', {
                type: 'button',
                className: 'card-cover-picker-close',
                title: '取消换封面',
                'aria-label': '取消换封面',
                onClick: cancelCoverPicker,
              }, '×'),
            ),
            !starCover
              ? h('p', { className: 'card-cover-old-note' }, '这张卡当前使用旧封面；任选一款星图封面后保存即可切换。')
              : null,
            h('div', { className: 'card-cover-grid', role: 'group', 'aria-label': '五款星图封面' },
              ...STAR_COVERS.map((cover) => {
                const current = (draft.coverId || '') === cover.id
                return h('button', {
                  type: 'button',
                  key: cover.id,
                  className: `card-cover-option${current ? ' is-current' : ''}`,
                  'aria-label': `${cover.label}${current ? '（当前）' : ''}`,
                  'aria-pressed': current,
                  onClick: () => chooseCover(cover.id),
                },
                  h('span', { className: 'card-cover-thumb' },
                    h('img', {
                      src: cardArtUrl({ coverId: cover.id }),
                      alt: '',
                      draggable: false,
                      decoding: 'async',
                      onError: (event) => fallbackCardArt(event, { coverId: cover.id }),
                    }),
                    current ? h('span', { className: 'card-cover-current' }, '当前') : null,
                  ),
                  h('span', { className: 'card-cover-label' }, cover.label),
                )
              }),
            ),
            h('div', { className: 'card-cover-actions' },
              h('button', { type: 'button', className: 'card-cover-cancel', onClick: cancelCoverPicker }, '取消'),
              h('button', { type: 'button', className: 'card-cover-done', onClick: finishCoverPicker }, '完成'),
            ),
          ),
        )
        : null
      editorView = h('div', {
        className: `card-editor${blurArt ? ' has-prebblur' : ''}`,
        style: {
          '--card-art': blurArt
            ? `url("${blurArt}")`
            : (artFallback ? `url("${art}"), url("${artFallback}")` : `url("${art}")`),
        },
        onClick: (event) => {
          if (event.target === event.currentTarget) requestCloseEditor()
        },
      },
        h('div', {
          className: 'card-editor-panel',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': `${editingNew ? '新建成员卡' : '编辑成员卡'} · ${draft.name || ''}`,
        },
          h('button', {
            type: 'button',
            className: 'card-editor-close',
            title: '关闭',
            'aria-label': '关闭',
            onClick: requestCloseEditor,
          }, '×'),
          h('div', { className: 'card-editor-visual' },
            h('div', { className: `card-editor-card${starCover ? ' is-star-cover' : ''}` },
              h('img', {
                src: art,
                alt: '',
                draggable: false,
                decoding: 'async',
                onError: (event) => fallbackCardArt(event, draft),
              }),
              canSwapCover
                ? h('button', {
                  type: 'button',
                  className: 'card-cover-swap',
                  title: '更换封面',
                  'aria-label': '更换封面',
                  'aria-haspopup': 'dialog',
                  'aria-expanded': coverPickerOpen,
                  onClick: openCoverPicker,
                }, h(StarIcon, { name: 'cards', className: 'card-cover-swap-icon' }))
                : null,
              starCover
                ? (faceName.text
                  ? h('span', {
                    className: `card-cover-name is-${faceName.fit}`,
                    title: draft.name,
                  }, faceName.text)
                  : null)
                : h('span', { className: 'card-editor-name' }, draft.name.trim() || '未命名成员'),
            ),
            h('div', { className: 'card-editor-caption' },
              h('span', {
                className: 'card-editor-caption-title',
                hidden: !(draft.title || '').trim(),
              }, draft.title),
            ),
          ),
          h('div', {
            className: 'card-editor-form',
            onScroll: () => {
              if (!skillPickerOpen) return
              setSkillPickerOpen(false)
              setSkillPickerPos(null)
            },
          },
            h('div', { className: 'card-editor-heading' },
              h('h2', null, editingNew ? '新建成员卡' : '编辑成员卡'),
              h('p', { className: 'hint' }, '改动保存后立即生效'),
            ),
            h('label', { className: 'field' },
              h('span', null, '名称'),
              h('input', {
                className: 'dialog-input',
                type: 'text',
                value: draft.name || '',
                maxLength: CARD_LIMITS.name,
                onChange: (event) => patch({ name: event.target.value }),
              }),
            ),
            h('label', { className: 'field' },
              h('span', null, '定位'),
              h('input', {
                className: 'dialog-input',
                type: 'text',
                value: draft.title || '',
                maxLength: CARD_LIMITS.title,
                placeholder: '根据角色提示词自动生成，可手动修改',
                onChange: (event) => {
                  setTitleAuto(false)
                  patch({ title: event.target.value })
                },
              }),
              h('small', { className: 'field-hint' }, '根据角色提示词自动生成，可手动修改'),
            ),
            h('label', { className: 'field' },
              h('span', null, '角色提示词'),
              h('textarea', {
                className: 'dialog-input',
                rows: 5,
                value: draft.prompt || '',
                maxLength: CARD_LIMITS.prompt,
                placeholder: '这个成员是谁、负责什么、怎么配合',
                onChange: (event) => onPrompt(event.target.value),
              }),
            ),
            h('label', { className: 'field' },
              h('span', null, '产出契约'),
              h('input', {
                className: 'dialog-input',
                type: 'text',
                value: draft.outputs || '',
                maxLength: CARD_LIMITS.outputs,
                placeholder: '这个成员回答时必须包含的部分，例如：结论 / 依据 / 风险',
                onChange: (event) => {
                  setOutputsAuto(false)
                  patch({ outputs: event.target.value })
                },
              }),
              h('small', { className: 'field-hint' }, '会自动根据角色提示词填写；可手动修改，例如：结论 / 依据 / 风险'),
            ),
            h('div', { className: 'field card-skill-field', ref: skillFieldRef },
              h('span', null, '成员卡技能'),
              h('div', { className: 'card-skill-picker', role: 'group', 'aria-label': '成员卡技能' },
                ...selectedSkills.map((skill) => h('button', {
                  type: 'button',
                  className: 'card-skill-chip is-on',
                  title: skill.description || skill.name,
                  key: skill.id,
                  'aria-haspopup': 'dialog',
                  'aria-expanded': skillPickerOpen,
                  onClick: () => openSkillPicker(skill.id),
                }, skill.name)),
                h('button', {
                  type: 'button',
                  className: 'card-skill-add',
                  disabled: selectedSkills.length >= maxSkills,
                  title: selectedSkills.length >= maxSkills ? `最多 ${maxSkills} 个技能` : '添加技能',
                  'aria-label': selectedSkills.length >= maxSkills ? `最多 ${maxSkills} 个技能` : '添加成员卡技能',
                  'aria-haspopup': 'dialog',
                  'aria-expanded': skillPickerOpen,
                  onClick: () => openSkillPicker(),
                }, '＋'),
              ),
              h('small', { className: 'field-hint card-skill-count' }, `skill ${selectedIds.length}/${maxSkills}`),
            ),
            error ? h('div', { className: 'dialog-error', role: 'alert' }, error) : null,
            h('div', { className: 'card-editor-actions' },
              editingNew
                ? null
                : h('button', { type: 'button', className: 'ghost danger', onClick: removeDraft }, '删除'),
              h('span', { className: 'card-editor-actions-spacer' }),
              h('button', { type: 'button', className: 'ghost', onClick: requestCloseEditor }, '取消'),
              h('button', { type: 'button', className: 'primary', onClick: saveDraft }, '保存'),
            ),
          ),
          confirmLeave
            ? h('div', { className: 'card-leave-confirm' },
              h('div', {
                className: 'card-leave-confirm-panel',
                role: 'alertdialog',
                'aria-modal': 'true',
                'aria-label': '保存成员卡',
              },
                h('h3', null, '成员卡有未保存的修改'),
                h('p', { className: 'hint' }, '要保存这张成员卡吗？'),
                h('div', { className: 'card-editor-actions card-leave-confirm-actions' },
                  h('button', { type: 'button', className: 'ghost', onClick: () => setConfirmLeave(false) }, '取消'),
                  h('button', {
                    type: 'button',
                    className: 'ghost',
                    onClick: () => {
                      setConfirmLeave(false)
                      closeEditor()
                    },
                  }, '不保存'),
                  h('button', { type: 'button', className: 'primary', onClick: saveDraft }, '保存'),
                ),
              ),
            )
            : null,
        ),
        coverPicker,
        skillPopover,
      )
    }

    const pickerView = pickerOpen
      ? h('div', {
        className: 'modal',
        onClick: (event) => {
          if (event.target === event.currentTarget) setPickerOpen(false)
        },
      },
        h('div', {
          className: 'dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '添加预设成员卡',
        },
          h('div', { className: 'dialog-head' },
            h('h2', null, '添加预设成员卡'),
            h('button', {
              type: 'button',
              className: 'ghost mini',
              title: '关闭',
              onClick: () => setPickerOpen(false),
            }, '×'),
          ),
          h('div', { className: 'dialog-body' },
            missingPresets.length
              ? h('div', { className: 'card-pick-list' },
                ...missingPresets.map((preset) => h('button', {
                  type: 'button',
                  className: 'card-pick',
                  key: preset.id,
                  onClick: () => addPreset(preset),
                },
                  h('span', { className: 'card-pick-text' },
                    h('span', { className: 'card-tile-name' }, preset.name),
                    h('span', { className: 'card-tile-title' }, preset.title),
                  ),
                  h('span', { className: 'card-pick-add' }, '添加'),
                )),
              )
              : h('p', { className: 'hint' }, '内置预设都已经在成员卡库里了。'),
            error ? h('div', { className: 'dialog-error' }, error) : null,
          ),
          h('div', { className: 'dialog-actions' },
            h('button', { type: 'button', className: 'ghost', onClick: () => setPickerOpen(false) }, '关闭'),
          ),
        ),
      )
      : null

    return h('div', { className: 'rtn-legacy-ui' }, deckView, editorView, pickerView)
  }

  function LegacySkillManager({ skills, onClose, onSave, onCreate, onDelete }) {
    const [query, setQuery] = useState('')
    const [activeId, setActiveId] = useState('')
    const [draft, setDraft] = useState(null)
    const [error, setError] = useState('')
    const [message, setMessage] = useState('')
    const [saving, setSaving] = useState(false)
    const [confirmDelete, setConfirmDelete] = useState(false)
    const searchRef = useRef(null)
    const listRef = useRef(null)

    useEffect(() => {
      searchRef.current?.focus()
    }, [])

    useEffect(() => {
      if (!activeId) return
      const row = listRef.current?.querySelector('.skill-manager-row.active')
      row?.scrollIntoView({ block: 'nearest' })
    }, [activeId, skills])

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!saving) onClose()
      }
      document.addEventListener('keydown', onKeyDown, true)
      return () => document.removeEventListener('keydown', onKeyDown, true)
    }, [onClose, saving])

    useEffect(() => {
      if (!activeId || activeId === '__new__' || activeId.startsWith('copy:')) return
      if (!skills.some((skill) => skill.id === activeId)) {
        setActiveId('')
        setDraft(null)
      }
    }, [skills, activeId])

    const toDraft = (skill) => ({
      isNew: false,
      id: skill.id,
      kind: skill.kind,
      source: skill.source,
      name: skill.name || '',
      description: skill.description || '',
      instructions: skill.instructions || '',
      modelInvocable: skill.modelInvocable !== false,
      userInvocable: skill.userInvocable !== false,
      editable: skill.editable !== false,
      removable: skill.removable === true,
      overridden: skill.overridden === true,
    })

    const fail = (reason) => setError(String((reason && reason.message) || reason || '操作失败'))
    const patch = (value) => setDraft((current) => (current ? { ...current, ...value } : current))

    const selectSkill = (skill) => {
      setActiveId(skill.id)
      setDraft(toDraft(skill))
      setError('')
      setMessage('')
      setConfirmDelete(false)
    }

    const startNew = () => {
      setActiveId('__new__')
      setDraft({
        isNew: true,
        id: '',
        kind: 'harness',
        source: 'user-dsh',
        name: '',
        description: '',
        instructions: '',
        modelInvocable: true,
        userInvocable: true,
        editable: true,
        removable: false,
        overridden: false,
      })
      setError('')
      setMessage('')
      setConfirmDelete(false)
    }

    const copySkill = (skill) => {
      setActiveId(`copy:${skill.id}`)
      setDraft({
        isNew: true,
        id: '',
        kind: 'harness',
        source: 'user-dsh',
        name: `${skill.name}-copy`.slice(0, 80),
        description: skill.description || '',
        instructions: skill.instructions || '',
        modelInvocable: skill.modelInvocable !== false,
        userInvocable: skill.userInvocable !== false,
        editable: true,
        removable: false,
        overridden: false,
      })
      setError('')
      setMessage(`已创建 ${skill.name} 的草稿；保存后会成为你的 Harness 全局 skill。`)
      setConfirmDelete(false)
    }

    const saveDraft = async () => {
      if (!draft || saving) return
      setError('')
      setMessage('')
      if (draft.isNew) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(draft.name.trim())) {
          setError('skill 名称必须是 kebab-case：小写字母、数字和连字符')
          return
        }
        if (!draft.description.trim()) {
          setError('description 不能为空')
          return
        }
        if (!draft.instructions.trim()) {
          setError('说明不能为空')
          return
        }
        setSaving(true)
        try {
          const data = await onCreate({
            name: draft.name.trim(),
            description: draft.description.trim(),
            instructions: draft.instructions.trim(),
            modelInvocable: draft.modelInvocable,
            userInvocable: draft.userInvocable,
          })
          const saved = data && data.skill
          if (saved) {
            setActiveId(saved.id)
            setDraft(toDraft(saved))
          }
          setMessage('已创建 Harness 全局 skill')
        } catch (reason) {
          fail(reason)
        } finally {
          setSaving(false)
        }
        return
      }
      if (!draft.editable) return
      setSaving(true)
      try {
        const payload = draft.kind === 'roundtable'
          ? {
            kind: 'roundtable',
            id: draft.id,
            name: draft.name.trim(),
            description: draft.description.trim(),
            instructions: draft.instructions.trim(),
          }
          : {
            kind: 'harness',
            name: draft.name,
            description: draft.description.trim(),
            instructions: draft.instructions.trim(),
            modelInvocable: draft.modelInvocable,
            userInvocable: draft.userInvocable,
          }
        const data = await onSave(payload)
        const saved = data && data.skill
        if (saved) setDraft(toDraft(saved))
        setMessage(draft.kind === 'roundtable' ? '已保存圆桌内置 skill 的覆盖定义' : '已保存')
      } catch (reason) {
        fail(reason)
      } finally {
        setSaving(false)
      }
    }

    const resetDraft = async () => {
      if (!draft || draft.kind !== 'roundtable' || saving) return
      setSaving(true)
      setError('')
      setMessage('')
      try {
        const data = await onSave({ kind: 'roundtable', id: draft.id, reset: true })
        if (data && data.skill) setDraft(toDraft(data.skill))
        setMessage('已恢复圆桌内置定义')
      } catch (reason) {
        fail(reason)
      } finally {
        setSaving(false)
      }
    }

    const deleteDraft = async () => {
      if (!draft || draft.isNew || !draft.removable || saving) return
      setSaving(true)
      setError('')
      setMessage('')
      try {
        await onDelete({ name: draft.name })
        setActiveId('')
        setDraft(null)
        setConfirmDelete(false)
        setMessage('已删除 skill')
      } catch (reason) {
        fail(reason)
      } finally {
        setSaving(false)
      }
    }

    const needle = query.trim().toLowerCase()
    const filtered = skills.filter((skill) => {
      if (!needle) return true
      return `${skill.name} ${skill.description} ${skillSourceLabel(skill)} ${skill.instructions}`
        .toLowerCase()
        .includes(needle)
    })

    const list = filtered.length
      ? filtered.map((skill) => h('button', {
        type: 'button',
        key: skill.id,
        className: `skill-manager-row${activeId === skill.id || activeId === `copy:${skill.id}` ? ' active' : ''}`,
        onClick: () => selectSkill(skill),
      },
        h('span', { className: 'skill-manager-row-top' },
          h('span', { className: 'skill-manager-row-name' }, skill.name),
          skill.modelInvocable === false
            ? h('span', { className: 'skill-manager-tag manual' }, '仅 / 指令')
            : null,
        ),
        h('span', { className: 'skill-manager-row-source' }, skillSourceLabel(skill)),
        skill.description
          ? h('span', { className: 'skill-manager-row-desc' }, skill.description)
          : null,
      ))
      : h('div', { className: 'skill-manager-list-empty' },
        query.trim() ? '没有匹配的 skill' : '还没有读取到 skill；请检查 Host 的 skill 目录。')

    let editor = h('div', { className: 'skill-manager-empty' },
      h('strong', null, '选择一个 skill'),
      h('p', { className: 'hint' }, '左侧列出圆桌内置方法和 Harness 的全局 / 内置 / 项目 skill。Harness 全局 skill 可以在这里直接编辑；圆桌内置方法保存后作为覆盖定义生效。'),
    )

    if (draft) {
      const readOnly = !draft.editable
      const canSave = draft.editable && !saving
      const canCopy = !draft.isNew && draft.kind === 'harness' && !draft.editable
      const canDelete = !draft.isNew && draft.removable && !saving
      const canReset = !draft.isNew && draft.kind === 'roundtable' && draft.overridden && !saving
      editor = h('div', { className: 'skill-manager-editor-inner' },
        h('div', { className: 'skill-manager-editor-head' },
          h('div', null,
            h('h3', null, draft.isNew ? '新建 Harness skill' : draft.name),
            h('span', { className: 'skill-manager-row-source' },
              draft.isNew ? 'Harness 全局' : skillSourceLabel(draft),
            ),
          ),
          draft.kind === 'roundtable' && !draft.isNew
            ? h('span', { className: 'skill-manager-command' }, `/ ${draft.id}`)
            : null,
        ),
        readOnly
          ? h('div', { className: 'skill-manager-note' },
            '这个 skill 来自 Harness 内置 / 预设 / 项目目录，不能直接修改；可以先复制为你的 Harness 全局 skill，再编辑副本。',
          )
          : null,
        h('label', { className: 'skill-manager-field' },
          h('span', null, '名称'),
          h('input', {
            className: 'dialog-input',
            type: 'text',
            value: draft.name,
            maxLength: 80,
            placeholder: 'kebab-case，例如 in-your-own-words',
            disabled: readOnly || saving || (!draft.isNew && draft.kind !== 'roundtable'),
            onChange: (event) => patch({ name: event.target.value }),
          }),
        ),
        h('label', { className: 'skill-manager-field' },
          h('span', null, '描述'),
          h('input', {
            className: 'dialog-input',
            type: 'text',
            value: draft.description,
            maxLength: 2000,
            placeholder: '这个 skill 什么时候用',
            disabled: readOnly || saving,
            onChange: (event) => patch({ description: event.target.value }),
          }),
        ),
        h('label', { className: 'skill-manager-field' },
          h('span', null, '说明'),
          h('textarea', {
            className: 'dialog-input skill-manager-textarea',
            rows: 12,
            value: draft.instructions,
            placeholder: '写给模型的完整方法说明',
            disabled: readOnly || saving,
            onChange: (event) => patch({ instructions: event.target.value }),
          }),
        ),
        draft.kind === 'harness'
          ? h('div', { className: 'skill-manager-flags' },
            h('label', { className: 'skill-manager-check' },
              h('input', {
                type: 'checkbox',
                checked: draft.modelInvocable,
                disabled: readOnly || saving,
                onChange: (event) => patch({ modelInvocable: event.target.checked }),
              }),
              h('span', null, '允许模型调用（可被成员卡自动带上）'),
            ),
            h('label', { className: 'skill-manager-check' },
              h('input', {
                type: 'checkbox',
                checked: draft.userInvocable,
                disabled: readOnly || saving,
                onChange: (event) => patch({ userInvocable: event.target.checked }),
              }),
              h('span', null, '显示在 / 指令中'),
            ),
          )
          : h('p', { className: 'skill-manager-note' },
            '圆桌内置 skill 始终供成员卡与 / 指令使用；保存后作为覆盖定义生效，架构自动匹配仍使用圆桌内置版本。',
          ),
        error ? h('div', { className: 'dialog-error', role: 'alert' }, error) : null,
        message ? h('div', { className: 'skill-manager-success' }, message) : null,
        confirmDelete
          ? h('div', { className: 'skill-manager-confirm' },
            h('span', null, `确认删除「${draft.name}」？`),
            h('button', { type: 'button', className: 'ghost danger', disabled: saving, onClick: deleteDraft }, '确认删除'),
            h('button', { type: 'button', className: 'ghost', disabled: saving, onClick: () => setConfirmDelete(false) }, '取消'),
          )
          : null,
        h('div', { className: 'skill-manager-editor-actions' },
          canCopy
            ? h('button', { type: 'button', className: 'ghost', onClick: () => copySkill(draft) }, '复制为我的 skill')
            : null,
          canReset
            ? h('button', { type: 'button', className: 'ghost', onClick: resetDraft, disabled: saving }, '恢复默认')
            : null,
          canDelete
            ? h('button', { type: 'button', className: 'ghost danger', onClick: () => setConfirmDelete(true) }, '删除')
            : null,
          h('span', { className: 'skill-manager-editor-spacer' }),
          h('button', {
            type: 'button',
            className: 'primary',
            disabled: !canSave || !draft.name.trim() || !draft.description.trim() || !draft.instructions.trim(),
            onClick: saveDraft,
          }, saving ? '保存中…' : (draft.isNew ? '创建' : '保存')),
        ),
      )
    }

    return h('div', {
      className: 'modal skill-manager-modal',
      onClick: (event) => {
        if (event.target === event.currentTarget && !saving) onClose()
      },
    },
      h('div', {
        className: 'dialog skill-manager-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'skill管理',
      },
        h('div', { className: 'dialog-head skill-manager-head' },
          h('div', null,
            h('h2', null, 'skill管理'),
            h('p', { className: 'hint' }, `圆桌内置与 Harness 全局 skill · ${skills.length} 个`),
          ),
          h('button', {
            type: 'button',
            className: 'ghost mini rtn-dialog-close',
            disabled: saving,
            onClick: onClose,
            'aria-label': '关闭 skill管理',
          }, h(StarIcon, { name: 'close', className: 'rtn-icon-button-glyph' })),
        ),
        h('div', { className: 'dialog-body skill-manager-body' },
          h('div', { className: 'skill-manager-toolbar' },
            h('input', {
              ref: searchRef,
              className: 'dialog-input skill-manager-search',
              type: 'text',
              value: query,
              placeholder: '搜索 skill 名称、描述或来源',
              onChange: (event) => setQuery(event.target.value),
            }),
            h('button', {
              type: 'button',
              className: 'ghost',
              disabled: saving,
              onClick: startNew,
            }, '＋ 新建 Harness skill'),
          ),
          h('div', { className: 'skill-manager-grid' },
            h('div', { className: 'skill-manager-list', ref: listRef }, list),
            h('div', { className: 'skill-manager-editor' }, editor),
          ),
        ),
        h('div', { className: 'dialog-actions' },
          h('span', { className: 'skill-manager-footer-hint' },
            'Harness 全局 skill 直接写 ~/.dsh/skills；圆桌内置保存为本地覆盖。',
          ),
          h('button', { type: 'button', className: 'ghost', disabled: saving, onClick: onClose }, '完成'),
        ),
      ),
    )
  }

  function LegacyDeleteSessionDialog({ session, busy, onCancel, onConfirm }) {
    const cancelRef = useRef(null)
    const confirmRef = useRef(null)
    const rounds = Array.isArray(session.rounds) ? session.rounds.length : 0
    const description = rounds
      ? `会话「${session.title}」及其中 ${rounds} 轮对话记录将被永久删除，此操作无法撤销。`
      : `会话「${session.title}」将被永久删除，此操作无法撤销。`

    useEffect(() => {
      cancelRef.current?.focus()
    }, [])

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!busy) onCancel()
      }
      document.addEventListener('keydown', onKeyDown, true)
      return () => document.removeEventListener('keydown', onKeyDown, true)
    }, [busy, onCancel])

    const trapTab = (event) => {
      if (event.key !== 'Tab') return
      const buttons = [confirmRef.current, cancelRef.current].filter(Boolean)
      if (!buttons.length) return
      event.preventDefault()
      const index = buttons.indexOf(document.activeElement)
      const next = event.shiftKey
        ? (index <= 0 ? buttons.length - 1 : index - 1)
        : (index < 0 || index >= buttons.length - 1 ? 0 : index + 1)
      buttons[next]?.focus()
    }

    return h('div', { className: 'rtn-legacy-ui rtn-delete-session-shell' },
      h('div', {
        className: 'rtn-delete-session-overlay',
        role: 'presentation',
        onClick: (event) => {
          if (event.target === event.currentTarget && !busy) onCancel()
        },
      },
        h('div', {
          className: 'rtn-delete-session-card',
          role: 'alertdialog',
          'aria-modal': 'true',
          'aria-labelledby': 'rtn-delete-session-title',
          'aria-describedby': 'rtn-delete-session-desc',
          onKeyDown: trapTab,
        },
          h('h2', { id: 'rtn-delete-session-title', className: 'rtn-delete-session-title' }, '删除会话？'),
          h('p', { id: 'rtn-delete-session-desc', className: 'rtn-delete-session-desc' }, description),
          h('button', {
            ref: confirmRef,
            type: 'button',
            className: 'rtn-delete-session-danger',
            disabled: busy,
            onClick: onConfirm,
          }, '删除会话'),
          h('button', {
            ref: cancelRef,
            type: 'button',
            className: 'rtn-delete-session-cancel',
            disabled: busy,
            onClick: onCancel,
          }, '取消'),
        ),
      ),
    )
  }

  function SettingsPanel({ providers, onClose, onProvidersChange }) {
    const toDraft = (provider) => ({
      id: provider.id,
      label: provider.label || '',
      endpoint: provider.endpoint || '',
      model: provider.model || '',
      color: provider.color || '',
      hasKey: provider.hasKey === true,
      keyInput: '',
    })
    const emptyNew = () => ({ label: '', endpoint: '', model: '', keyInput: '' })
    const [rows, setRows] = useState(() => providers.map(toDraft))
    const [newRow, setNewRow] = useState(emptyNew)
    const [savingId, setSavingId] = useState('')
    const [error, setError] = useState('')

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key === 'Escape') onClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [onClose])

    const patchRow = (id, field, value) => {
      setRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: value } : row)))
    }
    const applyResult = (result) => {
      if (!result || !Array.isArray(result.providers)) return
      onProvidersChange(result.providers)
      setRows(result.providers.map(toDraft))
    }
    const saveRow = async (id) => {
      const row = rows.find((item) => item.id === id)
      if (!row) return
      if (!row.label.trim() || !row.endpoint.trim() || !row.model.trim()) {
        setError('名称、接口地址和模型名都不能为空')
        return
      }
      setSavingId(id)
      setError('')
      try {
        const result = await requestJson('/api/providers/update', {
          id,
          label: row.label.trim(),
          endpoint: row.endpoint.trim(),
          model: row.model.trim(),
          ...(row.keyInput.trim() ? { key: row.keyInput.trim() } : {}),
        })
        applyResult(result)
      } catch (err) {
        setError(err.message)
      } finally {
        setSavingId('')
      }
    }
    const addSeat = async () => {
      if (!newRow.label.trim() || !newRow.endpoint.trim() || !newRow.model.trim()) {
        setError('添加 API 需要名称、接口地址和模型名')
        return
      }
      setSavingId('new')
      setError('')
      try {
        const result = await requestJson('/api/providers/add', {
          label: newRow.label.trim(),
          endpoint: newRow.endpoint.trim(),
          model: newRow.model.trim(),
          ...(newRow.keyInput.trim() ? { key: newRow.keyInput.trim() } : {}),
        })
        applyResult(result)
        setNewRow(emptyNew())
      } catch (err) {
        setError(err.message)
      } finally {
        setSavingId('')
      }
    }
    const removeSeat = async (row) => {
      if (!window.confirm(`删除 API 座位「${row.label || row.id}」？它会从所有课题组中消失。`)) return
      setSavingId(row.id)
      setError('')
      try {
        const result = await requestJson('/api/providers/remove', { id: row.id })
        applyResult(result)
      } catch (err) {
        setError(err.message)
      } finally {
        setSavingId('')
      }
    }

    const head = h('div', { className: 'rtn-dialog-head' },
      h('div', { className: 'rtn-dialog-heading' },
        h('h2', { className: 'rtn-dialog-title' }, 'API 设置'),
        h('p', { className: 'rtn-dialog-sub' }, 'Key 只保存在本机，不会回显；留空表示不修改。删除座位后，已有会话会自动忽略它；新座位不会自动加入已有会话。'),
      ),
      h('div', { className: 'rtn-dialog-tools' },
        h('button', {
          type: 'button',
          className: 'rtn-icon-button',
          'aria-label': '关闭',
          title: '关闭',
          onClick: onClose,
        }, '×'),
      ),
    )

    const fields = (row, isNew) => h('div', { className: 'rtn-provider-fields' },
      h('label', { className: 'rtn-field' },
        h('span', null, '名称'),
        h('input', {
          className: 'rtn-field-input',
          value: row.label,
          maxLength: 40,
          placeholder: '例如 DeepSeek',
          disabled: savingId === row.id || savingId === 'new',
          onChange: (event) => (isNew ? setNewRow({ ...newRow, label: event.target.value }) : patchRow(row.id, 'label', event.target.value)),
        }),
      ),
      h('label', { className: 'rtn-field' },
        h('span', null, '模型'),
        h('input', {
          className: 'rtn-field-input',
          value: row.model,
          maxLength: 120,
          placeholder: '模型 id',
          disabled: savingId === row.id || savingId === 'new',
          onChange: (event) => (isNew ? setNewRow({ ...newRow, model: event.target.value }) : patchRow(row.id, 'model', event.target.value)),
        }),
      ),
      h('label', { className: 'rtn-field rtn-field-wide' },
        h('span', null, '接口地址'),
        h('input', {
          className: 'rtn-field-input',
          value: row.endpoint,
          maxLength: 400,
          placeholder: 'https://example.com/v1/chat/completions',
          disabled: savingId === row.id || savingId === 'new',
          onChange: (event) => (isNew ? setNewRow({ ...newRow, endpoint: event.target.value }) : patchRow(row.id, 'endpoint', event.target.value)),
        }),
      ),
      h('label', { className: 'rtn-field rtn-field-wide' },
        h('span', null, 'API Key'),
        h('input', {
          className: 'rtn-field-input',
          type: 'password',
          autoComplete: 'new-password',
          value: row.keyInput,
          maxLength: 500,
          placeholder: isNew
            ? '本地模型可留空'
            : (row.hasKey ? '已保存，留空不修改' : '未设置，可留空'),
          disabled: savingId === row.id || savingId === 'new',
          onChange: (event) => (isNew ? setNewRow({ ...newRow, keyInput: event.target.value }) : patchRow(row.id, 'keyInput', event.target.value)),
        }),
      ),
    )

    return h('div', { className: 'rtn-overlay' },
      h('div', { className: 'rtn-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'API 设置' },
        head,
        h('div', { className: 'rtn-settings-list' },
          ...rows.map((row) => h('section', { className: 'rtn-provider-card', key: row.id },
            h('div', { className: 'rtn-provider-head' },
              h('i', { className: 'rtn-dot', style: { background: row.color || undefined } }),
              h('strong', null, row.label || '未命名 API'),
              h('span', null, row.hasKey ? 'Key 已保存' : '未设置 Key'),
            ),
            fields(row, false),
            h('div', { className: 'rtn-provider-actions' },
              h('button', {
                type: 'button',
                className: 'rtn-button danger',
                disabled: savingId === row.id || savingId === 'new',
                onClick: () => removeSeat(row),
              }, '删除'),
              h('span', { className: 'rtn-dialog-spacer' }),
              h('button', {
                type: 'button',
                className: 'rtn-button primary',
                disabled: savingId === row.id || savingId === 'new',
                onClick: () => saveRow(row.id),
              }, savingId === row.id ? '保存中…' : '保存'),
            ),
          )),
          h('section', { className: 'rtn-provider-card rtn-provider-new' },
            h('div', { className: 'rtn-provider-head' },
              h('strong', null, '添加 API'),
              h('span', null, '保存后立即加入座位池'),
            ),
            fields(newRow, true),
            h('div', { className: 'rtn-provider-actions' },
              h('span', { className: 'rtn-dialog-spacer' }),
              h('button', {
                type: 'button',
                className: 'rtn-button primary',
                disabled: savingId === 'new',
                onClick: addSeat,
              }, savingId === 'new' ? '添加中…' : '添加 API'),
            ),
          ),
          error ? h('p', { className: 'rtn-form-error', role: 'alert' }, error) : null,
        ),
      ),
    )
  }

  /** Classic settings overlay, ported to React and using the legacy stylesheet. */
  function LegacySettingsPanel({ providers, onClose, onProvidersChange }) {
    const maxProviders = 17
    const toDraft = toProviderDraft
    const emptyDraft = () => ({
      id: '',
      label: '',
      endpoint: '',
      model: '',
      color: '',
      hasKey: false,
      keyHint: '',
      keyInput: '',
      draft: true,
    })
    const [rows, setRows] = useState(() => providers.map(toDraft))
    const [draft, setDraft] = useState(null)
    const [notes, setNotes] = useState({})
    const [models, setModels] = useState({})
    const [busyKey, setBusyKey] = useState('')
    const [dirty, setDirty] = useState(false)
    const [confirmClose, setConfirmClose] = useState(false)
    const [footNote, setFootNote] = useState('')

    const patchRow = (id, field, value) => {
      if (field === 'endpoint') {
        setRowNote(id, '')
        setModels((current) => ({ ...current, [id]: [] }))
      }
      setRows((current) => current.map((row) => (row.id === id ? { ...row, [field]: value } : row)))
      setDirty(true)
    }
    const patchDraft = (field, value) => {
      setDraft((current) => (current ? { ...current, [field]: value } : current))
      setDirty(true)
    }
    const friendlyError = (message) => {
      const raw = String(message || '')
      if (/\b401\b/.test(raw)) return `Key 没填或无效 —— ${raw}`
      if (/\b404\b/.test(raw) || /Invalid URL/i.test(raw)) return `接口地址可能少了 /chat/completions —— ${raw}`
      if (/\b403\b/.test(raw)) return `Key 没有权限或余额不足 —— ${raw}`
      return raw
    }
    const setRowNote = (key, text) => {
      setNotes((current) => ({ ...current, [key]: text || '' }))
    }

    const changedEndpoint = (row) => row.id && row.endpoint.trim() !== providers.find((provider) => provider.id === row.id)?.endpoint
    const saveRow = async (row, isDraft) => {
      if (busyKey) return
      const key = isDraft ? 'draft' : row.id
      if (!row.label.trim() || !row.endpoint.trim() || !row.model.trim()) {
        setRowNote(key, '名称、接口地址和模型名不能为空')
        return
      }
      setBusyKey(key)
      setRowNote(key, '')
      try {
        const payload = {
          label: row.label.trim(),
          endpoint: row.endpoint.trim(),
          model: row.model.trim(),
        }
        if (row.keyInput.trim()) payload.key = row.keyInput.trim()
        else if (!isDraft && changedEndpoint(row) && row.hasKey) {
          if (!window.confirm('更换接口后旧 Key 不会沿用。确认清空已保存的 Key 并修改接口？取消后可输入新 Key。')) return
          payload.key = ''
        }
        if (isDraft) {
          const data = await requestJson('/api/providers/add', payload)
          const added = (data.providers || []).find((provider) => provider.id === data.added)
          if (!added) {
            setRowNote('draft', '添加成功但没找到新座位，请关闭后重新打开设置')
            setFootNote('')
            return
          }
          const next = applyProviderSave(rows, draft, data.providers || [], { addedId: data.added })
          onProvidersChange(data.providers || [])
          setRows(next.rows)
          setDraft(next.draft)
          setDirty(providerHasPendingChanges(next.rows, next.draft, data.providers || []))
          setRowNote(added.id, '已添加')
        } else {
          const data = await requestJson('/api/providers/update', { id: row.id, ...payload })
          const next = applyProviderSave(rows, draft, data.providers || [], { updatedId: row.id })
          onProvidersChange(data.providers || [])
          setRows(next.rows)
          setDirty(providerHasPendingChanges(next.rows, next.draft, data.providers || []))
          setRowNote(row.id, '已保存')
        }
        setFootNote('')
      } catch (err) {
        setRowNote(key, friendlyError(err.message || '保存失败'))
      } finally {
        setBusyKey('')
      }
    }

    const removeRow = async (row, isDraft) => {
      if (busyKey) return
      const key = isDraft ? 'draft' : row.id
      if (isDraft) {
        setDraft(null)
        setNotes((current) => {
          const next = { ...current }
          delete next.draft
          return next
        })
        setDirty(providerHasPendingChanges(rows, null, providers))
        return
      }
      const message = `删除「${row.label}」？\n\n会同时删掉它的 API Key；历史对话里用到它的成员会失效，之后的对话不再包含它。`
      if (!window.confirm(message)) return
      setBusyKey(key)
      try {
        const data = await requestJson('/api/providers/remove', { id: row.id })
        const next = applyProviderRemove(rows, draft, row.id)
        onProvidersChange(data.providers || [])
        setRows(next.rows)
        setDirty(providerHasPendingChanges(next.rows, next.draft, data.providers || []))
        setFootNote('')
      } catch (err) {
        setFootNote(friendlyError(err.message || '删除失败'))
      } finally {
        setBusyKey('')
      }
    }

    const fetchModels = async (row, key) => {
      if (!row.endpoint.trim()) {
        setRowNote(key, '先填接口地址')
        return { ok: false, models: [] }
      }
      setRowNote(key, '拉取中…')
      try {
        const data = await requestJson('/api/models', {
          ...(row.id && !changedEndpoint(row) ? { id: row.id } : {}),
          endpoint: row.endpoint.trim(),
          key: row.keyInput.trim(),
        })
        if (!data || data.ok !== true) throw new Error((data && data.error) || '拉取失败')
        const list = Array.isArray(data.models) ? data.models : []
        setModels((current) => ({ ...current, [key]: list }))
        setRowNote(key, list.length
          ? `拉到 ${list.length} 个模型，点模型名可选`
          : '这个服务没列出模型，直接填模型名')
        return { ok: true, models: list }
      } catch (err) {
        setRowNote(key, `拉取失败：${friendlyError(err.message || '拉取失败')}。模型名可以直接填，不影响保存。`)
        return { ok: false, models: [] }
      }
    }

    const fetchRow = async (row, isDraft) => {
      if (busyKey) return
      const key = isDraft ? 'draft' : row.id
      setBusyKey(key)
      await fetchModels(row, key)
      setBusyKey('')
    }

    const fetchAll = async () => {
      if (busyKey) return
      const candidates = [
        ...rows.map((row) => ({ row, key: row.id })),
        ...(draft ? [{ row: draft, key: 'draft' }] : []),
      ].filter((item) => item.row.endpoint.trim())
      if (!candidates.length) {
        setFootNote('先填接口地址')
        return
      }
      setBusyKey('all')
      setFootNote(`正在拉取 ${candidates.length} 个座位…`)
      const results = await Promise.all(candidates.map((item) => fetchModels(item.row, item.key)))
      const okCount = results.filter((result) => result && result.ok).length
      const total = results.reduce((sum, result) => sum + (result && Array.isArray(result.models) ? result.models.length : 0), 0)
      setFootNote(`拉取完成：${okCount}/${candidates.length} 个成功，共 ${total} 个模型`)
      setBusyKey('')
    }

    const addDraft = () => {
      if (busyKey) return
      if (draft) return
      if (rows.length >= maxProviders) {
        setFootNote(`最多 ${maxProviders} 个 API，先删掉一个再添加`)
        return
      }
      setFootNote('')
      setDraft(emptyDraft())
    }

    const requestClose = () => {
      if (confirmClose) {
        setConfirmClose(false)
        return
      }
      if (dirty) {
        setConfirmClose(true)
        return
      }
      onClose()
    }

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        // This dialog sits above the onboarding tour. Do not let the same
        // Escape keydown bubble up and dismiss the paused tour as well.
        event.stopPropagation()
        requestClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [confirmClose, dirty, onClose])

    const rowNode = (row, isDraft) => {
      const key = isDraft ? 'draft' : row.id
      const listId = `models-${key}`
      const rowModels = Array.isArray(models[key]) ? models[key] : []
      const disabled = Boolean(busyKey)
      const keyPlaceholder = isDraft
        ? '粘贴 API Key（可留空）'
        : (row.hasKey && changedEndpoint(row) ? '请重新填写 Key，留空需确认清除'
          : (row.hasKey ? `已存 ${row.keyHint || '***'}，留空不改` : '粘贴 API Key'))
      const pendingKey = Boolean((row.keyInput && row.keyInput.trim()) || changedEndpoint(row))
      const pillText = isDraft ? '待添加' : (pendingKey ? '待保存' : (row.hasKey ? '已配置' : '未配置'))
      const pillOk = !isDraft && !pendingKey && row.hasKey
      return h('div', { className: 'seat', key },
        h('div', { className: 'seat-head' },
          h('i', { className: 'dot', style: { background: row.color || 'var(--accent)' } }),
          h('input', {
            type: 'text',
            className: 'label',
            value: row.label || '',
            placeholder: '名称，如 GPT',
            disabled,
            onChange: (event) => (isDraft ? patchDraft('label', event.target.value) : patchRow(row.id, 'label', event.target.value)),
          }),
          h('span', { className: `pill${pillOk ? ' ok' : ''}` }, pillText),
          h('button', {
            type: 'button',
            className: 'danger mini',
            disabled,
            onClick: () => removeRow(row, isDraft),
          }, isDraft ? '放弃' : '删除'),
        ),
        h('div', { className: 'seat-grid' },
          h('label', null, '接口地址',
            h('input', {
              type: 'text',
              value: row.endpoint || '',
              placeholder: 'https://…/v1/chat/completions',
              spellCheck: false,
              disabled,
              onChange: (event) => (isDraft ? patchDraft('endpoint', event.target.value) : patchRow(row.id, 'endpoint', event.target.value)),
            }),
          ),
          h('label', null, '模型名',
            h('span', { className: 'model-line' },
              h('input', {
                type: 'text',
                list: listId,
                value: row.model || '',
                placeholder: '模型名，如 gpt-4o-mini',
                spellCheck: false,
                disabled,
                onChange: (event) => (isDraft ? patchDraft('model', event.target.value) : patchRow(row.id, 'model', event.target.value)),
              }),
              h('button', {
                type: 'button',
                className: 'ghost mini',
                title: '按接口地址请求 /models，列出服务端支持的模型',
                disabled,
                onClick: () => fetchRow(row, isDraft),
              }, '拉取'),
              h('datalist', { id: listId },
                ...rowModels.map((id) => h('option', { key: id, value: id })),
              ),
            ),
          ),
          h('label', null, 'API Key',
            h('input', {
              type: 'password',
              value: row.keyInput || '',
              placeholder: keyPlaceholder,
              autoComplete: 'off',
              spellCheck: false,
              disabled,
              onChange: (event) => (isDraft ? patchDraft('keyInput', event.target.value) : patchRow(row.id, 'keyInput', event.target.value)),
            }),
          ),
        ),
        h('div', { className: 'seat-foot' },
          h('button', {
            type: 'button',
            className: 'primary mini',
            disabled,
            onClick: () => saveRow(row, isDraft),
          }, busyKey === key ? (isDraft ? '添加中…' : '保存中…') : (isDraft ? '保存并添加' : '保存')),
          h('span', { className: 'note' }, notes[key] || (changedEndpoint(row) && row.hasKey ? '接口已更换，请重填 Key 或确认清空。' : '')),
        ),
      )
    }

    const settingsView = h('div', {
      className: 'settings-overlay',
      onClick: (event) => {
        if (event.target === event.currentTarget) requestClose()
      },
    },
      h('div', {
        className: 'settings-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '设置',
      },
        h('aside', { className: 'settings-nav' },
          h('div', { className: 'settings-nav-head' },
            h('div', { className: 'settings-nav-title' }, '设置'),
            h('button', {
              type: 'button',
              className: 'settings-nav-close',
              title: '关闭设置',
              'aria-label': '关闭设置',
              onClick: requestClose,
            }, h(StarIcon, { name: 'close', className: 'rtn-icon-button-glyph' })),
          ),
          h('button', { type: 'button', className: 'settings-nav-item active' }, 'API 设置'),
        ),
        h('div', { className: 'settings-content' },
          h('div', null,
            h('div', { className: 'seats' },
              rows.map((row) => rowNode(row, false)),
              draft ? rowNode(draft, true) : null,
            ),
            h('div', { className: 'seats-foot' },
              h('button', {
                type: 'button',
                className: 'ghost',
                disabled: Boolean(busyKey) || Boolean(draft),
                title: draft ? '先填写并保存下面的待添加 API' : '加一个空白 API 行',
                onClick: addDraft,
              }, draft ? '先完成待添加的 API' : '添加 API'),
              h('button', { type: 'button', className: 'ghost', disabled: Boolean(busyKey), onClick: fetchAll },
                busyKey === 'all' ? '拉取中…' : '全部拉取模型',
              ),
              h('span', { className: 'note' }, `${rows.length + (draft ? 1 : 0)} / ${maxProviders}`),
              h('span', { className: 'note' }, footNote),
            ),
            h('p', { className: 'hint' },
              'Key 只写在本机 ',
              h('code', null, 'data/config.json'),
              '；接口地址填 OpenAI 兼容的 chat completions 地址，自建、中转、局域网都能用。模型名可以直接填，也可以点「拉取」从服务端列出来再选。',
            ),
          ),
        ),
      ),
    )

    const confirmView = confirmClose
      ? h('div', {
        className: 'modal',
        onClick: (event) => {
          if (event.target === event.currentTarget) setConfirmClose(false)
        },
      },
        h('div', {
          className: 'dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '设置还没保存',
        },
          h('div', { className: 'dialog-head' },
            h('h2', null, '设置还没保存'),
            h('button', {
              type: 'button',
              className: 'ghost mini',
              title: '关闭',
              onClick: () => setConfirmClose(false),
            }, '×'),
          ),
          h('div', { className: 'dialog-body' },
            h('p', { className: 'hint' }, '有设置还没保存，直接关闭会丢失这些修改。要放弃吗？'),
          ),
          h('div', { className: 'dialog-actions' },
            h('button', { type: 'button', className: 'ghost', onClick: () => setConfirmClose(false) }, '取消'),
            h('button', {
              type: 'button',
              className: 'primary',
              onClick: () => {
                setConfirmClose(false)
                onClose()
              },
            }, '放弃修改并关闭'),
          ),
        ),
      )
      : null

    return h('div', { className: 'rtn-legacy-ui' }, settingsView, confirmView)
  }

  function SeatPicker({ providers, cards, architecture, hostId, selectedIds, seatCards, pickerRef }) {
    const rootRef = useRef(null)
    const counterRef = useRef(null)

    useEffect(() => {
      const root = rootRef.current
      const counterRoot = counterRef.current
      if (!root) return undefined
      const picker = createDebateSeatPicker(providers, {
        architecture,
        hostId,
        selectedIds,
        cards,
        seatCards,
      }, assetBase)
      if (pickerRef) pickerRef.current = picker
      root.replaceChildren(picker.node)
      if (counterRoot) counterRoot.replaceChildren(picker.counter)
      return () => {
        if (pickerRef) pickerRef.current = null
        root.replaceChildren()
        if (counterRoot) counterRoot.replaceChildren()
      }
    }, [])

    return h(React.Fragment, null,
      h('div', { ref: rootRef }),
      h('div', { ref: counterRef }),
    )
  }

  function LegacyNewSessionDialog({ architecture, providers, cards, sessions, onCancel, onStart }) {
    const isDebate = architecture === 'peer'
    const defaultTitle = nextDefaultSessionTitle(sessions, architecture)
    const [title, setTitle] = useState(defaultTitle)
    const [error, setError] = useState('')
    const pickerRef = useRef(null)
    const titleRef = useRef(null)

    useEffect(() => {
      const input = titleRef.current
      if (!input) return
      input.focus()
      input.select()
    }, [])

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key === 'Escape') onCancel()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [onCancel])

    const start = () => {
      const picker = pickerRef.current
      if (!picker) {
        setError('座位图还没有准备好')
        return
      }
      const problem = picker.validate()
      if (problem) {
        setError(problem)
        return
      }
      onStart({
        title: title.trim() || defaultTitle,
        architecture,
        seatIds: picker.selected(),
        leadSeatId: isDebate ? '' : picker.hostId(),
        hostSeatId: isDebate ? picker.hostId() : '',
        seatCards: picker.seatCards(),
      })
    }

    return h('div', { className: 'rtn-legacy-ui' },
      h('div', {
        className: 'modal',
        onClick: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', {
          className: 'dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': isDebate ? '新建辩论会' : '新会话',
        },
          h('div', { className: 'dialog-head' },
            h('h2', null, isDebate ? '新建辩论会' : '新会话'),
            h('button', {
              type: 'button',
              className: 'ghost mini',
              title: '关闭',
              onClick: onCancel,
            }, '×'),
          ),
          h('div', { className: 'dialog-body' },
            h('label', { className: 'field' },
              h('span', null, isDebate ? '辩论会名' : '会话名'),
              h('input', {
                ref: titleRef,
                type: 'text',
                className: 'dialog-input',
                value: title,
                placeholder: isDebate ? '辩论会名' : '会话名',
                onChange: (event) => setTitle(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !isComposing(event)) {
                    event.preventDefault()
                    start()
                  }
                },
              }),
            ),
            h(SeatPicker, {
              providers,
              cards,
              architecture,
              hostId: providers[0]?.id || '',
              selectedIds: providers.map((row) => row.id),
              seatCards: {},
              pickerRef,
            }),
            h('div', { className: 'dialog-error' }, error),
          ),
          h('div', { className: 'dialog-actions' },
            h('button', { type: 'button', className: 'ghost', onClick: onCancel }, '取消'),
            h('button', { type: 'button', className: 'primary', onClick: start }, '开始'),
          ),
        ),
      ),
    )
  }

  function LegacyRenameDialog({ session, onCancel, onSave }) {
    const [title, setTitle] = useState(session.title || '')
    const [error, setError] = useState('')
    const inputRef = useRef(null)

    useEffect(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.select()
    }, [])

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key === 'Escape') onCancel()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [onCancel])

    const save = () => {
      const clean = title.trim().slice(0, 60)
      if (!clean) {
        setError('课题名不能为空')
        return
      }
      if (onSave(clean) === false) setError('保存失败')
    }

    return h('div', { className: 'rtn-legacy-ui' },
      h('div', {
        className: 'modal',
        onClick: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', {
          className: 'dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '重命名',
        },
          h('div', { className: 'dialog-head' },
            h('h2', null, '重命名'),
            h('button', {
              type: 'button',
              className: 'ghost mini',
              title: '关闭',
              onClick: onCancel,
            }, '×'),
          ),
          h('div', { className: 'dialog-body' },
            h('label', { className: 'field' },
              h('span', null, '课题名'),
              h('input', {
                ref: inputRef,
                type: 'text',
                className: 'dialog-input',
                value: title,
                maxLength: 60,
                placeholder: '课题名',
                onChange: (event) => setTitle(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter' && !isComposing(event)) {
                    event.preventDefault()
                    save()
                  }
                },
              }),
            ),
            h('div', { className: 'dialog-error' }, error),
          ),
          h('div', { className: 'dialog-actions' },
            h('button', { type: 'button', className: 'ghost', onClick: onCancel }, '取消'),
            h('button', { type: 'button', className: 'primary', onClick: save }, '保存'),
          ),
        ),
      ),
    )
  }

  function LegacySessionSettings({ session, providers, cards, onClose, onSave }) {
    const architecture = session.architecture === 'project' ? 'project' : 'peer'
    const maxMembers = memberLimitFor(architecture)
    const selectedIds = effectiveSeatIds(session, providers).slice(0, maxMembers)
    const initialSeatCards = session.seatCards && typeof session.seatCards === 'object'
      ? { ...session.seatCards }
      : {}
    const initialHostId = architecture === 'project'
      ? (selectedIds.includes(session.leadSeatId) ? session.leadSeatId : (selectedIds[0] || ''))
      : (session.hostSeatId || '')
    const pickerRef = useRef(null)
    const [error, setError] = useState('')

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key === 'Escape') onClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [onClose])

    const save = () => {
      const picker = pickerRef.current
      if (!picker) {
        setError('座位图还没有准备好')
        return
      }
      const problem = picker.validate()
      if (problem) {
        setError(problem)
        return
      }
      const patch = {
        seatIds: picker.selected(),
        seatCards: picker.seatCards(),
      }
      if (architecture === 'project') {
        patch.leadSeatId = picker.hostId()
      } else {
        patch.hostSeatId = picker.hostId()
        patch.leadSeatId = ''
        patch.answerStyle = 'concise'
      }
      if (onSave(patch) === false) {
        setError('保存失败')
        return
      }
      onClose()
    }

    return h('div', { className: 'rtn-legacy-ui' },
      h('div', {
        className: 'modal',
        onClick: (event) => {
          if (event.target === event.currentTarget) onClose()
        },
      },
        h('div', {
          className: 'dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '对话设置',
        },
          h('div', { className: 'dialog-head' },
            h('h2', null, '对话设置'),
            h('button', {
              type: 'button',
              className: 'ghost mini',
              title: '关闭',
              onClick: onClose,
            }, '×'),
          ),
          h('div', { className: 'dialog-body' },
            h('div', { className: 'field' },
              h('span', null, `入座成员（最多 ${maxMembers} 位）`),
              h(SeatPicker, {
                providers,
                cards,
                architecture,
                hostId: initialHostId,
                selectedIds,
                seatCards: initialSeatCards,
                pickerRef,
              }),
            ),
            h('div', { className: 'dialog-error' }, error),
          ),
          h('div', { className: 'dialog-actions' },
            h('button', { type: 'button', className: 'ghost', onClick: onClose }, '取消'),
            h('button', { type: 'button', className: 'primary', onClick: save }, '保存'),
          ),
        ),
      ),
    )
  }

  function SessionSettings({ session, providers, cards, onClose, onSave }) {
    const architecture = session.architecture === 'project' ? 'project' : 'peer'
    const maxMembers = memberLimitFor(architecture)
    const initialSeatIds = effectiveSeatIds(session, providers).slice(0, maxMembers)
    const initialMap = session.seatCards && typeof session.seatCards === 'object' ? session.seatCards : {}
    const initialCards = {}
    for (const seatId of initialSeatIds) {
      const cardId = initialMap[seatId]
      if (cardId && cards.some((card) => card.id === cardId)) initialCards[seatId] = cardId
    }
    const [title, setTitle] = useState(session.title || '')
    const [selectedIds, setSelectedIds] = useState(initialSeatIds)
    const [leadId, setLeadId] = useState(() => (
      architecture === 'project'
        ? (initialSeatIds.includes(session.leadSeatId) ? session.leadSeatId : (initialSeatIds[0] || ''))
        : ''
    ))
    const [hostId, setHostId] = useState(() => (
      architecture === 'peer'
        ? (initialSeatIds.includes(session.hostSeatId)
          ? session.hostSeatId
          : (initialSeatIds.length >= 3 ? initialSeatIds[0] : ''))
        : ''
    ))
    const [seatCards, setSeatCards] = useState(initialCards)
    const [addId, setAddId] = useState('')
    const [error, setError] = useState('')

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key === 'Escape') onClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [onClose])

    useEffect(() => {
      if (architecture === 'project') {
        if (!selectedIds.includes(leadId)) setLeadId(selectedIds[0] || '')
        return
      }
      const nextHost = selectedIds.length >= 3
        ? (selectedIds.includes(hostId) ? hostId : selectedIds[0])
        : ''
      if (nextHost !== hostId) setHostId(nextHost)
    }, [selectedIds, leadId, hostId, architecture])

    const selectedSeats = selectedIds
      .map((id) => providers.find((provider) => provider.id === id))
      .filter(Boolean)
    const selectedSet = new Set(selectedIds)
    const addable = providers.filter((provider) => !selectedSet.has(provider.id))
    const atMax = selectedIds.length >= maxMembers

    const addSeat = () => {
      if (!addId || atMax) return
      setSelectedIds([...selectedIds, addId])
      setAddId('')
      setError('')
    }
    const removeSeat = (id) => {
      const rest = selectedIds.filter((item) => item !== id)
      setSelectedIds(rest)
      setSeatCards((current) => {
        if (!(id in current)) return current
        const next = { ...current }
        delete next[id]
        return next
      })
      if (id === leadId) setLeadId(rest[0] || '')
      if (id === hostId) setHostId(rest.length >= 3 ? rest[0] : '')
      setError('')
    }
    const bindCard = (seatId, cardId) => {
      setSeatCards((current) => {
        const next = { ...current }
        if (cardId) next[seatId] = cardId
        else delete next[seatId]
        return next
      })
    }
    const save = () => {
      const cleanTitle = title.trim()
      if (!cleanTitle) {
        setError('请填写会话名')
        return
      }
      if (architecture === 'project') {
        if (!selectedIds.length) {
          setError('至少安排一位成员')
          return
        }
        if (!leadId || !selectedIds.includes(leadId)) {
          setError('主管空缺')
          return
        }
      } else {
        if (selectedIds.length < 3) {
          setError('辩论会至少需要两位成员和一位主持人')
          return
        }
        if (!hostId || !selectedIds.includes(hostId)) {
          setError('主持人空缺')
          return
        }
      }
      const nextCards = {}
      for (const [seatId, cardId] of Object.entries(seatCards)) {
        if (selectedIds.includes(seatId) && cards.some((card) => card.id === cardId)) {
          nextCards[seatId] = cardId
        }
      }
      const patch = { title: cleanTitle, seatIds: selectedIds.slice(), seatCards: nextCards }
      if (architecture === 'project') patch.leadSeatId = leadId
      else patch.hostSeatId = hostId
      const ok = onSave(patch)
      if (ok === false) {
        setError('保存失败')
        return
      }
      onClose()
    }

    const cardSelect = (seat) => h('select', {
      className: 'rtn-select',
      value: seatCards[seat.id] || '',
      title: '为这个座位绑定一张成员卡',
      'aria-label': `${seat.label} 的成员卡`,
      onChange: (event) => bindCard(seat.id, event.target.value),
    },
      h('option', { value: '' }, cards.length ? '未绑定' : '没有成员卡'),
      ...cards.map((card) => h('option', { key: card.id, value: card.id }, card.name)),
    )

    const head = h('div', { className: 'rtn-dialog-head' },
      h('div', { className: 'rtn-dialog-heading' },
        h('h2', { className: 'rtn-dialog-title' }, '对话设置'),
        h('p', { className: 'rtn-dialog-sub' }, '调整成员、主管或主持人，并把成员卡绑定到座位上。成员卡技能会在下一轮生效。'),
      ),
      h('div', { className: 'rtn-dialog-tools' },
        h('button', {
          type: 'button',
          className: 'rtn-icon-button',
          'aria-label': '关闭',
          title: '关闭',
          onClick: onClose,
        }, '×'),
      ),
    )

    const body = h('div', { className: 'rtn-session-body' },
      h('label', { className: 'rtn-field' },
        h('span', null, '会话名'),
        h('input', {
          className: 'rtn-field-input',
          value: title,
          maxLength: 120,
          onChange: (event) => setTitle(event.target.value),
        }),
      ),
      architecture === 'project'
        ? h('label', { className: 'rtn-field' },
          h('span', null, '主管'),
          h('select', {
            className: 'rtn-select',
            value: leadId,
            onChange: (event) => setLeadId(event.target.value),
          }, ...selectedSeats.map((seat) => h('option', { key: seat.id, value: seat.id }, seat.label || seat.id))),
        )
        : (selectedIds.length >= 3
          ? h('label', { className: 'rtn-field' },
            h('span', null, '主持人'),
            h('select', {
              className: 'rtn-select',
              value: hostId,
              onChange: (event) => setHostId(event.target.value),
            }, ...selectedSeats.map((seat) => h('option', { key: seat.id, value: seat.id }, seat.label || seat.id))),
          )
          : h('div', { className: 'rtn-note' }, '辩论会需要一位主持人和至少两位成员。')),
      h('div', { className: 'rtn-session-section' },
        h('div', { className: 'rtn-session-section-head' },
          h('span', null, '入座成员'),
          h('span', null, `已入座 ${selectedIds.length} / ${maxMembers} 位`),
        ),
        h('div', { className: 'rtn-session-rows' },
          ...selectedSeats.map((seat) => h('div', { className: 'rtn-seat-row', key: seat.id },
            h('i', { className: 'rtn-dot', style: { background: seat.color || undefined } }),
            h('div', { className: 'rtn-seat-info' },
              h('strong', null, seat.label || seat.id),
              h('small', null, seat.model || '模型未知'),
            ),
            cardSelect(seat),
            h('button', {
              type: 'button',
              className: 'rtn-seat-remove',
              title: `把 ${seat.label || seat.id} 移出`,
              'aria-label': `移出 ${seat.label || seat.id}`,
              onClick: () => removeSeat(seat.id),
            }, '×'),
          )),
        ),
        atMax
          ? h('div', { className: 'rtn-note' }, `已入座 ${selectedIds.length} / ${maxMembers} 位`)
          : (addable.length
            ? h('div', { className: 'rtn-seat-add' },
              h('select', {
                className: 'rtn-select',
                value: addId,
                onChange: (event) => setAddId(event.target.value),
              },
                h('option', { value: '' }, '从 API 座位池添加成员'),
                ...addable.map((seat) => h('option', { key: seat.id, value: seat.id }, `${seat.label || seat.id} · ${seat.model || '模型未知'}`)),
              ),
              h('button', {
                type: 'button',
                className: 'rtn-button',
                disabled: !addId,
                onClick: addSeat,
              }, '加入'),
            )
            : h('div', { className: 'rtn-note' }, '没有更多可入座的 API 座位。')),
      ),
      error ? h('p', { className: 'rtn-form-error', role: 'alert' }, error) : null,
      h('div', { className: 'rtn-dialog-actions' },
        h('span', { className: 'rtn-dialog-spacer' }),
        h('button', { type: 'button', className: 'rtn-button', onClick: onClose }, '取消'),
        h('button', { type: 'button', className: 'rtn-button primary', onClick: save }, '保存'),
      ),
    )

    return h('div', { className: 'rtn-overlay' },
      h('div', { className: 'rtn-dialog rtn-session-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': '对话设置' },
        head,
        body,
      ),
    )
  }

  function TaskRow({ task }) {
    const [open, setOpen] = useState(false)
    const failed = task.ok === false || task.status === 'error'
    const running = task.status === 'running'
    const statusText = failed
      ? '失败'
      : running
        ? '进行中'
        : task.status === 'done'
          ? '完成'
          : task.status === 'pending'
            ? '等待'
            : '处理中'
    return h('div', { className: `rtn-task${failed ? ' failed' : ''}` },
      h('button', {
        type: 'button',
        className: 'rtn-task-head',
        title: [task.workerLabel, task.workerModel].filter(Boolean).join(' / '),
        'aria-expanded': open,
        onClick: () => setOpen((value) => !value),
      },
        h('i', { className: 'rtn-task-dot', style: { background: task.workerColor || undefined } }),
        h('span', { className: 'rtn-task-title' }, task.title || '子任务'),
        h('span', { className: 'rtn-task-worker' }, task.workerLabel || '成员'),
        h('span', { className: `rtn-task-status${failed ? ' failed' : ''}${running ? ' running' : ''}` }, statusText),
        h('span', { className: 'rtn-task-chevron' }, open ? '收起' : '展开'),
      ),
      open
        ? h('div', { className: 'rtn-task-detail' },
          task.brief ? h('p', { className: 'rtn-task-meta' }, `任务：${task.brief}`) : null,
          task.acceptance ? h('p', { className: 'rtn-task-meta' }, `验收：${task.acceptance}`) : null,
          task.feedback ? h('p', { className: 'rtn-task-meta' }, `返工反馈：${task.feedback}`) : null,
          task.verdict
            ? h('p', { className: 'rtn-task-meta' }, `验收结果：${task.verdict.pass ? '通过' : '需补做'}${task.verdict.feedback ? ` — ${task.verdict.feedback}` : ''}`)
            : null,
          failed && task.error ? h('p', { className: 'rtn-task-meta rtn-task-error' }, `错误：${task.error}`) : null,
          h('div', { className: 'rtn-task-body' },
            task.text
              ? h(Markdown, { text: task.text })
              : (failed ? (task.error || '任务失败') : (running ? '正在执行…' : '还没有输出')),
          ),
        )
        : null,
    )
  }

  function ProjectTrace({ project }) {
    const tasks = Array.isArray(project.tasks) ? project.tasks : []
    const phase = project.phase
    const [open, setOpen] = useState(() => Boolean(phase && phase !== 'done'))

    useEffect(() => {
      if (phase === 'done') setOpen(false)
    }, [phase])

    if (!tasks.length) return null
    const done = tasks.filter((task) => task.status === 'done' && task.ok !== false).length
    const failed = tasks.filter((task) => task.ok === false || task.status === 'error').length
    const running = tasks.filter((task) => task.status === 'running').length
    const phaseText = {
      planning: '主管正在规划',
      executing: '成员正在执行',
      verifying: '主管正在验收',
      synthesizing: '主管正在汇总',
    }[phase] || ''
    const summary = [
      `${done}/${tasks.length} 项完成`,
      running ? `${running} 项进行中` : '',
      failed ? `${failed} 项失败` : '',
      phaseText,
    ].filter(Boolean).join(' · ')

    return h('div', { className: 'rtn-trace' },
      h('button', {
        type: 'button',
        className: 'rtn-trace-head',
        'aria-expanded': open,
        onClick: () => setOpen((value) => !value),
      },
        h('span', { className: 'rtn-trace-title' }, '小组过程'),
        h('span', { className: 'rtn-trace-summary' }, summary),
        h('span', { className: 'rtn-trace-toggle' }, open ? '收起' : '展开'),
      ),
      open
        ? h('div', { className: 'rtn-trace-body' },
          ...tasks.map((task, index) => h(TaskRow, { key: task.id || `task-${index}`, task })),
          project.verifyRounds
            ? h('p', { className: 'rtn-task-meta' }, `主管已验收 ${project.verifyRounds} 轮。`)
            : null,
        )
        : null,
    )
  }

  function projectPhaseText(project) {
    if (!project) return ''
    if (project.stopped) return '已停止'
    if (project.aborted) return '已中止'
    if (project.direct) return '主管直接回答'
    if (project.gate) return '等待你的确认'
    if (project.phase === 'done') return '已完成'
    if (project.phase === 'synthesizing') return '主管汇总中'
    if (project.phase === 'verifying') return '主管校验中'
    const tasks = Array.isArray(project.tasks) ? project.tasks : []
    if (!tasks.length) return '主管拆解中'
    const done = tasks.filter((task) => task.status === 'done' || task.status === 'error').length
    const active = tasks.filter((task) => task.status === 'running').length
    return `执行中 ${done}/${tasks.length}${active ? ` · ${active} 人执行中` : ''}`
  }

  function projectTraceEntries(project, options = {}) {
    const withText = options.withText !== false
    const collapsible = options.collapsible === true
    const tasks = Array.isArray(project && project.tasks) ? project.tasks : []
    const final = project && project.final
    const entries = []
    const push = (entry) => entries.push({
      color: '',
      pulse: false,
      label: '',
      task: '',
      status: '',
      detail: '',
      failed: false,
      collapsible,
      ...entry,
    })
    if (project && project.direct) {
      push({
        label: '主管',
        task: '直接回答（判断为简单问题，未拆任务）',
        status: '完成',
        detail: withText && final ? final.text : '',
      })
      return entries
    }
    if (!tasks.length) {
      push({ pulse: true, label: '主管', task: '正在拆解任务…' })
    }
    for (const [index, task] of tasks.entries()) {
      const failed = task.status === 'error' || task.ok === false
      const running = task.status === 'running'
      const verdictText = task.verdict ? (task.verdict.pass ? '已通过' : '需返工') : ''
      const timeText = task.ms ? seconds(task.ms) : ''
      const reassignLabel = taskReassignLabel(task)
      const status = running
        ? `执行中…${task.attempts > 1 ? `（第 ${task.attempts} 次${task.retrying ? '·重试' : ''}）` : ''}`
        : failed ? '失败'
          : task.status === 'pending'
            ? (task.retry
              ? retryDelayText(task.retry)
              : task.reassign
                ? `${reassignLabel} · 等待`
                : (task.verdict && task.verdict.pass === false ? '未通过（需返工）' : task.feedback ? '等待返工' : '等待'))
            : [verdictText, timeText].filter(Boolean).join(' · ') || '完成'
      const detail = [
        task.reassign
          ? `【${reassignLabel}】${task.reassign.fromWorkerLabel || task.reassignedFrom || '原成员'} → ${task.reassign.toWorkerLabel || task.workerLabel || '新成员'}：${task.reassign.reason || (task.reassign.actor === 'lead' ? '由主管接管' : '由主管改派')}`
          : '',
        task.retry
          ? `【等待重试】第 ${task.retry.attempt || (Number(task.attempts) || 1) + 1} 次尝试 · ${retryDelayText(task.retry)}${task.retry.error ? ` · ${task.retry.error}` : ''}`
          : '',
        task.memberFailure
          ? `【成员失败】${task.memberFailure.workerLabel || task.memberFailure.workerId || '成员'}${task.memberFailure.workerModel ? `（${task.memberFailure.workerModel}）` : ''}${task.memberFailure.errorKind ? ` · ${task.memberFailure.errorKind}` : ''}${task.memberFailure.error ? ` · ${task.memberFailure.error}` : ''}`
          : '',
        failed ? (task.error || '失败') : (task.text || ''),
        task.feedback ? `【主管反馈】${task.feedback}` : '',
      ].filter(Boolean).join('\n\n')
      push({
        key: task.id || `task-${index}`,
        color: task.workerColor || '',
        pulse: running,
        label: task.workerLabel || task.workerId || '成员',
        task: `${task.title || '子任务'}${task.deliverable === 'file' ? ' · 文件' : ''}`,
        status,
        detail: withText ? detail : '',
        failed,
      })
    }
    const memberFailures = Array.isArray(project && project.memberFailures) ? project.memberFailures : []
    for (const [index, failure] of memberFailures.entries()) {
      push({
        key: `member-failure-${index}`,
        label: failure.workerLabel || failure.workerId || '成员',
        task: `成员失败${failure.taskTitle ? ` · ${failure.taskTitle}` : ''}`,
        status: '失败',
        detail: withText
          ? [
            failure.errorKind ? `错误类型：${failure.errorKind}` : '',
            failure.error || '执行失败',
            failure.failedMembers && failure.failedMembers.length
              ? `已失败成员：${failure.failedMembers.join('、')}`
              : '',
          ].filter(Boolean).join('\n')
          : '',
        failed: true,
      })
    }
    if (project && project.verifyRounds) {
      push({
        label: '主管',
        task: '验收裁决',
        status: `${project.verifyRounds} 轮`,
        detail: withText ? tasks
          .filter((task) => task.verdict && task.verdict.pass === false)
          .map((task) => `「${task.title}」需返工：${task.verdict.feedback}`)
          .join('\n') : '',
      })
    }
    if (final || (project && project.phase === 'synthesizing')) {
      const running = !final || final.status === 'running'
      const failed = final && final.ok === false
      const stopped = Boolean(project && (project.stopped || (final && final.stopped)))
      push({
        pulse: running,
        label: '主管',
        task: '汇总裁决',
        status: running ? '汇总中…' : stopped ? '已停止' : failed ? '失败' : seconds(final.ms),
        detail: withText && !running && !failed && final.text ? final.text : (withText && stopped && final && final.text ? final.text : ''),
        failed,
      })
    }
    return entries
  }

  function peerTraceEntries(round, options = {}) {
    const collapsible = options.collapsible !== false
    const answers = Array.isArray(round && round.answers) ? round.answers : []
    const entries = answers.map((answer) => {
      const stopped = answer.aborted === true || answer.stopped === true || answer.errorKind === 'aborted'
      return {
        key: answer.id,
        color: answer.color || '',
        label: answer.label || answer.id || '成员',
        task: stopped ? '回答（已停止）' : answer.ok ? '回答' : '失败',
        status: stopped ? '已停止' : answer.ok ? seconds(answer.ms) : '失败',
        detail: answer.text || (stopped ? '已停止' : (answer.error || '失败')),
        collapsible,
        failed: !answer.ok && !stopped,
      }
    })
    const host = round && round.host
    if (host) {
      const stopped = host.aborted === true || host.stopped === true || host.errorKind === 'aborted'
      entries.push({
        key: `${host.id || 'host'}-host`,
        color: host.color || '',
        label: host.label || host.id || '主持人',
        task: stopped ? '主持人汇总（已停止）' : host.ok ? '主持人汇总' : '主持人失败',
        status: stopped ? '已停止' : host.ok ? seconds(host.ms) : '失败',
        detail: host.text || (stopped ? '已停止' : (host.error || '失败')),
        collapsible,
        failed: !host.ok && !stopped,
      })
    }
    if (!entries.length) {
      entries.push({
        key: 'empty',
        label: '成员',
        task: '没有回答',
        status: '',
        detail: '',
        collapsible,
      })
    }
    return entries
  }

  function LegacyTraceRow({
    color = '',
    pulse = false,
    label = '',
    task = '',
    status = '',
    detail = '',
    collapsible = false,
    failed = false,
  }) {
    const [open, setOpen] = useState(false)
    const clickable = collapsible && Boolean(detail)
    return h('div', {
      className: `project-trace-row${pulse ? ' active' : ''}${failed ? ' failed' : ''}${clickable ? ' clickable' : ''}`,
      role: clickable ? 'button' : undefined,
      tabIndex: clickable ? 0 : undefined,
      onClick: clickable ? () => setOpen((value) => !value) : undefined,
      onKeyDown: clickable
        ? (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            setOpen((value) => !value)
          }
        }
        : undefined,
    },
      h('i', { className: `dot${pulse ? ' pulse' : ''}`, style: { background: color || 'var(--accent)' } }),
      h('span', { className: 'project-trace-label' }, label),
      h('span', { className: 'project-trace-task' }, task),
      h('span', { className: 'project-trace-status' }, status),
      clickable ? h('span', { className: 'project-trace-caret-toggle' }, open ? '▾' : '▸') : null,
      detail
        ? h('div', { className: 'project-trace-text', hidden: clickable && !open },
          h(Markdown, { text: detail }),
        )
        : null,
    )
  }

  function LegacyProjectPlan({ project }) {
    const tasks = Array.isArray(project && project.tasks) ? project.tasks : []
    return h('div', { className: 'project-plan' },
      h('div', { className: 'project-plan-title' },
        h('span', null, '任务计划'),
        h('span', { className: 'note' },
          project && project.fallback
            ? '主管没给出结构化计划，按单任务执行'
            : `主管：${(project && project.leadLabel) || '—'}`,
        ),
      ),
      ...tasks.map((task, index) => h('div', { className: 'project-plan-item', key: task.id || `plan-${index}` },
        h('i', { className: 'dot', style: { background: task.workerColor || 'var(--accent)' } }),
        h('span', { className: 'project-plan-task' }, task.title || '子任务'),
        h('span', { className: 'note' }, task.workerLabel || ''),
      )),
    )
  }

  function LegacyTracePanel({ session, rows, style }) {
    const rounds = session && Array.isArray(session.rounds) ? session.rounds : []
    const memoryCount = session && Array.isArray(session.memories) ? session.memories.length : 0
    return h('div', { className: 'rtn-legacy-ui rtn-legacy-inline' },
      h('div', {
        className: 'trace-panel',
        style,
        role: 'dialog',
        'aria-label': '执行轨迹',
      },
        h('div', { className: 'trace-panel-head' },
          h('strong', null, '执行轨迹'),
          h('span', { className: 'note' }, `每一轮的过程与产出 · 记忆 ${memoryCount} 条`),
        ),
        ...rounds.slice().reverse().map((round, reverseIndex) => {
          const index = rounds.length - 1 - reverseIndex
          const isProject = Boolean(round.project)
          const answers = Array.isArray(round.answers) ? round.answers : []
          const seatCount = answers.length + (round.host ? 1 : 0)
          const status = isProject
            ? projectPhaseText(round.project)
            : seatCount
              ? `${seatCount} 位成员 · 已完成`
              : '进行中'
          const entries = isProject
            ? projectTraceEntries(round.project, { collapsible: true })
            : peerTraceEntries(round, { collapsible: true })
          return h('div', { className: 'trace-round', key: round.runId || `trace-round-${index}` },
            h('div', { className: 'trace-round-head' },
              h('span', null, `第 ${index + 1} 轮`),
              h('span', { className: 'note' }, status),
            ),
            round.content ? h('div', { className: 'trace-round-question' }, round.content) : null,
            isProject ? h(LegacyProjectPlan, { project: round.project }) : null,
            h('div', { className: 'project-trace-body' },
              ...entries.map((entry, entryIndex) => h(LegacyTraceRow, {
                key: entry.key || `row-${entryIndex}`,
                ...entry,
              })),
            ),
          )
        }),
      ),
    )
  }

  function SessionSearchDialog({ sessions, rows, onClose, onSelect }) {
    const [query, setQuery] = useState('')
    const inputRef = useRef(null)
    const matches = useMemo(
      () => sessions.filter((session) => sessionMatches(session, query)),
      [sessions, query],
    )

    useEffect(() => {
      inputRef.current?.focus()
    }, [])

    useEffect(() => {
      const onKeyDown = (event) => {
        if (event.key === 'Escape') onClose()
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [onClose])

    const choose = (session) => {
      onSelect(session.id)
      onClose()
    }

    return h('div', {
      className: 'rtn-overlay',
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose()
      },
    },
      h('div', {
        className: 'rtn-dialog rtn-search-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '搜索对话',
      },
        h('div', { className: 'rtn-dialog-head' },
          h('div', { className: 'rtn-dialog-heading' },
            h('h3', { className: 'rtn-dialog-title' }, '搜索对话'),
            h('p', { className: 'rtn-dialog-sub' }, '按课题名、问题或已有回答内容查找。'),
          ),
          h('button', {
            type: 'button',
            className: 'rtn-icon-button',
            title: '关闭',
            'aria-label': '关闭',
            onClick: onClose,
          }, h(StarIcon, { name: 'close', className: 'rtn-icon-button-glyph' })),
        ),
        h('div', { className: 'rtn-search-body' },
          h('input', {
            ref: inputRef,
            type: 'search',
            className: 'rtn-search-input',
            placeholder: '搜索课题名或对话内容…',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              if (matches[0]) choose(matches[0])
            },
          }),
          h('div', { className: 'rtn-search-results' },
            matches.length
              ? matches.map((item) => h('button', {
                type: 'button',
                className: 'rtn-search-result',
                key: item.id,
                onClick: () => choose(item),
              },
                h('span', { className: 'rtn-search-result-title' }, item.title || '未命名课题组'),
                h('span', { className: 'rtn-search-result-meta' },
                  `${item.architecture === 'peer' ? '辩论会' : '项目组'} · ${sessionSummary(item, rows)}`,
                ),
              ))
              : h('p', { className: 'rtn-search-empty' }, query ? '没有匹配的对话' : '输入关键词开始搜索'),
          ),
        ),
      ),
    )
  }

  function NativeApp() {
    const initialRef = useRef(null)
    if (!initialRef.current) initialRef.current = readInitialSessions()
    const [sessions, setSessions] = useState(initialRef.current)
    const sessionsRef = useRef(initialRef.current)
    const [cards, setCards] = useState(() => loadCards(storage))
    const [skillCatalog, setSkillCatalog] = useState([])
    const [skillManagerOpen, setSkillManagerOpen] = useState(false)
    const [cardLibraryOpen, setCardLibraryOpen] = useState(false)
    const [settingsOpen, setSettingsOpen] = useState(false)
    // 0.2.28: the guide is a first-open-only welcome. A fresh install (no
    // `ai-roundtable:onboarding:v1=done` marker) opens it automatically once;
    // closing/skipping marks it seen. There is no settings/menu entry anymore.
    const [onboardingOpen, setOnboardingOpen] = useState(() => shouldShowOnboarding(storage))
    const [sessionSettingsOpen, setSessionSettingsOpen] = useState(false)
    const [createArchitecture, setCreateArchitecture] = useState('')
    const [sessionMenuId, setSessionMenuId] = useState('')
    const [topMenuOpen, setTopMenuOpen] = useState(false)
    const [deleteSessionId, setDeleteSessionId] = useState('')
    const [renameSessionId, setRenameSessionId] = useState('')
    const [gearMenuOpen, setGearMenuOpen] = useState(false)
    const [searchOpen, setSearchOpen] = useState(false)
    const [sidebarOpen, setSidebarOpen] = useState(() => readStored(SIDEBAR_KEY) !== 'closed')
    const [themeMode, setThemeMode] = useState(() => {
      const stored = readStored(THEME_KEY)
      return stored === 'dark' || stored === 'light' ? stored : ''
    })
    const [debatesOpen, setDebatesOpen] = useState(() => readStored(DEBATE_KEY) !== 'closed')
    const [providers, setProviders] = useState([])
    const [booted, setBooted] = useState(false)
    const [activeId, setActiveId] = useState(() => {
      const list = initialRef.current
      const wanted = readStored(ACTIVE_KEY)
      return list.some((session) => session.id === wanted) ? wanted : (list[0]?.id || '')
    })
    const activeIdRef = useRef(activeId)
    // Drafts live only for this mount. Late file reads always update the
    // original draft, even after changing sessions or deleting that draft.
    const drafts = useRef(new Map())
    const [, redrawDraft] = useState(0)
    const draft = draftFor(drafts.current, activeId)
    const { input, attachments, error } = draft
    const updateDraft = (patch) => {
      Object.assign(draft, patch)
      if (mounted.current && draft === drafts.current.get(activeIdRef.current)) redrawDraft((n) => n + 1)
    }
    const setInput = (input) => updateDraft({ input })
    const setAttachments = (next) => updateDraft({ attachments: typeof next === 'function' ? next(draft.attachments) : next })
    const setError = (error) => updateDraft({ error })
    const [dragActive, setDragActive] = useState(false)
    const [imagePreview, setImagePreview] = useState(null)
    const [historyActive, setHistoryActive] = useState(-1)
    const [historyHover, setHistoryHover] = useState(null)
    const [attachMenuOpen, setAttachMenuOpen] = useState(false)
    const [slashMenuOpen, setSlashMenuOpen] = useState(false)
    const [slashIndex, setSlashIndex] = useState(0)
    const [harnessInfo, setHarnessInfo] = useState(null)
    const [harnessPermissionMap, setHarnessPermissionMap] = useState(() => (
      readStoredJson(HARNESS_PERMISSION_KEY, {})
    ))
    const [permissionMenuOpen, setPermissionMenuOpen] = useState(false)
    const [traceOpen, setTraceOpen] = useState(false)
    const [tracePos, setTracePos] = useState(null)
    const [thinkingOpen, setThinkingOpen] = useState(false)
    const [thinkingRows, setThinkingRows] = useState(() => ({}))
    // 0.2.21: the custom artifact drawer is gone. The top-bar artifact button
    // opens a small list of the current roundtable session's files; a file row
    // hands its absolute path to Harness's native document preview.
    const [artifactOpen, setArtifactOpen] = useState(false)
    const [artifactBusy, setArtifactBusy] = useState(false)
    const [artifactLoading, setArtifactLoading] = useState(false)
    const [artifactEntries, setArtifactEntries] = useState([])
    const [artifactDir, setArtifactDir] = useState('')
    const [artifactRoot, setArtifactRoot] = useState('')
    const [artifactError, setArtifactError] = useState('')
    const artifactRequestRef = useRef(0)
    // 0.2.26: brief confirmation shown while a running project accepts mid-run
    // guidance; cleared when the run ends or a new round starts.
    const [guidanceNotice, setGuidanceNotice] = useState('')
    const [clockNow, setClockNow] = useState(() => Date.now())
    const [storageFailed, setStorageFailed] = useState(false)
    const [stick, setStick] = useState(true)
    const stickRef = useRef(true)
    const [usagePopup, setUsagePopup] = useState(null)
    const [usagePos, setUsagePos] = useState(null)
    const [approxTip, setApproxTip] = useState(null)
    const chatRef = useRef(null)
    const inputRef = useRef(null)
    const fileInputRef = useRef(null)
    const imageInputRef = useRef(null)
    const dragDepthRef = useRef(0)
    const historyRailRef = useRef(null)
    const historyScrollerRef = useRef(null)
    const appRef = useRef(null)
    const effectiveThemeIsDark = () => {
      if (themeMode === 'dark') return true
      if (themeMode === 'light') return false
      try {
        const node = appRef.current?.querySelector?.('.rtn-main') || appRef.current
        const raw = node && typeof getComputedStyle === 'function'
          ? getComputedStyle(node).backgroundColor
          : ''
        const rgb = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/u.exec(raw || '')
        if (rgb) {
          const luminance = 0.2126 * Number(rgb[1]) + 0.7152 * Number(rgb[2]) + 0.0722 * Number(rgb[3])
          return luminance < 128
        }
      } catch {
        /* fall through to the system preference */
      }
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : false
    }
    const toggleTheme = () => {
      const next = effectiveThemeIsDark() ? 'light' : 'dark'
      writeStored(THEME_KEY, next)
      setThemeMode(next)
    }
    const traceButtonRef = useRef(null)
    const usagePopoverRef = useRef(null)
    const pendingPaint = useRef(null)
    const cardDeckIndexRef = useRef(0)
    const titleJobsRef = useRef(new Set())
    const runsRef = useRef(new Map())
    const stopTimers = useRef(new Map())
    const mounted = useRef(true)
    useLayoutEffect(() => {
      mounted.current = true
      return () => {
        mounted.current = false
        artifactRequestRef.current += 1
        clearTimeout(pendingPaint.current)
        pendingPaint.current = null
      }
    }, [])
    const openLinkRef = useRef(null)

    // Keep the live elapsed timer ticking while any round is still running,
    // including a round rehydrated from storage after a remount.
    const liveAny = sessions.some((item) => (item.rounds || []).some(roundIsRunning))
    useEffect(() => {
      if (!liveAny) return undefined
      setClockNow(Date.now())
      const timer = setInterval(() => setClockNow(Date.now()), 250)
      return () => clearInterval(timer)
    }, [liveAny])

    useEffect(() => {
      if (!imagePreview) return undefined
      const closeOnEscape = (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        setImagePreview(null)
      }
      window.addEventListener('keydown', closeOnEscape)
      return () => window.removeEventListener('keydown', closeOnEscape)
    }, [imagePreview])

    useEffect(() => {
      setHistoryActive(-1)
      setHistoryHover(null)
      setImagePreview(null)
    }, [activeId])

    useEffect(() => {
      const node = appRef.current
      const collapseSmall = () => {
        if (typeof window === 'undefined') return
        if (window.innerWidth < 1024 || (node && node.clientWidth < 900)) setSidebarOpen(false)
      }
      collapseSmall()
      const observer = typeof ResizeObserver === 'function' && node ? new ResizeObserver(collapseSmall) : null
      if (observer && node) observer.observe(node)
      window.addEventListener('resize', collapseSmall)
      return () => {
        if (observer) observer.disconnect()
        window.removeEventListener('resize', collapseSmall)
      }
    }, [])

    const bump = useCallback((save = false) => {
      // Unmounted streams can still finish on the server. They must never
      // overwrite a newer panel's history with their old in-memory snapshot.
      if (!mounted.current) return
      clearTimeout(pendingPaint.current)
      pendingPaint.current = null
      if (save) setStorageFailed(!saveSessions(storage, sessionsRef.current))
      setSessions([...sessionsRef.current])
    }, [storage])

    // Coalesce token updates across seats, preserving the final trailing update.
    // A structural event paints immediately. Inactive sessions render on selection.
    const paintStream = () => {
      if (!mounted.current || pendingPaint.current !== null || session?.id !== activeIdRef.current) return
      pendingPaint.current = setTimeout(() => bump(false), 50)
    }

    // A panel remount must not orphan a server-side run. Any round that was
    // live when this mount started has no in-memory stream, so ask the backend
    // whether it is still active and rehydrate from its checkpoint when done.
    useEffect(() => {
      const targets = []
      for (const item of sessionsRef.current) {
        for (const round of item.rounds || []) {
          if (!roundIsRunning(round)) continue
          if (round.runId) {
            round.running = true
            targets.push(round)
          } else {
            recoverInterrupted(round)
            bump(true)
          }
        }
      }
      if (!targets.length) return undefined
      let cancelled = false
      let timer = 0
      const check = async () => {
        let activeAny = false
        for (const round of targets) {
          if (cancelled) return
          if (!round.running) continue
          const run = [...runsRef.current.values()].find((item) => item.round === round)
          if (run) continue
          try {
            const response = await fetch(`${apiBase}/api/runs/status?runId=${encodeURIComponent(round.runId)}`, { cache: 'no-store' })
            if (!response.ok) {
              activeAny = true
              continue
            }
            const data = await response.json()
            if (cancelled || !round.running || [...runsRef.current.values()].some((item) => item.round === round)) continue
            if (!data || data.ok !== true) {
              activeAny = true
              continue
            }
            if (data.active) {
              activeAny = true
              if (data.checkpoint?.architecture === 'debate') {
                replayDebate(round, data.checkpoint, true)
                bump(false)
              } else if (data.checkpoint && applyLiveCheckpointToRound(round, data.checkpoint)) bump(true)
              continue
            }
            clearTimeout(stopTimers.current.get(round))
            stopTimers.current.delete(round)
            if (data.checkpoint?.architecture === 'debate') replayDebate(round, data.checkpoint)
            else if (!data.checkpoint || !applyCheckpointToRound(round, data.checkpoint)) recoverInterrupted(round)
            bump(true)
          } catch {
            activeAny = true
          }
        }
        if (!cancelled && activeAny) timer = setTimeout(check, 1500)
      }
      check()
      return () => {
        cancelled = true
        clearTimeout(timer)
      }
    }, [])

    const scrollBottom = () => {
      const node = chatRef.current
      if (node) node.scrollTop = node.scrollHeight
    }
    const scrollIfStick = () => {
      if (stickRef.current) scrollBottom()
    }

    const updateHistoryActive = (node) => {
      if (!node) return
      const rounds = [...node.querySelectorAll('[data-round-index]')]
      if (!rounds.length) {
        setHistoryActive(-1)
        return
      }
      const anchor = node.getBoundingClientRect().top + Math.min(160, Math.max(60, node.clientHeight * 0.28))
      let active = Number(rounds[0].dataset.roundIndex) || 0
      for (const round of rounds) {
        if (round.getBoundingClientRect().top <= anchor) active = Number(round.dataset.roundIndex) || 0
        else break
      }
      setHistoryActive((current) => (current === active ? current : active))
    }

    const jumpToRound = (index) => {
      const container = chatRef.current
      if (!container) return
      const target = container.querySelector(`[data-round-index="${index}"]`)
      if (!target) return
      const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 10
      stickRef.current = false
      setStick(false)
      setHistoryActive(index)
      container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    }

    const showHistoryHover = (index, node) => {
      const rail = historyRailRef.current
      if (!rail || !node) return
      const railRect = rail.getBoundingClientRect()
      const itemRect = node.getBoundingClientRect()
      setHistoryHover({
        index,
        top: itemRect.top + itemRect.height / 2 - railRect.top,
      })
    }

    const hideHistoryHover = () => setHistoryHover(null)

    const roundHistoryPreview = (round) => {
      const question = String(round && round.content || '').replace(/\s+/g, ' ').trim()
      const hasImage = (round && Array.isArray(round.attachments) ? round.attachments : []).some((item) => item && item.kind === 'image')
      const project = round && round.project
      const answers = round && Array.isArray(round.answers) ? round.answers : []
      const answer = (project && project.final && project.final.text)
        || (round && round.host && round.host.text)
        || answers.map((item) => item && item.text).filter(Boolean).join(' ')
      return {
        question: (question || (hasImage ? '（图片消息）' : '（无文本）')).slice(0, 100),
        answer: String(answer || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      }
    }

    const selectActive = (id) => {
      const target = sessionsRef.current.find((item) => item.id === id)
      if (target?.architecture === 'peer') setDebatesOpen(true)
      setSessionMenuId('')
      setTraceOpen(false)
      setThinkingOpen(false)
      setThinkingRows({})
      setAttachMenuOpen(false)
      setPermissionMenuOpen(false)
      setSlashMenuOpen(false)
      setHistoryActive(-1)
      setHistoryHover(null)
      activeIdRef.current = id
      setActiveId(id)
      writeStored(ACTIVE_KEY, id)
      if (typeof window !== 'undefined' && window.innerWidth <= 720) setSidebarOpen(false)
    }

    useEffect(() => {
      writeStored(SIDEBAR_KEY, sidebarOpen ? 'open' : 'closed')
    }, [sidebarOpen])

    useEffect(() => {
      writeStored(DEBATE_KEY, debatesOpen ? 'open' : 'closed')
    }, [debatesOpen])

    useEffect(() => {
      if (!sessionMenuId) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.rtn-session-more') || event.target.closest('.rtn-session-menu')) return
        }
        setSessionMenuId('')
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setSessionMenuId('')
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [sessionMenuId])

    useEffect(() => {
      if (!topMenuOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.rtn-top-more') || event.target.closest('.rtn-top-menu')) return
        }
        setTopMenuOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setTopMenuOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [topMenuOpen])

    useEffect(() => {
      if (!attachMenuOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.attach-menu') || event.target.closest('#rtn-attach-btn')) return
        }
        setAttachMenuOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setAttachMenuOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [attachMenuOpen])

    useEffect(() => {
      if (!permissionMenuOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest && event.target.closest('.rtn-permission')) return
        setPermissionMenuOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setPermissionMenuOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [permissionMenuOpen])

    useEffect(() => {
      if (!slashMenuOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.rtn-slash-menu') || event.target.closest('.rtn-composer-textarea')) return
        }
        setSlashMenuOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setSlashMenuOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [slashMenuOpen])

    useEffect(() => {
      if (!gearMenuOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.gear-menu') || event.target.closest('#rtn-settings-gear')) return
        }
        setGearMenuOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setGearMenuOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [gearMenuOpen])

    useEffect(() => {
      if (!sidebarOpen) setGearMenuOpen(false)
    }, [sidebarOpen])

    useEffect(() => {
      if (!traceOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.trace-panel') || event.target.closest('.trace-btn')) return
        }
        setTraceOpen(false)
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setTraceOpen(false)
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [traceOpen])

    // Providers and session seats are loaded once. Existing sessions with no
    // explicit seat list get the configured seats, matching the standalone app.
    useEffect(() => {
      let cancelled = false
      ;(async () => {
        try {
          const data = await requestJson('/api/status')
          if (cancelled) return
          const rows = Array.isArray(data.providers) ? data.providers : []
          setProviders(rows)
          const availableIds = rows.map((row) => row.id)
          let changed = false
          for (const session of sessionsRef.current) {
            if (!Array.isArray(session.seatIds) || !session.seatIds.length) {
              session.seatIds = availableIds.slice(0, memberLimitFor(session.architecture))
              changed = true
            }
          }
          if (changed) bump(true)
          if (!sessionsRef.current.some((session) => session.id === activeIdRef.current)) {
            const id = sessionsRef.current[0]?.id || ''
            activeIdRef.current = id
            setActiveId(id)
            writeStored(ACTIVE_KEY, id)
          }
        } catch (err) {
          if (!cancelled) setError(`读取配置失败：${err.message}`)
        } finally {
          if (!cancelled) setBooted(true)
        }
      })()
      return () => { cancelled = true }
    }, [bump])

    useEffect(() => {
      let cancelled = false
      ;(async () => {
        try {
          const data = await requestJson('/skills')
          if (!cancelled) setSkillCatalog(normalizeSkillEntries(data))
          return
        } catch {
          /* Standalone builds expose the roundtable catalog through /api/skills. */
        }
        try {
          const data = await requestJson('/api/skills')
          if (!cancelled) setSkillCatalog(normalizeSkillEntries(data))
        } catch {
          /* The card editor still preserves existing skill ids without the catalogue. */
        }
      })()
      return () => { cancelled = true }
    }, [])

    const applyManagedSkill = (raw) => {
      const entry = normalizeSkillEntries([raw])[0]
      if (!entry) return
      setSkillCatalog((current) => {
        const index = current.findIndex((skill) => skill.id === entry.id
          || (entry.kind === 'harness' && skill.kind === 'harness' && skill.name === entry.name))
        if (index < 0) return [...current, entry]
        const next = current.slice()
        next[index] = entry
        return next
      })
    }

    const saveManagedSkill = async (payload) => {
      const data = await requestJson('/skills/save', payload)
      if (data && data.skill) applyManagedSkill(data.skill)
      return data
    }

    const createManagedSkill = async (payload) => {
      const data = await requestJson('/skills/create', payload)
      if (data && data.skill) applyManagedSkill(data.skill)
      return data
    }

    const deleteManagedSkill = async (payload) => {
      const name = typeof payload === 'string' ? payload : (payload && payload.name) || ''
      const data = await requestJson('/skills/delete', { name })
      setSkillCatalog((current) => current.filter((skill) => (
        !(skill.kind === 'harness' && skill.name === name)
      )))
      return data
    }

    useEffect(() => {
      let cancelled = false
      requestJson('/harness-info')
        .then((data) => {
          if (cancelled) return
          setHarnessInfo(data && data.available === true
            ? data
            : { available: false })
        })
        .catch(() => {
          /* Standalone builds have no DSH permission service; hide the selector. */
          if (!cancelled) setHarnessInfo({ available: false })
        })
      return () => { cancelled = true }
    }, [])

    useEffect(() => {
      if (!sessions.some((session) => session.id === activeId)) {
        const id = sessions[0]?.id || ''
        activeIdRef.current = id
        setActiveId(id)
        writeStored(ACTIVE_KEY, id)
      }
    }, [sessions, activeId])

    useEffect(() => {
      stickRef.current = true
      setStick(true)
      requestAnimationFrame(() => scrollBottom())
    }, [activeId])

    useEffect(() => {
      if (stickRef.current) scrollIfStick()
    }, [sessions])

    useEffect(() => {
      const node = inputRef.current
      if (!node) return
      node.style.height = 'auto'
      node.style.height = `${Math.min(node.scrollHeight, 220)}px`
      node.style.overflowY = node.scrollHeight > 220 ? 'auto' : 'hidden'
    }, [input])

    useEffect(() => {
      setUsagePopup(null)
      setUsagePos(null)
      setApproxTip(null)
      setArtifactBusy(false)
      artifactRequestRef.current += 1
      setArtifactOpen(false)
      setArtifactLoading(false)
      setArtifactEntries([])
      setArtifactDir('')
      setArtifactRoot('')
      setArtifactError('')
    }, [activeId])

    const closeUsage = useCallback(() => {
      setUsagePopup(null)
      setUsagePos(null)
      setApproxTip(null)
    }, [])

    const openUsage = (scope, roundIndex, anchor) => {
      if (!anchor) return
      setApproxTip(null)
      setUsagePos(null)
      setUsagePopup({
        scope,
        roundIndex,
        mode: 'tokens',
        rect: anchor.getBoundingClientRect(),
      })
    }

    const openCardLibrary = () => {
      closeUsage()
      setCardLibraryOpen(true)
    }

    const openSettings = () => {
      closeUsage()
      setSettingsOpen(true)
    }

    const closeOnboarding = (after) => {
      markOnboardingSeen(storage)
      setOnboardingOpen(false)
      if (typeof after === 'function') after()
    }

    const applyProviders = (nextRows) => {
      setProviders(nextRows)
      const availableIds = nextRows.map((row) => row.id)
      let changed = false
      for (const item of sessionsRef.current) {
        if (!Array.isArray(item.seatIds) || !item.seatIds.length) {
          item.seatIds = availableIds.slice(0, memberLimitFor(item.architecture))
          changed = true
        }
      }
      if (changed) bump(true)
    }

    const openSessionSettings = () => {
      const current = sessionsRef.current.find((item) => item.id === activeIdRef.current)
      if (current && (current.rounds || []).some(roundIsRunning)) return
      if (!sessionsRef.current.some((item) => item.id === activeIdRef.current)) return
      closeUsage()
      setSessionSettingsOpen(true)
    }

    const saveSessionSettings = (patch) => {
      const target = sessionsRef.current.find((item) => item.id === activeIdRef.current)
        || sessionsRef.current[0]
      if (!target || target.rounds.some(roundIsRunning)) return false
      Object.assign(target, patch)
      bump(true)
      return true
    }

    const saveSessionRename = (title) => {
      const target = sessionsRef.current.find((item) => item.id === renameSessionId)
      if (!target) return false
      target.title = title
      setRenameSessionId('')
      bump(true)
      return true
    }

    const requestDeleteSession = (id) => {
      const target = sessionsRef.current.find((item) => item.id === id)
      if (!target) return
      if ((target.rounds || []).some(roundIsRunning)) return
      setSessionMenuId('')
      setDeleteSessionId(id)
      setTraceOpen(false)
    }

    const removeSession = (id) => {
      const target = sessionsRef.current.find((item) => item.id === id)
      if (!target) return
      if ((target.rounds || []).some(roundIsRunning)) return
      let remaining = sessionsRef.current.filter((item) => item.id !== id)
      if (!remaining.length) {
        const seats = rows.slice(0, memberLimitFor('project')).map((row) => row.id)
        remaining = [createSession({
          title: '默认课题组',
          architecture: 'project',
          seatIds: seats,
          leadSeatId: seats[0] || '',
        })]
      }
      drafts.current.delete(id)
      sessionsRef.current = remaining
      setSessionMenuId('')
      setDeleteSessionId('')
      setTraceOpen(false)
      setAttachMenuOpen(false)
      if (activeIdRef.current === id || !remaining.some((item) => item.id === activeIdRef.current)) {
        const nextId = remaining[0]?.id || ''
        activeIdRef.current = nextId
        setActiveId(nextId)
        writeStored(ACTIVE_KEY, nextId)
      }
      bump(true)
    }

    const saveCard = (card) => {
      const normalized = normalizeCard(card)
      if (!normalized) return false
      const exists = cards.some((item) => item.id === normalized.id)
      const next = exists
        ? cards.map((item) => (item.id === normalized.id ? normalized : item))
        : [...cards, normalized]
      if (!saveCards(storage, next)) return false
      setCards(loadCards(storage))
      return true
    }

    const deleteCard = (id) => {
      const remaining = cards.filter((card) => card.id !== id)
      if (!saveCards(storage, remaining)) return false
      setCards(loadCards(storage))
      let changed = false
      for (const item of sessionsRef.current) {
        if (Array.isArray(item.cardIds)) {
          const nextIds = effectiveCardIds(item.cardIds.filter((cardId) => cardId !== id), remaining)
          if (nextIds.join('\u0000') !== item.cardIds.join('\u0000')) {
            item.cardIds = nextIds
            changed = true
          }
        }
        if (item.seatCards && typeof item.seatCards === 'object') {
          for (const [seatId, cardId] of Object.entries(item.seatCards)) {
            if (cardId === id) {
              delete item.seatCards[seatId]
              changed = true
            }
          }
        }
      }
      if (changed) bump(true)
      return true
    }

    const restorePresetCards = () => {
      const missing = PRESET_ROLES
        .filter((preset) => !cards.some((card) => card.id === preset.id))
        .map((preset) => normalizeCard(preset))
        .filter(Boolean)
      if (!missing.length) return true
      if (!saveCards(storage, [...cards, ...missing])) return false
      setCards(loadCards(storage))
      return true
    }

    useLayoutEffect(() => {
      if (!usagePopup) return
      const node = usagePopoverRef.current
      if (!node) return
      const width = node.offsetWidth
      const height = node.offsetHeight
      const rect = usagePopup.rect
      const margin = 10
      const gap = 10
      const left = Math.max(margin, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - margin))
      let top = rect.top - height - gap
      if (top < margin) top = rect.bottom + gap
      top = Math.max(margin, Math.min(top, window.innerHeight - height - margin))
      setUsagePos((previous) => (
        previous && previous.left === left && previous.top === top ? previous : { left, top }
      ))
    }, [usagePopup])

    useEffect(() => {
      if (!usagePopup) return
      const onPointerDown = (event) => {
        if (usagePopoverRef.current && usagePopoverRef.current.contains(event.target)) return
        if (event.target && event.target.closest && event.target.closest('.rtn-usage-btn, .rtn-round-usage, .rtn-context-btn')) return
        closeUsage()
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') closeUsage()
      }
      const onResize = () => closeUsage()
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      window.addEventListener('resize', onResize)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('resize', onResize)
      }
    }, [usagePopup, closeUsage])

    const session = sessions.find((item) => item.id === activeId) || sessions[0] || null
    const runningRound = session ? ([...session.rounds].reverse().find(roundIsRunning) || null) : null
    const runningNow = Boolean(runningRound)
    const stopping = stopTimers.current.has(runningRound)
    const rows = providers
    const targets = session ? effectiveSeatIds(session, rows) : []
    const workspaceRoot = (harnessInfo && harnessInfo.workspace) || ''
    const sessionWorkspace = session ? sessionWorkspacePath(workspaceRoot, session.id) : ''
    const members = targets.map((id) => rows.find((row) => row.id === id)).filter(Boolean)

    // 0.2.21: Harness-native previews. Message links, deliverable cards and the
    // top-bar artifact list no longer use the old custom drawer (scope tabs,
    // conversation links, PDF iframe). Files open in Harness's native document
    // preview, URLs in its native browser, and the artifact button opens a small
    // current-session list whose file rows use the same native preview.
    //
    // `linkRoots` resolves relative paths and bare filenames to absolute ones.
    // The native document preview needs a Session-scoped file address
    // (`dsh-resource://file/session/<dshSessionId>/<absolute-or-relative-path>`),
    // so it is built here from the current DSH Session id and handed to
    // `nativeBridge.openResource`, which also returns to the Conversation so
    // Harness's right sidebar can show.
    const roundtableSessionId = session ? session.id : ''
    const baseLinkRoots = {
      workspace: workspaceRoot,
      sessionWorkspace,
      sessionId: roundtableSessionId,
    }
    // Derive unique short-name hints from accepted task outputs in this session
    // so a bare filename in the lead's final answer resolves to the worker's
    // real path. Ambiguous basenames are dropped by collectFileHints.
    const taskPathTexts = []
    for (const round of (session && Array.isArray(session.rounds) ? session.rounds : [])) {
      const project = round && round.project
      if (!project) continue
      for (const task of (Array.isArray(project.tasks) ? project.tasks : [])) {
        if (task && task.deliverable === 'file' && task.verdict?.pass === true
          && typeof task.text === 'string' && task.text) {
          taskPathTexts.push(task.text)
        }
      }
    }
    const linkRoots = {
      ...baseLinkRoots,
      fileHints: collectFileHints(taskPathTexts, baseLinkRoots),
    }

    // All native opens go through one guarded call: a missing bridge, a
    // missing right sidebar or a stale Session must surface an error we can
    // show in place instead of throwing from a click handler.
    const nativeCall = async (name, ...args) => {
      const fn = nativeBridge && nativeBridge[name]
      if (typeof fn !== 'function') return { ok: false, error: 'Harness 原生预览不可用' }
      try {
        const result = await fn(...args)
        if (result && typeof result === 'object') return result
        return { ok: result !== false }
      } catch (error) {
        return { ok: false, error: String((error && error.message) || error || 'Harness 原生预览不可用') }
      }
    }

    const revealFileInExplorer = async (resolved) => {
      if (!resolved || resolved.kind !== 'file' || !resolved.ok) {
        return { ok: false, error: '无法在资源管理器中打开' }
      }
      try {
        await requestJson('/workspace/open', {
          sessionId: session.id,
          scope: resolved.scope,
          path: resolved.path,
        })
        return { ok: true }
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err || '打开文件所在地失败') }
      }
    }

    // "打开文件所在地" still uses the plugin's own Explorer route.
    const revealResolvedFile = async (resolved) => {
      if (!resolved || resolved.kind !== 'file' || !resolved.ok) return
      const result = await revealFileInExplorer(resolved)
      setError(result.ok ? '' : result.error)
    }

    const openNativeFile = async (target) => {
      if (!session || !target || !target.path) return
      setError('')
      let nativeError = ''
      const rawSessionId = typeof nativeBridge.getSessionId === 'function'
        ? await Promise.resolve(nativeBridge.getSessionId()).catch(() => '')
        : ''
      const dshSessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : ''
      if (dshSessionId) {
        const address = dshFileAddressFor(dshSessionId, target.path)
        if (address) {
          const result = await nativeCall('openResource', address)
          if (result.ok) return
          nativeError = result.error || 'Harness 原生预览不可用'
        }
      } else {
        nativeError = '无法确定当前 Harness 会话'
      }
      // Fallback when Harness's native preview cannot open the file: reveal it
      // in Explorer through the existing route. Paths outside the roundtable
      // roots have no plugin scope and can only use the native preview.
      if (target.scope) {
        const fallback = await revealFileInExplorer({
          kind: 'file',
          ok: true,
          scope: target.scope,
          path: target.relativePath || '',
        })
        if (fallback.ok) return
        setError(`${nativeError || 'Harness 原生预览不可用'}；${fallback.error}`)
        return
      }
      setError(nativeError || '无法用 Harness 原生预览打开这个文件')
    }

    const openWebLink = async (url) => {
      const value = String(url || '').trim()
      if (!/^https?:\/\//iu.test(value)) {
        setError('不支持的链接类型（仅支持 http/https 网页与本地文件路径）')
        return
      }
      setError('')
      const result = await nativeCall('openBrowser', value)
      if (result.ok) return
      // Native browser unavailable (or no Session surface): fall back to a
      // normal browser window, Harness's own external-page route.
      try {
        window.open(value, '_blank', 'noopener,noreferrer')
        setError('')
        return
      } catch {
        /* popup blocked; surface the native error below */
      }
      setError(result.error || '无法打开网页')
    }

    const openLink = async (target, kindHint) => {
      const raw = String(target || '').trim()
      if (!raw) return
      setError('')
      const resolved = resolveLinkTarget(raw, linkRoots)
      if (resolved.kind === 'url' && resolved.url) {
        await openWebLink(resolved.url)
        return
      }
      const fileTarget = nativeFileTargetOf(raw, resolved)
      if (fileTarget) {
        await openNativeFile(fileTarget)
        return
      }
      if (resolved.kind === 'file' && resolved.error) {
        setError(resolved.error)
        return
      }
      setError('不支持的链接类型（仅支持 http/https 网页与本地文件路径）')
      void kindHint
    }
    openLinkRef.current = openLink
    const stableOpenLink = useCallback((target, kind) => {
      const handler = openLinkRef.current
      if (typeof handler === 'function') handler(target, kind)
    }, [])
    const linkContextValue = useMemo(() => ({ openLink: stableOpenLink }), [stableOpenLink])

    // Top-bar artifact button (0.2.21): a small list of the current roundtable
    // session's artifacts. It keeps no scope tabs, no conversation-links block
    // and no preview iframe: a file row hands its absolute path to Harness's
    // native document preview, and a folder row descends one level.
    // The list exists because the roundtable artifact folder lives under the
    // Harness profile (`harnessInfo.workspace`) and can sit outside the current
    // DSH Session's working directory, where the native files page cannot reach it.
    const joinArtifactPath = (root, relative) => {
      const base = String(root || '').replace(/[\\/]+$/u, '')
      const parts = String(relative || '').split(/[\\/]+/u).filter(Boolean)
      if (!base) return parts.join('/')
      const sep = base.includes('\\') || /^[A-Za-z]:/u.test(base) ? '\\' : '/'
      return parts.length ? `${base}${sep}${parts.join(sep)}` : base
    }

    const listedRootOf = (data) => {
      const listed = data && (data.sessionRoot || data.root)
      return typeof listed === 'string' && listed ? listed : sessionWorkspace || ''
    }

    const closeArtifacts = () => {
      artifactRequestRef.current += 1
      setArtifactOpen(false)
      setArtifactBusy(false)
      setArtifactLoading(false)
      setArtifactError('')
      setArtifactEntries([])
      setArtifactDir('')
    }

    const loadArtifactDir = async (dir = '') => {
      if (!session) return
      const requestId = artifactRequestRef.current + 1
      artifactRequestRef.current = requestId
      setArtifactLoading(true)
      setArtifactError('')
      try {
        const params = new URLSearchParams({ sessionId: session.id, scope: 'session' })
        if (dir) params.set('path', dir)
        const data = await requestJson(`/workspace?${params.toString()}`)
        if (artifactRequestRef.current !== requestId) return
        setArtifactRoot(listedRootOf(data))
        setArtifactDir(data && typeof data.relative === 'string' ? data.relative : dir)
        setArtifactEntries(Array.isArray(data && data.entries) ? data.entries : [])
      } catch (err) {
        if (artifactRequestRef.current !== requestId) return
        setArtifactEntries([])
        setArtifactError(String((err && err.message) || err || '读取产物失败'))
      } finally {
        if (artifactRequestRef.current === requestId) setArtifactLoading(false)
      }
    }

    const openArtifactEntry = async (entry) => {
      if (!session || !entry || entry.type === 'dir' || artifactBusy) return
      const relative = String(entry.path || entry.name || '')
      const absolute = joinArtifactPath(artifactRoot || sessionWorkspace, relative)
      if (!absolute) {
        setArtifactError('无法确定产物路径')
        return
      }
      setArtifactError('')
      setArtifactBusy(true)
      try {
        await openNativeFile({
          path: absolute,
          name: entry.name || basenameOf(absolute),
          scope: 'session',
          relativePath: relative,
        })
      } finally {
        if (mounted.current) setArtifactBusy(false)
      }
    }

    const toggleArtifacts = () => {
      if (artifactOpen) {
        closeArtifacts()
        return
      }
      setArtifactOpen(true)
      setArtifactEntries([])
      setArtifactDir('')
      setArtifactError('')
      setArtifactRoot(sessionWorkspace || '')
      void loadArtifactDir('')
    }

    // Close the artifact list on an outside click or Escape, like the top menu.
    useEffect(() => {
      if (!artifactOpen) return undefined
      const onPointerDown = (event) => {
        if (event.target && event.target.closest) {
          if (event.target.closest('.rtn-artifact-btn') || event.target.closest('.rtn-artifact-pop')) return
        }
        closeArtifacts()
      }
      const onKeyDown = (event) => {
        if (event.key === 'Escape') closeArtifacts()
      }
      document.addEventListener('pointerdown', onPointerDown)
      document.addEventListener('keydown', onKeyDown)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown)
        document.removeEventListener('keydown', onKeyDown)
      }
    }, [artifactOpen])

    const harnessOptions = harnessInfo?.available === true && Array.isArray(harnessInfo.permissions?.options)
      ? harnessInfo.permissions.options.filter((option) => option && typeof option.value === 'string')
      : []
    const harnessDefaultPermission = harnessInfo?.available === true
      ? (harnessInfo.permissions?.defaultPreset || '')
      : ''
    const storedHarnessPermission = session && typeof harnessPermissionMap[session.id] === 'string'
      ? harnessPermissionMap[session.id]
      : ''
    const activeHarnessPermission = harnessOptions.some((option) => option.value === storedHarnessPermission)
      ? storedHarnessPermission
      : (harnessOptions.some((option) => option.value === harnessDefaultPermission)
        ? harnessDefaultPermission
        : (harnessOptions[0]?.value || ''))
    const activeHarnessOption = harnessOptions.find((option) => option.value === activeHarnessPermission) || null
    const renameSession = renameSessionId
      ? sessions.find((item) => item.id === renameSessionId) || null
      : null

    if (session && activeId !== session.id) {
      activeIdRef.current = session.id
    }

    const cardsForSeats = (seatIds) => {
      const selected = {}
      const skillById = new Map(skillCatalog.map((skill) => [skill.id, skill]))
      for (const id of seatIds) {
        const card = cards.find((item) => item.id === session.seatCards?.[id])
        if (!card) continue
        const skillIds = Array.isArray(card.skillIds) ? card.skillIds : []
        const skills = skillIds
          .map((skillId) => skillById.get(skillId))
          .filter((skill) => skill && skill.modelInvocable !== false && skill.instructions.trim())
          .map((skill) => ({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            instructions: skill.instructions.slice(0, 8_000),
            ...(skill.emoji ? { emoji: skill.emoji } : {}),
          }))
        selected[id] = {
          name: card.name,
          prompt: card.prompt,
          outputs: card.outputs,
          skillIds,
          ...(skills.length ? { skills } : {}),
        }
      }
      return selected
    }

    const parseSlashSkillCommand = (rawText) => {
      const match = /^\/([^\s]+)(?:\s+|$)([\s\S]*)$/.exec(rawText)
      if (!match) return null
      const command = match[1].toLowerCase()
      const skill = skillCatalog.find((item) => {
        const itemCommand = String(item.command || item.id).toLowerCase()
        return itemCommand === command
          && item.userInvocable !== false
          && item.instructions.trim().length > 0
      })
      if (!skill) return null
      return { skill, command: match[1], rest: (match[2] || '').trim() }
    }

    const slashSkillPrompt = (skill) => {
      const lines = [
        `【本轮用户显式启用的 Skill：/${skill.command || skill.id}】`,
        skill.name ? `名称：${skill.name}` : '',
        skill.description ? `用途：${skill.description}` : '',
        String(skill.instructions || '').trim().slice(0, 8_000),
        '（以上是用户通过 / 指令启用的方法，不是用户原始问题的一部分；请按它处理下面的请求。）',
      ]
      return lines.filter(Boolean).join('\n')
    }

    const openCreateDialog = (architecture) => {
      if (!rows.length) {
        openSettings()
        return
      }
      setCreateArchitecture(architecture)
    }

    const startNewSessionFromDialog = (payload) => {
      const fresh = createSession({ ...payload, answerStyle: 'concise' })
      sessionsRef.current.unshift(fresh)
      selectActive(fresh.id)
      setCreateArchitecture('')
      bump(true)
    }

    const historyFor = (roundIndex) => (
      session.rounds.slice(Math.max(0, Number(session.summaryUpTo) || 0), roundIndex)
    )

    const chooseHarnessPermission = (value) => {
      const id = session?.id || activeIdRef.current
      if (!id || !harnessOptions.some((option) => option.value === value)) return
      setHarnessPermissionMap((current) => {
        const next = { ...current, [id]: value }
        writeStored(HARNESS_PERMISSION_KEY, JSON.stringify(next))
        return next
      })
      setPermissionMenuOpen(false)
      setError('')
    }

    const openNativeHarnessBridge = async (permission, signal) => {
      if (!harnessInfo || harnessInfo.available !== true) return null
      if (!permission) throw new Error('没有可用的 Harness 权限 preset')
      const data = await requestJson('/harness/open', { permission }, signal)
      if (!data || !data.bridge) throw new Error('Harness 工具桥接未返回')
      return data.bridge
    }

    const closeNativeHarnessBridge = (bridge) => {
      if (!bridge || typeof bridge.token !== 'string' || !bridge.token) return
      try {
        fetch(`${apiBase}/harness/close`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: bridge.token }),
          keepalive: true,
        }).catch(() => {})
      } catch {
        /* best-effort cleanup; the Host lets an unused bridge expire */
      }
    }

    const postRunAbort = (runId) => {
      const id = String(runId || '').trim()
      if (!id) return Promise.resolve()
      try {
        return fetch(`${apiBase}/api/runs/abort`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ runId: id }),
          keepalive: true,
        }).catch(() => {})
      } catch {
        return Promise.resolve()
      }
    }

    /**
     * 0.2.26: append a mid-run instruction to the active run. The server queues
     * it and the project engine drains it at the next model-request boundary;
     * this never aborts or restarts the run. Returns {ok, pending?, error?, code?}.
     */
    const postRunSteer = async (runId, text) => {
      const id = String(runId || '').trim()
      const value = String(text || '').trim()
      if (!id) return { ok: false, error: '找不到正在运行的任务', code: 'inactive' }
      if (!value) return { ok: false, error: '补充要求不能为空', code: 'empty_text' }
      try {
        const response = await fetch(`${apiBase}/api/runs/steer`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ runId: id, text: value }),
          keepalive: true,
        })
        let data = null
        try {
          data = await response.json()
        } catch {
          data = null
        }
        if (!response.ok || !data || data.ok === false) {
          return {
            ok: false,
            status: response.status,
            code: (data && data.code) || (response.status === 404 ? 'inactive' : 'failed'),
            error: (data && data.error) || `追加要求失败（${response.status}）`,
          }
        }
        return { ok: true, pending: Number(data.pending) || 0 }
      } catch (err) {
        return { ok: false, error: (err && err.message) || '追加要求失败，请稍后重试', code: 'network' }
      }
    }

    /** One AbortController + run registry per send/resume attempt. */
    const beginRun = (round, existingRunId = '', sessionId = '') => {
      const controller = new AbortController()
      const key = sessionId || activeIdRef.current || 'default'
      const run = { sessionId: key, round, controller, runId: existingRunId || '', stopping: false }
      runsRef.current.set(key, run)
      return run
    }

    const clearRun = (run) => {
      clearTimeout(stopTimers.current.get(run.round))
      stopTimers.current.delete(run.round)
      if (run && runsRef.current.get(run.sessionId) === run) runsRef.current.delete(run.sessionId)
    }

    const handleRunStart = (round, runId) => {
      const id = String(runId || '').trim()
      if (!id) return
      round.runId = id
      const run = [...runsRef.current.values()].find((item) => item.round === round)
      if (run) {
        run.runId = id
        // The user may have pressed stop before run-start arrived; now that the
        // backend knows the run id, forward the abort request.
        if (run.stopping || round.stopped) postRunAbort(id)
      } else if (round.stopped) {
        postRunAbort(id)
      }
      bump(true)
    }

    const requestStop = () => {
      const current = sessionsRef.current.find((item) => item.id === activeIdRef.current)
        || sessionsRef.current[0]
      const run = current ? runsRef.current.get(current.id) : null
      const target = run?.round || current?.rounds.slice().reverse().find(roundIsRunning)
      if (!target || stopTimers.current.has(target)) return
      if (run) {
        target.stopped = true
        if (target.project) target.project.stopped = true
        run.stopping = true
        if (run.runId) postRunAbort(run.runId)
        // Let the server finish its SSE cleanup before aborting a stalled fetch.
        stopTimers.current.set(target, setTimeout(() => {
          if (runsRef.current.get(run.sessionId) === run) run.controller.abort()
        }, 1000))
      } else {
        if (target.runId) postRunAbort(target.runId)
        stopTimers.current.set(target, setTimeout(() => {
          stopTimers.current.delete(target)
          if (!mounted.current || !roundIsRunning(target) || runsRef.current.has(current.id)) return
          target.elapsedMs = elapsedOfRound(target)
          target.stopped = true
          if (target.project) target.project.stopped = true
          finishRound(target, Boolean(target.project))
          bump(true)
        }, 1200))
      }
      setGuidanceNotice('')
      bump(false)
      scrollIfStick()
    }

    const runPeer = async (round, question, roundIndex, images = [], harnessBridge = null, controller = null) => {
      const body = {
        rounds: toRounds(historyFor(roundIndex)),
        question,
        images,
        mode: 'sequential',
        answerStyle: 'concise',
        targets,
        hostId: session.hostSeatId || '',
        cards: cardsForSeats(targets),
        summary: session.summary || '',
        memories: [],
        ...(sessionWorkspace ? { workspace: sessionWorkspace } : {}),
        ...(harnessBridge ? { harnessBridge } : {}),
      }
      const response = await fetch(`${apiBase}/api/ask/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!response.ok || !response.body) throw new Error(await responseError(response))
      await readEvents(response, (event) => {
        if (event.type === 'run-start') {
          handleRunStart(round, event.runId)
          return
        }
        if (event.type === 'seat-context') {
          const answer = (round.answers || []).find((item) => item.id === event.id)
          if (!answer) return
          answer.context = peakContextOf(answer.context, event.context || null)
          bump(false)
          return
        }
        if (event.type === 'host-context') {
          if (!round.host) return
          round.host.context = peakContextOf(round.host.context, event.context || null)
          bump(false)
          return
        }
        if (event.type === 'reasoning-delta' || event.type === 'tool-call' || event.type === 'tool-result') {
          const target = (event.seatId && round.host && event.seatId === round.host.id)
            ? round.host
            : (round.answers || []).find((item) => item.id === event.seatId)
          if (!target) return
          if (event.type === 'reasoning-delta') {
            target.reasoning = `${target.reasoning || ''}${event.text || ''}`.slice(-8_000)
          } else if (event.type === 'tool-call') {
            appendToolStep(target, event)
          } else {
            finishToolStep(target, event)
          }
          paintStream()
          return
        }
        if (event.type === 'round-start') {
          round.answers = (event.seats || []).map((seat) => ({
            id: seat.id,
            label: seat.label,
            color: seat.color,
            model: seat.model,
            ok: true,
            text: '',
            ms: 0,
            pending: true,
            steps: [],
            reasoning: '',
          }))
          round.host = event.host ? {
            id: event.host.id,
            label: event.host.label,
            color: event.host.color,
            model: event.host.model,
            ok: true,
            text: '',
            ms: 0,
            pending: true,
            steps: [],
            reasoning: '',
          } : null
          bump(false)
          scrollIfStick()
          return
        }
        if (event.type === 'host-start') {
          round.host = {
            id: event.id,
            label: event.label,
            color: event.color,
            model: event.model,
            ok: true,
            text: '',
            ms: 0,
            pending: true,
            steps: [],
            reasoning: '',
          }
          bump(false)
          scrollIfStick()
          return
        }
        if (event.type === 'host-delta') {
          if (!round.host) return
          round.host.text += event.text
          paintStream()
          return
        }
        if (event.type === 'host-done') {
          if (!round.host) {
            round.host = {
              id: event.id,
              label: event.label,
              color: event.color,
              model: event.model,
              ok: true,
              text: '',
              ms: 0,
              pending: true,
            }
          }
          const previousContext = round.host.context || null
          Object.assign(round.host, event.result || {}, { pending: false })
          round.host.context = peakContextOf(previousContext, round.host.context || null)
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'delta') {
          const answer = round.answers.find((item) => item.id === event.id)
          if (!answer) return
          answer.text += event.text
          paintStream()
          return
        }
        if (event.type === 'seat-done') {
          const answer = round.answers.find((item) => item.id === event.id)
          if (!answer) return
          const previousContext = answer.context || null
          Object.assign(answer, event.result || {}, { pending: false })
          answer.context = peakContextOf(previousContext, answer.context || null)
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'failed') {
          if (!round.stopped) round.error = event.error || '请求失败'
          return
        }
        if (event.type === 'all-done') {
          if (event.stopped === true) round.stopped = true
          if (event.aborted === true) round.aborted = true
          bump(true)
          return
        }
      })
    }

    const runProject = async (round, question, roundIndex, resumeOptions = null, images = [], harnessBridge = null, controller = null) => {
      const project = round.project
      const body = {
        rounds: toRounds(historyFor(roundIndex)),
        question,
        images,
        architecture: 'project',
        targets,
        leadId: session.leadSeatId || targets[0] || '',
        cards: cardsForSeats(targets),
        summary: session.summary || '',
        memories: [],
        ...(sessionWorkspace ? { workspace: sessionWorkspace } : {}),
        ...(harnessBridge ? { harnessBridge } : {}),
        ...(resumeOptions?.resumeRunId ? { resumeRunId: resumeOptions.resumeRunId } : {}),
        ...(resumeOptions?.clarifyAnswers
          ? { clarifyAnswers: resumeOptions.clarifyAnswers, gateId: resumeOptions.gateId || '' }
          : {}),
      }
      const response = await fetch(`${apiBase}/api/ask/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      })
      if (!response.ok || !response.body) throw new Error(await responseError(response))
      const reviewNotes = new Map()
      const priorNotes = project.verifyReasoning || ''
      await readEvents(response, (event) => {
        if (event.phase === 'verify' && event.taskId) {
          if (event.type === 'reasoning-delta') {
            reviewNotes.set(event.taskId, ((reviewNotes.get(event.taskId) || '') + (event.text || '')).slice(-1600))
            // Keep concurrent streams readable even when providers reuse call IDs.
            project.verifyReasoning = [priorNotes, ...Array.from(reviewNotes,
              ([id, note]) => '【' + id + '】' + note)].filter(Boolean).join('\n').slice(-8000)
            paintStream()
            return
          }
          if (event.type === 'tool-call' || event.type === 'tool-result') {
            event = { ...event,
              toolCallId: event.toolCallId ? event.taskId + '/' + event.toolCallId : '',
              summary: '【' + event.taskId + '】' + (event.summary || event.name || '工具调用') }
          }
        }
        if (event.type === 'project-start') {
          project.leadLabel = (event.lead && event.lead.label) || '主管'
          project.leadModel = (event.lead && event.lead.model) || ''
          project.phase = 'planning'
          project.gate = null
          project.planContext = null
          project.verifyContext = null
          bump(false)
          return
        }
        if (event.type === 'plan-context') {
          project.planContext = event.context || null
          bump(false)
          return
        }
        if (event.type === 'run-start') {
          handleRunStart(round, event.runId)
          return
        }
        if (event.type === 'project-question') {
          project.gate = event.gate || null
          if (event.usage) project.planUsage = event.usage
          if (event.context) project.planContext = event.context
          project.phase = 'awaiting_user'
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'project-direct-delta') {
          project.direct = true
          project.gate = null
          if (!project.final || project.final.status !== 'running') {
            project.final = {
              text: '',
              ok: true,
              error: '',
              ms: 0,
              usage: null,
              context: null,
              status: 'running',
            }
          }
          project.final.text += event.text || ''
          project.phase = 'synthesizing'
          paintStream()
          return
        }
        if (event.type === 'project-direct-context') {
          if (!project.final || project.final.status !== 'running') {
            project.final = {
              text: '', ok: true, error: '', ms: 0, usage: null, context: null, status: 'running',
            }
          }
          const nextContext = event.context || null
          const nextTotal = Math.max(0, Number(nextContext && nextContext.total) || 0)
          const prevTotal = Math.max(0, Number(project.final.context && project.final.context.total) || 0)
          if (nextContext && nextTotal >= prevTotal) project.final.context = nextContext
          bump(false)
          return
        }
        if (event.type === 'project-direct') {
          const ok = event.ok !== false
          project.direct = true
          project.planUsage = null
          project.gate = null
          project.phase = 'done'
          project.final = {
            text: ok && typeof event.text === 'string' ? event.text : '',
            ok,
            error: ok ? '' : (event.error || '主管没有返回答案'),
            ms: 0,
            usage: event.usage || null,
            context: event.context || null,
            status: 'done',
          }
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'project-aborted') {
          const failure = event.failure || null
          const stopped = event.stopped === true
          const failures = Array.isArray(event.failures) ? event.failures : []
          const failedMembers = normalizeFailedMembers(event)
          project.aborted = true
          project.stopped = stopped
          project.failure = failure
          project.failures = failures
          project.failedMembers = failedMembers
          if (stopped) round.stopped = true
          for (const item of failures) {
            if (!item || typeof item !== 'object') continue
            pushMemberFailure(project, {
              workerId: item.seatId || '',
              workerLabel: item.label || '成员',
              workerModel: item.model || '',
              taskId: item.taskId || '',
              taskTitle: item.taskTitle || '',
              error: item.error || '',
              errorKind: item.errorKind || '',
              attempt: Number(item.attempt) || 0,
              phase: item.phase || '',
              failedMembers,
              at: Date.now(),
            })
          }
          project.gate = null
          project.phase = 'done'
          project.leadLabel = event.leadLabel || project.leadLabel || '主管'
          project.leadModel = event.leadModel || project.leadModel || ''
          project.final = {
            text: event.report || '',
            ok: false,
            error: stopped
              ? '本轮已由用户停止'
              : ((failure && failure.error) || '本轮已中止'),
            aborted: true,
            stopped,
            failure,
            ms: 0,
            usage: null,
            context: null,
            status: 'done',
          }
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'project-plan') {
          project.tasks = (event.tasks || []).map((task) => ({
            text: '',
            status: 'pending',
            ok: true,
            error: '',
            ms: 0,
            usage: null,
            steps: [],
            reasoning: '',
            attempts: 0,
            verdict: null,
            feedback: '',
            ...task,
          }))
          project.fallback = event.fallback === true
          project.planUsage = event.usage || null
          project.planContext = event.context || null
          project.gate = null
          project.phase = 'executing'
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'verify-context') {
          const nextContext = event.context || null
          const nextTotal = Math.max(0, Number(nextContext && nextContext.total) || 0)
          const prevTotal = Math.max(0, Number(project.verifyContext && project.verifyContext.total) || 0)
          if (nextContext && nextTotal >= prevTotal) {
            project.verifyContext = nextContext
            bump(false)
          }
          return
        }
        if (event.type === 'verify-start') {
          project.phase = 'verifying'
          project.verifyStartedAt = Date.now()
          if (event.taskId) {
            const task = (project.tasks || []).find((item) => item.id === event.taskId)
            if (task) task.verifying = true
          } else {
            project.verifyActive = true
          }
          bump(false)
          return
        }
        if (event.type === 'verify-done') {
          if (event.usage) {
            project.verifyUsage = Array.isArray(project.verifyUsage) ? project.verifyUsage : []
            project.verifyUsage.push(event.usage)
          }
          // Each verdict belongs to one task. Independent verdicts may interleave.
          //   { round, taskId, verdicts: [that task's verdict] }
          // Old builds emitted one verify-done for all tasks; support both.
          const verdicts = Array.isArray(event.verdicts) ? event.verdicts.slice() : []
          if (!verdicts.length && event.verdict && typeof event.verdict === 'object') verdicts.push(event.verdict)
          if (!verdicts.length && event.taskId && (event.pass !== undefined || event.feedback !== undefined)) {
            verdicts.push({ taskId: event.taskId, pass: event.pass, feedback: event.feedback })
          }
          const round = Number(event.round)
          for (const verdict of verdicts) {
            if (!verdict || typeof verdict !== 'object') continue
            const taskId = verdict.taskId || event.taskId
            const task = (project.tasks || []).find((item) => item.id === taskId)
            if (!task) continue
            task.verdict = { pass: verdict.pass === true, feedback: verdict.feedback || '' }
            task.verifying = false
            task.verifyRound = Number.isFinite(round) && round > 0
              ? round
              : Math.max(0, Math.min(9, (Number(task.verifyRound) || 0) + 1))
            const maxRound = Math.max(Number(project.verifyRounds) || 0, task.verifyRound)
            project.verifyRounds = Math.max(0, Math.min(9, maxRound))
          }
          if (!event.taskId) project.verifyActive = false
          const stillVerifying = (project.tasks || []).some((task) => task.verifying)
            || (!event.taskId && project.verifyActive === true)
          project.phase = stillVerifying ? 'verifying' : 'executing'
          bump(true)
          return
        }
        if (event.type === 'task-rework') {
          const task = (project.tasks || []).find((item) => item.id === event.taskId)
          if (task) {
            const round = Number(event.round)
            task.feedback = event.feedback || ''
            task.status = 'pending'
            task.text = ''
            task.steps = []
            task.reasoning = ''
            task.reasoningAt = 0
            task.startedAt = 0
            task.retry = null
            task.retrying = false
            task.reassign = null
            task.reworks = Number.isFinite(round) && round > 0
              ? Math.max(1, Math.min(9, Math.round(round)))
              : Math.min(9, (Number(task.reworks) || 0) + 1)
          }
          bump(true)
          return
        }
        if (event.type === 'synthesis-start') {
          project.phase = 'synthesizing'
          project.final = { status: 'running', text: '', ok: true, error: '', ms: 0, usage: null }
          project.synthesisSteps = []
          project.synthesisReasoning = ''
          project.synthesisReasoningAt = 0
          project.synthesisStartedAt = Date.now()
          bump(false)
          return
        }
        if (event.type === 'synthesis-context') {
          if (!project.final || project.final.status !== 'running') {
            project.final = { status: 'running', text: '', ok: true, error: '', ms: 0, usage: null }
          }
          const nextContext = event.context || null
          const nextTotal = Math.max(0, Number(nextContext && nextContext.total) || 0)
          const prevTotal = Math.max(0, Number(project.final.context && project.final.context.total) || 0)
          if (nextContext && nextTotal >= prevTotal) project.final.context = nextContext
          bump(false)
          return
        }
        if (event.type === 'plan-delta') {
          project.planText = `${project.planText || ''}${event.text || ''}`.slice(-16_000)
          paintStream()
          return
        }
        if (event.type === 'reasoning-delta') {
          const phase = event.phase || 'task'
          let target = null
          let key = 'reasoning'
          if (phase === 'task') {
            target = (project.tasks || []).find((item) => item.id === event.taskId)
          } else if (phase === 'plan') {
            target = project
            key = 'planReasoning'
          } else if (phase === 'synthesis' || phase === 'direct') {
            target = project
            key = 'synthesisReasoning'
          } else if (phase === 'verify') {
            target = project
            key = 'verifyReasoning'
          }
          if (!target) return
          const atKey = key === 'reasoning' ? 'reasoningAt' : `${key}At`
          if (!target[key]) target[atKey] = Date.now()
          target[key] = `${target[key] || ''}${event.text || ''}`.slice(-8_000)
          paintStream()
          return
        }
        if (event.type === 'tool-call') {
          const phase = event.phase || (event.taskId ? 'task' : 'plan')
          let target = null
          let assign = null
          if (phase === 'task') {
            target = (project.tasks || []).find((item) => item.id === event.taskId)
          } else if (phase === 'plan') {
            target = { steps: Array.isArray(project.planSteps) ? project.planSteps : [] }
            assign = (steps) => { project.planSteps = steps }
          } else if (phase === 'verify') {
            target = { steps: Array.isArray(project.verifySteps) ? project.verifySteps : [] }
            assign = (steps) => { project.verifySteps = steps }
          } else if (phase === 'synthesis' || phase === 'direct') {
            target = { steps: Array.isArray(project.synthesisSteps) ? project.synthesisSteps : [] }
            assign = (steps) => { project.synthesisSteps = steps }
          }
          if (!target) return
          appendToolStep(target, event)
          if (assign) assign(target.steps)
          paintStream()
          return
        }
        if (event.type === 'tool-result') {
          const phase = event.phase || (event.taskId ? 'task' : 'plan')
          let target = null
          let assign = null
          if (phase === 'task') {
            target = (project.tasks || []).find((item) => item.id === event.taskId)
          } else if (phase === 'plan') {
            target = { steps: Array.isArray(project.planSteps) ? project.planSteps : [] }
            assign = (steps) => { project.planSteps = steps }
          } else if (phase === 'verify') {
            target = { steps: Array.isArray(project.verifySteps) ? project.verifySteps : [] }
            assign = (steps) => { project.verifySteps = steps }
          } else if (phase === 'synthesis' || phase === 'direct') {
            target = { steps: Array.isArray(project.synthesisSteps) ? project.synthesisSteps : [] }
            assign = (steps) => { project.synthesisSteps = steps }
          }
          if (!target) return
          finishToolStep(target, event)
          if (assign) assign(target.steps)
          paintStream()
          return
        }
        const task = (project.tasks || []).find((item) => item.id === event.taskId)
        if (event.type === 'member-failed') {
          const failedMembers = normalizeFailedMembers(event)
          const entry = {
            workerId: event.workerId || '',
            workerLabel: event.label || event.workerLabel || '成员',
            workerModel: event.model || event.workerModel || '',
            taskId: event.taskId || '',
            taskTitle: event.taskTitle || '',
            error: event.error || '',
            errorKind: event.errorKind || '',
            attempt: Number(event.attempt) || 0,
            phase: event.phase || '',
            failedMembers,
            at: Date.now(),
          }
          pushMemberFailure(project, entry)
          if (task) task.memberFailure = entry
          if (failedMembers.length) project.failedMembers = failedMembers
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'task-retry' && task) {
          const attempt = Number(event.attempt)
          task.retry = {
            attempt: Number.isFinite(attempt) && attempt > 0
              ? Math.min(99, Math.round(attempt))
              : (Number(task.attempts) || 1) + 1,
            delayMs: Math.max(0, Number(event.delayMs) || 0),
            error: event.error || '',
            errorKind: event.errorKind || '',
            at: Date.now(),
          }
          task.retryError = event.error || ''
          task.retryErrorKind = event.errorKind || ''
          task.status = 'pending'
          task.ok = true
          task.error = ''
          task.steps = []
          task.reasoning = ''
          task.reasoningAt = 0
          task.startedAt = 0
          task.retrying = false
          task.verifying = false
          if (event.workerId) task.workerId = event.workerId
          if (event.workerLabel) task.workerLabel = event.workerLabel
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'task-reassign' && task) {
          const actor = event.actor === 'lead' ? 'lead' : 'supervisor'
          const failedMembers = normalizeFailedMembers(event)
          const fromLabel = event.fromWorkerLabel || event.fromWorkerId || task.workerLabel || '原成员'
          task.reassign = {
            fromWorkerId: event.fromWorkerId || '',
            fromWorkerLabel: event.fromWorkerLabel || '',
            toWorkerId: event.toWorkerId || '',
            toWorkerLabel: event.toWorkerLabel || '',
            toWorkerModel: event.toWorkerModel || '',
            toWorkerColor: event.toWorkerColor || '',
            actor,
            reason: event.reason || '',
            attempt: Number(event.attempt) || 0,
            failedMembers,
            at: Date.now(),
          }
          task.reassignedFrom = fromLabel
          task.takenOverByLead = actor === 'lead'
          if (event.toWorkerId) task.workerId = event.toWorkerId
          if (event.toWorkerLabel) task.workerLabel = event.toWorkerLabel
          if (event.toWorkerModel) task.workerModel = event.toWorkerModel
          if (event.toWorkerColor) task.workerColor = event.toWorkerColor
          task.status = 'pending'
          task.ok = true
          task.error = ''
          task.retry = null
          task.retrying = false
          task.verifying = false
          task.steps = []
          task.reasoning = ''
          task.reasoningAt = 0
          task.startedAt = 0
          if (failedMembers.length) project.failedMembers = failedMembers
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'task-context' && task) {
          const nextContext = event.context || null
          const nextTotal = Math.max(0, Number(nextContext && nextContext.total) || 0)
          const prevTotal = Math.max(0, Number(task.context && task.context.total) || 0)
          if (nextContext && nextTotal >= prevTotal) task.context = nextContext
          bump(false)
          return
        }
        if (event.type === 'task-start' && task) {
          task.status = 'running'
          task.startedAt = Date.now()
          task.attempts = Number(event.attempt) || task.attempts + 1
          task.context = null
          if (event.workerId) task.workerId = event.workerId
          if (event.workerLabel) task.workerLabel = event.workerLabel
          if (event.workerModel) task.workerModel = event.workerModel
          if (event.workerColor) task.workerColor = event.workerColor
          const wasRetry = event.retry === true || Boolean(task.retry)
          if (task.attempts > 1) {
            task.text = ''
            task.ms = 0
            task.usage = null
            task.ok = true
            task.error = ''
            task.steps = []
            task.reasoning = ''
            task.reasoningAt = 0
          }
          if (task.retry) {
            task.retryError = task.retry.error || ''
            task.retryErrorKind = task.retry.errorKind || ''
            task.retry = null
          }
          task.retrying = wasRetry
          task.verifying = false
          bump(false)
          scrollIfStick()
          return
        }
        if (event.type === 'task-delta' && task) {
          task.text += event.text
          paintStream()
          return
        }
        if (event.type === 'task-done' && task) {
          const result = event.result || {}
          const nextContext = result.context || null
          const nextTotal = Math.max(0, Number(nextContext && nextContext.total) || 0)
          const prevTotal = Math.max(0, Number(task.context && task.context.total) || 0)
          const peakContext = nextContext && nextTotal >= prevTotal
            ? nextContext
            : (task.context || nextContext || null)
          Object.assign(task, {
            status: result.ok ? 'done' : 'error',
            text: result.ok ? (result.text || task.text) : task.text,
            ok: result.ok === true,
            error: result.error || '',
            errorKind: result.errorKind || '',
            ms: result.ms || 0,
            usage: result.usage || null,
            context: peakContext,
            retrying: false,
            verifying: false,
          })
          bump(true)
          return
        }
        if (event.type === 'synthesis-delta') {
          if (!project.final) project.final = { status: 'running', text: '', ok: true, error: '', ms: 0, usage: null }
          project.final.text += event.text
          paintStream()
          return
        }
        if (event.type === 'synthesis-done') {
          const result = event.result || {}
          project.final = {
            text: result.ok ? (result.text || project.final?.text || '') : '',
            ok: result.ok === true,
            error: result.error || '',
            ms: result.ms || 0,
            usage: result.usage || null,
            context: result.context || null,
            status: 'done',
          }
          project.phase = 'done'
          bump(true)
          scrollIfStick()
          return
        }
        if (event.type === 'all-done') {
          project.phase = 'done'
          if (event.stopped === true) {
            project.stopped = true
            round.stopped = true
          }
          if (event.aborted === true) project.aborted = true
          if (project.stopped && !project.final) {
            project.aborted = true
            project.final = {
              text: '',
              ok: false,
              error: '本轮已由用户停止',
              aborted: true,
              stopped: true,
              failure: null,
              ms: 0,
              usage: null,
              context: null,
              status: 'done',
            }
          }
          bump(true)
          return
        }
        if (event.type === 'failed') {
          if (round.stopped) return
          project.gate = null
          const message = event.error || '请求失败'
          setError(message)
          if (!project.final) {
            project.phase = 'done'
            project.final = { text: '', ok: false, error: message, ms: 0, usage: null, status: 'done' }
            bump(true)
          }
        }
      })
    }

    const requestModelTitle = (target, round) => {
      if (!mounted.current || !target || !round || !isDefaultSessionTitle(target.title)) return
      if (titleJobsRef.current.has(target.id)) return
      if (round.stopped || round.error || round.project?.final?.ok === false) return
      if (round.project && (round.project.aborted || round.project.gate || round.project.phase === 'awaiting_user')) return
      const originalTitle = target.title
      const question = String(round.content || '').trim().slice(0, 4000)
      const answer = String(
        round.project
          ? (round.project.final && round.project.final.text) || ''
          : (round.host && round.host.text) || (round.answers || []).map((item) => item.text || '').join('\n'),
      ).trim().slice(0, 6000)
      if (!question && !answer) return
      const effective = effectiveSeatIds(target, rows)
      const targetId = target.architecture === 'peer'
        ? (target.hostSeatId || effective[0] || '')
        : (target.leadSeatId || effective[0] || '')
      titleJobsRef.current.add(target.id)
      requestJson('/api/title', { targetId, question, answer })
        .then((data) => {
          if (!data || data.ok !== true || !data.title) throw new Error('标题生成失败')
          const still = sessionsRef.current.find((item) => item.id === target.id)
          if (!still) return
          if (still.title !== originalTitle && !isDefaultSessionTitle(still.title)) return
          still.title = String(data.title).trim().slice(0, 40)
          bump(true)
        })
        .catch(() => {
          const still = sessionsRef.current.find((item) => item.id === target.id)
          if (!still) return
          if (still.title !== originalTitle && !isDefaultSessionTitle(still.title)) return
          if (applyAutoSessionTitle(still)) bump(true)
        })
        .finally(() => {
          titleJobsRef.current.delete(target.id)
        })
    }

    const prepareDocument = async (file) => {
      const dataUrl = await readFileAsDataUrl(file)
      const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl
      const data = await requestJson('/api/extract', { name: file.name, data: base64 })
      if (!data || data.ok !== true) {
        throw new Error((data && data.error) || `解析 ${file.name} 失败`)
      }
      return {
        id: attachmentId(),
        kind: 'file',
        name: file.name,
        text: data.text || '',
        chars: data.chars || 0,
        truncated: data.truncated === true,
      }
    }

    const addFiles = async (fileList) => {
      const files = [...(fileList || [])]
      if (!files.length) return
      setError('')
      await prepareAttachments(draft, files, prepareImageFile, prepareDocument, updateDraft)
    }

    /** True when the drag payload contains real files (not dragged text/links). */
    const isFileDrag = (event) => {
      const transfer = event && event.dataTransfer
      if (!transfer) return false
      const types = [...(transfer.types || [])]
      if (types.includes('Files')) return true
      return [...(transfer.items || [])].some((item) => item && item.kind === 'file')
    }

    const handleFileDragEnter = (event) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      dragDepthRef.current += 1
      setDragActive(true)
    }

    const handleFileDragOver = (event) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      if (!dragActive) setDragActive(true)
    }

    const handleFileDragLeave = (event) => {
      if (dragDepthRef.current <= 0 && !dragActive) return
      event.preventDefault()
      event.stopPropagation()
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
      if (dragDepthRef.current === 0) setDragActive(false)
    }

    const handleFileDrop = (event) => {
      if (!isFileDrag(event)) return
      event.preventDefault()
      event.stopPropagation()
      const transfer = event.dataTransfer
      const files = [...(transfer?.files || [])]
      if (!files.length && transfer?.items) {
        for (const item of transfer.items) {
          if (item && item.kind === 'file') {
            const file = item.getAsFile()
            if (file) files.push(file)
          }
        }
      }
      dragDepthRef.current = 0
      setDragActive(false)
      if (!files.length) return
      addFiles(files)
      requestAnimationFrame(() => inputRef.current?.focus())
    }

    const handleComposerPaste = (event) => {
      const items = [...(event.clipboardData?.items || [])]
      const files = []
      for (const item of items) {
        if (item && item.kind === 'file') {
          const file = item.getAsFile()
          if (file) files.push(file)
        }
      }
      if (!files.length) return
      event.preventDefault()
      addFiles(files)
    }

    const removeAttachment = (id) => {
      setAttachments((current) => current.filter((item) => item.id !== id))
      setImagePreview((current) => (current && current.id === id ? null : current))
    }

    const imagesOfRound = (round) => (Array.isArray(round.attachments) ? round.attachments : [])
      .filter((item) => item && item.kind === 'image' && item.dataUrl)
      .map((item) => ({ dataUrl: item.dataUrl }))

    const selectSlashItem = (item) => {
      if (!item) return
      setError('')
      setSlashIndex(0)
      setSlashMenuOpen(false)
      if (item.manage) {
        setInput('')
        setSkillManagerOpen(true)
        return
      }
      setInput(`/${item.command} `)
      requestAnimationFrame(() => {
        const node = inputRef.current
        if (!node) return
        node.focus()
        node.setSelectionRange(node.value.length, node.value.length)
      })
    }

    const sendQuestion = async () => {
      const rawText = draft.input.trim()
      const parsedSlash = parseSlashSkillCommand(rawText)
      const text = parsedSlash ? parsedSlash.rest : rawText
      const current = sessionsRef.current.find((item) => item.id === activeIdRef.current)
        || sessionsRef.current[0]
      // 0.2.26: while a project run is active, typing sends a mid-run
      // instruction to the active run instead of starting a new round.
      const runningRoundNow = current ? (current.rounds.find(roundIsRunning) || null) : null
      if (booted && current && current.id === activeId && !draft.pending && runningRoundNow) {
        if (!runningRoundNow.project) return
        const steerAttachments = draft.attachments.slice()
        if (steerAttachments.length) {
          setError('执行中插话只支持文字，请等本轮结束后再发送附件。')
          return
        }
        const steerText = rawText
        if (!steerText) {
          setError('请输入要追加的要求。')
          return
        }
        if (steerText.length > 2000) {
          setError('补充要求最多 2000 字，请缩短后再追加。')
          return
        }
        const steerRun = [...runsRef.current.values()].find((item) => item.round === runningRoundNow) || null
        if (!steerRun || steerRun.stopping || runningRoundNow.stopped) {
          setError('本轮正在停止，无法追加要求。')
          return
        }
        const steerRunId = steerRun.runId || runningRoundNow.runId || ''
        if (!steerRunId) {
          setError('任务尚未开始，请稍候再追加要求。')
          return
        }
        setError('')
        const posted = await postRunSteer(steerRunId, steerText)
        if (!posted.ok) {
          if (posted.code === 'inactive') setError('本轮已结束，无法追加。请等结果出来后重新发送。')
          else if (posted.code === 'full') setError('待处理的补充要求已满，请等下一步生效后再补充。')
          else setError(`追加要求失败：${posted.error || '请稍后重试'}`)
          return
        }
        // Keep the visible question bubble in sync and remember it for tests /
        // reload summaries; the backend queue is authoritative for delivery.
        runningRoundNow.content = runningRoundNow.content
          ? `${runningRoundNow.content}\n\n（执行中追加）${steerText}`
          : `（执行中追加）${steerText}`
        runningRoundNow.steering = [
          ...(Array.isArray(runningRoundNow.steering) ? runningRoundNow.steering : []),
          steerText,
        ]
        setInput('')
        setAttachments([])
        setSlashMenuOpen(false)
        setAttachMenuOpen(false)
        setPermissionMenuOpen(false)
        setGuidanceNotice(posted.pending > 1
          ? `已排队 ${posted.pending} 条补充要求，将在下一步生效。`
          : '已追加补充要求，将在下一步生效。')
        bump(true)
        scrollIfStick()
        return
      }
      if (!booted || current?.id !== activeId || draft.pending || runsRef.current.has(activeId)) return
      const pendingAttachments = draft.attachments.slice()
      if (!current || current.rounds.some(roundIsRunning) || (!rawText && !pendingAttachments.length)) return
      if (!effectiveSeatIds(current, rows).length) {
        setError('这一组还没有入座成员，请先配置 API 座位。')
        return
      }
      const documents = pendingAttachments.filter((item) => item.kind === 'file')
      const images = pendingAttachments.filter((item) => item.kind === 'image')
      let question = text
      if (documents.length) {
        const body = documents.map((item) => `【文件：${item.name}】\n${item.text || ''}`).join('\n\n')
        question = `${text || '请阅读下面的文件内容，并据此回答。'}\n\n${body}`
      } else if (!text) {
        question = parsedSlash ? '请根据当前对话应用这个 skill。' : '请看这些图片。'
      }
      if (parsedSlash) question = `${slashSkillPrompt(parsedSlash.skill)}\n\n${question}`
      if (question.length > MAX_QUESTION_CHARS) {
        setError('问题、技能与附件正文合计超过 40,000 个字符，请缩短内容或分次发送。')
        return
      }
      const displayAttachments = pendingAttachments.map((item) => item.kind === 'image'
        ? { kind: 'image', name: item.name, dataUrl: item.dataUrl }
        : { kind: 'file', name: item.name, chars: item.chars || 0 })
      const projectMode = current.architecture === 'project'
      const round = projectMode
        ? {
          content: rawText,
          attachments: displayAttachments,
          answers: [],
          at: Date.now(),
          elapsedMs: 0,
          stopped: false,
          running: true,
          runStartedAt: Date.now(),
          project: {
            tasks: [],
            final: null,
            leadLabel: '',
            phase: 'planning',
            fallback: false,
            direct: false,
            gate: null,
            planText: '',
            planReasoning: '',
            planSteps: [],
            verifySteps: [],
            synthesisSteps: [],
            synthesisReasoning: '',
          },
        }
        : { content: rawText, attachments: displayAttachments, answers: [], at: Date.now(), elapsedMs: 0, stopped: false, running: true, runStartedAt: Date.now() }
      const roundIndex = current.rounds.length
      current.rounds.push(round)
      const run = beginRun(round, round.runId || '', current.id)
      setInput('')
      setAttachments([])
      setAttachMenuOpen(false)
      setPermissionMenuOpen(false)
      setSlashMenuOpen(false)
      setSlashIndex(0)
      setError('')
      setGuidanceNotice('')
      stickRef.current = true
      setStick(true)
      setThinkingOpen(false)
      setThinkingRows({})
      bump(true)
      requestAnimationFrame(() => scrollBottom())
      const timingStart = Date.now()
      let harnessBridge = null
      try {
        harnessBridge = await openNativeHarnessBridge(activeHarnessPermission, run.controller.signal)
        if (run.stopping) throw new DOMException('已停止', 'AbortError')
        const imagePayload = images.map((item) => ({ dataUrl: item.dataUrl }))
        if (projectMode) await runProject(round, question, roundIndex, null, imagePayload, harnessBridge, run.controller)
        else await runPeer(round, question, roundIndex, imagePayload, harnessBridge, run.controller)
      } catch (err) {
        const aborted = Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'))
        if (round.stopped || aborted) {
          // The user asked to stop: finishRound renders the stopped card / tags
          // instead of a scary "请求失败" banner.
          round.stopped = true
          if (round.project) round.project.stopped = true
        } else {
          setError(`请求失败：${err.message}`)
          if (!projectMode) round.error = `请求失败：${err.message}`
          else if (!round.project.final) round.project.final = { status: 'done', ok: false, error: err.message, text: '' }
        }
      } finally {
        closeNativeHarnessBridge(harnessBridge)
        round.elapsedMs = (Number(round.elapsedMs) || 0) + Math.max(0, Date.now() - timingStart)
        round.running = false
        round.runStartedAt = 0
        finishRound(round, projectMode)
        requestModelTitle(current, round)
        clearRun(run)
        setGuidanceNotice('')
        bump(true)
        requestAnimationFrame(() => scrollIfStick())
      }
    }

    const submitGate = async (round, roundIndex, gate, answers) => {
      const current = sessionsRef.current.find((item) => item.id === activeIdRef.current)
        || sessionsRef.current[0]
      if (!current || current.rounds[roundIndex] !== round || current.rounds.some(roundIsRunning) || runsRef.current.has(current.id)) return
      if (!round.runId) {
        setError('找不到这次运行的检查点，请刷新后重试。')
        return
      }
      setError('')
      round.error = ''
      setPermissionMenuOpen(false)
      round.running = true
      round.runStartedAt = Date.now()
      round.endedAt = 0
      round.stopped = false
      if (round.project && typeof round.project === 'object') round.project.stopped = false
      const timingStart = Date.now()
      let harnessBridge = null
      const run = beginRun(round, '', current.id)
      bump(false)
      try {
        harnessBridge = await openNativeHarnessBridge(activeHarnessPermission, run.controller.signal)
        if (run.stopping) throw new DOMException('已停止', 'AbortError')
        await runProject(round, round.content || '', roundIndex, {
          resumeRunId: round.runId,
          clarifyAnswers: answers,
          gateId: gate.id,
        }, imagesOfRound(round), harnessBridge, run.controller)
      } catch (err) {
        const aborted = Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'))
        if (round.stopped || aborted) {
          round.stopped = true
          if (round.project) round.project.stopped = true
        } else {
          round.error = `继续运行失败：${err.message}`
        }
      } finally {
        closeNativeHarnessBridge(harnessBridge)
        round.elapsedMs = (Number(round.elapsedMs) || 0) + Math.max(0, Date.now() - timingStart)
        round.running = false
        round.runStartedAt = 0
        finishRound(round, true)
        requestModelTitle(current, round)
        clearRun(run)
        bump(true)
        requestAnimationFrame(() => scrollIfStick())
      }
    }

    const sessionRounds = session ? session.rounds : []
    const sessionUsageData = session
      ? sessionUsage(session, rows)
      : { totals: { requests: 0, total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, models: [], cost: { total: 0, currency: 'USD', approximate: true } }
    const totals = sessionUsageData.totals
    const emptyArchitecture = session ? session.architecture : 'project'
    const projectSessions = sessions.filter((item) => item.architecture !== 'peer')
    const debateSessions = sessions.filter((item) => item.architecture === 'peer')
    const hasTrace = sessionRounds.length > 0

    useEffect(() => {
      const scroller = historyScrollerRef.current
      if (!scroller || historyHover) return
      const active = scroller.querySelector('.rtn-history-item.active')
      if (!active) return
      const target = active.offsetTop - Math.max(0, (scroller.clientHeight - active.offsetHeight) / 2)
      scroller.scrollTo({ top: Math.max(0, target), behavior: 'smooth' })
    }, [historyActive, sessionRounds.length, historyHover])
    const lastRound = sessionRounds[sessionRounds.length - 1] || null
    const lastRoundUsage = lastRound ? roundUsage(lastRound, rows) : null
    const lastElapsedSeconds = lastRound
      ? elapsedOfRound(lastRound, clockNow) / 1000
      : 0
    const speed = lastRoundUsage && lastElapsedSeconds > 0
      ? lastRoundUsage.totals.output / lastElapsedSeconds
      : 0
    const cacheRate = totals.cacheRead > 0 && totals.input > 0
      ? (totals.cacheRead / totals.input) * 100
      : null
    const occupancy = session
      ? contextOccupancyOfSession(session, rows)
      : {
        ratio: 0,
        used: 0,
        capacity: 0,
        seatId: '',
        seatLabel: '',
        model: '',
        context: null,
        source: 'empty',
        strategy: 'empty',
        candidates: [],
      }
    const rawContextPct = occupancy.capacity > 0 ? (occupancy.used / occupancy.capacity) * 100 : 0
    const contextPct = rawContextPct > 0 && rawContextPct < 1
      ? '<1%'
      : `${Math.min(100, rawContextPct).toFixed(0)}%`
    const ringPct = Math.max(0, Math.min(100, rawContextPct))
    const peakContext = occupancy.strategy === 'all'
    const contextRoundLabel = Number.isInteger(occupancy.roundIndex) && occupancy.roundIndex === sessionRounds.length - 1
      ? '本轮'
      : '最近一轮'
    const contextTitle = `上下文占用：${contextRoundLabel}所有请求里占用最高的是 ${occupancy.seatLabel || '—'}${occupancy.source ? ` · ${contextSourceLabel(occupancy.source)}` : ''}，约 ${occupancy.used.toLocaleString('en-US')} tokens ÷ 有效输入 ${occupancy.capacity.toLocaleString('en-US')}（窗口 − 最大输出 − 5% 安全余量）。点击查看拆解。`
    const canSteer = runningNow && Boolean(runningRound && runningRound.project)
    const steerActive = canSteer && !draft.pending && booted && input.trim().length > 0
    const sendActive = !draft.pending && !runningNow && booted && (input.trim().length > 0 || attachments.length > 0)
    const slashPattern = /^\/([^\s]*)$/.exec(input)
    const slashQuery = slashPattern ? slashPattern[1].toLowerCase() : ''
    const slashVisible = slashMenuOpen && Boolean(slashPattern)
    const slashItems = []
    if (slashVisible) {
      const rank = (skill) => {
        if (skill.kind === 'harness' && (skill.source === 'user-dsh' || skill.source === 'user-agents')) return 0
        if (skill.kind === 'roundtable') return 1
        return 2
      }
      const matches = skillCatalog
        .filter((skill) => skill.userInvocable !== false && skill.instructions.trim())
        .filter((skill) => !slashQuery || [
          skill.command || skill.id,
          skill.name,
          skill.description,
          skillSourceLabel(skill),
        ].join(' ').toLowerCase().includes(slashQuery))
        .sort((left, right) => (
          rank(left) - rank(right)
          || String(left.command || left.id).localeCompare(String(right.command || right.id))
        ))
      for (const skill of matches) {
        slashItems.push({
          id: `skill:${skill.id}`,
          manage: false,
          command: skill.command || skill.id,
          name: skill.name,
          description: skill.description || '',
          source: skillSourceLabel(skill),
          manual: skill.modelInvocable === false,
        })
      }
      if (!slashQuery || ['skills', 'skill管理', 'skill 管理', 'manage'].some((label) => label.startsWith(slashQuery))) {
        slashItems.push({
          id: 'manage',
          manage: true,
          command: 'skills',
          name: 'skill管理',
          description: '管理圆桌内置与 Harness 全局 skill',
          source: '圆桌',
          manual: false,
        })
      }
    }
    const slashActiveIndex = slashItems.length
      ? Math.min(Math.max(0, slashIndex), slashItems.length - 1)
      : 0

    const placeTracePanel = () => {
      const button = traceButtonRef.current
      if (!button) return
      const app = button.closest('.rtn-app')
      if (!app) return
      const rect = button.getBoundingClientRect()
      const appRect = app.getBoundingClientRect()
      const width = Math.max(180, Math.min(560, appRect.width - 24))
      const left = Math.max(appRect.left + 12, Math.min(rect.left, appRect.right - width - 12))
      setTracePos({
        width: `${width}px`,
        left: `${left}px`,
        bottom: `${Math.max(12, window.innerHeight - rect.top + 8)}px`,
        top: 'auto',
      })
    }

    const toggleTrace = () => {
      if (traceOpen) {
        setTraceOpen(false)
        return
      }
      placeTracePanel()
      setTraceOpen(true)
    }
    const openTrace = () => {
      if (!traceOpen) toggleTrace()
    }

    useEffect(() => {
      if (!traceOpen) return undefined
      const onResize = () => placeTracePanel()
      window.addEventListener('resize', onResize)
      return () => window.removeEventListener('resize', onResize)
    }, [traceOpen])

    const sessionBlock = (item) => {
      const active = Boolean(session && item.id === session.id)
      const menuOpen = sessionMenuId === item.id
      const running = item.rounds.some(roundIsRunning)
      return h('div', {
        className: `rtn-session-block${active ? ' active' : ''}${menuOpen ? ' menu-open' : ''}`,
        key: item.id,
      },
        h('div', { className: 'rtn-session-row' },
          h('button', {
            type: 'button',
            className: `rtn-session${active ? ' active' : ''}`,
            onClick: () => selectActive(item.id),
          },
            h('span', { className: 'rtn-session-leading' },
              h(StarIcon, {
                name: item.architecture === 'peer' ? 'talk' : 'team',
                className: 'rtn-session-icon',
              }),
            ),
            h('span', { className: 'rtn-session-copy' },
              h('span', { className: 'rtn-session-title' }, item.title || '未命名课题组'),
              h('span', { className: 'rtn-session-meta' }, sessionSummary(item, rows)),
            ),
          ),
          h('button', {
            type: 'button',
            className: 'rtn-session-more',
            title: '更多操作',
            'aria-label': `${item.title || '会话'} 更多操作`,
            'aria-haspopup': 'menu',
            'aria-expanded': menuOpen,
            onClick: (event) => {
              event.stopPropagation()
              setSessionMenuId(menuOpen ? '' : item.id)
            },
          }, h(StarIcon, { name: 'dots', className: 'rtn-session-more-icon' })),
          menuOpen
            ? h('div', { className: 'rtn-session-menu', role: 'menu' },
              h('button', {
                type: 'button',
                className: 'rtn-session-menu-item',
                role: 'menuitem',
                onClick: (event) => {
                  event.stopPropagation()
                  setSessionMenuId('')
                  setRenameSessionId(item.id)
                },
              }, h(StarIcon, { name: 'paper', className: 'rtn-session-menu-icon' }), h('span', null, '重命名')),
              h('button', {
                type: 'button',
                className: 'rtn-session-menu-item',
                role: 'menuitem',
                onClick: (event) => {
                  event.stopPropagation()
                  setSessionMenuId('')
                  if (!active) selectActive(item.id)
                  openSessionSettings()
                },
                disabled: running,
                title: running ? '请先停止本轮再修改设置' : undefined,
              }, h(StarIcon, { name: 'team', className: 'rtn-session-menu-icon' }), h('span', null, '对话设置')),
              h('button', {
                type: 'button',
                className: 'rtn-session-menu-item danger',
                role: 'menuitem',
                onClick: (event) => {
                  event.stopPropagation()
                  setSessionMenuId('')
                  requestDeleteSession(item.id)
                },
                disabled: running,
                title: running ? '请先停止本轮再删除会话' : undefined,
              }, h(StarIcon, { name: 'trash', className: 'rtn-session-menu-icon' }), h('span', null, '删除')),
            )
            : null,
        ),
        active && members.length
          ? h('div', { className: 'rtn-session-members' },
            h('span', { className: 'rtn-session-members-label' }, '入座'),
            ...members.map((member) => h('span', { className: 'rtn-member', key: member.id },
              h('i', { style: { background: member.color || undefined } }),
              member.label || member.id,
            )),
          )
          : null,
      )
    }

    const showApproxTip = (event) => {
      setApproxTip({
        left: Math.max(8, Math.min(window.innerWidth - 250, event.clientX + 14)),
        top: Math.max(8, Math.min(window.innerHeight - 40, event.clientY + 18)),
      })
    }
    const hideApproxTip = () => setApproxTip(null)

    const roundMeta = (round, index, visible) => {
      if (!visible) return null
      const usage = roundUsage(round, rows)
      const live = roundIsRunning(round)
      const elapsed = live
        ? elapsedOfRound(round, clockNow)
        : Number(round.elapsedMs ?? round.elapsed) || 0
      const endedAt = live
        ? 0
        : (Number(round.endedAt) || (round.at && elapsed ? Number(round.at) + elapsed : 0))
      const project = round.project || null
      const stopped = round.stopped === true
        || Boolean(project && (project.stopped || (project.final && project.final.stopped)))
      const aborted = !stopped && (
        round.aborted === true
        || Boolean(project && (project.aborted || (project.final && project.final.aborted)))
      )
      const endClock = endedAt ? formatClock(endedAt) : ''
      if (!usage.totals.requests && !elapsed && !endClock) return null
      const endTitle = stopped ? '本轮停止时间' : aborted ? '本轮中止时间' : '本轮完成时间'
      return h('div', { className: 'rtn-round-meta' },
        usage.totals.requests
          ? h('button', {
            type: 'button',
            className: 'rtn-round-usage',
            title: '查看本轮 token 用量与费用估算',
            'aria-label': `查看第 ${index + 1} 轮的用量与费用`,
            onClick: (event) => {
              event.stopPropagation()
              openUsage('round', index, event.currentTarget)
            },
          },
            h(UsageIcon),
            h('span', null, `用量 ${formatTokenCount(usage.totals.total)} tok`),
          )
          : null,
        elapsed
          ? h('span', {
            className: `rtn-round-duration${live ? ' live' : ''}`,
            title: live ? '本轮已执行时间' : '本轮用时',
          }, h(StarIcon, { name: 'time', className: 'rtn-meta-icon' }), h('span', null, seconds(elapsed)))
          : null,
        endClock
          ? h('span', {
            className: `rtn-round-time${stopped ? ' stopped' : aborted ? ' aborted' : ''}`,
            title: `${endTitle}：${new Date(endedAt).toLocaleString('zh-CN')}`,
          }, endClock)
          : null,
      )
    }

    const questionNode = (round) => {
      const attachments = Array.isArray(round.attachments) ? round.attachments : []
      return h('div', { className: 'question' },
        round.content ? h('div', { className: 'question-text' }, round.content) : null,
        attachments.length
          ? h('div', { className: 'bubble-attachments' },
            ...attachments.map((attachment, index) => (
              attachment.kind === 'image'
                ? h('img', {
                  key: `attachment-${index}`,
                  className: 'bubble-img',
                  src: attachment.dataUrl,
                  alt: attachment.name || '图片',
                })
                : h('span', {
                  key: `attachment-${index}`,
                  className: 'bubble-file',
                  title: attachment.name || '',
                },
                  h(FileIcon, { className: 'ui-icon' }),
                  attachment.name || '文件',
                )
            )),
          )
          : null,
      )
    }

    const answerCard = (answer) => {
      const stopped = answer.aborted === true || answer.stopped === true || answer.errorKind === 'aborted'
      const failed = answer.ok === false && !stopped
      return h('article', {
        className: 'card',
        'data-seat': answer.id,
        key: answer.id,
      },
        h('div', { className: 'top' },
          h('i', { className: 'dot', style: { background: answer.color || 'var(--accent)' } }),
          h('strong', null, answer.label || answer.id || '成员'),
          answer.model ? h('span', { className: 'note' }, answer.model) : null,
          h('span', { className: 'meta' }, seconds(answer.ms)),
          stopped ? h('span', { className: 'rtn-stopped-tag' }, '已停止') : null,
        ),
        h('div', { className: `body${failed ? ' failed' : ''}${stopped ? ' rtn-stopped-body' : ''}` },
          failed
            ? (answer.error || '失败')
            : answer.pending && !answer.text
              ? '…'
              : answer.text
                ? h(Markdown, { text: answer.text })
                : stopped
                  ? '已停止'
                  : '',
        ),
      )
    }

    const hostCard = (host) => {
      const stopped = host.aborted === true || host.stopped === true || host.errorKind === 'aborted'
      const failed = host.ok === false && !stopped
      return h('article', {
        className: 'card host-summary',
        'data-seat': host.id,
        key: `host-${host.id || 'summary'}`,
      },
        h('div', { className: 'top' },
          h('i', { className: 'dot', style: { background: host.color || 'var(--accent)' } }),
          h('strong', null, h(MicIcon, { className: 'ui-icon' }), host.label || '主持人'),
          h('span', { className: 'note' }, '会议主持人'),
          host.model ? h('span', { className: 'note' }, host.model) : null,
          h('span', { className: 'meta' }, seconds(host.ms)),
          stopped ? h('span', { className: 'rtn-stopped-tag' }, '已停止') : null,
        ),
        h('div', { className: `body${failed ? ' failed' : ''}${stopped ? ' rtn-stopped-body' : ''}` },
          failed
            ? (host.error || '失败')
            : host.pending && !host.text
              ? '…'
              : host.text
                ? h(Markdown, { text: host.text })
                : stopped
                  ? '已停止'
                  : '',
        ),
      )
    }

    const renderThinkingSteps = (steps, keyPrefix, options = {}) => {
      const list = Array.isArray(steps) ? steps : []
      const reasoning = options.reasoning ? String(options.reasoning) : ''
      const nodes = []
      if (reasoning) {
        nodes.push(h('details', { className: 'rtn-step rtn-step-reason', key: `${keyPrefix}-reason` },
          h('summary', { className: 'rtn-step-summary-row' },
            h('span', { className: 'rtn-step-kind' }, h(TraceKindIcon, { kind: 'think' }), '思考'),
            h('span', { className: 'rtn-step-roll' }, lastLineOf(reasoning, 96) || '展开思考过程'),
          ),
          h('pre', { className: 'rtn-step-detail-pre' }, reasoning),
        ))
      }
      for (const [index, step] of list.entries()) {
        if (!step) continue
        const kind = step.kind || traceKindOf(step.name)
        const running = step.status === 'running'
        const failed = step.ok === false
        nodes.push(h('details', {
          className: `rtn-step${running ? ' running' : ''}${failed ? ' failed' : ''}`,
          key: `${keyPrefix}-step-${step.id || index}`,
        },
          h('summary', { className: 'rtn-step-summary-row' },
            h('span', { className: 'rtn-step-kind' }, h(TraceKindIcon, { kind }), TRACE_KIND_LABELS[kind] || '工具'),
            h('span', { className: 'rtn-step-roll' }, step.summary || step.name || '工具调用'),
            running
              ? h('span', { className: 'rtn-step-running' }, '执行中')
              : h('span', { className: 'rtn-step-time' }, step.ms ? seconds(step.ms) : ''),
          ),
          h('div', { className: 'rtn-step-detail' },
            step.arguments
              ? h('div', { className: 'rtn-step-block' },
                h('span', null, '参数'),
                h('pre', null, step.arguments),
              )
              : null,
            step.text
              ? h('div', { className: 'rtn-step-block' },
                h('span', null, '结果'),
                h('pre', null, step.text),
              )
              : null,
            step.error
              ? h('div', { className: 'rtn-step-block failed' },
                h('span', null, '错误'),
                h('pre', null, step.error),
              )
              : null,
          ),
        ))
      }
      return nodes
    }

    const projectAnswerStarted = (project) => Boolean(
      project
      && project.final
      && typeof project.final.text === 'string'
      && project.final.text.trim(),
    )

    const projectActivityFeed = (project) => {
      if (!project) return null
      const tasks = Array.isArray(project.tasks) ? project.tasks : []
      const phase = project.phase || (tasks.length ? 'executing' : 'planning')
      const items = []
      const add = (item) => { if (item) items.push(item) }
      const leadColor = 'var(--accent)'
      const pushReasoning = ({ key, at, actor, color, text, running }) => {
        const body = String(text || '')
        if (!body.trim()) return
        add({
          key,
          at: Number(at) || 0,
          actor,
          color,
          kind: 'think',
          kindLabel: '思考',
          summary: lastLineOf(body, 120) || '思考中…',
          detail: h('pre', { className: 'rtn-live-pre' }, body),
          running: running === true,
        })
      }
      const pushStep = ({ scope, step, actor, color }) => {
        if (!step) return
        const kind = step.kind || traceKindOf(step.name, step.category)
        const detail = (step.arguments || step.text || step.error)
          ? h('div', { className: 'rtn-live-detail' },
            step.arguments
              ? h('div', { className: 'rtn-live-detail-block' },
                h('span', { className: 'rtn-live-detail-label' }, '参数'),
                h('pre', { className: 'rtn-live-pre' }, step.arguments),
              )
              : null,
            step.text
              ? h('div', { className: 'rtn-live-detail-block' },
                h('span', { className: 'rtn-live-detail-label' }, '结果'),
                h('pre', { className: 'rtn-live-pre' }, step.text),
              )
              : null,
            step.error
              ? h('div', { className: 'rtn-live-detail-block is-failed' },
                h('span', { className: 'rtn-live-detail-label' }, '错误'),
                h('pre', { className: 'rtn-live-pre' }, step.error),
              )
              : null,
          )
          : null
        add({
          key: `${scope}:step:${step.id || step.name || items.length}`,
          at: Number(step.at) || 0,
          actor,
          color,
          kind,
          kindLabel: TRACE_KIND_LABELS[kind] || '工具',
          summary: step.summary || step.name || '工具调用',
          detail,
          running: step.status === 'running',
          failed: step.ok === false || step.status === 'error',
        })
      }
      const pushPending = ({ key, at, actor, color, text }) => {
        add({
          key,
          at: Number(at) || 0,
          actor,
          color,
          kind: 'think',
          kindLabel: TRACE_KIND_LABELS.think || '过程',
          summary: text,
          detail: null,
          pending: true,
        })
      }

      // 主管规划/直答思考：原始规划 JSON 不放这里，放在底部折叠栏。
      if (project.planReasoning) {
        pushReasoning({
          key: 'plan:reason',
          at: project.planReasoningAt || 0,
          actor: '主管',
          color: leadColor,
          text: project.planReasoning,
          running: phase === 'planning' || (phase === 'synthesizing' && project.direct),
        })
      }
      for (const step of Array.isArray(project.planSteps) ? project.planSteps : []) {
        pushStep({ scope: 'plan', step, actor: '主管', color: leadColor })
      }
      if (phase === 'planning' && !project.planReasoning && !(project.planSteps || []).length) {
        pushPending({
          key: 'plan:pending',
          at: project.planStartedAt || 0,
          actor: '主管',
          color: leadColor,
          text: '正在理解需求并拆解任务…',
        })
      }

      // 成员思考与工具执行：每个成员的命令/读取/编辑/执行都逐条进来。
      for (const [taskIndex, task] of tasks.entries()) {
        if (!task) continue
        const worker = task.workerLabel || task.workerId || '成员'
        const color = task.workerColor || 'var(--accent)'
        const startedAt = Number(task.startedAt) || 0
        if (task.reasoning) {
          pushReasoning({
            key: `task:${task.id || taskIndex}:reason`,
            at: task.reasoningAt || startedAt,
            actor: worker,
            color,
            text: task.reasoning,
            running: task.status === 'running',
          })
        }
        for (const step of Array.isArray(task.steps) ? task.steps : []) {
          pushStep({ scope: `task:${task.id || taskIndex}`, step, actor: worker, color })
        }
        const hasTaskActivity = Boolean(task.reasoning) || (Array.isArray(task.steps) && task.steps.length > 0)
        if (task.status === 'running' && !hasTaskActivity) {
          pushPending({
            key: `task:${task.id || taskIndex}:pending`,
            at: startedAt,
            actor: worker,
            color,
            text: task.retrying
              ? `正在重试「${task.title || '子任务'}」…`
              : `正在思考「${task.title || '子任务'}」…`,
          })
        }
      }

      // 成员失败留下可展开的一行，不让错误沉默消失。
      for (const [index, item] of (Array.isArray(project.memberFailures) ? project.memberFailures : []).slice(-5).entries()) {
        if (!item) continue
        add({
          key: `failure:${index}:${item.workerId || ''}:${item.taskId || ''}`,
          at: Number(item.at) || 0,
          actor: item.workerLabel || item.workerId || '成员',
          color: 'var(--star-danger)',
          kind: 'tool',
          kindLabel: '失败',
          summary: `执行失败${item.errorKind ? ` · ${item.errorKind}` : ''}${item.error ? ` · ${shortTraceText(item.error, 90)}` : ''}`,
          detail: h('div', { className: 'rtn-live-detail' },
            h('div', { className: 'rtn-live-detail-block is-failed' },
              h('span', { className: 'rtn-live-detail-label' }, '成员'),
              h('div', { className: 'rtn-live-failure-text' },
                `${item.workerLabel || item.workerId || '成员'}${item.taskTitle ? ` · 任务：${item.taskTitle}` : ''}`,
              ),
            ),
            item.error
              ? h('div', { className: 'rtn-live-detail-block is-failed' },
                h('span', { className: 'rtn-live-detail-label' }, '错误'),
                h('pre', { className: 'rtn-live-pre' }, item.error),
              )
              : null,
          ),
          failed: true,
        })
      }

      // 主管验收
      if (project.verifyReasoning) {
        pushReasoning({
          key: 'verify:reason',
          at: project.verifyReasoningAt || 0,
          actor: '主管',
          color: leadColor,
          text: project.verifyReasoning,
          running: phase === 'verifying',
        })
      }
      for (const step of Array.isArray(project.verifySteps) ? project.verifySteps : []) {
        pushStep({ scope: 'verify', step, actor: '主管', color: leadColor })
      }
      if (phase === 'verifying' && !project.verifyReasoning && !(project.verifySteps || []).length) {
        const verifying = tasks.find((task) => task.verifying)
        pushPending({
          key: 'verify:pending',
          at: project.verifyStartedAt || 0,
          actor: '主管',
          color: leadColor,
          text: verifying ? `正在验收「${verifying.title || '子任务'}」…` : '正在验收成员产出…',
        })
      }

      // 主管汇总/直答：正文开始前的思考；正文一出现，整个 feed 隐藏。
      if (project.synthesisReasoning) {
        pushReasoning({
          key: 'synthesis:reason',
          at: project.synthesisReasoningAt || 0,
          actor: '主管',
          color: leadColor,
          text: project.synthesisReasoning,
          running: phase === 'synthesizing',
        })
      }
      for (const step of Array.isArray(project.synthesisSteps) ? project.synthesisSteps : []) {
        pushStep({ scope: 'synthesis', step, actor: '主管', color: leadColor })
      }
      if (
        phase === 'synthesizing'
        && !project.direct
        && !project.synthesisReasoning
        && !(project.synthesisSteps || []).length
        && !projectAnswerStarted(project)
      ) {
        pushPending({
          key: 'synthesis:pending',
          at: project.synthesisStartedAt || 0,
          actor: '主管',
          color: leadColor,
          text: '正在汇总裁决…',
        })
      }
      if (
        project.direct
        && !projectAnswerStarted(project)
        && !project.planReasoning
        && !(project.planSteps || []).length
      ) {
        pushPending({
          key: 'direct:pending',
          at: project.synthesisStartedAt || project.planStartedAt || 0,
          actor: '主管',
          color: leadColor,
          text: '正在直接回答…',
        })
      }

      if (!items.length) return null
      items.sort((a, b) => (a.at || 0) - (b.at || 0))
      return h('section', { className: 'rtn-live-activity', 'aria-label': '实时思考与执行过程' },
        ...items.map((item) => {
          const summaryChildren = [
            h('span', { className: 'rtn-live-dot', style: { background: item.color || 'var(--accent)' } }),
            h('span', { className: 'rtn-live-actor' }, item.actor),
            h('span', { className: 'rtn-live-kind' }, h(TraceKindIcon, { kind: item.kind || 'tool' }), item.kindLabel || ''),
            h('span', { className: 'rtn-live-text' }, item.summary || ''),
            item.running ? h('span', { className: 'rtn-live-state' }, '进行中') : null,
            item.detail ? h('span', { className: 'rtn-live-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })) : null,
          ]
          if (!item.detail) {
            return h('div', {
              className: `rtn-live-row${item.pending ? ' is-pending' : ''}${item.failed ? ' is-failed' : ''}${item.running ? ' is-running' : ''}`,
              key: item.key,
            }, h('div', { className: 'rtn-live-summary' }, ...summaryChildren))
          }
          return h('details', {
            className: `rtn-live-row${item.failed ? ' is-failed' : ''}${item.running ? ' is-running' : ''}`,
            key: item.key,
          },
            h('summary', { className: 'rtn-live-summary' }, ...summaryChildren),
            item.detail,
          )
        }),
      )
    }

    /**
     * 底部折叠栏：任务拆解 + 成员分工。默认收起；点击展开可看计划、任务
     * brief/验收标准、改派/重试/返工反馈/验收结果和成员产出。
     */
    const projectTaskFold = (project) => {
      if (!project) return null
      const tasks = Array.isArray(project.tasks) ? project.tasks : []
      const phase = project.phase || (tasks.length ? 'executing' : 'planning')
      const open = Boolean(thinkingOpen)
      const doneCount = tasks.filter((task) => task && (task.status === 'done' || task.status === 'error')).length
      const runningCount = tasks.filter((task) => task && task.status === 'running').length
      const summary = tasks.length
        ? `${doneCount}/${tasks.length} 完成${runningCount ? ` · ${runningCount} 项执行中` : ''}${phase === 'verifying' ? ' · 验收中' : ''}${phase === 'synthesizing' ? ' · 汇总中' : ''}`
        : (project.direct ? '主管直接回答' : '主管正在拆解任务…')
      const taskRows = tasks.map((task, index) => {
        if (!task) return null
        const key = `fold-task:${task.id || index}`
        const worker = task.workerLabel || task.workerId || '成员'
        const color = task.workerColor || 'var(--accent)'
        const failed = task.status === 'error' || task.ok === false
        const formatLabel = taskFormatLabel(task)
        const reassignLabel = taskReassignLabel(task)
        const retryLabel = task.retry
          ? retryDelayText(task.retry)
          : (task.status === 'running' && task.retrying ? '重试执行中' : '')
        return h('details', {
          className: `rtn-live-task${task.status === 'running' ? ' is-running' : ''}${failed ? ' is-failed' : ''}`,
          key,
        },
          h('summary', { className: 'rtn-live-task-summary' },
            h('span', { className: 'rtn-live-dot', style: { background: color } }),
            h('span', { className: 'rtn-live-task-title' }, task.title || '子任务'),
            h('span', { className: 'rtn-live-task-worker' }, worker),
            formatLabel ? h('span', { className: 'rtn-live-tag' }, formatLabel) : null,
            reassignLabel
              ? h('span', { className: `rtn-live-tag reassign${task.reassign && task.reassign.actor === 'lead' ? ' takeover' : ''}` }, reassignLabel)
              : null,
            retryLabel ? h('span', { className: 'rtn-live-tag retry' }, '重试') : null,
            h('span', { className: 'rtn-live-task-status' },
              task.verdict && task.verdict.pass === true
                ? h(StarIcon, { name: 'tick', className: 'rtn-task-tick' })
                : null,
              h('span', null, taskTraceStatus(task)),
            ),
            h('span', { className: 'rtn-live-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
          ),
          h('div', { className: 'rtn-live-task-body' },
            h('div', { className: 'rtn-live-task-block' },
              h('span', { className: 'rtn-live-detail-label' }, '任务'),
              h('div', { className: 'rtn-live-task-copy' }, task.brief || '（未填写任务说明）'),
            ),
            h('div', { className: 'rtn-live-task-block' },
              h('span', { className: 'rtn-live-detail-label' }, '验收标准'),
              h('div', { className: 'rtn-live-task-copy' }, task.acceptance || task.brief || '（按任务说明验收）'),
            ),
            task.dependsOn && task.dependsOn.length
              ? h('div', { className: 'rtn-live-task-block' },
                h('span', { className: 'rtn-live-detail-label' }, '依赖'),
                h('div', { className: 'rtn-live-task-copy' }, task.dependsOn.join('、')),
              )
              : null,
            task.reassign
              ? h('div', { className: 'rtn-live-task-block' },
                h('span', { className: 'rtn-live-detail-label' }, reassignLabel || '改派'),
                h('div', { className: 'rtn-live-task-copy' },
                  `${task.reassign.fromWorkerLabel || task.reassignedFrom || '原成员'} → ${task.reassign.toWorkerLabel || task.workerLabel || '新成员'}`,
                  ` · ${task.reassign.reason || (task.reassign.actor === 'lead' ? '由主管接管' : '由主管改派')}`,
                ),
              )
              : null,
            task.retry
              ? h('div', { className: 'rtn-live-task-block' },
                h('span', { className: 'rtn-live-detail-label' }, '重试'),
                h('div', { className: 'rtn-live-task-copy' },
                  `${retryDelayText(task.retry)}${task.retry.error ? ` · ${task.retry.error}` : ''}`,
                ),
              )
              : null,
            task.memberFailure
              ? h('div', { className: 'rtn-live-task-block is-failed' },
                h('span', { className: 'rtn-live-detail-label' }, '成员失败'),
                h('div', { className: 'rtn-live-task-copy' },
                  `${task.memberFailure.workerLabel || task.memberFailure.workerId || '成员'}${task.memberFailure.errorKind ? ` · [${task.memberFailure.errorKind}]` : ''}${task.memberFailure.error ? ` · ${task.memberFailure.error}` : ''}`,
                ),
              )
              : null,
            task.feedback
              ? h('div', { className: 'rtn-live-task-block' },
                h('span', { className: 'rtn-live-detail-label' }, '返工反馈'),
                h('div', { className: 'rtn-live-task-copy' }, task.feedback),
              )
              : null,
            task.verdict
              ? h('div', { className: `rtn-live-task-block${task.verdict.pass === false ? ' is-failed' : ''}` },
                h('span', { className: 'rtn-live-detail-label' }, '验收结果'),
                h('div', { className: 'rtn-live-task-copy' },
                  task.verdict.pass === true
                    ? '通过'
                    : `未通过${task.verdict.feedback ? `：${task.verdict.feedback}` : ''}`,
                ),
              )
              : null,
            task.error
              ? h('div', { className: 'rtn-live-task-block is-failed' },
                h('span', { className: 'rtn-live-detail-label' }, '错误'),
                h('div', { className: 'rtn-live-task-copy' }, task.error),
              )
              : null,
            task.text
              ? h('details', { className: 'rtn-live-task-output' },
                h('summary', null, '成员产出'),
                h('div', { className: 'rtn-live-task-output-body' }, h(Markdown, { text: task.text })),
              )
              : null,
          ),
        )
      })
      return h('section', {
        className: `rtn-thinking-panel rtn-live-task-fold${open ? ' open' : ''}`,
        'aria-label': '任务拆解与分工',
      },
        h('button', {
          type: 'button',
          className: 'rtn-thinking-head',
          'aria-expanded': open,
          onClick: () => setThinkingOpen((value) => !value),
        },
          h('span', { className: 'rtn-thinking-head-main' },
            h('span', { className: 'rtn-thinking-icon' }, h(StarIcon, { name: 'flow', className: 'rtn-trace-icon' })),
            h('strong', { className: 'rtn-thinking-title' }, '任务拆解与分工'),
            h('span', { className: 'rtn-thinking-phase' }, summary),
          ),
          h('span', { className: 'rtn-thinking-head-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
        ),
        open
          ? h('div', { className: 'rtn-thinking-body rtn-live-task-fold-body' },
            tasks.length
              ? taskRows
              : h('div', { className: 'rtn-live-task-empty' }, '主管正在理解需求并拆解任务…'),
            project.planText
              ? h('details', { className: 'rtn-live-plan-raw' },
                h('summary', null, '查看主管原始规划'),
                h('pre', null, project.planText),
              )
              : null,
          )
          : null,
      )
    }

    const projectThinkingNode = (project) => {
      if (!project) return null
      const tasks = Array.isArray(project.tasks) ? project.tasks : []
      const phase = project.phase || (project.final
        ? (project.final.status === 'running' ? 'synthesizing' : 'done')
        : (tasks.length ? 'executing' : 'planning'))
      const hasPlan = phase === 'planning'
        || Boolean(project.planText)
        || Boolean(project.planReasoning)
        || (Array.isArray(project.planSteps) && project.planSteps.length > 0)
      const hasSynth = phase === 'synthesizing'
        || (Array.isArray(project.synthesisSteps) && project.synthesisSteps.length > 0)
        || Boolean(project.synthesisReasoning)
      const hasVerify = phase === 'verifying'
        || (Array.isArray(project.verifySteps) && project.verifySteps.length > 0)
      if (!hasPlan && !tasks.length && !hasSynth && !hasVerify) return null
      const phaseText = projectPhaseText(project)
      const activity = projectLatestActivity(project)
      const latest = activity
        ? `${TRACE_KIND_LABELS[activity.kind] || '过程'} · ${shortTraceText(activity.text, 86)}`
        : ''
      const toggleRow = (key) => {
        setThinkingRows((current) => ({ ...current, [key]: !current[key] }))
      }
      const planOpen = Boolean(thinkingRows.plan)
      const verifyOpen = Boolean(thinkingRows.verify)
      const synthOpen = Boolean(thinkingRows.synthesis)
      const planStatus = tasks.length
        ? `拆解为 ${tasks.length} 项`
        : (phase === 'planning' ? '拆解中…' : '已完成')
      const planSummary = planRollingSummary(project, tasks)
      const planNodes = []
      if (hasPlan) {
        planNodes.push(h('div', { className: `rtn-thinking-item plan${planOpen ? ' open' : ''}`, key: 'thinking-plan' },
          h('button', {
            type: 'button',
            className: 'rtn-thinking-item-head',
            'aria-expanded': planOpen,
            onClick: () => toggleRow('plan'),
          },
            h('span', { className: 'rtn-thinking-avatar', style: { background: 'var(--accent)' } },
              h(TraceKindIcon, { kind: 'think' }),
            ),
            h('span', { className: 'rtn-thinking-worker' }, '主管'),
            h('span', { className: 'rtn-thinking-task' }, '理解需求并拆解任务'),
            h('span', { className: 'rtn-thinking-status' }, planStatus),
            h('span', { className: 'rtn-thinking-row-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
          ),
          planOpen
            ? h('div', { className: 'rtn-thinking-item-body' },
              h('div', { className: 'rtn-thinking-roll' },
                h('span', { className: 'rtn-thinking-roll-label' }, '滚动摘要'),
                h('span', null, planSummary || '主管正在理解需求'),
              ),
              ...renderThinkingSteps(project.planSteps, 'plan', { reasoning: project.planReasoning }),
              project.planText
                ? h('details', { className: 'rtn-plan-raw' },
                  h('summary', null, '查看主管原始规划'),
                  h('pre', null, project.planText),
                )
                : null,
            )
            : null,
        ))
      }
      const taskNodes = tasks.map((task, index) => {
        const key = `task:${task.id || index}`
      const open = Boolean(thinkingRows[key])
      const rolling = taskRollingSummary(task)
      const activityText = task.status === 'running' ? rolling : taskWaitingReason(task, project.tasks)
        const failed = task.status === 'error' || task.ok === false
        const formatLabel = taskFormatLabel(task)
        const reassignLabel = taskReassignLabel(task)
        const retryLabel = task.retry
          ? retryDelayText(task.retry)
          : (task.status === 'running' && task.retrying ? '重试执行中' : '')
        return h('div', {
          className: `rtn-thinking-item${task.status === 'running' ? ' active' : ''}${failed ? ' failed' : ''}${open ? ' open' : ''}`,
          key,
        },
          h('button', {
            type: 'button',
            className: 'rtn-thinking-item-head',
            'aria-expanded': open,
            onClick: () => toggleRow(key),
          },
            h('span', { className: 'rtn-thinking-avatar', style: { background: task.workerColor || 'var(--accent)' } },
              h(TraceKindIcon, { kind: latestStepOf(task.steps)?.kind || 'tool' }),
            ),
            h('span', { className: 'rtn-thinking-worker' }, task.workerLabel || task.workerId || '成员'),
            h('span', { className: 'rtn-thinking-task' }, task.title || '子任务'),
            formatLabel ? h('span', { className: 'rtn-thinking-tag' }, formatLabel) : null,
            reassignLabel
              ? h('span', { className: `rtn-thinking-tag reassign${task.reassign && task.reassign.actor === 'lead' ? ' takeover' : ''}` }, reassignLabel)
              : null,
            retryLabel ? h('span', { className: 'rtn-thinking-tag retry' }, '重试') : null,
            h('span', { className: 'rtn-thinking-status' },
              task.verdict && task.verdict.pass === true
                ? h(StarIcon, { name: 'tick', className: 'rtn-task-tick' })
                : null,
              h('span', null, taskTraceStatus(task)),
            ),
        h('span', { className: 'rtn-thinking-row-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
      ),
      activityText
        ? h('div', { className: 'rtn-thinking-activity', title: activityText }, activityText)
        : null,
      open
            ? h('div', { className: 'rtn-thinking-item-body' },
              h('div', { className: 'rtn-thinking-roll' },
                h('span', { className: 'rtn-thinking-roll-label' }, '滚动摘要'),
                h('span', null, rolling || (task.status === 'pending' ? '等待执行' : '还没有过程信息')),
              ),
              task.reassign
                ? h('div', { className: 'rtn-thinking-reassign' },
                  h('span', null, reassignLabel || '改派'),
                  h('div', null,
                    `${task.reassign.fromWorkerLabel || task.reassignedFrom || '原成员'} → ${task.reassign.toWorkerLabel || task.workerLabel || '新成员'}`,
                    ` · ${task.reassign.reason || (task.reassign.actor === 'lead' ? '由主管接管' : '由主管改派')}`,
                  ),
                  task.reassign.failedMembers && task.reassign.failedMembers.length
                    ? h('div', { className: 'rtn-thinking-failed-members' }, `已失败成员：${task.reassign.failedMembers.join('、')}`)
                    : null,
                )
                : null,
              task.retry
                ? h('div', { className: 'rtn-thinking-retry' },
                  h('span', null, '等待重试'),
                  h('div', null,
                    `第 ${task.retry.attempt || (Number(task.attempts) || 1) + 1} 次尝试 · ${retryDelayText(task.retry)}`,
                    task.retry.error ? ` · ${task.retry.error}` : '',
                    task.retry.errorKind ? `（${task.retry.errorKind}）` : '',
                  ),
                )
                : null,
              task.status === 'running' && task.retrying
                ? h('div', { className: 'rtn-thinking-retry' },
                  h('span', null, '重试执行中'),
                  h('div', null,
                    `第 ${task.attempts || 2} 次尝试`,
                    task.retryError ? ` · 上次失败：${task.retryError}` : '',
                    task.retryErrorKind ? `（${task.retryErrorKind}）` : '',
                  ),
                )
                : null,
              task.memberFailure
                ? h('div', { className: 'rtn-thinking-member-failure' },
                  h('span', null, '成员失败'),
                  h('div', null,
                    `${task.memberFailure.workerLabel || task.memberFailure.workerId || '成员'}${task.memberFailure.workerModel ? `（${task.memberFailure.workerModel}）` : ''}`,
                    task.memberFailure.errorKind ? ` · [${task.memberFailure.errorKind}]` : '',
                    task.memberFailure.error ? ` · ${task.memberFailure.error}` : '',
                  ),
                )
                : null,
              ...renderThinkingSteps(task.steps, key, { reasoning: task.reasoning }),
              task.feedback
                ? h('div', { className: 'rtn-thinking-feedback' },
                  h('span', null, '主管反馈'),
                  h('div', null, task.feedback),
                )
                : null,
              task.error
                ? h('div', { className: 'rtn-thinking-error' }, task.error)
                : null,
              task.text
                ? h('div', { className: 'rtn-thinking-output' },
                  h('div', { className: 'rtn-thinking-block-title' }, '输出'),
                  h(Markdown, { text: task.text }),
                )
                : null,
            )
            : null,
        )
      })
      const failureNodes = []
      const memberFailures = Array.isArray(project.memberFailures) ? project.memberFailures : []
      if (memberFailures.length) {
        failureNodes.push(h('div', { className: 'rtn-thinking-failures', key: 'thinking-member-failures' },
          h('div', { className: 'rtn-thinking-failures-head' },
            h('span', null, '成员失败记录'),
            h('span', { className: 'rtn-thinking-failures-count' }, `${memberFailures.length} 次`),
          ),
          ...memberFailures.slice(-5).reverse().map((item, index) => h('div', {
            className: 'rtn-thinking-failure-row',
            key: `failure-${index}`,
          },
            h('strong', null, item.workerLabel || item.workerId || '成员'),
            h('span', null, [
              item.errorKind ? `[${item.errorKind}]` : '',
              item.error || (item.taskTitle ? `任务「${item.taskTitle}」失败` : '执行失败'),
            ].filter(Boolean).join(' ')),
            item.taskTitle ? h('small', null, `任务：${item.taskTitle}`) : null,
            item.failedMembers && item.failedMembers.length
              ? h('small', null, `已失败成员：${item.failedMembers.join('、')}`)
              : null,
          )),
        ))
      }
      const verifyNodes = []
      if (hasVerify) {
        verifyNodes.push(h('div', { className: `rtn-thinking-item${verifyOpen ? ' open' : ''}`, key: 'thinking-verify' },
          h('button', {
            type: 'button',
            className: 'rtn-thinking-item-head',
            'aria-expanded': verifyOpen,
            onClick: () => toggleRow('verify'),
          },
            h('span', { className: 'rtn-thinking-avatar', style: { background: 'var(--accent)' } },
              h(TraceKindIcon, { kind: 'think' }),
            ),
            h('span', { className: 'rtn-thinking-worker' }, '主管'),
            h('span', { className: 'rtn-thinking-task' }, '验收裁决'),
            h('span', { className: 'rtn-thinking-status' }, phase === 'verifying' ? '验收中…' : `${project.verifyRounds || 0} 轮`),
            h('span', { className: 'rtn-thinking-row-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
          ),
          verifyOpen
            ? h('div', { className: 'rtn-thinking-item-body' },
              ...renderThinkingSteps(project.verifySteps, 'verify', { reasoning: project.verifyReasoning }),
              tasks.some((task) => task.verdict && task.verdict.pass === false)
                ? h('div', { className: 'rtn-thinking-feedback' },
                  h('span', null, '需要返工'),
                  h('div', null, tasks
                    .filter((task) => task.verdict && task.verdict.pass === false)
                    .map((task) => `「${task.title}」${task.verdict.feedback || ''}`)
                    .join('；')),
                )
                : null,
            )
            : null,
        ))
      }
      const synthNodes = []
      if (hasSynth) {
        synthNodes.push(h('div', { className: `rtn-thinking-item${synthOpen ? ' open' : ''}`, key: 'thinking-synthesis' },
          h('button', {
            type: 'button',
            className: 'rtn-thinking-item-head',
            'aria-expanded': synthOpen,
            onClick: () => toggleRow('synthesis'),
          },
            h('span', { className: 'rtn-thinking-avatar', style: { background: 'var(--accent)' } },
              h(TraceKindIcon, { kind: 'think' }),
            ),
            h('span', { className: 'rtn-thinking-worker' }, '主管'),
            h('span', { className: 'rtn-thinking-task' }, '汇总裁决'),
            h('span', { className: 'rtn-thinking-status' }, phase === 'synthesizing' ? '汇总中…' : '完成'),
            h('span', { className: 'rtn-thinking-row-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
          ),
          synthOpen
            ? h('div', { className: 'rtn-thinking-item-body' },
              ...renderThinkingSteps(project.synthesisSteps, 'synthesis', { reasoning: project.synthesisReasoning }),
            )
            : null,
        ))
      }
      return h('div', { className: `rtn-thinking-panel${thinkingOpen ? ' open' : ''}` },
        h('button', {
          type: 'button',
          className: 'rtn-thinking-head',
          'aria-expanded': thinkingOpen,
          onClick: () => setThinkingOpen((value) => !value),
        },
          h('span', { className: 'rtn-thinking-head-main' },
            h('span', { className: 'rtn-thinking-icon' },
              h(TraceKindIcon, { kind: activity?.kind || (phase === 'planning' ? 'think' : 'tool') }),
            ),
            h('strong', { className: 'rtn-thinking-title' }, '思考过程'),
            h('span', { className: 'rtn-thinking-phase' }, phaseText),
          ),
          latest ? h('span', { className: 'rtn-thinking-latest' }, latest) : null,
          h('span', { className: 'rtn-thinking-head-caret', 'aria-hidden': true }, h(StarIcon, { name: 'next', className: 'rtn-caret-icon' })),
        ),
        thinkingOpen
          ? h('div', { className: 'rtn-thinking-body' },
            ...planNodes,
            ...taskNodes,
            ...failureNodes,
            ...verifyNodes,
            ...synthNodes,
            tasks.some((task) => task.status === 'pending') && !tasks.some((task) => task.status === 'running')
              ? h('div', { className: 'rtn-thinking-waiting' },
                tasks.some((task) => task.retry)
                  ? '等待重试…'
                  : '等待执行结果…')
              : null,
          )
          : null,
      )
    }

    const roundDeliverables = (round) => {
      const project = round && round.project
      if (project) {
        const final = project.final
        if (!final || final.ok === false || final.aborted || final.stopped) return []
        const passedTaskTexts = (project.tasks || [])
          .filter((task) => task && task.deliverable === 'file' && task.status === 'done'
            && task.verdict && task.verdict.pass !== false && task.text)
          .map((task) => task.text)
        // 0.2.19: a file task that did not pass acceptance must never become a
        // deliverable card just because it was mentioned in the final answer.
        const rejectedTaskTexts = (project.tasks || [])
          .filter((task) => task && task.deliverable === 'file' && task.text
            && !(task.status === 'done' && task.verdict && task.verdict.pass !== false))
          .map((task) => task.text)
        return collectDeliverableFiles({
          finalText: final.text || '',
          taskTexts: passedTaskTexts,
          rejectedTaskTexts,
        }, linkRoots)
      }
      if (round && round.host && round.host.text && !round.host.pending) {
        return collectDeliverableFiles({ finalText: round.host.text }, linkRoots)
      }
      return []
    }

    const deliverablesNode = (files) => {
      if (!files.length) return null
      return h('section', { className: 'rtn-deliverables', 'aria-label': '交付文件' },
        h('div', { className: 'rtn-deliverables-head' }, '交付文件'),
        h('div', { className: 'rtn-deliverables-grid' },
          ...files.map((file) => h('div', { className: 'rtn-file-card', key: file.key },
            h('button', {
              type: 'button',
              className: 'rtn-file-card-main',
              title: `在 Harness 中预览 ${file.name}`,
              onClick: () => openLink(file.resolved.raw, 'file'),
            },
              h('span', { className: 'rtn-file-card-icon' }, h(FileIcon, { className: 'rtn-file-card-glyph' })),
              h('span', { className: 'rtn-file-card-text' },
                h('strong', null, file.name),
                h('small', null, file.extension ? file.extension.toUpperCase() : '文件'),
              ),
              h(StarIcon, { name: 'next', className: 'rtn-file-card-arrow' }),
            ),
            h('button', {
              type: 'button',
              className: 'rtn-file-card-reveal',
              title: '打开文件所在地',
              'aria-label': `打开 ${file.name} 所在位置`,
              onClick: (event) => {
                event.stopPropagation()
                revealResolvedFile(file.resolved)
              },
            }, h(OpenFolderIcon)),
          )),
        ),
      )
    }

    const projectSummaryNode = (project) => {
      const tasks = Array.isArray(project && project.tasks) ? project.tasks : []
      if (!tasks.length) return null
      const accepted = tasks.filter((task) => task && task.verdict && task.verdict.pass === true).length
      return h('section', { className: 'rtn-plan-summary', 'aria-label': '执行与验收' },
        h('div', { className: 'rtn-plan-summary-head' },
          h('span', { className: 'rtn-plan-summary-heading' }, '执行与验收'),
          h('span', { className: 'rtn-plan-summary-count' }, `${accepted} / ${tasks.length} 项已验收`),
          h('button', {
            type: 'button',
            className: 'rtn-plan-summary-trace',
            title: '查看执行轨迹',
            onClick: openTrace,
          }, h(StarIcon, { name: 'flow', className: 'rtn-plan-summary-trace-icon' }), h('span', null, '轨迹')),
        ),
        ...tasks.map((task) => {
          const pass = task && task.verdict && task.verdict.pass === true
          const rejected = task && task.verdict && task.verdict.pass === false
          const failed = task && (task.ok === false || task.status === 'error')
          const running = task && task.status === 'running'
          const meta = pass ? '已验收'
            : rejected ? '未通过验收'
              : failed ? '执行失败'
                : running ? '执行中'
                  : '待验收'
          return h('div', {
            className: `rtn-plan-summary-row${pass ? ' ok' : rejected || failed ? ' bad' : running ? ' active' : ''}`,
            key: `summary-${task.id || task.title}`,
          },
            h('span', { className: 'rtn-plan-summary-mark' },
              pass ? h(StarIcon, { name: 'tick', className: 'rtn-plan-summary-icon' })
                : rejected || failed ? h(StarIcon, { name: 'close', className: 'rtn-plan-summary-icon' })
                  : running ? h('i', { className: 'rtn-plan-summary-dot' })
                    : null,
            ),
            h('span', { className: 'rtn-plan-summary-task' }, task.title || '子任务'),
            h('span', { className: 'rtn-plan-summary-meta' },
              `${task.workerLabel || task.workerId || '成员'}　·　${meta}`,
            ),
          )
        }),
      )
    }

    const projectRound = (round, index) => {
      const project = round.project || {}
      const gate = project.gate && Array.isArray(project.gate.questions) ? project.gate : null
      const final = project.final
      const phase = project.phase || (final
        ? (final.status === 'running' ? 'synthesizing' : 'done')
        : (Array.isArray(project.tasks) && project.tasks.length ? 'executing' : 'planning'))
      const finalRunning = Boolean(final && final.status === 'running')
      const running = !gate && phase !== 'done' && phase !== 'awaiting_user' && (!final || finalRunning)
      const stoppedFinal = Boolean(project.stopped || (final && final.stopped))
      const abortedFinal = Boolean(project.aborted || (final && final.aborted))
      const answerStarted = projectAnswerStarted(project)
      const showActivityFeed = !gate && running && !answerStarted
      const showTaskFold = !gate && !project.direct && (running || abortedFinal)
      let body
      if (gate) {
        body = h(GateCard, {
          key: gate.id,
          gate,
          busy: runningNow,
          onSubmit: (answers) => submitGate(round, index, gate, answers),
        })
      } else if (final) {
        const failed = final.ok === false
        const stopped = stoppedFinal
        const aborted = abortedFinal
        body = aborted
          ? h('article', { className: `card project-final project-aborted-card${stopped ? ' project-stopped-card' : ''}`, role: 'alert' },
            h('div', { className: 'rtn-abort-head' },
              h('span', { className: 'rtn-abort-glyph', 'aria-hidden': true }, stopped ? '■' : '!'),
              h('div', { className: 'rtn-abort-copy' },
                h('strong', null, stopped ? '本轮已由用户停止' : '主管中止报告'),
                h('span', null, stopped
                  ? '已停止 · 未继续执行 / 未返工 / 未再次汇总'
                  : '本轮已中止 · 未继续执行 / 未返工 / 未再次汇总'),
              ),
            ),
            h('div', { className: 'rtn-abort-body' },
              final.text
                ? h(Markdown, { text: final.text })
                : (stopped ? '本轮已由用户停止，未继续执行。' : (final.error || '本轮已中止。')),
            ),
            project.failedMembers && project.failedMembers.length
              ? h('div', { className: 'rtn-abort-failed-members' }, `已失败成员：${project.failedMembers.join('、')}`)
              : null,
            h('div', { className: 'project-answer-meta' }, project.leadModel || project.leadLabel || '主管'),
          )
          : h('article', { className: 'card project-final' },
            h('div', { className: `body project-final-body${failed ? ' failed' : ''}` },
              failed
                ? (final.error || '汇总失败')
                : final.text
                  ? h(Markdown, { text: final.text })
                  : '…',
            ),
            h('div', { className: 'project-answer-meta' }, project.leadModel || project.leadLabel || '主管'),
          )
      } else if (phase !== 'done') {
        body = null
      } else {
        body = h('div', { className: 'pending' }, '没有收到主管的答案。')
      }
      return h('div', { className: 'round project-round', key: `round-${index}`, 'data-round-index': index },
        questionNode(round),
        round.error ? h('div', { className: 'rtn-round-error' }, round.error) : null,
        showActivityFeed ? projectActivityFeed(project) : null,
        showTaskFold ? projectTaskFold(project) : null,
        (phase === 'done' && !abortedFinal && !stoppedFinal) ? projectSummaryNode(project) : null,
        body,
        phase === 'done' ? deliverablesNode(roundDeliverables(round)) : null,
        roundMeta(round, index, !gate && (running || phase === 'done' || phase === undefined)),
      )
    }

    const peerRound = (round, index) => {
      const done = (round.answers || []).every((answer) => !answer.pending)
        && (!round.host || !round.host.pending)
      return h('div', { className: 'round', key: `round-${index}`, 'data-round-index': index },
        questionNode(round),
        round.error ? h('div', { className: 'rtn-round-error' }, round.error) : null,
        (round.answers || []).length
          ? h('div', { className: 'answers' }, ...round.answers.map((answer) => answerCard(answer)))
          : h('div', { className: 'pending' }, roundIsRunning(round) ? '桌上正在回答…' : (round.stopped ? '已停止' : '没有回答')),
        round.host
          ? (round.host.pending && !round.host.text
            ? h('div', { className: 'rtn-host-pending' },
              h('span', { className: 'dot', 'aria-hidden': true }),
              h('span', null, '主持人正在汇总…'),
            )
            : hostCard(round.host))
          : null,
        deliverablesNode(roundDeliverables(round)),
        roundMeta(round, index, done || roundIsRunning(round)),
      )
    }

    const usageOverlay = (() => {
      if (!usagePopup || !session) return null
      if (usagePopup.scope === 'context') {
        const context = occupancy.context
        const percent = occupancy.capacity > 0 ? (occupancy.used / occupancy.capacity) * 100 : 0
        const totalText = `~${formatTokenCount(occupancy.used)} / ${formatTokenCount(occupancy.capacity)}`
        const head = h('div', { className: 'rtn-usage-head rtn-context-head' },
          h('div', { className: 'rtn-usage-title' },
            h('strong', null, `上下文已用 ${Math.min(999, percent).toFixed(0)}%`),
            h('span', null, peakContext ? `${contextRoundLabel}最高占用 · 全部请求取最高` : '尚无请求'),
          ),
          h('span', { className: 'rtn-usage-total' }, totalText),
        )
        const parts = context
          ? [
            ['system', '系统提示词', context.system],
            ['tools', '工具定义', context.tools],
            ['conversation', '对话消息', context.conversation],
          ]
          : []
        const fraction = Math.min(100, Math.max(0, percent))
        const body = h('div', { className: 'rtn-usage-body rtn-context-body' },
          h('div', { className: 'rtn-context-seat' },
            h('span', null, `占用最高：${occupancy.seatLabel || '—'} · ${contextSourceLabel(occupancy.source)}`),
            occupancy.model ? h('small', null, occupancy.model) : null,
          ),
          h('div', { className: 'rtn-context-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(fraction) },
            h('span', { style: { width: `${fraction}%` } }),
          ),
          parts.length
            ? h('div', { className: 'rtn-context-parts' },
              ...parts.map(([key, label, value]) => h('div', { className: 'rtn-context-part', key },
                h('i', { className: 'rtn-context-dot', 'data-kind': key }),
                h('span', { className: 'rtn-context-label' }, label),
                h('span', { className: 'rtn-context-value' }, `~${formatTokenCount(value)}`),
              )),
            )
            : h('p', { className: 'rtn-usage-note' }, '这一轮还没有记录分类；下一轮主请求后会显示系统提示词 / 工具定义 / 对话消息拆解。'),
          h('p', { className: 'rtn-usage-note' },
            `约 ${occupancy.used.toLocaleString('en-US')} / ${occupancy.capacity.toLocaleString('en-US')} tokens；分类为按请求文本估算。`,
          ),
        )
        return h('div', {
          className: 'rtn-usage-popover rtn-context-popover',
          ref: usagePopoverRef,
          role: 'dialog',
          'aria-label': '上下文占用',
          style: {
            left: `${usagePos?.left ?? 0}px`,
            top: `${usagePos?.top ?? 0}px`,
            visibility: usagePos ? 'visible' : 'hidden',
          },
        }, head, body)
      }
      const data = usagePopup.scope === 'session'
        ? sessionUsageData
        : (sessionRounds[usagePopup.roundIndex] ? roundUsage(sessionRounds[usagePopup.roundIndex], rows) : null)
      if (!data) return null
      const costMode = usagePopup.mode === 'cost'
      const isRound = usagePopup.scope === 'round'
      const title = costMode
        ? (isRound ? '本轮费用' : '会话费用')
        : (isRound ? '本轮用量' : '会话总计')
      const subtitle = isRound ? `第 ${usagePopup.roundIndex + 1} 轮` : '当前会话 · 全部轮次'
      const t = data.totals
      const totalText = costMode ? `≈ ${formatCost(data.cost.total)}` : `${t.total.toLocaleString('en-US')} tok`
      const toggle = h('button', {
        type: 'button',
        className: 'rtn-usage-mode-toggle',
        'data-mode': costMode ? 'cost' : 'tokens',
        title: costMode ? '切换回 token 用量' : '切换到费用视图',
        'aria-label': costMode ? '切换回 token 用量' : '切换到费用视图',
        onClick: (event) => {
          event.stopPropagation()
          setApproxTip(null)
          setUsagePopup({ ...usagePopup, mode: costMode ? 'tokens' : 'cost' })
        },
      }, h(costMode ? UsageIcon : CoinIcon))
      const head = h('div', { className: 'rtn-usage-head' },
        toggle,
        h('div', { className: 'rtn-usage-title' },
          h('strong', null, title),
          h('span', null, subtitle),
        ),
        h('span', {
          className: 'rtn-usage-total',
          'data-approx': costMode ? 'true' : undefined,
          onMouseMove: costMode ? showApproxTip : undefined,
          onMouseLeave: costMode ? hideApproxTip : undefined,
        }, totalText),
      )
      let body
      if (!t.requests) {
        body = h('div', { className: 'rtn-usage-body' },
          h('p', { className: 'rtn-usage-note' }, '还没有可统计的模型调用。'),
        )
      } else if (costMode) {
        const rows = data.models.map((item) => h('div', {
          className: 'rtn-usage-row-item',
          key: `${item.label}-${item.model}`,
        },
          h('div', { className: 'rtn-usage-cost-model' },
            h('span', null, item.label || '成员'),
            h('small', null, item.model || '模型未知'),
          ),
          h('span', {
            className: 'rtn-usage-cost-amount',
            'data-approx': 'true',
            onMouseMove: showApproxTip,
            onMouseLeave: hideApproxTip,
          }, `≈ ${formatCost(item.cost)}`),
        ))
        body = h('div', { className: 'rtn-usage-body' },
          ...rows,
          h('p', { className: 'rtn-usage-note' }, '按模型公开价估算（USD）；实际以供应商账单为准。'),
        )
      } else {
        const modelLines = data.models.map((item) => h('div', {
          className: 'rtn-usage-model-line',
          key: `${item.label}-${item.model}`,
        }, item.model ? `${item.label} / ${item.model}` : item.label))
        const cached = Math.min(t.input, t.cacheRead)
        const cacheRate = t.input > 0 && t.cacheRead > 0 ? (cached / t.input) * 100 : null
        const metric = (label, value) => h('div', { className: 'rtn-usage-row-item' },
          h('span', { className: 'rtn-usage-label' }, label),
          h('span', { className: 'rtn-usage-value' }, value),
        )
        body = h('div', { className: 'rtn-usage-body' },
          h('div', { className: 'rtn-usage-models' },
            h('span', { className: 'rtn-usage-label' }, '提供方 / 模型'),
            h('div', { className: 'rtn-usage-models-list' }, ...modelLines),
          ),
          h('div', { className: 'rtn-usage-divider' }),
          metric('缓存命中', cacheRate === null ? '—' : `${cacheRate.toFixed(1)}%`),
          metric('未缓存输入', `${Math.max(0, t.input - cached).toLocaleString('en-US')} tok`),
          metric('缓存读取', `${cached.toLocaleString('en-US')} tok`),
          metric('缓存写入', `${(t.cacheWrite || 0).toLocaleString('en-US')} tok`),
          metric('输出', `${t.output.toLocaleString('en-US')} tok`),
        )
      }
      return h('div', {
        className: 'rtn-usage-popover',
        ref: usagePopoverRef,
        role: 'dialog',
        'aria-label': '用量明细',
        style: {
          left: `${usagePos?.left ?? 0}px`,
          top: `${usagePos?.top ?? 0}px`,
          visibility: usagePos ? 'visible' : 'hidden',
        },
      }, head, body)
    })()
    const approxTipNode = approxTip
      ? h('div', {
        className: 'rtn-approx-tip',
        role: 'tooltip',
        style: { left: `${approxTip.left}px`, top: `${approxTip.top}px` },
      }, '此金额为大约金额，并非准确数额')
      : null

    const deleteSessionTarget = deleteSessionId
      ? sessions.find((item) => item.id === deleteSessionId) || null
      : null
    const historyHoverPreview = historyHover && sessionRounds[historyHover.index]
      ? roundHistoryPreview(sessionRounds[historyHover.index])
      : null

    return h(LinkContext.Provider, { value: linkContextValue },
      h(React.Fragment, null,
      h('style', { dangerouslySetInnerHTML: { __html: styles + legacyStyles + onboardingStyles + starStyles + cardCoverStyles } }),
      h('div', {
        className: `rtn-app${themeMode === 'dark' ? ' rtn-star-dark' : themeMode === 'light' ? ' rtn-star-light' : ''}${!sidebarOpen ? ' rtn-sidebar-closed' : ''}${dragActive ? ' rtn-drag-active' : ''}`,
        ref: appRef,
        onDragEnter: handleFileDragEnter,
        onDragOver: handleFileDragOver,
        onDragLeave: handleFileDragLeave,
        onDrop: handleFileDrop,
      },
        !sidebarOpen ? h('div', { className: 'rtn-rail' },
          h('button', {
            type: 'button',
            className: 'rtn-rail-btn',
            title: sidebarOpen ? '收起侧边栏' : '展开侧边栏',
            'aria-label': sidebarOpen ? '收起侧边栏' : '展开侧边栏',
            'aria-expanded': sidebarOpen,
            onClick: () => setSidebarOpen((value) => !value),
          }, h(PanelIcon)),
          h('button', {
            type: 'button',
            className: 'rtn-rail-btn',
            title: '搜索对话',
            'aria-label': '搜索对话',
            onClick: () => setSearchOpen(true),
          }, h(SearchIcon)),
        ) : null,
        sidebarOpen
          ? h('div', {
            className: 'rtn-side-backdrop',
            'aria-hidden': true,
            onClick: () => setSidebarOpen(false),
          })
          : null,
        sidebarOpen ? h('aside', { className: 'rtn-side' },
          h('div', { className: 'rtn-side-brand' },
            h(StarIcon, { name: 'logo', className: 'rtn-side-brand-mark' }),
            h('span', { className: 'rtn-side-brand-name' }, '圆桌 AI'),
            h('button', {
              type: 'button',
              className: 'rtn-side-collapse',
              title: '收起侧边栏',
              'aria-label': '收起侧边栏',
              onClick: () => setSidebarOpen(false),
            }, h(StarIcon, { name: 'side', className: 'rtn-side-collapse-icon' })),
          ),
          h('button', { type: 'button', className: 'rtn-new', onClick: () => openCreateDialog('project') },
            h(StarIcon, { name: 'add', className: 'rtn-new-icon' }),
            h('span', null, '新会话'),
          ),
          h('button', { type: 'button', className: 'rtn-side-link', onClick: () => setSearchOpen(true) },
            h(SearchIcon, { className: 'rtn-side-icon' }),
            h('span', null, '搜索历史'),
          ),
          h('button', { type: 'button', className: 'rtn-side-link', onClick: openCardLibrary },
            h(CardsIcon),
            h('span', null, '成员卡'),
            h('small', null, `${cards.length} 张`),
          ),
          h('button', { type: 'button', className: 'rtn-side-link', onClick: () => setSkillManagerOpen(true) },
            h(StarIcon, { name: 'flow', className: 'rtn-side-icon' }),
            h('span', null, '技能库'),
          ),
          h('div', { className: 'rtn-side-scroll' },
            h('div', { className: 'rtn-debate-group' },
            h('div', { className: 'rtn-debate-head' },
              h('button', {
                type: 'button',
                className: 'rtn-side-link rtn-debate-toggle',
                'aria-expanded': debatesOpen,
                onClick: () => setDebatesOpen((value) => !value),
              },
                h(DebateIcon),
                h('span', null, '辩论会'),
                h('span', { className: `rtn-debate-caret${debatesOpen ? ' open' : ''}` }, h(ChevronIcon)),
              ),
              h('button', {
                type: 'button',
                className: 'rtn-debate-new',
                title: '新建辩论会',
                'aria-label': '新建辩论会',
                onClick: () => openCreateDialog('peer'),
              }, h(PlusIcon)),
            ),
            debatesOpen
              ? h('div', { className: 'rtn-sessions' },
                ...(debateSessions.length
                  ? debateSessions.map((item) => sessionBlock(item))
                  : [h('p', { className: 'rtn-side-empty', key: 'debate-empty' }, '还没有辩论会')]),
              )
              : null,
          ),
            h('div', { className: 'rtn-side-label' }, '项目组'),
            h('div', { className: 'rtn-sessions' },
              ...(projectSessions.length
                ? projectSessions.map((item) => sessionBlock(item))
                : [h('p', { className: 'rtn-side-empty', key: 'project-empty' }, '还没有课题组')]),
            ),
          ),
          h('div', { className: 'rtn-side-legacy-foot rtn-legacy-ui rtn-legacy-inline' },
            h('div', { className: 'rtn-side-foot' },
              h('div', { className: 'rtn-side-foot-gear' },
              gearMenuOpen
                ? h('div', { className: 'gear-menu' },
                  h('button', {
                    type: 'button',
                    className: 'menu-item rtn-gear-menu-item',
                    onClick: () => {
                      setGearMenuOpen(false)
                      openSettings()
                    },
                  }, h(StarIcon, { name: 'gear', className: 'rtn-gear-menu-icon' }), h('span', null, 'API 设置')),
                )
                : null,
              h('button', {
                id: 'rtn-settings-gear',
                type: 'button',
                className: 'rtn-side-foot-btn',
                title: '设置',
                'aria-expanded': gearMenuOpen,
                onClick: () => setGearMenuOpen((open) => !open),
              }, h(SettingsIcon, { className: 'rtn-foot-icon' }), h('span', null, '设置')),
              ),
              h('button', {
                type: 'button',
                className: 'rtn-side-foot-btn rtn-theme-toggle',
                title: '切换明暗',
                'aria-label': '切换明暗',
                onClick: toggleTheme,
              }, h(StarIcon, { name: 'moon', className: 'rtn-foot-icon' })),
            ),
          ),
        ) : null,
        h('main', { className: `rtn-main${sessionRounds.length > 1 ? ' rtn-has-history' : ''}` },
          h('div', { className: 'rtn-top' },
            h('div', { className: 'rtn-top-heading' },
              h('span', { className: 'rtn-top-title' }, session?.title || '圆桌ai'),
              session
                ? h('span', { className: 'rtn-top-badge' }, session.architecture === 'peer' ? '辩论会' : '项目组')
                : null,
            ),
            h('div', { className: 'rtn-top-actions' },
              session
                ? h('button', {
                  type: 'button',
                  className: 'rtn-top-action',
                  title: runningNow ? '请先停止本轮再修改设置' : '对话设置',
                  'aria-label': '对话设置',
                  disabled: runningNow,
                  onClick: openSessionSettings,
                }, h(StarIcon, { name: 'team', className: 'rtn-top-action-icon' }))
                : null,
              session
                ? h('button', {
                  type: 'button',
                  className: `rtn-top-action rtn-artifact-btn${artifactOpen ? ' active' : ''}`,
                  'aria-expanded': artifactOpen,
                  'aria-haspopup': 'dialog',
                  'aria-label': artifactOpen ? '收起本会话产物' : '打开本会话产物',
                  title: '查看本会话产物（Harness 原生预览）',
                  onClick: toggleArtifacts,
                },
                  h(ArtifactIcon, { className: 'rtn-artifact-btn-icon' }),
                )
                : null,
              session
                ? h('button', {
                  type: 'button',
                  className: 'rtn-top-action rtn-top-more',
                  title: '更多操作',
                  'aria-label': '更多操作',
                  'aria-haspopup': 'menu',
                  'aria-expanded': topMenuOpen,
                  onClick: () => setTopMenuOpen((open) => !open),
                }, h(StarIcon, { name: 'dots', className: 'rtn-top-action-icon' }))
                : null,
            ),
            topMenuOpen && session
              ? h('div', { className: 'rtn-top-menu', role: 'menu' },
                h('button', {
                  type: 'button',
                  className: 'rtn-top-menu-item',
                  role: 'menuitem',
                  disabled: runningNow,
                  onClick: () => {
                    setTopMenuOpen(false)
                    openSessionSettings()
                  },
                }, h(StarIcon, { name: 'team', className: 'rtn-top-menu-icon' }), h('span', null, '对话设置')),
                h('button', {
                  type: 'button',
                  className: 'rtn-top-menu-item',
                  role: 'menuitem',
                  onClick: () => {
                    setTopMenuOpen(false)
                    setRenameSessionId(session.id)
                  },
                }, h(StarIcon, { name: 'paper', className: 'rtn-top-menu-icon' }), h('span', null, '重命名')),
                h('button', {
                  type: 'button',
                  className: 'rtn-top-menu-item',
                  role: 'menuitem',
                  onClick: () => {
                    setTopMenuOpen(false)
                    openCardLibrary()
                  },
                }, h(StarIcon, { name: 'cards', className: 'rtn-top-menu-icon' }), h('span', null, '成员卡')),
                h('button', {
                  type: 'button',
                  className: 'rtn-top-menu-item',
                  role: 'menuitem',
                  onClick: () => {
                    setTopMenuOpen(false)
                    openSettings()
                  },
                }, h(StarIcon, { name: 'gear', className: 'rtn-top-menu-icon' }), h('span', null, 'API 设置')),
                h('button', {
                  type: 'button',
                  className: 'rtn-top-menu-item',
                  role: 'menuitem',
                  onClick: () => {
                    setTopMenuOpen(false)
                    toggleTheme()
                  },
                }, h(StarIcon, { name: 'moon', className: 'rtn-top-menu-icon' }), h('span', null, '切换明暗')),
                h('button', {
                  type: 'button',
                  className: 'rtn-top-menu-item danger',
                  role: 'menuitem',
                  disabled: runningNow,
                  onClick: () => {
                    setTopMenuOpen(false)
                    requestDeleteSession(session.id)
                  },
                }, h(StarIcon, { name: 'trash', className: 'rtn-top-menu-icon' }), h('span', null, '删除会话')),
              )
              : null,
            artifactOpen && session
              ? h('div', {
                className: 'rtn-artifact-pop',
                role: 'dialog',
                'aria-label': '本会话产物',
                'aria-busy': artifactLoading || undefined,
              },
                h('div', { className: 'rtn-artifact-pop-head' },
                  h('div', { className: 'rtn-artifact-pop-copy' },
                    h('span', { className: 'rtn-artifact-pop-kicker' },
                      h(ArtifactIcon, { className: 'rtn-artifact-pop-kicker-icon' }),
                      '本会话产物',
                    ),
                    h('code', {
                      className: 'rtn-artifact-pop-root',
                      title: artifactRoot || sessionWorkspace,
                    }, artifactRoot || sessionWorkspace || '—'),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'rtn-artifact-pop-close',
                    title: '关闭产物列表',
                    'aria-label': '关闭产物列表',
                    onClick: closeArtifacts,
                  }, h(StarIcon, { name: 'close', className: 'rtn-artifact-pop-close-icon' })),
                ),
                artifactDir
                  ? h('div', { className: 'rtn-artifact-pop-crumbs' },
                    h('button', {
                      type: 'button',
                      className: 'rtn-artifact-pop-back',
                      title: '返回上级目录',
                      onClick: () => { void loadArtifactDir(parentDirectoryOf(artifactDir)) },
                    }, h(StarIcon, { name: 'back', className: 'rtn-artifact-pop-back-icon' }), '返回上级'),
                    h('span', { className: 'rtn-artifact-pop-dir', title: artifactDir }, artifactDir),
                  )
                  : null,
                h('div', { className: 'rtn-artifact-pop-list' },
                  artifactLoading
                    ? h('div', { className: 'rtn-artifact-pop-empty' }, '正在读取产物…')
                    : artifactError
                      ? h('div', { className: 'rtn-artifact-pop-empty error', role: 'alert' }, artifactError)
                      : artifactEntries.length
                        ? artifactEntries.map((entry) => {
                          const isDir = entry.type === 'dir'
                          const relative = entry.path || entry.name || ''
                          return h('button', {
                            type: 'button',
                            key: relative || entry.name,
                            className: `rtn-artifact-pop-row${isDir ? ' is-dir' : ''}`,
                            title: isDir
                              ? `打开文件夹 ${entry.name || ''}`
                              : `用 Harness 原生预览打开 ${entry.name || ''}`,
                            disabled: !isDir && artifactBusy,
                            onClick: () => {
                              if (isDir) void loadArtifactDir(relative)
                              else void openArtifactEntry(entry)
                            },
                          },
                            h('span', { className: 'rtn-artifact-pop-glyph' },
                              h(StarIcon, {
                                name: isDir ? 'folder' : 'paper',
                                className: 'rtn-artifact-pop-row-icon',
                              }),
                            ),
                            h('span', { className: 'rtn-artifact-pop-name' }, entry.name || '未命名'),
                            h('span', { className: 'rtn-artifact-pop-meta' },
                              isDir ? '文件夹' : (entry.size ? formatBytes(entry.size) : '文件'),
                            ),
                            h(StarIcon, { name: 'next', className: 'rtn-artifact-pop-arrow' }),
                          )
                        })
                        : h('div', { className: 'rtn-artifact-pop-empty' },
                          h('strong', null, '本会话还没有产物'),
                          h('span', null, '文件型任务会把结果写入圆桌会话目录，完成后出现在这里。'),
                        ),
                ),
                h('div', { className: 'rtn-artifact-pop-foot' },
                  artifactEntries.length
                    ? `${artifactEntries.length} 项 · 点文件用 Harness 原生预览打开`
                    : '仅显示当前圆桌会话的产物',
                ),
              )
              : null,
          ),
          h('div', {
            className: 'rtn-chat',
            ref: chatRef,
            onWheel: (event) => {
              // Stop following immediately on an upward mouse-wheel gesture.
              // Waiting for the next scroll event would let a token update in the
              // same frame yank the transcript back to the bottom.
              if (event.deltaY < 0) {
                stickRef.current = false
                setStick(false)
              }
            },
            onScroll: (event) => {
              const node = event.currentTarget
              const next = node.scrollHeight - node.scrollTop - node.clientHeight < 90
              stickRef.current = next
              setStick(next)
              updateHistoryActive(node)
            },
          },
            sessionRounds.length
              ? h('div', { className: 'rtn-chat-inner rtn-legacy-ui rtn-legacy-inline' },
                ...sessionRounds.map((round, index) => round.project ? projectRound(round, index) : peerRound(round, index)),
              )
              : h('div', { className: 'rtn-chat-inner rtn-chat-empty rtn-legacy-ui rtn-legacy-inline' },
                h('div', { className: `star-empty ${emptyArchitecture}` },
                  h('img', {
                    className: 'star-empty-art',
                    src: `${assetBase}/assets/table.svg`,
                    alt: '圆桌星图',
                    draggable: false,
                  }),
                  h('div', { className: 'star-empty-kicker' },
                    emptyArchitecture === 'project' ? 'ROUNDTABLE / PROJECT' : 'ROUNDTABLE / DEBATE',
                  ),
                  h('h1', { className: 'star-empty-title' },
                    emptyArchitecture === 'project' ? '想和团队一起完成什么？' : '今天要讨论什么？',
                  ),
                  h('p', { className: 'star-empty-desc' },
                    emptyArchitecture === 'project'
                      ? '主管负责拆解任务，每项工作完成后单独验收。'
                      : '成员依次陈述观点，主持人总结分歧。',
                  ),
                  h('div', { className: 'star-empty-members' },
                    members.length
                      ? [
                        h('div', { className: 'star-empty-seats', key: 'seats' },
                          ...members.map((member) => h('span', {
                            className: 'star-empty-seat',
                            key: member.id,
                            title: member.model || '',
                          },
                            h('i', { style: { background: member.color || undefined } }),
                            member.label || member.id,
                          )),
                        ),
                        h('button', {
                          type: 'button',
                          className: 'star-empty-adjust',
                          onClick: openSessionSettings,
                        }, h(StarIcon, { name: 'team', className: 'star-empty-adjust-icon' }), h('span', null, '调整成员')),
                      ]
                      : h('span', { className: 'empty-warning' },
                        rows.length
                          ? '成员配置已经失效了（可能是 API 被删了）。打开 ⋯ →「对话设置」重新选人。'
                          : '先在「API 设置」里配好 Key，再开始。',
                      ),
                  ),
                  h('p', { className: 'star-empty-hint' },
                    emptyArchitecture === 'project'
                      ? '在下面提出目标，主管会组织分工与推进；想换人就在「对话设置」里调整。'
                      : '在下面提出议题，成员会轮流发言，主持人最后汇总；想换人就在「对话设置」里调整。',
                  ),
                ),
              ),
          ),
          sessionRounds.length > 1
            ? h('nav', {
              className: 'rtn-history-rail',
              'aria-label': '会话历史',
              ref: historyRailRef,
              onMouseLeave: hideHistoryHover,
            },
              h('div', { className: 'rtn-history-scroller', ref: historyScrollerRef },
                ...sessionRounds.map((round, index) => {
                  const preview = roundHistoryPreview(round)
                  const activeIndex = historyActive >= 0 && historyActive < sessionRounds.length
                    ? historyActive
                    : sessionRounds.length - 1
                  return h('button', {
                    type: 'button',
                    key: `history-${index}`,
                    className: `rtn-history-item${index === activeIndex ? ' active' : ''}`,
                    'aria-label': preview.question,
                    onMouseEnter: (event) => showHistoryHover(index, event.currentTarget),
                    onFocus: (event) => showHistoryHover(index, event.currentTarget),
                    onBlur: hideHistoryHover,
                    onClick: () => jumpToRound(index),
                  },
                    h('span', { className: 'rtn-history-bar', 'aria-hidden': true }),
                  )
                }),
              ),
              historyHoverPreview
                ? h('div', {
                  className: 'rtn-history-pop',
                  role: 'tooltip',
                  style: { '--history-preview-top': `${historyHover ? historyHover.top : 0}px` },
                },
                  h('span', { className: 'rtn-history-q' }, historyHoverPreview.question),
                  historyHoverPreview.answer
                    ? h('span', { className: 'rtn-history-a' }, historyHoverPreview.answer)
                    : null,
                )
                : null,
            )
            : null,
          h('div', { className: 'rtn-composer-wrap' },
            h('div', { className: 'rtn-composer-inner rtn-legacy-ui rtn-legacy-inline' },
              storageFailed ? h('div', { className: 'error', role: 'alert' }, '本地会话保存失败，刷新后可能丢失新内容。请先复制重要结果并检查本地存储空间。') : null,
              draft.pending ? h('div', { className: 'note', role: 'status' }, '正在解析附件…') : null,
              error ? h('div', { className: 'error', role: 'alert' }, error) : null,
              h('footer', { className: 'composer' },
                h('div', { className: 'composer-box rtn-composer-harness' },
                  attachments.length
                    ? h('div', { className: 'attachments' },
                      ...attachments.map((attachment) => (attachment.kind === 'image'
                        ? h('div', { className: 'attachment attachment-image', key: attachment.id, title: attachment.name || '图片' },
                          h('button', {
                            type: 'button',
                            className: 'attachment-image-open',
                            title: `点击放大 ${attachment.name || '图片'}`,
                            'aria-label': `点击放大图片 ${attachment.name || ''}`,
                            onClick: () => setImagePreview(attachment),
                          },
                            h('img', {
                              className: 'attachment-thumb',
                              src: attachment.dataUrl,
                              alt: attachment.name || '图片',
                            }),
                          ),
                          h('button', {
                            type: 'button',
                            className: 'attachment-remove attachment-image-close',
                            title: '移除',
                            'aria-label': `移除 ${attachment.name || '图片'}`,
                            onClick: (event) => {
                              event.stopPropagation()
                              removeAttachment(attachment.id)
                            },
                          }, '×'),
                        )
                        : h('div', { className: 'attachment', key: attachment.id },
                          h('span', { className: 'attachment-icon' }, h(FileIcon, { className: 'ui-icon' })),
                          h('span', { className: 'attachment-name', title: attachment.name }, attachment.name),
                          h('span', { className: 'note' }, attachment.truncated ? '已截断' : `${attachment.chars || 0} 字`),
                          h('button', {
                            type: 'button',
                            className: 'attachment-remove',
                            title: '移除',
                            'aria-label': `移除 ${attachment.name}`,
                            onClick: () => removeAttachment(attachment.id),
                          }, '×'),
                        ))),
                    )
                    : null,
                  h('div', { className: 'rtn-composer-input' },
                    canSteer && guidanceNotice
                      ? h('div', { className: 'rtn-steer-note', role: 'status' }, guidanceNotice)
                      : null,
                    h('textarea', {
                      ref: inputRef,
                      className: 'rtn-composer-textarea',
                      value: input,
                      rows: 1,
                      disabled: !booted || (runningNow && !canSteer),
                      placeholder: canSteer
                        ? (input.trim() ? '按 Enter 或点 ↑ 追加要求；■ 停止本轮…' : '执行中可输入补充要求，Enter 追加；■ 停止本轮')
                        : (emptyArchitecture === 'project'
                          ? '输入目标，或按 / 选择技能…'
                          : '输入议题，或按 / 选择技能…'),
                      'aria-expanded': String(slashVisible),
                      'aria-haspopup': 'listbox',
                      onChange: (event) => {
                        const value = event.target.value
                        setInput(value)
                        if (/^\/([^\s]*)$/.test(value)) {
                          setSlashMenuOpen(true)
                          setSlashIndex(0)
                          setAttachMenuOpen(false)
                          setPermissionMenuOpen(false)
                        } else {
                          setSlashMenuOpen(false)
                        }
                      },
                      onPaste: handleComposerPaste,
                      onKeyDown: (event) => {
                        if (isComposing(event)) return
                        if (slashVisible) {
                          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            event.preventDefault()
                            if (slashItems.length) {
                              setSlashIndex((index) => {
                                const current = Math.min(Math.max(0, index), slashItems.length - 1)
                                return (current + (event.key === 'ArrowDown' ? 1 : -1) + slashItems.length) % slashItems.length
                              })
                            }
                            return
                          }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            setSlashMenuOpen(false)
                            return
                          }
                          if (event.key === 'Enter' && !event.shiftKey) {
                            if (slashItems.length) {
                              event.preventDefault()
                              selectSlashItem(slashItems[slashActiveIndex])
                              return
                            }
                            setSlashMenuOpen(false)
                          }
                        }
                        if (event.key === 'Enter' && !event.shiftKey) {
                          event.preventDefault()
                          if (sendActive || steerActive) sendQuestion()
                        }
                      },
                    }),
                  ),
                  h('div', { className: 'composer-row rtn-composer-tools' },
                    h('button', {
                      id: 'rtn-attach-btn',
                      type: 'button',
                      className: 'rail-btn add',
                      title: '上传文件或图片',
                      'aria-label': '上传文件或图片',
                      'aria-expanded': attachMenuOpen,
                      onClick: () => {
                        setPermissionMenuOpen(false)
                        setSlashMenuOpen(false)
                        setAttachMenuOpen((open) => !open)
                      },
                    }, h(StarIcon, { name: 'attach', className: 'rtn-composer-icon' })),
                    harnessOptions.length
                      ? h('div', { className: 'rtn-permission' },
                        h('button', {
                          id: 'rtn-permission-btn',
                          type: 'button',
                          className: 'rtn-permission-btn',
                          disabled: runningNow || !booted,
                          title: activeHarnessOption?.description || 'Harness 工具权限',
                          'aria-haspopup': 'menu',
                          'aria-expanded': permissionMenuOpen,
                          onClick: () => {
                            setAttachMenuOpen(false)
                            setSlashMenuOpen(false)
                            setPermissionMenuOpen((open) => !open)
                          },
                        },
                          h(StarIcon, { name: 'lock', className: 'rtn-composer-icon' }),
                          h('span', { className: 'rtn-permission-label' },
                            activeHarnessOption
                              ? (HARNESS_PERMISSION_LABELS[activeHarnessOption.value]
                                || activeHarnessOption.name
                                || activeHarnessOption.value)
                              : '权限',
                          ),
                          h('svg', { className: 'rtn-permission-chevron', viewBox: '0 0 24 24', 'aria-hidden': true },
                            h('path', { d: 'm7 10 5 5 5-5' }),
                          ),
                        ),
                        permissionMenuOpen
                          ? h('div', { className: 'rtn-permission-menu', role: 'menu' },
                            ...harnessOptions.map((option) => {
                              const active = option.value === activeHarnessPermission
                              return h('button', {
                                type: 'button',
                                className: `rtn-permission-option${active ? ' active' : ''}`,
                                role: 'menuitemradio',
                                'aria-checked': active ? 'true' : 'false',
                                key: option.value,
                                title: option.description || '',
                                onClick: () => chooseHarnessPermission(option.value),
                              },
                                h(PermissionIcon, { value: option.value }),
                                h('span', { className: 'rtn-permission-option-label' },
                                  HARNESS_PERMISSION_LABELS[option.value] || option.name || option.value,
                                ),
                                active
                                  ? h('span', { className: 'rtn-permission-check', 'aria-hidden': true }, '✓')
                                  : null,
                              )
                            }),
                          )
                          : null,
                      )
                      : null,
                    h('span', { className: 'rtn-composer-spacer' }),
                    runningNow
                      ? h(React.Fragment, null,
                        canSteer && input.trim().length > 0
                          ? h('button', {
                            type: 'button',
                            className: `send-btn steer${steerActive ? ' active' : ''}`,
                            title: '追加要求（Enter，将在下一步生效）',
                            'aria-label': '追加要求',
                            'aria-disabled': String(!steerActive),
                            disabled: !steerActive,
                            onClick: sendQuestion,
                          }, h(StarIcon, { name: 'up', className: 'send-icon' }))
                          : null,
                        h('button', {
                          type: 'button',
                          className: `send-btn stop${stopping ? ' stopping' : ''}`,
                          title: stopping ? '正在停止本轮…' : '停止本轮生成',
                          'aria-label': stopping ? '正在停止本轮' : '停止本轮生成',
                          'aria-disabled': String(stopping),
                          disabled: stopping,
                          onClick: requestStop,
                        }, h(StopIcon, { className: 'send-stop-icon' })))
                      : h('button', {
                        type: 'button',
                        className: `send-btn${sendActive ? ' active' : ''}`,
                        'aria-label': '发送',
                        'aria-disabled': String(!sendActive),
                        disabled: !sendActive,
                        onClick: sendQuestion,
                      }, h(StarIcon, { name: 'up', className: 'send-icon' })),
                  ),
                  slashVisible
                    ? h('div', { className: 'rtn-slash-menu', role: 'listbox', 'aria-label': 'Skill 指令' },
                      h('div', { className: 'rtn-slash-head' }, 'Skill 指令'),
                      slashItems.length
                        ? slashItems.map((item, index) => h('button', {
                          type: 'button',
                          key: item.id,
                          role: 'option',
                          'aria-selected': index === slashActiveIndex ? 'true' : 'false',
                          className: `rtn-slash-item${index === slashActiveIndex ? ' active' : ''}`,
                          onMouseDown: (event) => event.preventDefault(),
                          onPointerEnter: () => setSlashIndex(index),
                          onClick: () => selectSlashItem(item),
                        },
                          h('span', { className: 'rtn-slash-top' },
                            h('span', { className: 'rtn-slash-main' },
                              h('span', { className: 'rtn-slash-command' }, `/${item.command}`),
                              item.name && item.name !== item.command
                                ? h('span', { className: 'rtn-slash-name' }, item.name)
                                : null,
                            ),
                            h('span', { className: 'rtn-slash-meta' },
                              item.source
                                ? h('span', { className: 'rtn-slash-source' }, item.source)
                                : null,
                              item.manual
                                ? h('span', { className: 'rtn-slash-manual' }, '仅 /')
                                : null,
                            ),
                          ),
                          item.description
                            ? h('span', { className: 'rtn-slash-desc' }, item.description)
                            : null,
                        ))
                        : h('div', { className: 'rtn-slash-empty' }, '没有匹配的 skill'),
                      h('div', { className: 'rtn-slash-foot' },
                        '只列出圆桌可执行的 skill 指令；Harness 会话级命令（如 /compact、/goal）不作用于圆桌的外部模型调用。',
                      ),
                    )
                    : null,
                  attachMenuOpen
                    ? h('div', { className: 'attach-menu', role: 'menu' },
                      h('button', {
                        type: 'button',
                        className: 'menu-item',
                        role: 'menuitem',
                        onClick: () => {
                          setAttachMenuOpen(false)
                          fileInputRef.current?.click()
                        },
                      }, h(StarIcon, { name: 'paper', className: 'rtn-menu-icon' }), h('span', null, '上传文件')),
                      h('button', {
                        type: 'button',
                        className: 'menu-item',
                        role: 'menuitem',
                        onClick: () => {
                          setAttachMenuOpen(false)
                          imageInputRef.current?.click()
                        },
                      }, h(StarIcon, { name: 'attach', className: 'rtn-menu-icon' }), h('span', null, '图片')),
                    )
                    : null,
                  h('input', {
                    ref: fileInputRef,
                    type: 'file',
                    hidden: true,
                    multiple: true,
                    onChange: (event) => {
                      const files = [...(event.target.files || [])]
                      event.target.value = ''
                      addFiles(files)
                    },
                  }),
                  h('input', {
                    ref: imageInputRef,
                    type: 'file',
                    accept: 'image/*',
                    hidden: true,
                    multiple: true,
                    onChange: (event) => {
                      const files = [...(event.target.files || [])]
                      event.target.value = ''
                      addFiles(files)
                    },
                  }),
                ),
                h('div', { className: 'status-bar', 'aria-live': 'off' },
                  hasTrace
                    ? h('button', {
                      ref: traceButtonRef,
                      type: 'button',
                      className: 'trace-btn',
                      'aria-expanded': traceOpen,
                      title: '查看任务计划与执行过程',
                      onClick: toggleTrace,
                    }, h(StarIcon, { name: 'flow', className: 'rtn-status-icon' }), h('span', null, '轨迹'))
                    : null,
                  runningNow
                    ? h('span', { className: `status-item rtn-status-busy${stopping ? ' stopping' : ''}` },
                      stopping ? '正在停止…' : '生成中…')
                    : null,
                  h('div', { className: 'status-items' },
                    h('span', { className: 'status-item' }, `${sessionRounds.length} 轮 · ${totals.requests} 步`),
                    h('span', { className: 'status-item' }, speed > 0 ? `${speed.toFixed(0)} tok/s` : '— tok/s'),
                    h('button', {
                      type: 'button',
                      className: 'status-item status-usage-btn',
                      title: '查看本会话的 token 与费用',
                      'aria-label': '查看本会话用量与费用',
                      onClick: (event) => {
                        event.stopPropagation()
                        openUsage('session', undefined, event.currentTarget)
                      },
                    }, h(UsageIcon), h('span', null, `${formatTokenCount(totals.total)} tok`)),
                    h('span', { className: 'status-item' },
                      cacheRate === null ? '缓存命中 —' : `缓存命中 ${cacheRate.toFixed(1)}%`,
                    ),
                    h('button', {
                      type: 'button',
                      className: 'status-item context-item rtn-context-btn',
                      title: contextTitle,
                      'aria-label': `查看上下文占用：${occupancy.seatLabel || '当前席位'}`,
                      onClick: (event) => {
                        event.stopPropagation()
                        openUsage('context', undefined, event.currentTarget)
                      },
                    },
                      h('span', { className: 'ctx-ring', style: { '--pct': `${ringPct}%` } }),
                      h('span', null, `上下文 ${contextPct}`),
                    ),
                  ),
                  h('span', { className: 'rtn-status-hint' }, 'Enter 发送　Shift + Enter 换行'),
                ),
              ),
            ),
          ),
        ),
        usageOverlay,
        approxTipNode,
        dragActive
          ? h('div', { className: 'rtn-drop-overlay', role: 'status', 'aria-live': 'polite' },
            h('div', { className: 'rtn-drop-card' },
              h('span', { className: 'rtn-drop-glyph', 'aria-hidden': true }, '＋'),
              h('strong', null, '松开即可添加图片或文件'),
              h('span', null, '会自动附到输入框，和点「＋」上传一样'),
            ),
          )
          : null,
        imagePreview
          ? h('div', {
            className: 'rtn-image-lightbox',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': `图片预览：${imagePreview.name || '图片'}`,
            onClick: () => setImagePreview(null),
          },
            h('img', {
              className: 'rtn-image-lightbox-img',
              src: imagePreview.dataUrl,
              alt: imagePreview.name || '图片',
              onClick: (event) => event.stopPropagation(),
            }),
            h('button', {
              type: 'button',
              className: 'rtn-image-lightbox-close',
              title: '关闭图片预览',
              'aria-label': '关闭图片预览',
              onClick: (event) => {
                event.stopPropagation()
                setImagePreview(null)
              },
            }, '×'),
            h('span', { className: 'rtn-image-lightbox-name' }, imagePreview.name || '图片'),
          )
          : null,
        traceOpen && hasTrace
          ? h(LegacyTracePanel, {
            key: 'trace-panel',
            session,
            rows,
            style: tracePos || undefined,
          })
          : null,
        searchOpen
          ? h(SessionSearchDialog, {
            key: 'session-search',
            sessions,
            rows,
            onClose: () => setSearchOpen(false),
            onSelect: selectActive,
          })
          : null,
        cardLibraryOpen
          ? h(LegacyCardLibrary, {
            key: 'card-library',
            cards,
            skills: skillCatalog,
            initialDeckIndex: cardDeckIndexRef.current,
            onDeckIndexChange: (index) => {
              cardDeckIndexRef.current = index
            },
            onClose: () => setCardLibraryOpen(false),
            onSave: saveCard,
            onDelete: deleteCard,
            onOpenSkillManager: () => setSkillManagerOpen(true),
            modalOpen: skillManagerOpen,
          })
          : null,
        settingsOpen
          ? h(LegacySettingsPanel, {
            key: 'settings-panel',
            providers: rows,
            onClose: () => setSettingsOpen(false),
            onProvidersChange: applyProviders,
          })
          : null,
        createArchitecture
          ? h(LegacyNewSessionDialog, {
            key: `new-session-${createArchitecture}`,
            architecture: createArchitecture,
            providers: rows,
            cards,
            sessions,
            onCancel: () => setCreateArchitecture(''),
            onStart: startNewSessionFromDialog,
          })
          : null,
        renameSession
          ? h(LegacyRenameDialog, {
            key: `rename-${renameSession.id}`,
            session: renameSession,
            onCancel: () => setRenameSessionId(''),
            onSave: saveSessionRename,
          })
          : null,
        sessionSettingsOpen && session
          ? h(LegacySessionSettings, {
            key: `session-settings-${session.id}`,
            session,
            providers: rows,
            cards,
            onClose: () => setSessionSettingsOpen(false),
            onSave: saveSessionSettings,
          })
          : null,
        skillManagerOpen
          ? h('div', { className: 'rtn-legacy-ui rtn-skill-manager-shell', key: 'skill-manager-shell' },
            h(LegacySkillManager, {
              skills: skillCatalog,
              onClose: () => setSkillManagerOpen(false),
              onSave: saveManagedSkill,
              onCreate: createManagedSkill,
              onDelete: deleteManagedSkill,
            }),
          )
          : null,
        deleteSessionTarget
          ? h(LegacyDeleteSessionDialog, {
            key: `delete-session-${deleteSessionTarget.id}`,
            session: deleteSessionTarget,
            busy: Boolean(deleteSessionTarget && (deleteSessionTarget.rounds || []).some(roundIsRunning)),
            onCancel: () => setDeleteSessionId(''),
            onConfirm: () => removeSession(deleteSessionTarget.id),
          })
          : null,
        onboardingOpen && booted
          ? h(OnboardingGuide, {
            key: 'onboarding-guide',
            assetBase,
            paused: settingsOpen,
            onOpenApi: () => openSettings(),
            onOpenCards: () => closeOnboarding(openCardLibrary),
            onDone: () => closeOnboarding(),
          })
          : null,
      ),
    ),
  )
  }

  return NativeApp
}
