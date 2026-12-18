// Standalone front end: no build step, no framework. It only talks to the JSON
// routes the core exposes, which is exactly what the future DSH plugin's client
// half will do too.
//
// Layout: a collapsible workspace sidebar (「课题组」 list, 「新课题组」) plus the
// table itself. Each 课题组 is an independent session with its own members and
// rounds — switching sessions never mixes their history.

import {
  MAX_MEMBERS,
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
  formatCost,
  roundUsage,
  sessionUsage,
} from './usage.js'
import { renderMarkdown } from './markdown.js'
import {
  effectiveInput,
  contextOccupancyOfSession,
  compactionPlan,
  transcriptForSummary,
  contextScale,
} from './compact.js'
import { mergeMemories, scoreMemories } from './memory.js'
import {
  CARD_LIMITS,
  PRESET_ROLES,
  createCard,
  effectiveCardIds,
  loadCards,
  normalizeCard,
  saveCards,
  summarizeCardPrompt,
  summarizeCardOutputs,
} from './roles.js'

const API = '/api'
const MODE_KEY = 'ai-roundtable:mode'
const SIDEBAR_KEY = 'ai-roundtable:sidebar'
const ACTIVE_KEY = 'ai-roundtable:active'
const DEBATE_KEY = 'ai-roundtable:debate-open'

const $ = (selector) => document.querySelector(selector)

/** Known OpenAI-compatible endpoints, offered as autocomplete on the endpoint field. */
const ENDPOINT_PRESETS = [
  { name: 'DeepSeek 官方', url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat' },
  { name: 'OpenAI', url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini' },
  { name: 'xAI Grok', url: 'https://api.x.ai/v1/chat/completions', model: 'grok-3-mini' },
  { name: 'Google Gemini（OpenAI 兼容）', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: '' },
  { name: '阿里通义（兼容模式）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: '' },
  { name: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', model: '' },
  { name: '月之暗面 Kimi', url: 'https://api.moonshot.cn/v1/chat/completions', model: '' },
  { name: '硅基流动 SiliconFlow', url: 'https://api.siliconflow.cn/v1/chat/completions', model: '' },
  { name: '火山方舟（豆包）', url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', model: '' },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1/chat/completions', model: '' },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1/chat/completions', model: '' },
  { name: 'Mistral', url: 'https://api.mistral.ai/v1/chat/completions', model: '' },
  { name: 'Ollama（本机）', url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen3:8b' },
  { name: 'LM Studio（本机）', url: 'http://127.0.0.1:1234/v1/chat/completions', model: '' },
]

const state = {
  /** Global seat config, from the server. */
  rows: [],
  limits: { min: 1, max: 17 },
  /** Workspace: every 课题组, newest first. */
  sessions: [],
  activeId: null,
  /** Session whose ⋯ menu is open, if any. */
  menuFor: null,
  mode: loadMode(),
  sidebar: loadSidebar(),
  debateOpen: loadDebateOpen(),
  /** Files/images waiting to be sent with the next question. */
  /** @type {Array<{id:string, kind:'image'|'file', name:string, dataUrl?:string, text?:string, chars?:number, truncated?:boolean}>} */
  attachments: [],
  /** The member-card library (角色定义卡). */
  cards: [],
  /** Built-in skill metadata for the card editor, from /api/skills. */
  skillCatalog: [],
  /** True while the card editor has edits that are not saved yet. */
  cardDirty: false,
  /** Local close handler of the open card editor, if any. */
  cardEditorClose: null,
  /** True while a seat row in Settings has edits that are not saved yet. */
  settingsDirty: false,
  /** Ask the next chat render to jump to the newest message (session switch / open). */
  forceScrollBottom: false,
  /** The open usage/cost popover, if any. */
  usagePopover: null,
  busy: false,
  compacting: false,
  extracting: false,
  error: '',
}

const titleJobs = new Set()

/** Per-row 「拉取模型」 handlers, so 「全部拉取」 can reuse them. */
const rowFetchers = new Map()

/* ------------------------------------------------------------------ utils */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'style') Object.assign(node.style, value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Inline stroke icon from the sprite in index.html. */
function uiIcon(name, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', className ? `ui-icon ${className}` : 'ui-icon')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS(SVG_NS, 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.append(use)
  return svg
}

function usageModelLabel(label, model) {
  return model ? `${label || '成员'} / ${model}` : (label || '成员')
}

function usageSummaryFor(popover) {
  const session = currentSession()
  if (!session) return null
  if (popover.scope === 'context') {
    return { kind: 'context', data: contextOccupancyOfSession(session, state.rows) }
  }
  if (popover.scope === 'round') {
    const round = session.rounds[popover.index]
    if (!round) return null
    return {
      kind: 'round',
      data: roundUsage(round, state.rows),
      subtitle: `第 ${popover.index + 1} 轮`,
    }
  }
  return {
    kind: 'session',
    data: sessionUsage(session, state.rows),
    subtitle: '当前会话 · 全部轮次',
  }
}

function closeApproxTip() {
  const tip = $('#approx-tip')
  if (tip) tip.hidden = true
}

function hideUsagePopover() {
  state.usagePopover = null
  const container = $('#usage-popover')
  if (container) {
    container.hidden = true
    container.replaceChildren()
  }
  closeApproxTip()
}

function positionUsagePopover(container, rect) {
  const margin = 10
  const gap = 10
  const width = container.offsetWidth
  const height = container.offsetHeight
  const left = Math.max(margin, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - margin))
  let top = rect.top - height - gap
  if (top < margin) top = rect.bottom + gap
  top = Math.max(margin, Math.min(top, window.innerHeight - height - margin))
  container.style.left = `${Math.round(left)}px`
  container.style.top = `${Math.round(top)}px`
}

function renderUsagePopover() {
  const container = $('#usage-popover')
  const popover = state.usagePopover
  if (!container) return
  if (!popover) {
    hideUsagePopover()
    return
  }
  const context = usageSummaryFor(popover)
  if (!context) {
    hideUsagePopover()
    return
  }
  if (context.kind === 'context') {
    const occ = context.data
    const percent = occ.capacity > 0 ? (occ.used / occ.capacity) * 100 : 0
    const parts = occ.context
      ? [
        ['system', '系统提示词', occ.context.system],
        ['tools', '工具定义', occ.context.tools],
        ['conversation', '对话消息', occ.context.conversation],
      ]
      : []
    const head = el('div', { class: 'usage-pop-head' },
      el('div', { class: 'usage-pop-title' },
        el('strong', null, `上下文已用 ${Math.min(999, percent).toFixed(0)}%`),
        el('span', null, '主请求 · 最近一次'),
      ),
      el('span', { class: 'usage-pop-total' }, `~${formatTokenCount(occ.used)} / ${formatTokenCount(occ.capacity)}`),
    )
    const body = el('div', { class: 'usage-pop-body' },
      el('div', { class: 'context-pop-seat' },
        el('span', null, occ.seatLabel || '当前席位'),
        occ.model ? el('small', null, occ.model) : null,
      ),
      el('div', { class: 'context-pop-bar' },
        el('span', { style: { width: `${Math.min(100, Math.max(0, percent))}%` } }),
      ),
      parts.length
        ? el('div', { class: 'context-pop-parts' },
          ...parts.map(([key, label, value]) => el('div', { class: 'context-pop-part' },
            el('i', { class: 'context-pop-dot', 'data-kind': key }),
            el('span', null, label),
            el('span', { class: 'context-pop-value' }, `~${formatTokenCount(value)}`),
          )),
        )
        : el('p', { class: 'usage-pop-note' }, '这一轮还没有记录分类；下一轮主请求后会显示系统提示词 / 工具定义 / 对话消息拆解。'),
      el('p', { class: 'usage-pop-note' },
        `约 ${occ.used.toLocaleString('en-US')} / ${occ.capacity.toLocaleString('en-US')} tokens；分类为按请求文本估算。`,
      ),
    )
    container.replaceChildren(head, body)
    container.hidden = false
    positionUsagePopover(container, popover.rect)
    return
  }
  const data = context.data
  const isCost = popover.mode === 'cost'
  const isRound = context.kind === 'round'
  const totals = data.totals
  const costTotal = data.cost.total
  const toggle = el('button', {
    class: 'usage-mode-toggle',
    type: 'button',
    'data-mode': isCost ? 'cost' : 'tokens',
    title: isCost ? '切换回 token 用量' : '切换到费用视图',
    'aria-label': isCost ? '切换回 token 用量' : '切换到费用视图',
    onclick: (event) => {
      event.stopPropagation()
      popover.mode = isCost ? 'tokens' : 'cost'
      renderUsagePopover()
    },
  }, uiIcon(isCost ? 'usage' : 'coin'))

  const title = isCost
    ? (isRound ? '本轮费用' : '会话费用')
    : (isRound ? '本轮用量' : '会话总计')
  const totalText = isCost
    ? `≈ ${formatCost(costTotal)}`
    : `${totals.total.toLocaleString('en-US')} tok`
  const head = el('div', { class: 'usage-pop-head' },
    toggle,
    el('div', { class: 'usage-pop-title' },
      el('strong', null, title),
      el('span', null, context.subtitle),
    ),
    el('span', { class: 'usage-pop-total', 'data-approx': isCost ? 'true' : null }, totalText),
  )

  let body
  if (!totals.requests && !costTotal) {
    body = el('div', { class: 'usage-pop-body' },
      el('p', { class: 'usage-pop-note' }, '还没有可统计的模型调用。'),
    )
  } else if (isCost) {
    const rows = data.models.map((item) => el('div', { class: 'usage-pop-row usage-cost-row' },
      el('div', { class: 'usage-cost-model' },
        el('span', null, item.label || '成员'),
        el('small', null, item.model || '模型未知'),
      ),
      el('span', { class: 'usage-cost-amount', 'data-approx': 'true' }, `≈ ${formatCost(item.cost)}`),
    ))
    body = el('div', { class: 'usage-pop-body' },
      ...rows,
      el('p', { class: 'usage-pop-note' }, '按模型公开价估算（USD）；实际以供应商账单为准。'),
    )
  } else {
    const modelList = el('div', { class: 'usage-pop-models-list' },
      ...data.models.map((item) => el('div', { class: 'usage-model-line' }, usageModelLabel(item.label, item.model))),
    )
    const cached = Math.min(totals.input, totals.cacheRead)
    const cacheRate = totals.input > 0 && totals.cacheRead > 0
      ? (cached / totals.input) * 100
      : null
    const row = (label, value) => el('div', { class: 'usage-pop-row' },
      el('span', { class: 'usage-pop-label' }, label),
      el('span', { class: 'usage-pop-value' }, value),
    )
    body = el('div', { class: 'usage-pop-body' },
      el('div', { class: 'usage-pop-row usage-pop-models' },
        el('span', { class: 'usage-pop-label' }, '提供方 / 模型'),
        modelList,
      ),
      el('div', { class: 'usage-pop-divider' }),
      row('缓存命中', cacheRate === null ? '—' : `${cacheRate.toFixed(1)}%`),
      row('未缓存输入', `${Math.max(0, totals.input - cached).toLocaleString('en-US')} tok`),
      row('缓存读取', `${cached.toLocaleString('en-US')} tok`),
      row('缓存写入', `${(totals.cacheWrite || 0).toLocaleString('en-US')} tok`),
      row('输出', `${totals.output.toLocaleString('en-US')} tok`),
    )
  }

  container.replaceChildren(head, body)
  container.hidden = false
  positionUsagePopover(container, popover.rect)
}

function openUsagePopover(scope, index, anchor) {
  if (!anchor) return
  closeApproxTip()
  state.usagePopover = {
    scope,
    index,
    mode: 'tokens',
    rect: anchor.getBoundingClientRect(),
  }
  renderUsagePopover()
}

function moveApproxTip(event) {
  const tip = $('#approx-tip')
  if (!tip) return
  const target = event.target instanceof Element ? event.target.closest('[data-approx]') : null
  if (!target) {
    closeApproxTip()
    return
  }
  tip.hidden = false
  const left = Math.min(window.innerWidth - tip.offsetWidth - 12, event.clientX + 14)
  const top = Math.min(window.innerHeight - tip.offsetHeight - 12, event.clientY + 18)
  tip.style.left = `${Math.max(8, left)}px`
  tip.style.top = `${Math.max(8, top)}px`
}

function seconds(ms) {
  if (!ms && ms !== 0) return ''
  return `${(ms / 1000).toFixed(1)}s`
}

function setError(message) {
  state.error = message || ''
  const node = $('#error')
  node.textContent = state.error
  node.hidden = !state.error
}

function setNote(message) {
  $('#seat-note').textContent = message || ''
}

/** Turn a raw upstream complaint into something that says what to do next. */
function friendlyError(message) {
  const raw = String(message || '')
  if (/\b401\b/.test(raw)) return `Key 没填或无效 —— ${raw}`
  if (/\b404\b/.test(raw) || /Invalid URL/i.test(raw)) return `接口地址可能少了 /chat/completions —— ${raw}`
  if (/\b403\b/.test(raw)) return `Key 没有权限或余额不足 —— ${raw}`
  return raw
}

/* --------------------------------------------------------------- storage */

function loadMode() {
  try {
    return window.localStorage.getItem(MODE_KEY) === 'sequential' ? 'sequential' : 'parallel'
  } catch {
    return 'parallel'
  }
}

function saveMode() {
  try {
    window.localStorage.setItem(MODE_KEY, state.mode)
  } catch {
    /* ignore */
  }
}

function loadSidebar() {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === 'open'
  } catch {
    return false
  }
}

function saveSidebar() {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, state.sidebar ? 'open' : 'closed')
  } catch {
    /* ignore */
  }
}

function loadActiveId() {
  try {
    return window.localStorage.getItem(ACTIVE_KEY)
  } catch {
    return null
  }
}

function loadDebateOpen() {
  try {
    return window.localStorage.getItem(DEBATE_KEY) !== 'closed'
  } catch {
    return true
  }
}

function saveDebateOpen() {
  try {
    window.localStorage.setItem(DEBATE_KEY, state.debateOpen ? 'open' : 'closed')
  } catch {
    /* ignore */
  }
}

function saveWorkspace() {
  saveSessions(window.localStorage, state.sessions)
  try {
    if (state.activeId) window.localStorage.setItem(ACTIVE_KEY, state.activeId)
  } catch {
    /* ignore */
  }
}

/* -------------------------------------------------------------- sessions */

function currentSession() {
  return state.sessions.find((session) => session.id === state.activeId) || null
}

/** A workspace always has at least one table to sit at. */
function ensureSession() {
  if (!state.sessions.length) {
    const session = createSession({ title: '默认课题组', seatIds: [], architecture: 'project' })
    state.sessions = [session]
    state.activeId = session.id
    ensureCards(session)
    saveWorkspace()
    return
  }
  if (!state.sessions.some((session) => session.id === state.activeId)) {
    state.activeId = state.sessions[0].id
    saveWorkspace()
  }
  if (ensureCards(currentSession())) saveWorkspace()
}

function memberSeats(session) {
  const ids = effectiveSeatIds(session, state.rows)
  return ids.map((id) => state.rows.find((row) => row.id === id)).filter(Boolean)
}

/**
 * Keep the session's card list honest: unknown ids drop out. New sessions and
 * new seats start with no card assigned; a card is only added when the user
 * picks one. Returns true when it changed anything.
 */
function ensureCards(session) {
  if (!session) return false
  const before = (Array.isArray(session.cardIds) ? session.cardIds : []).join(',')
  session.cardIds = effectiveCardIds(session.cardIds, state.cards)
  if (!session.seatCards || typeof session.seatCards !== 'object') session.seatCards = {}
  return before !== session.cardIds.join(',')
}

/**
 * Older builds auto-bound default cards to every seat the first time a session
 * loaded. Drop only that exact generated pattern once; user-picked bindings stay.
 */
function stripLegacyAutoCards() {
  let changed = false
  for (const session of state.sessions) {
    const bound = session.seatCards && typeof session.seatCards === 'object' ? session.seatCards : {}
    const seats = effectiveSeatIds(session, state.rows)
    const cardIds = effectiveCardIds(session.cardIds, state.cards)
    if (!seats.length || !cardIds.length) continue
    if (Object.keys(bound).length !== seats.length) continue
    const looksAuto = seats.every((seatId, index) => bound[seatId] === cardIds[index % cardIds.length])
    if (looksAuto) {
      session.seatCards = {}
      changed = true
    }
  }
  return changed
}

function switchSession(id) {
  if (state.activeId === id) {
    if (window.innerWidth <= 820) toggleSidebar(false)
    return
  }
  hideUsagePopover()
  state.activeId = id
  setError('')
  state.forceScrollBottom = true
  const next = currentSession()
  if (ensureCards(next)) saveWorkspace()
  renderAll()
  if (window.innerWidth <= 820) toggleSidebar(false)
}

function removeSession(id) {
  const session = state.sessions.find((item) => item.id === id)
  if (!session) return
  state.sessions = state.sessions.filter((item) => item.id !== id)
  if (state.activeId === id) state.activeId = state.sessions[0] ? state.sessions[0].id : null
  ensureSession()
  saveWorkspace()
  renderAll()
}

function deleteSession(id) {
  const session = state.sessions.find((item) => item.id === id)
  if (!session) return
  const rounds = Array.isArray(session.rounds) ? session.rounds.length : 0
  const description = rounds
    ? `会话「${session.title}」及其中 ${rounds} 轮对话记录将被永久删除，此操作无法撤销。`
    : `会话「${session.title}」将被永久删除，此操作无法撤销。`
  const card = el('div', {
    class: 'delete-session-dialog',
    role: 'alertdialog',
    'aria-modal': 'true',
    'aria-labelledby': 'delete-session-title',
    'aria-describedby': 'delete-session-desc',
  },
    el('h2', { id: 'delete-session-title', class: 'delete-session-title' }, '删除会话？'),
    el('p', { id: 'delete-session-desc', class: 'delete-session-desc' }, description),
    el('button', {
      class: 'delete-session-confirm',
      type: 'button',
      onclick: () => {
        closeModal(true)
        removeSession(id)
      },
    }, '删除会话'),
    el('button', {
      class: 'delete-session-cancel',
      type: 'button',
      onclick: () => closeModal(),
    }, '取消'),
  )
  openModal(card)
  requestAnimationFrame(() => card.querySelector('.delete-session-cancel')?.focus())
}

/* ------------------------------------------------------------------- api */

async function request(path, body) {
  const response = await fetch(path, body === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  return { response, data }
}

/**
 * Ask the configured model for a human-readable title after a completed round.
 * Falls back to the local extractor only when the model call is unavailable.
 */
async function requestModelTitle(session, round) {
  if (!session || !round || !isDefaultSessionTitle(session.title)) return
  if (titleJobs.has(session.id)) return
  if (round.project && (round.project.aborted || round.project.gate || round.project.phase === 'awaiting_user')) return
  const originalTitle = session.title
  const question = String(round.content || '').trim().slice(0, 4000)
  const answer = String(
    round.project
      ? (round.project.final && round.project.final.text) || ''
      : (round.host && round.host.text) || (round.answers || []).map((item) => item.text || '').join('\n'),
  ).trim().slice(0, 6000)
  if (!question && !answer) return
  const effective = effectiveSeatIds(session, state.rows)
  const targetId = session.architecture === 'peer'
    ? (session.hostSeatId || effective[0] || '')
    : (session.leadSeatId || effective[0] || '')
  titleJobs.add(session.id)
  try {
    const { data, response } = await request(`${API}/title`, { targetId, question, answer })
    if (!response.ok || !data || data.ok !== true || !data.title) throw new Error('标题生成失败')
    if (!state.sessions.some((item) => item.id === session.id)) return
    if (session.title !== originalTitle && !isDefaultSessionTitle(session.title)) return
    session.title = String(data.title).trim().slice(0, 40)
    saveWorkspace()
    renderChat()
    renderSidebar()
    renderHeader()
    renderStatusBar()
  } catch {
    if (!state.sessions.some((item) => item.id === session.id)) return
    if (session.title !== originalTitle && !isDefaultSessionTitle(session.title)) return
    if (applyAutoSessionTitle(session)) {
      saveWorkspace()
      renderChat()
      renderSidebar()
      renderHeader()
      renderStatusBar()
    }
  } finally {
    titleJobs.delete(session.id)
  }
}

/* --------------------------------------------------------------- seating */

function endpointPresets() {
  const list = $('#endpoint-presets')
  if (!list) return
  list.replaceChildren(...ENDPOINT_PRESETS.map((preset) => el('option', { value: preset.url }, preset.name)))
}

function applyStatus(data) {
  if (!data || !Array.isArray(data.providers)) return
  state.rows = data.providers.map((provider) => ({ ...provider, draft: false }))
  if (data.limits) state.limits = data.limits

  // Seat a session once, with the seats that existed at that moment. Adding a
  // new API later must not silently put it at an existing table.
  let seated = false
  const availableIds = state.rows.map((row) => row.id)
  for (const session of state.sessions) {
    if (!Array.isArray(session.seatIds) || session.seatIds.length === 0) {
      session.seatIds = availableIds.slice(0, memberLimitFor(session.architecture))
      seated = true
    }
  }
  if (seated) saveWorkspace()

  renderSeats()
  ensureSession()
  if (stripLegacyAutoCards()) saveWorkspace()
  renderAll()
}

async function refreshStatus() {
  try {
    const { data } = await request(`${API}/status`)
    applyStatus(data)
  } catch (error) {
    setError(`读取配置失败：${error.message}`)
  }
}

async function refreshSkillCatalog() {
  try {
    const { data } = await request(`${API}/skills`)
    if (data && Array.isArray(data.skills)) {
      state.skillCatalog = data.skills.filter((skill) => skill && skill.id && skill.name)
    }
  } catch {
    /* The editor still works without the catalog; preserve existing skill ids. */
  }
}

/** Counters and the add/delete enablement, without touching row inputs. */
function updateFoot() {
  const count = state.rows.length
  $('#seat-count').textContent = `${count} / ${state.limits.max}`

  const addButton = $('#add-seat')
  const hasDraft = state.rows.some((row) => row.draft)
  addButton.disabled = hasDraft || count >= state.limits.max
  addButton.textContent = hasDraft ? '先完成上面那个' : '添加 API'
  addButton.title = count >= state.limits.max ? `最多 ${state.limits.max} 个` : '加一个空的 API，填完点添加'

  const atMinimum = count <= state.limits.min
  for (const row of state.rows) {
    if (!row.ui) continue
    row.ui.deleteBtn.disabled = atMinimum
    row.ui.deleteBtn.title = atMinimum ? `至少保留 ${state.limits.min} 个` : '删除这个 API'
  }
}

/** Reflect a seat's stored state on its row without rebuilding it. */
function paintRow(row, provider) {
  row.label = provider.label
  row.endpoint = provider.endpoint
  row.model = provider.model
  row.hasKey = provider.hasKey
  row.keyHint = provider.keyHint
  row.color = provider.color
  row.contextWindow = provider.contextWindow
  row.maxTokens = provider.maxTokens

  row.ui.label.value = provider.label
  row.ui.endpoint.value = provider.endpoint
  row.ui.model.value = provider.model
  row.ui.dot.style.background = provider.color
  row.ui.pill.className = `pill${provider.hasKey ? ' ok' : ''}`
  row.ui.pill.textContent = provider.hasKey ? '已配置' : '未配置'
  row.ui.key.placeholder = provider.hasKey
    ? `已存 ${provider.keyHint}，留空不改`
    : '粘贴 API Key'
}

function renderSeats() {
  // Rows are rebuilt from scratch, so their fetchers must be re-registered too.
  rowFetchers.clear()
  const container = $('#seats')
  container.replaceChildren(...state.rows.map(seatRow))
  updateFoot()
}

function seatRow(row) {
  const label = el('input', { type: 'text', class: 'label', value: row.label || '', placeholder: '名称，如 GPT' })
  const endpoint = el('input', {
    type: 'text',
    value: row.endpoint || '',
    placeholder: 'https://…/v1/chat/completions',
    list: 'endpoint-presets',
    autocomplete: 'off',
    spellcheck: 'false',
  })
  const model = el('input', { type: 'text', value: row.model || '', placeholder: '模型名，如 gpt-4o-mini' })
  const key = el('input', {
    type: 'password',
    placeholder: row.draft ? '粘贴 API Key（可留空）' : (row.hasKey ? `已存 ${row.keyHint}，留空不改` : '粘贴 API Key'),
    autocomplete: 'off',
    spellcheck: 'false',
  })
  const note = el('span', { class: 'note' })
  const pill = el('span', { class: `pill${row.draft ? '' : row.hasKey ? ' ok' : ''}` }, row.draft ? '待添加' : (row.hasKey ? '已配置' : '未配置'))
  const paintPill = () => {
    if (row.draft) {
      pill.className = 'pill'
      pill.textContent = '待添加'
      return
    }
    if (key.value.trim()) {
      pill.className = 'pill'
      pill.textContent = '待保存'
      return
    }
    pill.className = `pill${row.hasKey ? ' ok' : ''}`
    pill.textContent = row.hasKey ? '已配置' : '未配置'
  }

  // Model autocomplete: the list comes from the provider's /models, but the
  // field stays free text so custom names and gateways still work.
  const datalistId = `models-${row.id || 'draft'}`
  const datalist = el('datalist', { id: datalistId })
  model.setAttribute('list', datalistId)
  const fetchButton = el('button', {
    class: 'ghost mini',
    type: 'button',
    title: '按接口地址请求 /models，列出服务端支持的模型',
  }, '拉取')

  const saveButton = el('button', { class: 'primary mini', type: 'button' }, row.draft ? '保存并添加' : '保存')
  const deleteButton = el('button', { class: 'danger mini', type: 'button' }, row.draft ? '放弃' : '删除')
  const dot = el('i', { class: 'dot', style: { background: row.color || 'var(--accent)' } })

  // Picking a known vendor fills in a sensible model name, but never replaces
  // what the user already typed.
  endpoint.addEventListener('input', () => {
    const preset = ENDPOINT_PRESETS.find((item) => item.url === endpoint.value.trim())
    if (preset && preset.model && !model.value.trim()) model.value = preset.model
  })

  async function runFetch() {
    const endpointValue = endpoint.value.trim()
    if (!endpointValue) {
      note.textContent = '先填接口地址'
      return { ok: false, models: [] }
    }
    note.textContent = '拉取中…'
    const { data, response } = await request(`${API}/models`, {
      id: row.id || undefined,
      endpoint: endpointValue,
      key: key.value.trim(),
    })
    if (!response.ok || !data || data.ok !== true) {
      note.textContent = friendlyError((data && data.error) || '拉取失败')
      return { ok: false, models: [] }
    }
    const models = Array.isArray(data.models) ? data.models : []
    datalist.replaceChildren(...models.map((id) => el('option', { value: id })))
    note.textContent = models.length
      ? `拉到 ${models.length} 个模型，点模型名可选`
      : '这个服务没列出模型，直接填模型名'
    return { ok: true, models }
  }

  fetchButton.addEventListener('click', runFetch)
  key.addEventListener('input', paintPill)
  rowFetchers.set(row, runFetch)

  async function save() {
    setNote('')
    const payload = {
      label: label.value.trim(),
      endpoint: endpoint.value.trim(),
      model: model.value.trim(),
    }
    if (key.value.trim()) payload.key = key.value.trim()

    if (row.draft) {
      const { data, response } = await request(`${API}/providers/add`, payload)
      if (!response.ok || !data) {
        note.textContent = (data && data.error) || '添加失败'
        return
      }
      const provider = data.providers.find((item) => item.id === data.added)
      if (!provider) {
        note.textContent = '添加成功但没找到这一行'
        return
      }
      row.id = provider.id
      row.draft = false
      paintRow(row, provider)
      saveButton.textContent = '保存'
      deleteButton.textContent = '删除'
      key.value = ''
      note.textContent = '已添加'
      state.settingsDirty = false
      updateFoot()
      renderAll()
      return
    }

    const { data, response } = await request(`${API}/providers/update`, { id: row.id, ...payload })
    if (!response.ok || !data) {
      note.textContent = (data && data.error) || '保存失败'
      return
    }
    const provider = data.providers.find((item) => item.id === row.id)
    if (provider) paintRow(row, provider)
    key.value = ''
    note.textContent = '已保存'
    state.settingsDirty = false
    renderAll()
  }

  async function remove() {
    if (row.draft) {
      row.node.remove()
      state.rows = state.rows.filter((item) => item !== row)
      rowFetchers.delete(row)
      updateFoot()
      renderAll()
      return
    }
    const message = `删除「${row.label}」？\n\n会同时删掉它的 API Key；历史对话里用到它的成员会失效，之后的对话不再包含它。`
    if (!window.confirm(message)) return
    const { data, response } = await request(`${API}/providers/remove`, { id: row.id })
    if (!response.ok || !data) {
      setNote((data && data.error) || '删除失败')
      return
    }
    row.node.remove()
    state.rows = state.rows.filter((item) => item !== row)
    rowFetchers.delete(row)
    state.settingsDirty = false
    updateFoot()
    renderAll()
  }

  saveButton.addEventListener('click', save)
  deleteButton.addEventListener('click', remove)

  const node = el('div', { class: 'seat' },
    el('div', { class: 'seat-head' }, dot, label, pill, deleteButton),
    el('div', { class: 'seat-grid' },
      el('label', null, '接口地址', endpoint),
      el('label', null, '模型名', el('span', { class: 'model-line' }, model, fetchButton, datalist)),
      el('label', null, 'API Key', key),
    ),
    el('div', { class: 'seat-foot' }, saveButton, note),
  )

  row.node = node
  row.ui = { label, endpoint, model, key, note, pill, dot, saveBtn: saveButton, deleteBtn: deleteButton }
  return node
}

async function fetchAllModels() {
  const rows = state.rows.filter((row) => row.endpoint && row.endpoint.trim())
  if (!rows.length) {
    setNote('先填接口地址')
    return
  }
  setNote(`正在拉取 ${rows.length} 个座位…`)
  const results = await Promise.all(rows.map((row) => {
    const fetcher = rowFetchers.get(row)
    return fetcher ? fetcher() : Promise.resolve({ ok: false, models: [] })
  }))
  const okCount = results.filter((result) => result && result.ok).length
  const total = results.reduce(
    (sum, result) => sum + (result && Array.isArray(result.models) ? result.models.length : 0),
    0,
  )
  setNote(`拉取完成：${okCount}/${rows.length} 个成功，共 ${total} 个模型`)
}

function addSeat() {
  if (state.rows.some((row) => row.draft)) return
  if (state.rows.length >= state.limits.max) {
    setNote(`最多 ${state.limits.max} 个 API`)
    return
  }
  setNote(`至少 ${state.limits.min} 个，最多 ${state.limits.max} 个`)
  const row = {
    id: null,
    label: '',
    endpoint: '',
    model: '',
    hasKey: false,
    keyHint: '',
    color: 'var(--accent)',
    draft: true,
  }
  state.rows.push(row)
  const node = seatRow(row)
  $('#seats').append(node)
  updateFoot()
  const inputs = document.querySelectorAll('#seats .seat input.label')
  const last = inputs[inputs.length - 1]
  if (last) last.focus()
}

/* ------------------------------------------------------------------- UI */

function toggleSidebar(open) {
  state.sidebar = typeof open === 'boolean' ? open : !state.sidebar
  saveSidebar()
  renderSidebar()
}

function isNarrow() {
  return window.innerWidth <= 820
}

/** 重命名 dialog, opened from the session's ⋯ menu. */
function openRenameDialog(sessionId) {
  const session = state.sessions.find((item) => item.id === sessionId)
  if (!session) return
  const input = el('input', { type: 'text', class: 'dialog-input', value: session.title, placeholder: '课题名' })
  const error = el('div', { class: 'dialog-error' })
  const save = el('button', { class: 'primary', type: 'button' }, '保存')
  save.addEventListener('click', () => {
    const title = input.value.trim().slice(0, 60)
    if (!title) {
      error.textContent = '课题名不能为空'
      return
    }
    session.title = title
    saveWorkspace()
    closeModal()
    renderAll()
  })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      save.click()
    }
  })
  openModal(dialogBox('重命名', [
    el('label', { class: 'field' }, el('span', null, '课题名'), input),
    error,
  ], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
    save,
  ]))
  input.focus()
  input.select()
}

function renderSidebar() {
  const sidebar = $('#sidebar')
  sidebar.hidden = !state.sidebar
  const toggle = $('#sidebar-toggle')
  toggle.setAttribute('aria-expanded', String(state.sidebar))
  toggle.title = state.sidebar ? '收起侧边栏' : '展开侧边栏'
  toggle.setAttribute('aria-label', toggle.title)
  $('#sidebar-backdrop').hidden = !(state.sidebar && isNarrow())
  // Wide screens: the sidebar takes its own column and the table slides over,
  // instead of being covered. Narrow screens keep the overlay + backdrop.
  document.body.classList.toggle('sidebar-open', state.sidebar && !isNarrow())

  const cardsNav = $('#open-cards')
  if (cardsNav) {
    $('#cards-count').textContent = `${state.cards.length} 张`
    cardsNav.classList.toggle('active', !$('#cards-overlay').hidden)
  }

  const list = $('#session-list')
  const debateList = $('#debate-list')
  const debateToggle = $('#debate-toggle')
  const projectSessions = state.sessions.filter((session) => session.architecture !== 'peer')
  const debateSessions = state.sessions.filter((session) => session.architecture === 'peer')

  const sessionNode = (session) => {
    const active = session.id === state.activeId
    const menuOpen = state.menuFor === session.id

    const item = el('div', {
      class: `session-item${active ? ' active' : ''}${menuOpen ? ' menu-open' : ''}`,
      role: 'button',
      tabindex: '0',
      onclick: () => switchSession(session.id),
      onkeydown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          switchSession(session.id)
        }
      },
    },
      el('div', { class: 'session-main' },
        el('div', { class: 'session-title' }, session.title),
        el('div', { class: 'session-meta' }, sessionSummary(session, state.rows)),
      ),
      el('button', {
        class: 'session-more',
        type: 'button',
        title: '更多操作',
        'aria-haspopup': 'menu',
        'aria-expanded': String(menuOpen),
        onclick: (event) => {
          event.stopPropagation()
          state.menuFor = menuOpen ? null : session.id
          renderSidebar()
        },
      }, '⋯'),
      menuOpen
        ? el('div', { class: 'session-menu', role: 'menu' },
          el('button', {
            class: 'menu-item',
            type: 'button',
            onclick: (event) => {
              event.stopPropagation()
              state.menuFor = null
              renderSidebar()
              openRenameDialog(session.id)
            },
          }, '重命名'),
          el('button', {
            class: 'menu-item',
            type: 'button',
            onclick: (event) => {
              event.stopPropagation()
              state.menuFor = null
              renderSidebar()
              openSessionSettings(session.id)
            },
          }, '对话设置'),
          el('button', {
            class: 'menu-item danger',
            type: 'button',
            onclick: (event) => {
              event.stopPropagation()
              state.menuFor = null
              renderSidebar()
              deleteSession(session.id)
            },
          }, '删除'),
        )
        : null,
    )

    // The selected table shows its seated members right under the item.
    const seats = active ? memberSeats(session) : []
    const members = seats.length
      ? el('div', { class: 'session-members' },
        el('span', { class: 'members-label' }, '入座'),
        ...seats.map((seat) => el('span', { class: 'member-chip small' },
          el('i', { class: 'dot', style: { background: seat.color } }),
          seat.label,
        )),
      )
      : null

    return el('div', { class: 'session-block' }, item, members)
  }

  if (!projectSessions.length) {
    list.replaceChildren(el('p', { class: 'note' }, '还没有课题组'))
  } else {
    list.replaceChildren(...projectSessions.map(sessionNode))
  }

  if (debateList) {
    if (!debateSessions.length) {
      debateList.replaceChildren(el('p', { class: 'note' }, '还没有辩论会'))
    } else {
      debateList.replaceChildren(...debateSessions.map(sessionNode))
    }
    debateList.hidden = !state.debateOpen
  }
  if (debateToggle) {
    debateToggle.setAttribute('aria-expanded', String(state.debateOpen))
  }
}

function renderHeader() {
  const session = currentSession()
  const title = session ? session.title : 'AI圆桌'
  const pill = $('#session-title')
  pill.textContent = title
  pill.title = title
  document.title = session ? `${title} · AI圆桌` : 'AI圆桌'
}

function renderAll() {
  ensureSession()
  renderSidebar()
  renderHeader()
  renderChat()
  updateFoot()
  renderStatusBar()
  if (!$('#cards-overlay').hidden) renderCardsPage()
}

/* -------------------------------------------------------------- status bar */

/** No per-seat window is configured, so the meter assumes a 128k window. */
const ASSUMED_CONTEXT_WINDOW = 128_000

/** The largest prompt a round sent to any seat — the best local proxy for context size. */
function roundContextTokens(round) {
  let max = 0
  const consider = (usage) => {
    if (!usage) return
    const prompt = (usage.input || 0) + (usage.cacheRead || 0)
    if (prompt > max) max = prompt
  }
  for (const answer of (round && Array.isArray(round.answers) ? round.answers : [])) consider(answer && answer.usage)
  if (round && round.project) {
    consider(round.project.planUsage)
    for (const verify of (Array.isArray(round.project.verifyUsage) ? round.project.verifyUsage : [])) consider(verify)
    for (const task of (Array.isArray(round.project.tasks) ? round.project.tasks : [])) consider(task && task.usage)
    consider(round.project.final && round.project.final.usage)
  }
  return max
}

/** The output tokens a round produced, across every seat / task / synthesis. */
function roundOutputTokens(round) {
  let total = 0
  const add = (usage) => {
    if (usage) total += usage.output || 0
  }
  for (const answer of (round && Array.isArray(round.answers) ? round.answers : [])) add(answer && answer.usage)
  if (round && round.project) {
    add(round.project.planUsage)
    for (const verify of (Array.isArray(round.project.verifyUsage) ? round.project.verifyUsage : [])) add(verify)
    for (const task of (Array.isArray(round.project.tasks) ? round.project.tasks : [])) add(task && task.usage)
    add(round.project.final && round.project.final.usage)
  }
  return total
}

/** The DSH-style strip under the composer: rounds, speed, tokens, cache, context. */
function renderStatusBar() {
  const items = $('#status-items')
  if (!items) return
  const session = currentSession()
  if (!session) {
    items.replaceChildren()
    return
  }
  const totals = sessionUsage(session, state.rows).totals
  const rounds = session.rounds.length
  const last = session.rounds[rounds - 1]
  const elapsedSeconds = last && last.elapsed ? last.elapsed / 1000 : 0
  const output = last ? roundOutputTokens(last) : 0
  const speed = elapsedSeconds > 0 ? output / elapsedSeconds : 0
  // prompt_tokens already includes the cached portion (OpenAI / DeepSeek), so
  // the hit rate is cached / total prompt tokens. Zero or absent cache fields
  // mean "no hit yet / the provider didn't report it", shown as — not 0%.
  const cacheRate = totals.cacheRead > 0 && totals.input > 0
    ? (totals.cacheRead / totals.input) * 100
    : null
  const occupancy = contextOccupancyOfSession(session, state.rows)
  const contextTokens = occupancy.used
  const capacity = occupancy.capacity || Math.round(effectiveInput(state.rows[0]) * contextScale(session.architecture))
  const rawPct = capacity > 0 ? (contextTokens / capacity) * 100 : 0
  const contextPct = rawPct > 0 && rawPct < 1 ? '<1%' : `${Math.min(100, rawPct).toFixed(0)}%`
  const ringPct = Math.max(0, Math.min(100, rawPct))
  const ring = el('span', { class: 'ctx-ring' })
  ring.style.setProperty('--pct', `${ringPct}%`)
  const contextItem = el('button', {
    type: 'button',
    class: 'status-item context-item context-usage-btn',
    'aria-label': `查看上下文占用：${occupancy.seatLabel || '当前席位'}`,
    title: `上下文占用（${occupancy.seatLabel || '当前席位'}）：最近一次主请求约 ${contextTokens.toLocaleString('en-US')} tokens ÷ 有效输入 ${capacity.toLocaleString('en-US')}（窗口 − 最大输出 − 5% 安全余量）。占用到 80% 会自动压缩旧轮次。`,
    onclick: (event) => {
      event.stopPropagation()
      openUsagePopover('context', undefined, event.currentTarget)
    },
  }, ring, el('span', null, `上下文 ${contextPct}`))

  const parts = [
    el('span', { class: 'status-item' }, `${rounds} 轮 · ${totals.requests} 步`),
    el('span', { class: 'status-item' }, speed > 0 ? `${speed.toFixed(0)} tok/s` : '— tok/s'),
    el('button', {
      class: 'status-item status-usage-btn',
      type: 'button',
      title: '查看本会话的 token 与费用',
      'aria-label': '查看本会话用量与费用',
      onclick: (event) => {
        event.stopPropagation()
        openUsagePopover('session', undefined, event.currentTarget)
      },
    }, uiIcon('usage'), el('span', null, `${formatTokenCount(totals.total)} tok`)),
    el('span', { class: 'status-item' }, cacheRate === null ? '缓存命中 —' : `缓存命中 ${cacheRate.toFixed(1)}%`),
    contextItem,
  ]
  items.replaceChildren(...parts)
  items.title = [
    '缓存命中 = 命中前缀缓存的输入 token ÷ 总输入 token；接口不返回缓存字段或还没命中过时显示 —。',
    '上下文占用 = 主管/主持人最近一次主请求 prompt token ÷（上下文窗口 − 最大输出 − 5% 安全余量）；到 80% 自动压缩旧轮次。',
    '点击 token 总数可查看本会话的 token 明细与费用估算。',
  ].join('\n')
}

/* ----------------------------------------------------------- member cards */

/** Artwork bundled with the six tarot covers; labels match these roles. */
const CARD_ART_FILES = {
  host: '/assets/cards/host.jpg',
  manager: '/assets/cards/manager.jpg',
  accountant: '/assets/cards/accountant.png',
  challenger: '/assets/cards/challenger.jpg',
  'court-clerk': '/assets/cards/court-clerk.png',
  engineer: '/assets/cards/engineer.jpg',
}
const CARD_ART_FALLBACK = '/assets/cards/member-back.svg'
const CARD_ART_ORDER = ['host', 'manager', 'accountant', 'challenger', 'court-clerk', 'engineer']
const CARD_ART_PRESETS = {
  'preset-host': 'host',
  'preset-analyst': 'accountant',
  'preset-critic': 'challenger',
  'preset-engineer': 'engineer',
  'preset-scribe': 'court-clerk',
}
const CARD_ART_WORDS = [
  ['manager', ['manager', '主管', '经理', '项目管理']],
  ['court-clerk', ['court clerk', 'clerk', 'scribe', '书记', '记录员', '记录', '整理']],
  ['accountant', ['accountant', '会计', '财务', '分析', 'analyst']],
  ['challenger', ['challenger', 'critic', '质疑', '挑战', '批评']],
  ['engineer', ['engineer', '工程师', '工程', '研发', '开发']],
  ['host', ['host', '主持']],
]

let cardDeckIndex = 0
let deckDragStart = null
let deckSuppressClick = false

function detectCardArtKey(card) {
  const find = (haystack) => {
    for (const [key, words] of CARD_ART_WORDS) {
      if (words.some((word) => haystack.includes(word))) return key
    }
    return ''
  }
  const named = `${card.id || ''} ${card.name || ''} ${card.title || ''}`.toLowerCase()
  return find(named) || find(`${named} ${card.prompt || ''}`.toLowerCase())
}

/** Map every library card to one of the six covers, then to the generic back. */
function cardArtMap() {
  const map = new Map()
  const used = new Set()
  for (const card of state.cards) {
    const key = CARD_ART_PRESETS[card.id] || detectCardArtKey(card)
    if (key && !used.has(key)) {
      map.set(card.id, key)
      used.add(key)
    }
  }
  // The bundled 研究员 preset has no dedicated picture; use the spare
  // MANAGER cover when it is free. Other unmatched cards get the neutral back.
  for (const card of state.cards) {
    if (map.has(card.id)) continue
    const isResearcher = card.id === 'preset-researcher'
      || /研究员|research/i.test(`${card.name || ''} ${card.title || ''}`)
    if (!isResearcher) continue
    const leftover = CARD_ART_ORDER.find((key) => !used.has(key))
    if (!leftover) continue
    map.set(card.id, leftover)
    used.add(leftover)
  }
  return map
}

function cardArtSource(card, map = cardArtMap()) {
  const key = map.get(card && card.id)
  return key ? CARD_ART_FILES[key] : CARD_ART_FALLBACK
}

/** Open the compact library overlay on top of everything; the sidebar greys out. */
function openCardsOverlay() {
  const overlay = $('#cards-overlay')
  overlay.hidden = false
  document.body.classList.add('cards-open')
  renderCardsPage()
  renderSidebar()
  const dialog = overlay.querySelector('.cards-dialog')
  if (dialog) dialog.focus?.()
}

/** Close the library overlay. The library itself is always saved already. */
function closeCardsOverlay() {
  $('#cards-overlay').hidden = true
  document.body.classList.remove('cards-open')
  renderSidebar()
}

function clampCardDeckIndex() {
  const count = state.cards.length
  if (!count) {
    cardDeckIndex = 0
    return
  }
  cardDeckIndex = Math.min(Math.max(cardDeckIndex, 0), count - 1)
}

function updateDeckChrome() {
  const count = state.cards.length
  const card = count ? state.cards[cardDeckIndex] : null
  const caption = $('#card-deck-caption')
  const counter = $('#card-deck-counter')
  const prev = $('#card-deck-prev')
  const next = $('#card-deck-next')
  if (caption) {
    caption.textContent = card
      ? `${card.name}${card.title ? ` · ${card.title}` : ''}`
      : '还没有成员卡'
  }
  if (counter) counter.textContent = count ? `${cardDeckIndex + 1} / ${count}` : ''
  if (prev) prev.disabled = count < 2
  if (next) next.disabled = count < 2
}

/**
 * Position all deck cards around the current one. The centre card is full size;
 * nearby cards are dimmed, scaled and darkened with an edge gradient; cards
 * further away fade out behind the stage.
 */
function paintDeck() {
  const grid = $('#cards-grid')
  if (!grid) return
  const count = state.cards.length
  clampCardDeckIndex()
  if (!count) {
    updateDeckChrome()
    return
  }
  const nodes = [...grid.querySelectorAll('.deck-card')]
  nodes.forEach((node, index) => {
    let offset = (index - cardDeckIndex + count) % count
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
    node.style.setProperty('--x', String(x))
    node.style.setProperty('--scale', String(scale))
    node.style.setProperty('--shade', String(shade))
    node.style.opacity = String(opacity)
    node.style.zIndex = String(zIndex)
    node.style.pointerEvents = opacity > 0.05 ? '' : 'none'
    node.classList.toggle('is-center', distance === 0)
    node.classList.toggle('is-near', distance === 1)
    node.classList.toggle('is-far', distance >= 2)
    node.classList.toggle('is-left', offset < 0)
    node.classList.toggle('is-right', offset > 0)
    node.setAttribute('aria-current', distance === 0 ? 'true' : 'false')
    const card = state.cards[index]
    const name = card ? card.name : ''
    node.title = distance === 0 ? '点击编辑成员卡' : `点击把「${name}」移到中间`
    node.setAttribute('aria-label', distance === 0 ? `编辑成员卡：${name}` : `${name}，点击移到中间`)
  })
  updateDeckChrome()
}

function shiftDeck(delta) {
  const count = state.cards.length
  if (count < 2) return
  cardDeckIndex = (cardDeckIndex + delta + count) % count
  paintDeck()
}

/** Rebuild the card deck inside the overlay from the current library. */
function renderCardsPage() {
  const grid = $('#cards-grid')
  if (!grid) return
  clampCardDeckIndex()
  const artMap = cardArtMap()
  if (!state.cards.length) {
    grid.replaceChildren(el('div', { class: 'card-deck-empty' },
      el('span', null, '还没有成员卡，点击右上角「＋ 新建成员卡」开始。'),
    ))
    updateDeckChrome()
    return
  }
  grid.replaceChildren(...state.cards.map((card, index) => {
    const artKey = artMap.get(card.id)
    const src = artKey ? CARD_ART_FILES[artKey] : CARD_ART_FALLBACK
    return el('button', {
      class: 'deck-card',
      type: 'button',
      dataset: { index: String(index), cardId: card.id },
      onclick: () => {
        if (deckSuppressClick) return
        if (index !== cardDeckIndex) {
          cardDeckIndex = index
          paintDeck()
          return
        }
        openCardEditor(card.id)
      },
    },
      el('img', { class: 'deck-card-img', src, alt: '', draggable: 'false' }),
      el('span', { class: 'deck-card-chip' }, card.name),
      artKey
        ? null
        : el('span', { class: 'deck-card-fallback' },
          card.title ? el('span', { class: 'deck-card-fallback-title' }, card.title) : null,
        ),
    )
  }))
  paintDeck()
}

/** Create a draft card and open it; it only joins the library when saved. */
function createBlankCard() {
  const card = createCard({ name: '新成员' })
  openCardEditor(card, true)
}

/**
 * Edit one card. Existing cards are updated in place; a newly created card is
 * a draft until the user saves it.
 */
function openCardEditor(cardOrId, isNew = false) {
  const card = typeof cardOrId === 'string' ? state.cards.find((item) => item.id === cardOrId) : cardOrId
  if (!card) return
  const newCard = isNew || !state.cards.some((item) => item.id === card.id)
  const artSrc = cardArtSource(card)
  const name = el('input', { type: 'text', class: 'dialog-input', value: card.name, maxlength: CARD_LIMITS.name })
  const title = el('input', {
    type: 'text',
    class: 'dialog-input',
    value: card.title,
    maxlength: CARD_LIMITS.title,
    placeholder: '根据角色提示词自动生成，可手动修改',
    title: '根据角色提示词自动生成，可手动修改',
  })
  const prompt = el('textarea', { class: 'dialog-input', rows: '5', maxlength: CARD_LIMITS.prompt, placeholder: '这个成员是谁、负责什么、怎么配合' })
  prompt.value = card.prompt
  const outputs = el('input', {
    type: 'text',
    class: 'dialog-input',
    value: card.outputs,
    maxlength: CARD_LIMITS.outputs,
    placeholder: '这个成员回答时必须包含的部分，例如：结论 / 依据 / 风险',
  })
  const error = el('div', { class: 'dialog-error' })
  let titleTouched = false
  let outputsTouched = false
  const selectedSkills = new Set(Array.isArray(card.skillIds) ? card.skillIds : [])
  const skillPicker = el('div', { class: 'card-skill-picker', role: 'group', 'aria-label': '成员卡技能' })
  if (state.skillCatalog.length) {
    skillPicker.replaceChildren(...state.skillCatalog.map((skill) => {
      const input = el('input', { type: 'checkbox', value: skill.id })
      input.checked = selectedSkills.has(skill.id)
      input.addEventListener('change', () => {
        if (input.checked) selectedSkills.add(skill.id)
        else selectedSkills.delete(skill.id)
        if (selectedSkills.size > CARD_LIMITS.skillsPerCard) {
          selectedSkills.delete(skill.id)
          input.checked = false
          error.textContent = `每张卡最多启用 ${CARD_LIMITS.skillsPerCard} 个技能`
          return
        }
        error.textContent = ''
        state.cardDirty = true
      })
      return el('label', { class: 'card-skill-chip', title: skill.description || '' },
        input,
        el('span', { class: 'card-skill-name' }, skill.name),
      )
    }))
  } else {
    skillPicker.append(el('span', { class: 'field-hint' }, '技能目录暂不可用；已有技能会保留。'))
  }

  // A card with a prompt but no saved summary gets one immediately in the editor.
  if (!title.value.trim() && prompt.value.trim()) {
    title.value = summarizeCardPrompt(prompt.value)
  }
  if (!outputs.value.trim() && prompt.value.trim()) {
    outputs.value = summarizeCardOutputs(prompt.value)
  }

  const visualName = el('span', { class: 'card-editor-name' }, name.value.trim() || '未命名成员')
  const visualTitle = el('span', { class: 'card-editor-caption-title' }, title.value.trim())
  visualTitle.hidden = !title.value.trim()
  const paintPreview = () => {
    visualName.textContent = name.value.trim() || '未命名成员'
    visualTitle.textContent = title.value.trim()
    visualTitle.hidden = !title.value.trim()
  }

  name.addEventListener('input', () => {
    state.cardDirty = true
    paintPreview()
  })
  title.addEventListener('input', () => {
    titleTouched = true
    state.cardDirty = true
    paintPreview()
  })
  prompt.addEventListener('input', () => {
    state.cardDirty = true
    if (!titleTouched) {
      title.value = summarizeCardPrompt(prompt.value)
      paintPreview()
    }
    if (!outputsTouched) {
      outputs.value = summarizeCardOutputs(prompt.value)
    }
  })
  outputs.addEventListener('input', () => {
    outputsTouched = true
    state.cardDirty = true
  })

  const closeEditor = () => {
    state.cardEditorClose = null
    state.cardDirty = false
    closeModal(true)
  }

  const commitCard = () => {
    const next = normalizeCard({
      id: card.id,
      name: name.value,
      title: title.value,
      prompt: prompt.value,
      outputs: outputs.value,
      skillIds: [...selectedSkills],
    })
    if (!next || !next.name.trim()) {
      error.textContent = '成员卡至少要有名称'
      return null
    }
    if (!next.prompt.trim()) {
      error.textContent = '角色提示词不能为空'
      return null
    }
    if (newCard) {
      const index = state.cards.findIndex((item) => item.id === next.id)
      if (index >= 0) state.cards[index] = next
      else {
        state.cards.push(next)
        cardDeckIndex = state.cards.length - 1
      }
    } else {
      const index = state.cards.findIndex((item) => item.id === next.id)
      if (index >= 0) state.cards[index] = next
    }
    state.cardDirty = false
    saveCards(window.localStorage, state.cards)
    saveWorkspace()
    return next
  }

  const finishSave = () => {
    if (!commitCard()) return false
    closeEditor()
    renderAll()
    renderCardsPage()
    renderSidebar()
    return true
  }

  const discardAndClose = () => {
    leaveConfirm.hidden = true
    closeEditor()
  }

  const remove = el('button', { class: 'ghost danger', type: 'button' }, '删除')
  remove.addEventListener('click', () => {
    if (!window.confirm(`删除成员卡「${card.name}」？所有课题组都会移除这张卡。`)) return
    state.cards = state.cards.filter((item) => item.id !== card.id)
    for (const session of state.sessions) {
      session.cardIds = effectiveCardIds(session.cardIds, state.cards)
      if (session.seatCards) {
        for (const [seatId, cardId] of Object.entries(session.seatCards)) {
          if (cardId === card.id) delete session.seatCards[seatId]
        }
      }
      ensureCards(session)
    }
    state.cardDirty = false
    saveCards(window.localStorage, state.cards)
    saveWorkspace()
    closeEditor()
    renderAll()
    renderCardsPage()
  })

  const leaveConfirm = el('div', { class: 'card-leave-confirm', hidden: true },
    el('div', { class: 'card-leave-confirm-panel', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': '保存成员卡' },
      el('h3', null, '成员卡有未保存的修改'),
      el('p', { class: 'hint' }, '要保存这张成员卡吗？'),
      el('div', { class: 'card-editor-actions card-leave-confirm-actions' },
        el('button', { class: 'ghost', type: 'button', onclick: () => { leaveConfirm.hidden = true } }, '取消'),
        el('button', { class: 'ghost', type: 'button', onclick: () => discardAndClose() }, '不保存'),
        el('button', { class: 'primary', type: 'button', onclick: () => {
          leaveConfirm.hidden = true
          finishSave()
        } }, '保存'),
      ),
    ),
  )

  const requestClose = () => {
    if (!leaveConfirm.hidden) {
      leaveConfirm.hidden = true
      return false
    }
    if (state.cardDirty) {
      leaveConfirm.hidden = false
      const cancel = leaveConfirm.querySelector('button')
      cancel?.focus?.()
      return false
    }
    closeEditor()
    return true
  }

  const field = (label, input, hint) => el('label', { class: 'field' },
    el('span', null, label),
    input,
    hint ? el('small', { class: 'field-hint' }, hint) : null,
  )
  const heading = newCard ? '新建成员卡' : '编辑成员卡'
  const editor = el('div', {
    class: 'card-editor',
    onclick: (event) => {
      if (event.target === editor) closeModal()
    },
  },
    el('div', { class: 'card-editor-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${heading} · ${card.name}` },
      el('button', {
        class: 'card-editor-close',
        type: 'button',
        title: '关闭',
        'aria-label': '关闭',
        onclick: () => closeModal(),
      }, '×'),
      el('div', { class: 'card-editor-visual' },
        el('div', { class: 'card-editor-card' },
          el('img', { src: artSrc, alt: '', draggable: 'false' }),
          visualName,
        ),
        el('div', { class: 'card-editor-caption' }, visualTitle),
      ),
      el('div', { class: 'card-editor-form' },
        el('div', { class: 'card-editor-heading' },
          el('h2', null, heading),
          el('p', { class: 'hint' }, '改动保存后立即生效'),
        ),
        field('名称', name),
        field('定位', title, '根据角色提示词自动生成，可手动修改'),
        field('角色提示词', prompt),
        field('产出契约', outputs, '会自动根据角色提示词填写；可手动修改，例如：结论 / 依据 / 风险'),
        el('div', { class: 'field' },
          el('span', null, '成员卡技能'),
          skillPicker,
          el('small', { class: 'field-hint' }, '技能是可复用的方法包；最多 3 个。架构自动技能仍会叠加，不会覆盖。'),
        ),
        error,
        el('div', { class: 'card-editor-actions' },
          newCard ? null : remove,
          el('span', { class: 'card-editor-actions-spacer' }),
          el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
          el('button', { class: 'primary', type: 'button', onclick: () => { finishSave() } }, '保存'),
        ),
      ),
      leaveConfirm,
    ),
  )
  editor.style.setProperty('--card-art', `url("${artSrc}")`)
  openModal(editor)
  state.cardEditorClose = requestClose
  name.focus()
}

/** Picker: restore built-in presets that were removed from the library. */
function openCardPicker() {
  const have = new Set(state.cards.map((card) => card.id))
  const available = PRESET_ROLES.filter((preset) => !have.has(preset.id))

  const rows = available.map((preset) => el('button', {
    class: 'card-pick',
    type: 'button',
    onclick: () => {
      state.cards.push(normalizeCard(preset))
      cardDeckIndex = state.cards.length - 1
      saveCards(window.localStorage, state.cards)
      closeModal()
      renderCardsPage()
      renderSidebar()
    },
  },
    el('span', { class: 'card-pick-text' },
      el('span', { class: 'card-tile-name' }, preset.name),
      el('span', { class: 'card-tile-title' }, preset.title),
    ),
    el('span', { class: 'card-pick-add' }, '添加'),
  ))

  openModal(dialogBox('添加预设成员卡', [
    available.length
      ? el('div', { class: 'card-pick-list' }, ...rows)
      : el('p', { class: 'hint' }, '内置预设都已经在成员卡库里了。'),
  ], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '关闭'),
  ]))
}

/* ---------------------------------------------------------------- modal */

/** Close the dialog, but never throw away unsaved card edits without asking. */
function closeModal(force) {
  if (!force && typeof state.cardEditorClose === 'function') {
    return state.cardEditorClose()
  }
  state.cardDirty = false
  state.cardEditorClose = null
  const modal = $('#modal')
  modal.hidden = true
  modal.replaceChildren()
  return true
}

function openModal(node) {
  const modal = $('#modal')
  modal.replaceChildren(node)
  state.cardDirty = false
  state.cardEditorClose = null
  modal.hidden = false
}

function dialogBox(title, children, actions) {
  return el('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    el('div', { class: 'dialog-head' },
      el('h2', null, title),
      el('button', { class: 'ghost mini', type: 'button', onclick: () => closeModal(), title: '关闭' }, '×'),
    ),
    el('div', { class: 'dialog-body' }, ...children),
    el('div', { class: 'dialog-actions' }, ...actions),
  )
}

/**
 * 电影院座位式的入座成员选择器（从上往下看的平面）。
 * - 主持人/主管座位固定在顶部正中，样式与普通座位不同；
 * - 项目组：第 1 位入座成员（或传入的 leadId）坐主管座；settings 里点主管座可切换；
 * - 辩论会：3 位及以上时第 1 位入座成员自动成为会议主持人；
 * - 普通座位列出全部 API 座位，点亮 = 入座，点击切换；
 * - bindable 时，已入座座位可点卡片标签配置成员卡。
 */
function cinemaSeatPicker(seats, options = {}) {
  const architecture = options.architecture === 'peer' ? 'peer' : 'project'
  const max = Math.max(1, Number(options.max) || memberLimitFor(architecture))
  const cards = Array.isArray(options.cards) ? options.cards : []
  const bindable = options.bindable === true
  const binding = { ...(options.seatCards && typeof options.seatCards === 'object' ? options.seatCards : {}) }
  const byId = new Map(seats.map((seat) => [seat.id, seat]))
  const order = []
  for (const id of Array.isArray(options.selectedIds) ? options.selectedIds : []) {
    if (byId.has(id) && !order.includes(id) && order.length < max) order.push(id)
  }
  let host = typeof options.leadId === 'string' && order.includes(options.leadId) ? options.leadId : ''
  const editableHost = options.editableHost === true && architecture === 'project'
  let bindingFor = null
  const counter = el('div', { class: 'note member-counter' })
  const root = el('div', { class: 'cinema' })
  const roleName = architecture === 'project' ? '主管' : '会议主持人'

  const activeHostId = () => {
    if (!order.length) return ''
    if (architecture === 'peer') return order.length >= 3 ? order[0] : ''
    return host && order.includes(host) ? host : order[0]
  }
  const cardOf = (seatId) => cards.find((card) => card.id === binding[seatId])

  function paintCardButton(seat) {
    const card = cardOf(seat.id)
    return el('button', {
      class: 'cinema-card-btn',
      type: 'button',
      title: '配置成员卡',
      onclick: (event) => {
        event.stopPropagation()
        bindingFor = bindingFor === seat.id ? null : seat.id
        paint()
      },
    }, card ? card.name : '未绑定')
  }

  function bindPanelNode(seat) {
    const current = binding[seat.id]
    return el('div', { class: 'card-bind-panel' },
      el('div', { class: 'card-bind-title' }, `「${seat.label}」用哪张成员卡？`),
      cards.length
        ? el('div', { class: 'card-bind-list' },
          ...cards.map((card) => el('button', {
            class: `card-bind-option${card.id === current ? ' active' : ''}`,
            type: 'button',
            onclick: () => {
              binding[seat.id] = card.id
              bindingFor = null
              paint()
            },
          },
            el('span', { class: 'card-bind-name' }, card.name),
            card.title ? el('span', { class: 'card-bind-sub' }, card.title) : null,
          )),
        )
        : el('div', { class: 'note' }, '成员卡库还是空的，先去侧边栏「成员卡」里建一张。'),
      current
        ? el('button', {
          class: 'card-bind-clear',
          type: 'button',
          onclick: () => {
            delete binding[seat.id]
            bindingFor = null
            paint()
          },
        }, '不绑定')
        : null,
    )
  }

  function toggleSeat(id) {
    const index = order.indexOf(id)
    if (index >= 0) {
      order.splice(index, 1)
      if (host === id) host = ''
      if (bindingFor === id) bindingFor = null
      paint()
      return
    }
    if (order.length >= max) return
    order.push(id)
    if (architecture === 'project' && !host) host = order[0]
    paint()
  }

  function hostSeatNode(seat, hostId) {
    const selected = Boolean(seat)
    const placeholder = architecture === 'peer' ? '3 位起启用' : '空座'
    const canCycle = selected && editableHost && order.length > 1
    const node = el('div', {
      class: `cinema-seat host${selected ? ' occupied' : ' vacant'}${canCycle ? ' clickable' : ''}`,
      role: 'button',
      tabindex: selected ? '0' : '-1',
      title: selected
        ? (canCycle ? `点击切换${roleName}` : `${roleName}：${seat.label}`)
        : (architecture === 'peer' ? '会议主持人：3 位及以上自动启用' : '主管座位'),
      'aria-pressed': String(selected),
      onclick: () => {
        if (!canCycle) return
        const index = order.indexOf(hostId)
        host = order[(index + 1) % order.length]
        paint()
      },
    },
      el('span', { class: 'cinema-seat-role' }, roleName),
      el('strong', { class: 'cinema-seat-name' }, selected ? seat.label : placeholder),
      selected ? el('span', { class: 'cinema-seat-model' }, seat.model || '') : null,
    )
    if (selected) {
      node.style.setProperty('--seat-color', seat.color || 'var(--accent)')
      if (bindable) node.append(paintCardButton(seat))
      node.append(el('button', {
        class: 'cinema-seat-x',
        type: 'button',
        title: `把 ${seat.label} 移出`,
        onclick: (event) => {
          event.stopPropagation()
          toggleSeat(seat.id)
        },
      }, '×'))
    }
    return node
  }

  function ordinarySeatNode(seat) {
    const selected = order.includes(seat.id)
    const full = order.length >= max
    const node = el('div', {
      class: `cinema-seat${selected ? ' occupied' : ' vacant'}${!selected && full ? ' disabled' : ''}`,
      role: 'button',
      tabindex: selected || !full ? '0' : '-1',
      title: selected ? `点击移出 ${seat.label}` : full ? `最多 ${max} 位` : `点击选择 ${seat.label}`,
      'aria-pressed': String(selected),
      onclick: () => toggleSeat(seat.id),
      onkeydown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggleSeat(seat.id)
        }
      },
    },
      el('span', { class: 'cinema-seat-dot', style: { background: seat.color || 'var(--accent)' } }),
      el('strong', { class: 'cinema-seat-name' }, seat.label),
      el('span', { class: 'cinema-seat-model' }, seat.model || ''),
    )
    if (selected) {
      node.style.setProperty('--seat-color', seat.color || 'var(--accent)')
      if (bindable) node.append(paintCardButton(seat))
    }
    return node
  }

  function paint() {
    const hostId = activeHostId()
    const hostSeat = hostId ? byId.get(hostId) : null
    const nodes = [
      el('div', { class: 'cinema-screen-wrap' },
        el('span', { class: 'cinema-screen-label' }, '银幕'),
        el('div', { class: 'cinema-screen' }),
      ),
      el('div', { class: 'cinema-host-row' }, hostSeatNode(hostSeat, hostId)),
    ]
    const ordinary = seats.filter((seat) => seat.id !== hostId)
    for (let index = 0; index < ordinary.length; index += 4) {
      nodes.push(el('div', { class: 'cinema-seat-row' }, ...ordinary.slice(index, index + 4).map(ordinarySeatNode)))
    }
    if (bindingFor) {
      const seat = byId.get(bindingFor)
      if (seat && order.includes(seat.id)) nodes.push(bindPanelNode(seat))
    }
    root.replaceChildren(...nodes)
    counter.textContent = `已入座 ${order.length} / ${max} 位`
  }

  paint()
  return {
    node: root,
    counter,
    selected: () => order.slice(),
    hostId: () => activeHostId(),
    seatCards: () => Object.fromEntries(
      order.filter((id) => binding[id]).map((id) => [id, binding[id]]),
    ),
  }
}

/** 项目组选座（列表勾选版，回退到电影院改版前）。 */
function memberPicker(seats, selectedIds, maxMembers = MAX_MEMBERS) {
  const selected = new Set(selectedIds)
  const boxes = new Map()
  const list = el('div', { class: 'member-list' })
  const counter = el('div', { class: 'note member-counter' })
  let max = maxMembers

  function refresh() {
    const checked = [...boxes.values()].filter((box) => box.checked).length
    counter.textContent = `已选 ${checked} / ${max} 位入座成员`
    for (const box of boxes.values()) {
      box.disabled = !box.checked && checked >= max
    }
  }

  for (const seat of seats) {
    const box = el('input', { type: 'checkbox' })
    box.checked = selected.has(seat.id)
    box.addEventListener('change', refresh)
    boxes.set(seat.id, box)
    list.append(el('label', { class: 'member-option' },
      box,
      el('i', { class: 'dot', style: { background: seat.color } }),
      el('span', { class: 'member-name' }, seat.label),
      el('span', { class: 'note' }, seat.model || ''),
    ))
  }
  refresh()
  return {
    list,
    counter,
    selected: () => [...boxes].filter(([, box]) => box.checked).map(([id]) => id),
    setMax: (next) => {
      max = next
      refresh()
    },
    trimToMax: () => {
      let checked = 0
      for (const box of boxes.values()) {
        if (!box.checked) continue
        checked += 1
        if (checked > max) box.checked = false
      }
      refresh()
    },
  }
}

function openCreateDialog() {
  if (!state.rows.length) {
    setNote('先在「API 设置」里加一个座位，再开课题组')
    openSettings()
    return
  }
  const defaultTitle = nextDefaultSessionTitle(state.sessions, 'project')
  const title = el('input', { type: 'text', class: 'dialog-input', value: defaultTitle, placeholder: '会话名' })
  const picker = debateSeatPicker(state.rows, {
    architecture: 'project',
    hostId: state.rows[0].id,
    selectedIds: state.rows.map((row) => row.id),
    cards: state.cards,
    seatCards: {},
  })
  const error = el('div', { class: 'dialog-error' })

  const confirm = el('button', { class: 'primary', type: 'button' }, '开始')
  confirm.addEventListener('click', () => {
    const problem = picker.validate()
    if (problem) {
      error.textContent = problem
      return
    }
    const session = createSession({
      title: title.value.trim() || defaultTitle,
      seatIds: picker.selected(),
      seatCards: picker.seatCards(),
      architecture: 'project',
      leadSeatId: picker.hostId(),
    })
    state.sessions.unshift(session)
    state.activeId = session.id
    state.forceScrollBottom = true
    ensureCards(session)
    saveWorkspace()
    closeModal()
    setError('')
    renderAll()
  })

  openModal(dialogBox('新会话', [
    el('label', { class: 'field' }, el('span', null, '会话名'), title),
    picker.node,
    picker.counter,
    error,
  ], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
    confirm,
  ]))
  title.focus()
  title.select()
}

/**
 * 入座成员编辑器（对话设置用）：只列出已经入座的成员，最后一个成员下面
 * 放一个「＋」；点它展开未入座的成员，再点一个就直接加进来。满员时 ＋ 变灰。
 * 每行右侧的「配置卡」把座位绑到一张成员卡（座位绑定）。
 */
function seatedMembersEditor(seats, selectedIds, cards = [], seatCards = {}, maxMembers = MAX_MEMBERS) {
  const selected = new Set(selectedIds)
  const binding = { ...(seatCards && typeof seatCards === 'object' ? seatCards : {}) }
  let max = maxMembers
  let bindingFor = null
  const list = el('div', { class: 'member-list seated-list' })
  const toggle = el('button', { class: 'member-add-toggle', type: 'button', title: '添加成员', 'aria-expanded': 'false' }, '＋')
  const panel = el('div', { class: 'member-add-panel', hidden: true })
  const counter = el('div', { class: 'note member-counter' })

  const dotOf = (seat) => el('i', { class: 'dot', style: { background: seat.color } })
  const cardOf = (seatId) => cards.find((card) => card.id === binding[seatId])

  function bindPanel(seat) {
    const current = binding[seat.id]
    return el('div', { class: 'card-bind-panel' },
      el('div', { class: 'card-bind-title' }, `「${seat.label}」用哪张成员卡？`),
      cards.length
        ? el('div', { class: 'card-bind-list' },
          ...cards.map((card) => el('button', {
            class: `card-bind-option${card.id === current ? ' active' : ''}`,
            type: 'button',
            onclick: () => {
              binding[seat.id] = card.id
              bindingFor = null
              paint()
            },
          },
            el('span', { class: 'card-bind-name' }, card.name),
            card.title ? el('span', { class: 'card-bind-sub' }, card.title) : null,
          )),
        )
        : el('div', { class: 'note' }, '成员卡库还是空的，先去侧边栏「成员卡」里建一张。'),
      current
        ? el('button', {
          class: 'card-bind-clear',
          type: 'button',
          onclick: () => {
            delete binding[seat.id]
            bindingFor = null
            paint()
          },
        }, '不绑定')
        : null,
    )
  }

  function paint() {
    const seated = seats.filter((seat) => selected.has(seat.id))
    const rows = []
    for (const seat of seated) {
      const card = cardOf(seat.id)
      rows.push(el('div', { class: 'seated-member' },
        dotOf(seat),
        el('span', { class: 'seated-name' }, seat.label),
        el('span', { class: 'seat-card-chip' }, card ? card.name : '未绑定'),
        el('button', {
          class: 'seat-card-btn',
          type: 'button',
          title: '给这个座位绑定一张成员卡',
          'aria-expanded': String(bindingFor === seat.id),
          onclick: () => {
            bindingFor = bindingFor === seat.id ? null : seat.id
            paint()
          },
        }, '配置卡'),
        el('button', {
          class: 'member-remove',
          type: 'button',
          title: `把 ${seat.label} 移出`,
          onclick: () => {
            selected.delete(seat.id)
            bindingFor = null
            paint()
          },
        }, '×'),
      ))
      if (bindingFor === seat.id) rows.push(bindPanel(seat))
    }
    list.replaceChildren(...rows, toggle)

    const addable = seats.filter((seat) => !selected.has(seat.id))
    panel.replaceChildren(...addable.map((seat) => el('button', {
      class: 'member-pick',
      type: 'button',
      onclick: () => {
        if (selected.size >= max) return
        selected.add(seat.id)
        panel.hidden = true
        toggle.setAttribute('aria-expanded', 'false')
        paint()
      },
    },
      dotOf(seat),
      el('span', { class: 'seated-name' }, seat.label),
      el('span', { class: 'member-pick-add' }, '添加'),
    )))

    const full = selected.size >= max
    toggle.disabled = full
    toggle.classList.toggle('disabled', full)
    toggle.title = full ? `最多 ${max} 位成员` : '添加成员'
    counter.textContent = `已入座 ${selected.size} / ${max} 位`
  }

  toggle.addEventListener('click', () => {
    if (toggle.disabled) return
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
  })

  paint()
  return {
    list,
    panel,
    counter,
    selected: () => [...selected],
    seatCards: () => Object.fromEntries(
      seats
        .filter((seat) => selected.has(seat.id) && binding[seat.id])
        .map((seat) => [seat.id, binding[seat.id]]),
    ),
  }
}

/**
 * 侧边栏「辩论会」分组里的 ＋：弹出设置选项（会话名 + 电影院落座图），
 * 确认后新建一场辩论会（架构 peer，发言固定为轮流）。
 */
/**
 * 项目组 / 辩论会共用的固定座位图。
 * 项目组：上方 1 个主管座 + 下方 4 个成员座（共 5 座）。
 * 辩论会：上方 1 个主持人座 + 下方 3 个成员座（共 4 座）。
 * 空座灰色、鼠标移上去高亮；点击座位选择/更换 API 成员（同一会话内一人一座，
 * 选到别的座位上的人时会交换座位）。
 * 座位上方的灵动岛「＋」只有在座位上有人时才可点击配置成员卡，空座时灰掉。
 */
function debateSeatPicker(seats, options = {}) {
  const architecture = options.architecture === 'project' ? 'project' : 'peer'
  const hostName = architecture === 'project' ? '主管' : '主持人'
  const memberSlotCount = architecture === 'project' ? 4 : 3
  const cards = Array.isArray(options.cards) ? options.cards : []
  const binding = { ...(options.seatCards && typeof options.seatCards === 'object' ? options.seatCards : {}) }
  const byId = new Map(seats.map((seat) => [seat.id, seat]))
  const validId = (id) => (typeof id === 'string' && byId.has(id) ? id : '')
  let host = validId(options.hostId)
  const members = new Array(memberSlotCount).fill('')
  // Older project sessions may have no explicit lead id; keep their first
  // seated member in the lead seat rather than presenting an empty lead seat.
  if (architecture === 'project' && !host) {
    const first = (Array.isArray(options.selectedIds) ? options.selectedIds : [])
      .map(validId)
      .find(Boolean)
    if (first) host = first
  }
  for (const id of Array.isArray(options.selectedIds) ? options.selectedIds : []) {
    const seatId = validId(id)
    if (!seatId || seatId === host || members.includes(seatId)) continue
    const slot = members.indexOf('')
    if (slot < 0) break
    members[slot] = seatId
  }
  const hostSlot = { type: 'host' }
  const memberSlots = Array.from({ length: memberSlotCount }, (_, index) => ({ type: 'member', index }))
  let pickFor = null
  let bindFor = null
  let panelScroll = null
  const root = el('div', { class: `debate-cinema${architecture === 'project' ? ' project' : ''}` })
  const counter = el('div', { class: 'note member-counter' })
  const names = (slot) => (slot.type === 'host' ? hostName : `成员 ${slot.index + 1}`)
  const occupiedIds = () => [host, ...members].filter(Boolean)
  const cardOf = (seatId) => cards.find((card) => card.id === binding[seatId])
  const selectedInSlot = (slot) => (slot.type === 'host' ? host : members[slot.index])

  function slotOf(seatId) {
    if (!seatId) return null
    if (host === seatId) return hostSlot
    const index = members.indexOf(seatId)
    return index >= 0 ? memberSlots[index] : null
  }

  function sameSlot(left, right) {
    return Boolean(left && right) && left.type === right.type
      && (left.type === 'host' || left.index === right.index)
  }

  function setSlot(slot, seatId) {
    if (slot.type === 'host') host = seatId
    else members[slot.index] = seatId
  }

  function rememberScroll() {
    if (panelScroll !== null) return
    const body = root.closest('.dialog-body')
    if (body) panelScroll = body.scrollTop
  }

  function restoreScroll() {
    if (panelScroll === null) return
    const body = root.closest('.dialog-body')
    if (body) body.scrollTop = panelScroll
    panelScroll = null
  }

  // Replacing an occupied seat with another seated member swaps the two seats.
  // Picking an unseated API member replaces the occupant (the old one sits out).
  function assign(slot, seatId) {
    const from = slotOf(seatId)
    if (from && sameSlot(from, slot)) return
    const currentId = selectedInSlot(slot)
    setSlot(slot, seatId)
    if (from) setSlot(from, currentId || '')
    pickFor = null
    bindFor = null
    paint()
  }

  function clearSlot(slot) {
    if (slot.type === 'host') {
      if (host) delete binding[host]
      host = ''
    } else {
      if (members[slot.index]) delete binding[members[slot.index]]
      members[slot.index] = ''
    }
    pickFor = null
    bindFor = null
    paint()
  }

  function bindPanelFor(seatId) {
    const seat = byId.get(seatId)
    if (!seat) return null
    const current = binding[seat.id]
    return el('div', { class: 'card-bind-panel debate-bind-panel' },
      el('div', { class: 'card-bind-title' }, `「${seat.label}」用哪张成员卡？`),
      cards.length
        ? el('div', { class: 'card-bind-list' },
          ...cards.map((card) => el('button', {
            class: `card-bind-option${card.id === current ? ' active' : ''}`,
            type: 'button',
            onclick: () => {
              binding[seat.id] = card.id
              bindFor = null
              paint()
            },
          },
            el('span', { class: 'card-bind-name' }, card.name),
            card.title ? el('span', { class: 'card-bind-sub' }, card.title) : null,
          )),
        )
        : el('div', { class: 'note' }, '成员卡库还是空的，先去侧边栏「成员卡」里建一张。'),
      current
        ? el('button', {
          class: 'card-bind-clear',
          type: 'button',
          onclick: () => {
            delete binding[seat.id]
            bindFor = null
            paint()
          },
        }, '不绑定')
        : null,
    )
  }

  function pickerPanel() {
    const slot = pickFor
    const currentId = selectedInSlot(slot)
    return el('div', { class: 'debate-pick-panel' },
      el('div', { class: 'debate-panel-title' }, `${names(slot)}座位：选一个 API 成员`),
      el('div', { class: 'debate-pick-list' },
        ...seats.map((seat) => {
          const from = slotOf(seat.id)
          const used = Boolean(from) && !sameSlot(from, slot)
          const current = seat.id === currentId
          return el('button', {
            class: `debate-pick-option${current ? ' current' : ''}`,
            type: 'button',
            title: used ? (currentId ? '点击与当前座位的成员交换' : '点击移到这个空座位') : '',
            onclick: () => {
              if (current) {
                pickFor = null
                paint()
                return
              }
              assign(slot, seat.id)
            },
          },
            el('i', { class: 'dot', style: { background: seat.color || 'var(--accent)' } }),
            el('span', { class: 'debate-pick-name' }, seat.label),
            el('span', { class: 'debate-pick-model' }, seat.model || ''),
            el('span', { class: 'debate-pick-note' },
              current ? '当前' : used ? (currentId ? '已在其他座位 · 点击交换' : '已在其他座位 · 点击移入') : ''),
          )
        }),
      ),
      currentId
        ? el('button', {
          class: 'debate-clear-btn',
          type: 'button',
          onclick: () => clearSlot(slot),
        }, '移出座位')
        : null,
    )
  }

  function slotNode(slot, variant) {
    const seatId = selectedInSlot(slot)
    const seat = seatId ? byId.get(seatId) : null
    const card = seat ? cardOf(seat.id) : null
    const label = names(slot)
    const island = el('button', {
      class: `debate-island${card ? ' has-card' : ''}`,
      type: 'button',
      disabled: !seat,
      title: seat ? `配置 ${seat.label} 的成员卡` : '座位空着：先点座位选成员，再配置成员卡',
      onclick: (event) => {
        event.stopPropagation()
        if (!seat) return
        if (!pickFor && !bindFor) rememberScroll()
        bindFor = bindFor === seat.id ? null : seat.id
        pickFor = null
        paint()
      },
      },
      el('span', { class: 'debate-island-plus' }, '＋'),
    )
    const art = el('button', {
      class: `debate-seat-art ${variant}${seat ? ' occupied' : ' empty'}`,
      type: 'button',
      title: seat ? `${seat.label} · ${seat.model || '未知模型'}（点击更换或移出）` : `点击为${label}座位选择 API 成员`,
      'aria-label': seat ? `${seat.label} 入座` : `${label}座位空缺`,
      onclick: () => {
        if (!pickFor && !bindFor) rememberScroll()
        bindFor = null
        pickFor = pickFor === slot ? null : slot
        paint()
      },
    },
      el('img', {
        class: 'debate-seat-img',
        src: variant === 'host' ? '/assets/debate-host.svg' : '/assets/debate-seat.svg',
        alt: '',
        draggable: 'false',
      }),
      seat ? el('span', { class: 'debate-seat-label' }, seat.label) : null,
    )
    return el('div', { class: `debate-slot ${variant}` },
      island,
      art,
      el('div', { class: 'debate-seat-model' }, seat ? (seat.model || '未知模型') : '空座'),
    )
  }

  function paint() {
    const nodes = [
      el('div', { class: 'debate-cinema-screen' }),
      el('div', { class: 'debate-host-row' }, slotNode(hostSlot, 'host')),
      el('div', { class: 'debate-member-row' }, ...memberSlots.map((slot) => slotNode(slot, 'member'))),
    ]
    if (pickFor) nodes.push(pickerPanel())
    else if (bindFor) {
      const panel = bindPanelFor(bindFor)
      if (panel) nodes.push(panel)
    }
    root.replaceChildren(...nodes)
    counter.textContent = `已入座 ${occupiedIds().length} / ${1 + memberSlotCount} 位`
    if (pickFor || bindFor) {
      requestAnimationFrame(() => {
        root.querySelector('.debate-pick-panel, .debate-bind-panel, .card-bind-panel')
          ?.scrollIntoView({ block: 'nearest' })
      })
    } else {
      restoreScroll()
    }
  }

  paint()
  return {
    node: root,
    counter,
    hostId: () => host,
    selected: () => [host, ...members].filter(Boolean),
    slots: () => ({ host, members: members.slice() }),
    memberCount: () => members.filter(Boolean).length,
    validate: () => {
      const memberCount = members.filter(Boolean).length
      if (architecture === 'project') {
        if (!host && !memberCount) return '至少安排一位成员'
        if (!host) return '主管空缺'
        return ''
      }
      if (memberCount < 2) return host ? '至少安排两位成员' : '至少需要两位成员和一位主持人'
      if (!host) return '主持人空缺'
      return ''
    },
    seatCards: () => Object.fromEntries(
      occupiedIds().filter((id) => binding[id]).map((id) => [id, binding[id]]),
    ),
  }
}

/**
 * 侧边栏「辩论会」分组里的 ＋：弹出新建辩论会弹窗（名称 + 固定 4 座座位图）。
 */
function createDebateSession() {
  if (!state.rows.length) {
    setNote('先在「API 设置」里加一个座位，再开辩论会')
    openSettings()
    return
  }
  const defaultTitle = nextDefaultSessionTitle(state.sessions, 'peer')
  const title = el('input', { type: 'text', class: 'dialog-input', value: defaultTitle, placeholder: '辩论会名' })
  const presetHost = state.rows.length >= 2 ? state.rows[0].id : ''
  const picker = debateSeatPicker(state.rows, {
    architecture: 'peer',
    hostId: presetHost,
    selectedIds: state.rows.map((row) => row.id),
    cards: state.cards,
    seatCards: {},
  })
  const error = el('div', { class: 'dialog-error' })
  const confirm = el('button', { class: 'primary', type: 'button' }, '开始')
  confirm.addEventListener('click', () => {
    const problem = picker.validate()
    if (problem) {
      error.textContent = problem
      return
    }
    const session = createSession({
      title: title.value.trim() || defaultTitle,
      seatIds: picker.selected(),
      hostSeatId: picker.hostId(),
      seatCards: picker.seatCards(),
      architecture: 'peer',
      leadSeatId: '',
    })
    state.sessions.unshift(session)
    state.activeId = session.id
    state.debateOpen = true
    saveDebateOpen()
    state.forceScrollBottom = true
    ensureCards(session)
    saveWorkspace()
    closeModal()
    setError('')
    renderAll()
  })
  openModal(dialogBox('新建辩论会', [
    el('label', { class: 'field' }, el('span', null, '辩论会名'), title),
    picker.node,
    picker.counter,
    error,
  ], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
    confirm,
  ]))
  title.focus()
  title.select()
}

function openSessionSettings(sessionId) {
  const session = (sessionId ? state.sessions.find((item) => item.id === sessionId) : null) || currentSession()
  if (!session) return
  if (!state.rows.length) {
    setNote('先在「API 设置」里加一个座位')
    return
  }
  if (session.architecture === 'peer') {
    openDebateSettings(session)
    return
  }
  openProjectSettings(session)
}

/** 项目组对话设置：固定 5 座座位图（主管座 + 4 个成员座）。 */
function openProjectSettings(session) {
  const seatedNow = effectiveSeatIds(session, state.rows)
  const picker = debateSeatPicker(state.rows, {
    architecture: 'project',
    hostId: seatedNow.includes(session.leadSeatId) ? session.leadSeatId : (seatedNow[0] || ''),
    selectedIds: seatedNow,
    cards: state.cards,
    seatCards: session.seatCards || {},
  })
  const error = el('div', { class: 'dialog-error' })

  const save = el('button', { class: 'primary', type: 'button' }, '保存')
  save.addEventListener('click', () => {
    const problem = picker.validate()
    if (problem) {
      error.textContent = problem
      return
    }
    session.seatIds = picker.selected()
    session.leadSeatId = picker.hostId()
    session.seatCards = picker.seatCards()
    saveWorkspace()
    closeModal()
    renderAll()
  })

  openModal(dialogBox('对话设置', [
    el('div', { class: 'field' },
      el('span', null, `入座成员（最多 ${MAX_MEMBERS} 位）`),
      picker.node,
    ),
    picker.counter,
    error,
  ], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
    save,
  ]))
}

/** 辩论会对话设置：固定 4 座座位图。 */
function openDebateSettings(session) {
  const picker = debateSeatPicker(state.rows, {
    architecture: 'peer',
    hostId: session.hostSeatId || '',
    selectedIds: effectiveSeatIds(session, state.rows),
    cards: state.cards,
    seatCards: session.seatCards || {},
  })
  const error = el('div', { class: 'dialog-error' })

  const save = el('button', { class: 'primary', type: 'button' }, '保存')
  save.addEventListener('click', () => {
    const problem = picker.validate()
    if (problem) {
      error.textContent = problem
      return
    }
    session.seatIds = picker.selected()
    session.hostSeatId = picker.hostId()
    session.seatCards = picker.seatCards()
    session.answerStyle = 'concise'
    session.leadSeatId = ''
    saveWorkspace()
    closeModal()
    renderAll()
  })

  openModal(dialogBox('对话设置', [
    el('div', { class: 'field' },
      el('span', null, '入座成员（最多 4 位）'),
      picker.node,
    ),
    picker.counter,
    error,
  ], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
    save,
  ]))
}

/* ------------------------------------------------------------ attachments */

const MAX_IMAGES = 6
const MAX_IMAGE_EDGE = 1280
const MAX_QUESTION_CHARS = 40_000

function attachmentId() {
  return `att_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function readFileAsDataUrl(file) {
  return new Promise((resolvePromise, rejectPromise) => {
    const reader = new FileReader()
    reader.onload = () => resolvePromise(String(reader.result || ''))
    reader.onerror = () => rejectPromise(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src) {
  return new Promise((resolvePromise, rejectPromise) => {
    const image = new Image()
    image.onload = () => resolvePromise(image)
    image.onerror = () => rejectPromise(new Error('图片打不开'))
    image.src = src
  })
}

/** Downscale a photo before it goes into localStorage and into the request. */
async function prepareImage(file) {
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

/** Ask the server to turn a document into text. */
async function prepareDocument(file) {
  const dataUrl = await readFileAsDataUrl(file)
  const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl
  const { data, response } = await request(`${API}/extract`, { name: file.name, data: base64 })
  if (!response.ok || !data || data.ok !== true) {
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

async function addFiles(fileList) {
  const files = [...(fileList || [])]
  if (!files.length) return
  setNote('')
  for (const file of files) {
    const isImage = file.type.startsWith('image/')
    if (isImage && state.attachments.filter((item) => item.kind === 'image').length >= MAX_IMAGES) {
      setError(`最多一次带 ${MAX_IMAGES} 张图片`)
      continue
    }
    try {
      const attachment = isImage ? await prepareImage(file) : await prepareDocument(file)
      if (!isImage && !String(attachment.text || '').trim()) {
        setError(`${file.name} 里没有提取到文字`)
        continue
      }
      state.attachments.push(attachment)
      renderAttachments()
    } catch (error) {
      setError(String(error?.message || error))
    }
  }
}

function renderAttachments() {
  const box = $('#attachments')
  if (!state.attachments.length) {
    box.hidden = true
    box.replaceChildren()
    updateSendState()
    return
  }
  box.hidden = false
  box.replaceChildren(...state.attachments.map((attachment) => el('div', { class: 'attachment' },
    attachment.kind === 'image'
      ? el('img', { class: 'attachment-thumb', src: attachment.dataUrl, alt: attachment.name })
      : el('span', { class: 'attachment-icon' }, uiIcon('file')),
    el('span', { class: 'attachment-name', title: attachment.name }, attachment.name),
    attachment.kind === 'file'
      ? el('span', { class: 'note' }, attachment.truncated ? '已截断' : `${attachment.chars || 0} 字`)
      : null,
    el('button', {
      class: 'attachment-remove',
      type: 'button',
      title: '移除',
      onclick: () => {
        state.attachments = state.attachments.filter((item) => item !== attachment)
        renderAttachments()
      },
    }, '×'),
  )))
  updateSendState()
}

function clearAttachments() {
  state.attachments = []
  renderAttachments()
}

/* ------------------------------------------------------------------- chat */

/** Past rounds, in the shape the server uses to tell peers from self. */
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

function answerCard(answer) {
  const failed = !answer.ok
  const body = el('div', { class: `body${failed ? ' failed' : ''}` })
  if (failed) body.textContent = answer.error || '失败'
  else if (answer.text) renderMarkdown(body, answer.text, el)
  else body.textContent = answer.pending ? '…' : ''
  return el('article', { class: 'card', 'data-seat': answer.id },
    el('div', { class: 'top' },
      el('i', { class: 'dot', style: { background: answer.color || 'var(--accent)' } }),
      el('strong', null, answer.label || answer.id || '?'),
      answer.model ? el('span', { class: 'note' }, answer.model) : null,
      el('span', { class: 'meta' }, seconds(answer.ms)),
    ),
    body,
  )
}

const CLARIFY_IMPACT_LABELS = {
  direction: '方向',
  architecture: '架构',
  environment: '环境',
}

/**
 * 重大确认门：主管只在会改变方向/架构/运行环境时暂停，并把问题作为结构化卡片
 * 交给用户。表单值在提交时一次性换算成 answers，不需要和流式事件抢状态。
 */
function clarifyGateNode(round, index, gate) {
  if (!gate || !Array.isArray(gate.questions) || !gate.questions.length) return null
  const busy = state.busy
  const questionRefs = new Map()
  const errorNode = el('p', { class: 'clarify-error', role: 'alert', hidden: true })
  const submit = el('button', {
    class: 'primary clarify-submit',
    type: 'button',
    disabled: busy,
  }, busy ? '正在继续…' : '确认并继续')

  const questionNodes = gate.questions.map((question, questionIndex) => {
    const group = `clarify-${index}-${questionIndex}`
    const recommended = question.multi
      ? new Set(question.options.filter((option) => option.recommended).map((option) => option.id))
      : new Set(question.options.filter((option) => option.recommended).slice(0, 1).map((option) => option.id))
    const options = question.options.map((option, optionIndex) => {
      const id = `${group}-${optionIndex}`
      const input = el('input', {
        type: question.multi ? 'checkbox' : 'radio',
        name: group,
        value: option.id,
        id,
        disabled: busy,
        'data-clarify-option': question.id,
      })
      if (recommended.has(option.id)) input.checked = true
      return el('label', { class: 'clarify-option', for: id },
        input,
        el('span', { class: 'clarify-option-body' },
          el('span', { class: 'clarify-option-label' },
            option.label,
            option.recommended ? el('em', { class: 'clarify-recommended' }, '推荐') : null,
          ),
          option.description ? el('span', { class: 'clarify-option-desc' }, option.description) : null,
        ),
      )
    })
    const custom = question.allowCustom === false ? null : el('input', {
      class: 'clarify-custom-input',
      type: 'text',
      maxlength: 600,
      placeholder: '其他 / 补充说明',
      disabled: busy,
      'data-clarify-custom': question.id,
      'aria-label': `补充 ${question.title}`,
    })
    const node = el('div', { class: 'clarify-question' },
      el('div', { class: 'clarify-q-title' },
        el('span', { class: 'clarify-tag impact' }, CLARIFY_IMPACT_LABELS[question.impact] || '关键'),
        question.required ? el('span', { class: 'clarify-tag required' }, '必答') : null,
        question.multi ? el('span', { class: 'clarify-tag' }, '可多选') : null,
        el('span', { class: 'clarify-q-text' }, question.title),
      ),
      question.why ? el('p', { class: 'clarify-why' }, question.why) : null,
      el('div', { class: 'clarify-options' }, ...options),
      custom
        ? el('label', { class: 'clarify-custom' },
          el('span', null, '自定义'),
          custom,
        )
        : null,
    )
    questionRefs.set(question.id, { node, custom })
    return node
  })

  const card = el('section', { class: 'clarify-gate', 'aria-label': '主管需要你先确认' },
    el('div', { class: 'clarify-head' },
      el('div', { class: 'clarify-head-top' },
        el('span', { class: 'clarify-kicker' }, '主管确认'),
        el('span', { class: 'clarify-count' }, `${gate.questions.length} 个问题`),
      ),
      el('h3', { class: 'clarify-title' }, '开始执行前，先确认一下方向'),
      el('p', { class: 'clarify-subtitle' }, '这些回答会直接影响任务拆分、执行路径与验收标准；确认后继续，不会重复询问。'),
    ),
    el('div', { class: 'clarify-questions' }, ...questionNodes),
    errorNode,
    el('div', { class: 'clarify-actions' }, submit),
  )

  submit.addEventListener('click', () => {
    if (state.busy) return
    errorNode.hidden = true
    const answers = {}
    let missing = null
    for (const question of gate.questions) {
      const ref = questionRefs.get(question.id)
      if (!ref) continue
      const selected = [...ref.node.querySelectorAll('[data-clarify-option]')]
        .filter((input) => input.checked)
        .map((input) => input.value)
      const custom = ref.custom ? ref.custom.value.trim().slice(0, 600) : ''
      if (question.required && !selected.length && !custom) {
        missing = {
          title: question.title,
          focus: ref.custom || ref.node.querySelector('[data-clarify-option]'),
        }
        break
      }
      answers[question.id] = { optionIds: selected, custom }
    }
    if (missing) {
      errorNode.textContent = `请先回答「${missing.title}」`
      errorNode.hidden = false
      missing.focus?.focus()
      return
    }
    for (const control of card.querySelectorAll('input, button')) control.disabled = true
    submit.textContent = '正在继续…'
    resumeRun(index, { clarifyAnswers: answers, gateId: gate.id })
  })
  return card
}

function projectRoundNode(round, index) {
  const project = round.project || {}
  const tasks = Array.isArray(project.tasks) ? project.tasks : []
  const final = project.final
  const gate = project.gate && Array.isArray(project.gate.questions) ? project.gate : null
  const attachments = round.attachments || []
  const preview = attachments.length
    ? el('div', { class: 'bubble-attachments' }, ...attachments.map((attachment) => (
      attachment.kind === 'image'
        ? el('img', { class: 'bubble-img', src: attachment.dataUrl, alt: attachment.name })
        : el('span', { class: 'bubble-file', title: attachment.name }, uiIcon('file'), attachment.name)
    )))
    : null

  // 跑的时候在输出区显示折叠的思考过程；这一轮结束/开始汇总后就归档。
  const thinking = !gate && project.phase !== 'done' && !final
    ? el('div', { class: 'project-thinking' },
      el('div', { class: 'project-thinking-head' },
        el('i', { class: 'dot pulse', style: { background: 'var(--accent)' } }),
        el('span', null, '思考过程'),
        el('span', { class: 'note' }, projectPhaseText(project)),
      ),
      el('div', { class: 'project-thinking-body' }, ...projectTraceRows(project, { withText: false })),
    )
    : null

  let finalCard
  if (final) {
    if (project.aborted || final.aborted) {
      const head = el('div', { class: 'rtn-abort-head' },
        el('span', { class: 'rtn-abort-glyph', 'aria-hidden': 'true' }, '!'),
        el('div', { class: 'rtn-abort-copy' },
          el('strong', null, '主管中止报告'),
          el('span', null, '本轮已停止 · 未继续执行 / 未返工 / 未再次汇总'),
        ),
      )
      const report = el('div', { class: 'rtn-abort-body' })
      if (final.text) renderMarkdown(report, final.text, el)
      else report.textContent = final.error || '本轮已中止'
      finalCard = el('article', { class: 'card project-final project-aborted-card', role: 'alert' },
        head,
        report,
        el('div', { class: 'project-answer-meta' }, project.leadModel || project.leadLabel || '主管'),
      )
    } else {
      const failed = final.ok === false
      const body = el('div', { class: `body project-final-body${failed ? ' failed' : ''}` })
      if (failed) body.textContent = final.error || '汇总失败'
      else if (final.text) renderMarkdown(body, final.text, el)
      else body.textContent = '…'
      finalCard = el('article', { class: 'card project-final' },
        body,
        el('div', { class: 'project-answer-meta' }, project.leadModel || project.leadLabel || '主管'),
      )
    }
  } else if (gate) {
    finalCard = null
  } else if (project.phase !== 'done') {
    finalCard = el('div', { class: 'project-thinking' },
      el('div', { class: 'project-thinking-head' },
        el('i', { class: 'dot pulse', style: { background: 'var(--accent)' } }),
        el('span', null, project.phase === 'synthesizing' ? '主管正在汇总裁决…' : '等待执行结果…'),
      ),
    )
  } else {
    finalCard = el('div', { class: 'pending' }, '没有收到主管的答案（可能是上游中断），点「重试这一轮」再试一次。')
  }

  const needsRetry = Boolean(
    !gate && ((!final && project.phase === 'done')
    || (final && final.ok === false)
    || (tasks.length && !tasks.every((task) => task.ok !== false))),
  )
  const canResume = Boolean(project.phase === 'done' && round.runId && needsRetry)

  return el('div', { class: 'round project-round' },
    el('div', { class: 'question' },
      round.content ? el('div', { class: 'question-text' }, round.content) : null,
      preview,
    ),
    thinking,
    finalCard,
    gate ? clarifyGateNode(round, index, gate) : null,
    canResume
      ? el('button', {
        class: 'ghost mini',
        type: 'button',
        style: { alignSelf: 'flex-start' },
        onclick: () => resumeRun(index),
      }, '继续运行')
      : null,
    needsRetry
      ? el('button', {
        class: 'ghost mini',
        type: 'button',
        style: { alignSelf: 'flex-start' },
        onclick: () => retry(index),
      }, '重试这一轮')
      : null,
    !gate && (project.phase === 'done' || project.phase === undefined)
      ? roundUsageNode(round, index)
      : null,
  )
}

/** 一轮项目组的状态文案。 */
function projectPhaseText(project) {
  if (!project) return ''
  if (project.direct) return '主管直接回答'
  if (project.gate) return '等待你的确认'
  if (project.phase === 'done') return '已完成'
  if (project.phase === 'synthesizing') return '主管汇总中'
  if (project.phase === 'verifying') return '主管校验中'
  const tasks = Array.isArray(project.tasks) ? project.tasks : []
  if (!tasks.length) return '主管拆解中'
  const done = tasks.filter((task) => task.status === 'done' || task.status === 'error').length
  return `执行中 ${done}/${tasks.length}`
}

/** 轨迹里的一行（可点击展开）。 */
function traceRowNode(options) {
  const {
    color = '',
    pulse = false,
    label = '',
    task = '',
    status = '',
    detail = '',
    collapsible = false,
    failed = false,
  } = options
  const row = el('div', { class: `project-trace-row${pulse ? ' active' : ''}${failed ? ' failed' : ''}${collapsible && detail ? ' clickable' : ''}` },
    el('i', { class: `dot${pulse ? ' pulse' : ''}`, style: { background: color || 'var(--accent)' } }),
    el('span', { class: 'project-trace-label' }, label),
    el('span', { class: 'project-trace-task' }, task),
    el('span', { class: 'project-trace-status' }, status),
    collapsible && detail ? el('span', { class: 'project-trace-caret-toggle' }, '▸') : null,
    detail
      ? (() => {
        const node = el('div', { class: 'project-trace-text', hidden: collapsible })
        renderMarkdown(node, detail, el)
        return node
      })()
      : null,
  )
  if (collapsible && detail) {
    row.addEventListener('click', () => {
      const node = row.querySelector('.project-trace-text')
      const toggle = row.querySelector('.project-trace-caret-toggle')
      if (!node) return
      node.hidden = !node.hidden
      if (toggle) toggle.textContent = node.hidden ? '▸' : '▾'
    })
  }
  return row
}

/** 轨迹里的一行行步骤。withText=false 时只留状态，用于运行中的折叠思考。 */
function projectTraceRows(project, options = {}) {
  const withText = options.withText !== false
  const collapsible = options.collapsible === true
  const tasks = Array.isArray(project && project.tasks) ? project.tasks : []
  const final = project && project.final
  const rows = []
  const makeRow = (pulse, color, label, task, status, detail, failed = false) => traceRowNode({
    color, pulse, label, task, status, detail, failed, collapsible,
  })
  if (project && project.direct) {
    rows.push(makeRow(false, '', '主管', '直接回答（判断为简单问题，未拆任务）', '完成', withText && project.final ? project.final.text : ''))
    return rows
  }
  if (!tasks.length) {
    rows.push(makeRow(true, '', '主管', '正在拆解任务…', '', ''))
  }
  for (const task of tasks) {
    const failed = task.status === 'error' || task.ok === false
    const running = task.status === 'running'
    const verdictText = task.verdict ? (task.verdict.pass ? '已通过' : '需返工') : ''
    const timeText = task.ms ? seconds(task.ms) : ''
    const status = running
      ? `执行中…${task.attempts > 1 ? `（第 ${task.attempts} 次）` : ''}`
      : failed ? '失败'
        : task.status === 'pending'
          ? (task.verdict && task.verdict.pass === false ? '未通过（需返工）' : task.feedback ? '等待返工' : '等待')
          : [verdictText, timeText].filter(Boolean).join(' · ') || '完成'
    const detail = [
      failed ? (task.error || '失败') : (task.text || ''),
      task.feedback ? `【主管反馈】${task.feedback}` : '',
    ].filter(Boolean).join('\n\n')
    rows.push(makeRow(running, task.workerColor, task.workerLabel || task.workerId || '成员', `${task.title || '子任务'}${task.deliverable === 'file' ? ' · 文件' : ''}`, status, withText ? detail : '', failed))
  }
  if (project && project.verifyRounds) {
    rows.push(makeRow(false, '', '主管', '验收裁决', `${project.verifyRounds} 轮`, withText ? tasks
      .filter((task) => task.verdict && task.verdict.pass === false)
      .map((task) => `「${task.title}」需返工：${task.verdict.feedback}`).join('\n') : ''))
  }
  if (final || (project && project.phase === 'synthesizing')) {
    const running = !final || final.status === 'running'
    const failed = final && final.ok === false
    rows.push(makeRow(
      running,
      '',
      '主管',
      '汇总裁决',
      running ? '汇总中…' : failed ? '失败' : seconds(final.ms),
      withText && !running && !failed && final.text ? final.text : '',
      failed,
    ))
  }
  return rows
}

/** 辩论会一轮的轨迹：每个座位的回答各占一行，主持人汇总单独一行。 */
function peerTraceRows(round, options = {}) {
  const collapsible = options.collapsible !== false
  const answers = Array.isArray(round && round.answers) ? round.answers : []
  const rows = answers.map((answer) => traceRowNode({
    color: answer.color || '',
    label: answer.label || answer.id || '成员',
    task: answer.ok ? '回答' : '失败',
    status: answer.ok ? seconds(answer.ms) : '失败',
    detail: answer.ok ? (answer.text || '') : (answer.error || '失败'),
    collapsible,
    failed: !answer.ok,
  }))
  const host = round && round.host
  if (host) {
    rows.push(traceRowNode({
      color: host.color || '',
      label: host.label || host.id || '主持人',
      task: host.ok ? '主持人汇总' : '主持人失败',
      status: host.ok ? seconds(host.ms) : '失败',
      detail: host.ok ? (host.text || '') : (host.error || '失败'),
      collapsible,
      failed: !host.ok,
    }))
  }
  if (!rows.length) {
    return [traceRowNode({ label: '成员', task: '没有回答', status: '', detail: '', collapsible })].filter(Boolean)
  }
  return rows
}

/** 轨迹面板里的「任务计划」块。 */
function projectPlanNode(project) {
  const tasks = Array.isArray(project && project.tasks) ? project.tasks : []
  return el('div', { class: 'project-plan' },
    el('div', { class: 'project-plan-title' },
      el('span', null, '任务计划'),
      el('span', { class: 'note' }, project && project.fallback ? '主管没给出结构化计划，按单任务执行' : `主管：${(project && project.leadLabel) || '—'}`),
    ),
    ...tasks.map((task) => el('div', { class: 'project-plan-item' },
      el('i', { class: 'dot', style: { background: task.workerColor || 'var(--accent)' } }),
      el('span', { class: 'project-plan-task' }, task.title),
      el('span', { class: 'note' }, task.workerLabel),
    )),
  )
}

/** 状态栏上方的轨迹：每一轮的任务计划 / 每个座位的产出。 */
function renderTracePanel() {
  const panel = $('#trace-panel')
  const session = currentSession()
  if (!panel || panel.hidden) return
  const rounds = (session ? session.rounds : []).map((round, index) => ({ round, index }))
  if (!rounds.length) {
    panel.hidden = true
    return
  }
  panel.replaceChildren(
    el('div', { class: 'trace-panel-head' },
      el('strong', null, '执行轨迹'),
      el('span', { class: 'note' }, `每一轮的过程与产出 · 记忆 ${session.memories ? session.memories.length : 0} 条`),
    ),
    ...rounds.slice().reverse().map(({ round, index }) => {
      const isProject = Boolean(round.project)
      const answers = Array.isArray(round.answers) ? round.answers : []
      const seatCount = answers.length + (round.host ? 1 : 0)
      const status = isProject
        ? projectPhaseText(round.project)
        : seatCount
          ? `${seatCount} 位成员 · 已完成`
          : '进行中'
      return el('div', { class: 'trace-round' },
        el('div', { class: 'trace-round-head' },
          el('span', null, `第 ${index + 1} 轮`),
          el('span', { class: 'note' }, status),
        ),
        round.content ? el('div', { class: 'trace-round-question' }, round.content) : null,
        isProject ? projectPlanNode(round.project) : null,
        el('div', { class: 'project-trace-body' },
          ...(isProject
            ? projectTraceRows(round.project, { collapsible: true })
            : peerTraceRows(round, { collapsible: true })),
        ),
      )
    }),
  )
}

function positionTracePanel() {
  const button = $('#trace-btn')
  const panel = $('#trace-panel')
  if (!button || !panel || panel.hidden) return
  const rect = button.getBoundingClientRect()
  const width = Math.min(560, window.innerWidth - 24)
  panel.style.width = `${width}px`
  panel.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`
  // Opened above the status bar it belongs to.
  panel.style.bottom = `${Math.max(12, window.innerHeight - rect.top + 8)}px`
  panel.style.top = 'auto'
}

function toggleTracePanel(open) {
  const panel = $('#trace-panel')
  const button = $('#trace-btn')
  if (!panel || !button) return
  const next = typeof open === 'boolean' ? open : panel.hidden
  panel.hidden = !next
  button.setAttribute('aria-expanded', String(next))
  if (next) {
    renderTracePanel()
    positionTracePanel()
  }
}

/** 有任意一轮历史就显示「轨迹」（两种模式都支持）。 */
function renderTraceButton() {
  const button = $('#trace-btn')
  const panel = $('#trace-panel')
  if (!button || !panel) return
  const session = currentSession()
  const hasTrace = Boolean(session && session.rounds.length > 0)
  button.hidden = !hasTrace
  if (!hasTrace) {
    panel.hidden = true
    return
  }
  if (!panel.hidden) renderTracePanel()
}

function hostCard(host) {
  const failed = host.ok === false
  const body = el('div', { class: `body${failed ? ' failed' : ''}` })
  if (failed) body.textContent = host.error || '失败'
  else if (host.text) renderMarkdown(body, host.text, el)
  else body.textContent = host.pending ? '…' : ''
  return el('article', { class: 'card host-summary', 'data-seat': host.id },
    el('div', { class: 'top' },
      el('i', { class: 'dot', style: { background: host.color || 'var(--accent)' } }),
      el('strong', null, uiIcon('mic'), host.label || '主持人'),
      el('span', { class: 'note' }, '会议主持人'),
      host.model ? el('span', { class: 'note' }, host.model) : null,
      el('span', { class: 'meta' }, seconds(host.ms)),
    ),
    body,
  )
}

function roundUsageNode(round, index) {
  const usage = roundUsage(round, state.rows)
  if (!usage.totals.requests) return null
  return el('div', { class: 'round-usage-row' },
    el('button', {
      class: 'round-usage-btn',
      type: 'button',
      title: '查看本轮 token 用量与费用估算',
      'aria-label': `查看第 ${index + 1} 轮的用量与费用`,
      onclick: (event) => {
        event.stopPropagation()
        openUsagePopover('round', index, event.currentTarget)
      },
    }, uiIcon('usage'), el('span', null, `本轮用量 ${formatTokenCount(usage.totals.total)} tok`)),
  )
}

function roundNode(round, index) {
  if (round.project) return projectRoundNode(round, index)
  const answers = round.answers || []
  const attachments = round.attachments || []
  const preview = attachments.length
    ? el('div', { class: 'bubble-attachments' }, ...attachments.map((attachment) => (
      attachment.kind === 'image'
        ? el('img', { class: 'bubble-img', src: attachment.dataUrl, alt: attachment.name })
        : el('span', { class: 'bubble-file', title: attachment.name }, uiIcon('file'), attachment.name)
    )))
    : null
  const complete = answers.every((answer) => answer.pending !== true)
    && (!round.host || round.host.pending !== true)
  return el('div', { class: 'round' },
    el('div', { class: 'question' },
      round.content ? el('div', { class: 'question-text' }, round.content) : null,
      preview,
    ),
    answers.length
      ? el('div', { class: 'answers' }, ...answers.map(answerCard))
      : el('div', { class: 'pending' }, state.busy ? '桌上正在回答…' : '没有回答'),
    round.host ? hostCard(round.host) : null,
    answers.length && !answers.every((answer) => answer.ok)
      ? el('button', {
        class: 'ghost mini',
        type: 'button',
        style: { alignSelf: 'flex-start' },
        onclick: () => retry(index),
      }, '重试这一轮')
      : null,
    complete ? roundUsageNode(round, index) : null,
  )
}

const EMPTY_CHAT_COPY = {
  project: {
    kicker: 'PROJECT WORKFLOW',
    title: '项目组',
    icon: 'project',
    description: '主管智能体接收复杂任务后自动拆解，并分发给不同 Worker 协作完成。适合需要分步执行、多方配合的复杂问题（研究、规划、方案落地等）。你只需提出目标，系统会组织分工与推进。',
    hint: '在下面提出目标，主管会组织分工与推进；想换人就在「对话设置」里调整。',
  },
  peer: {
    kicker: 'ROUNDTABLE DEBATE',
    title: '辩论会',
    icon: 'debate',
    description: '多个智能体围绕同一议题展开讨论。你可以自定义入座成员、分配角色，适合观点碰撞、方案对比、多角度推演。',
    hint: '在下面提出议题，成员会轮流发言，主持人最后汇总；想换人就在「对话设置」里调整。',
  },
}

function emptyChatNode(session, seats) {
  const mode = session && session.architecture === 'peer' ? 'peer' : 'project'
  const copy = EMPTY_CHAT_COPY[mode]
  const seatRow = seats.length
    ? [
        el('span', { class: 'empty-seats-label' }, '已入座'),
        ...seats.map((seat) => el('span', { class: 'empty-seat', title: seat.model || '' },
          el('i', { class: 'dot', style: { background: seat.color || 'var(--accent)' } }),
          seat.label,
        )),
      ]
    : state.rows.length
      ? [el('span', { class: 'empty-warning' }, '成员配置已经失效了（可能是 API 被删了）。打开 ⋯ →「对话设置」重新选人。')]
      : [el('span', { class: 'empty-warning' }, '先在「API 设置」里配好 Key，再开始。')]
  return el('div', { class: `empty ${mode}` },
    el('div', { class: 'empty-hero' },
      el('div', { class: 'empty-emblem' }, uiIcon(copy.icon)),
      el('div', { class: 'empty-copy' },
        el('div', { class: 'empty-kicker' }, copy.kicker),
        el('h2', { class: 'empty-title' }, copy.title),
        el('p', { class: 'empty-desc' }, copy.description),
      ),
    ),
    el('div', { class: 'empty-seat-row' }, ...seatRow),
    el('p', { class: 'empty-hint' }, copy.hint),
  )
}

function renderChat() {
  const chat = $('#chat')
  const session = currentSession()
  const rounds = session ? session.rounds : []
  const previous = chat.scrollTop
  if (!rounds.length) {
    const seats = session ? memberSeats(session) : []
    chat.replaceChildren(emptyChatNode(session, seats))
    updateScrollButton()
    return
  }
  chat.replaceChildren(...rounds.map(roundNode))
  const atBottom = previous + chat.clientHeight >= chat.scrollHeight - 40
  if (state.forceScrollBottom) {
    chat.scrollTop = chat.scrollHeight
    state.forceScrollBottom = false
  } else if (atBottom || state.busy) {
    chat.scrollTop = chat.scrollHeight
  }
  updateScrollButton()
  renderTraceButton()
}

function setBusy(busy) {
  state.busy = busy
  updateSendState()
}

/** The arrow lights up as soon as there is something worth sending. */
function updateSendState() {
  const button = $('#send')
  const active = !state.busy && ($('#input').value.trim().length > 0 || state.attachments.length > 0)
  // Keep the button clickable and guard in send(): a disabled button would also
  // swallow programmatic clicks and keyboard-driven sends.
  button.classList.toggle('active', active)
  button.setAttribute('aria-disabled', String(!active))
  button.textContent = state.busy ? '…' : '↑'
}

/** Grow upward to a cap, then let the text itself scroll. */
function autosizeInput() {
  const textarea = $('#input')
  textarea.style.height = 'auto'
  const max = 220
  const next = Math.min(textarea.scrollHeight, max)
  textarea.style.height = `${next}px`
  textarea.style.overflowY = textarea.scrollHeight > max ? 'auto' : 'hidden'
}

function scrollChat() {
  const chat = $('#chat')
  chat.scrollTop = chat.scrollHeight
  updateScrollButton()
}

/** Show the floating ↓ only when the reader has scrolled away from the end. */
function updateScrollButton() {
  const button = $('#scroll-bottom')
  if (!button) return
  const chat = $('#chat')
  button.hidden = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60
}

/** Text nodes of the last round's cards, so a delta can be painted without re-rendering. */
function collectAnswerRefs() {
  const rounds = document.querySelectorAll('#chat .round')
  const last = rounds[rounds.length - 1]
  if (!last) return {}
  const refs = {}
  for (const card of last.querySelectorAll('[data-seat]')) {
    refs[card.dataset.seat] = { body: card.querySelector('.body'), meta: card.querySelector('.meta') }
  }
  return refs
}

/** Read a Server-Sent Events body, calling `onEvent` for every `data:` payload. */
async function readEventStream(response, onEvent) {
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

function failRemaining(round, message) {
  for (const answer of round.answers) {
    if (!answer.pending) continue
    answer.pending = false
    answer.ok = false
    answer.error = message
  }
}

/** 检索长期记忆：按本轮问题打分，取前 3 条（命中次数 +1）。 */
function memoryTextsFor(session, question) {
  if (!session || !Array.isArray(session.memories) || !session.memories.length) return []
  const memories = scoreMemories(session.memories, question)
  for (const memory of memories) memory.hits = (memory.hits || 0) + 1
  return memories.map((memory) => memory.text.slice(0, 120))
}

/** 每轮结束后异步提炼长期记忆（用第一个入座座位，失败静默）。 */
async function maybeExtractMemories(session) {
  if (!session || state.extracting) return
  const rounds = session.rounds
  if (!rounds.length) return
  state.extracting = true
  try {
    const text = transcriptForSummary(rounds, rounds.length - 1, rounds.length, 6_000)
    if (!text.trim()) return
    const targetId = effectiveSeatIds(session, state.rows)[0] || ''
    const { data, response } = await request(`${API}/memories`, {
      question: rounds[rounds.length - 1].content || '',
      text,
      existing: (session.memories || []).map((memory) => memory.text),
      targetId,
    })
    if (!response.ok || !data || data.ok !== true || !Array.isArray(data.memories)) return
    session.memories = mergeMemories(session.memories, data.memories, rounds.length)
    saveWorkspace()
    renderStatusBar()
  } catch {
    /* 提炼失败不影响本轮 */
  } finally {
    state.extracting = false
  }
}

/**
 * Cards for the given seats. Skills are picked automatically on the server
 * (architecture decides), so the browser never has to configure them.
 */
function cardsForSeats(session, seatIds) {
  const cards = {}
  for (const id of seatIds) {
    const card = state.cards.find((item) => item.id === session.seatCards?.[id])
    if (!card) continue
    cards[id] = {
      name: card.name,
      prompt: card.prompt,
      outputs: card.outputs,
      skillIds: card.skillIds || [],
    }
  }
  return cards
}

/**
 * One round, streamed: seat cards appear first, then fill in token by token as
 * each provider produces them. The server multiplexes all seats into one stream.
 */
async function streamRound(session, round, question, images = []) {
  const targets = effectiveSeatIds(session, state.rows)
  if (!targets.length) throw new Error('这一组还没有入座成员')

  const history = session.rounds.slice(Math.max(0, Number(session.summaryUpTo) || 0), -1)
  const response = await fetch(`${API}/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      rounds: toRounds(history),
      question,
      images,
      mode: 'sequential',
      answerStyle: 'concise',
      targets,
      hostId: session.hostSeatId || '',
      cards: cardsForSeats(session, targets),
      summary: session.summary || '',
      memories: memoryTextsFor(session, question),
    }),
  })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)

  /** @type {Record<string, {body: HTMLElement, meta: HTMLElement}>} */
  let refs = {}

  await readEventStream(response, (event) => {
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
      }))
      if (event.host) {
        round.host = {
          id: event.host.id,
          label: event.host.label,
          color: event.host.color,
          model: event.host.model,
          ok: true,
          text: '',
          ms: 0,
          pending: true,
        }
      } else {
        round.host = null
      }
      renderChat()
      refs = collectAnswerRefs()
      scrollChat()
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
      }
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'host-delta') {
      if (!round.host) return
      round.host.text += event.text
      const body = document.querySelector('#chat .host-summary .body')
      if (body) body.textContent = round.host.text
      scrollChat()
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
      Object.assign(round.host, event.result || {}, { pending: false })
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'delta') {
      const answer = round.answers.find((item) => item.id === event.id)
      if (!answer) return
      answer.text += event.text
      const ref = refs[event.id]
      if (ref && ref.body) ref.body.textContent = answer.text
      scrollChat()
      return
    }

    if (event.type === 'seat-done') {
      const answer = round.answers.find((item) => item.id === event.id)
      if (!answer) return
      Object.assign(answer, event.result, { pending: false })
      const ref = refs[event.id]
      if (ref) {
        if (ref.body) {
          if (answer.ok) {
            renderMarkdown(ref.body, answer.text, el)
          } else {
            ref.body.textContent = answer.error || '失败'
            ref.body.className = 'body failed'
          }
        }
        if (ref.meta) ref.meta.textContent = seconds(answer.ms)
      }
      saveWorkspace()
      return
    }

    if (event.type === 'failed') {
      setError(event.error || '请求失败')
    }
  })
}

/**
 * 项目组模式的一轮：主管拆任务 → 成员并行执行 → 主管汇总裁决。
 * 服务端把这些阶段合成同一条 SSE 流。
 */
async function streamProjectRound(session, round, question, images = [], options = {}) {
  const targets = effectiveSeatIds(session, state.rows)
  if (!targets.length) throw new Error('这一组还没有入座成员')

  const cards = cardsForSeats(session, targets)

  const history = session.rounds.slice(Math.max(0, Number(session.summaryUpTo) || 0), -1)
  const response = await fetch(`${API}/ask/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      rounds: toRounds(history),
      question,
      images,
      architecture: 'project',
      targets,
      leadId: session.leadSeatId || targets[0],
      cards,
      summary: session.summary || '',
      memories: memoryTextsFor(session, question),
      ...(options.resumeRunId ? { resumeRunId: options.resumeRunId } : {}),
      ...(options.clarifyAnswers
        ? { clarifyAnswers: options.clarifyAnswers, gateId: options.gateId || '' }
        : {}),
    }),
  })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)

  await readEventStream(response, (event) => {
    const project = round.project

    if (event.type === 'project-start') {
      project.leadLabel = (event.lead && event.lead.label) || '主管'
      project.leadModel = (event.lead && event.lead.model) || ''
      project.phase = 'planning'
      renderChat()
      return
    }

    if (event.type === 'run-start') {
      round.runId = event.runId
      saveWorkspace()
      return
    }

    if (event.type === 'project-question') {
      project.gate = event.gate || null
      if (event.usage) project.planUsage = event.usage
      project.phase = 'awaiting_user'
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'project-direct') {
      const ok = event.ok !== false
      project.direct = true
      project.gate = null
      project.phase = 'done'
      project.final = {
        text: ok && typeof event.text === 'string' ? event.text : '',
        ok,
        error: ok ? '' : (event.error || '主管没有返回答案'),
        ms: 0,
        usage: event.usage || null,
        status: 'done',
      }
      saveWorkspace()
      renderChat()
      scrollChat()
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
        attempts: 0,
        verdict: null,
        feedback: '',
        ...task,
      }))
      project.fallback = event.fallback === true
      project.planUsage = event.usage || null
      project.gate = null
      project.phase = 'executing'
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'verify-start') {
      project.phase = 'verifying'
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'verify-done') {
      project.verifyRounds = (project.verifyRounds || 0) + 1
      if (event.usage) {
        project.verifyUsage = Array.isArray(project.verifyUsage) ? project.verifyUsage : []
        project.verifyUsage.push(event.usage)
      }
      const byId = new Map((event.verdicts || []).map((verdict) => [verdict.taskId, verdict]))
      for (const task of project.tasks) {
        const verdict = byId.get(task.id)
        if (verdict) task.verdict = { pass: verdict.pass !== false, feedback: verdict.feedback || '' }
      }
      project.phase = 'executing'
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'task-rework') {
      const rework = project.tasks.find((item) => item.id === event.taskId)
      if (rework) {
        rework.feedback = event.feedback || ''
        rework.status = 'pending'
        rework.text = ''
      }
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'synthesis-start') {
      project.phase = 'synthesizing'
      project.final = { status: 'running', text: '', ok: true, error: '', ms: 0, usage: null }
      renderChat()
      scrollChat()
      return
    }

    const task = project.tasks.find((item) => item.id === event.taskId)

    if (event.type === 'task-start' && task) {
      task.status = 'running'
      task.attempts = Number(event.attempt) || task.attempts + 1
      if (task.attempts > 1) {
        task.text = ''
        task.ms = 0
        task.usage = null
        task.ok = true
        task.error = ''
      }
      renderChat()
      scrollChat()
      return
    }
    if (event.type === 'task-delta' && task) {
      // 思考过程不往聊天里铺全文：只累积，轨迹里再看。
      task.text += event.text
      return
    }

    if (event.type === 'task-done' && task) {
      const result = event.result || {}
      Object.assign(task, {
        status: result.ok ? 'done' : 'error',
        text: result.ok ? (result.text || task.text) : task.text,
        ok: result.ok === true,
        error: result.error || '',
        ms: result.ms || 0,
        usage: result.usage || null,
      })
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'synthesis-delta') {
      if (!project.final) project.final = { status: 'running', text: '', ok: true, error: '', ms: 0, usage: null }
      project.final.text += event.text
      const body = document.querySelector('#chat .project-final .body')
      if (body) body.textContent = project.final.text
      scrollChat()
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
        status: 'done',
      }
      project.phase = 'done'
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'project-aborted') {
      const failure = event.failure || null
      project.aborted = true
      project.failure = failure
      project.gate = null
      project.phase = 'done'
      project.leadLabel = event.leadLabel || project.leadLabel || '主管'
      project.leadModel = event.leadModel || project.leadModel || ''
      project.final = {
        text: event.report || '',
        ok: false,
        error: (failure && failure.error) || '本轮已中止',
        aborted: true,
        failure,
        ms: 0,
        usage: null,
        status: 'done',
      }
      saveWorkspace()
      renderChat()
      scrollChat()
      return
    }

    if (event.type === 'all-done') {
      project.phase = 'done'
      saveWorkspace()
      renderChat()
      return
    }

    if (event.type === 'failed') {
      const message = event.error || '请求失败'
      setError(message)
      // 这一轮必须有一个明确的结局，不能停在“没有答案”。
      if (round.project && !round.project.final) {
        round.project.phase = 'done'
        round.project.final = { text: '', ok: false, error: message, ms: 0, usage: null, status: 'done' }
        saveWorkspace()
        renderChat()
      }
      return
    }
  })

  // If the stream ended without a terminal event (provider drop, browser close),
  // still close the round so the 「思考过程」 block cannot linger.
  if (round.project && round.project.phase !== 'done' && round.project.phase !== 'awaiting_user') {
    round.project.phase = 'done'
    if (!round.project.final) {
      round.project.final = {
        text: '',
        ok: false,
        error: '没有收到主管的答案（上游可能中断），点「重试这一轮」再试一次。',
        ms: 0,
        usage: null,
        status: 'done',
      }
    }
    renderChat()
  }
}

async function sendRound(display, question, images = []) {
  const session = currentSession()
  if (!session) return
  const isProject = session.architecture === 'project'
  const round = isProject
    ? {
      content: display.content,
      attachments: display.attachments,
      answers: [],
      at: Date.now(),
      project: { tasks: [], final: null, leadLabel: '', phase: 'planning', fallback: false, direct: false, gate: null },
    }
    : { content: display.content, attachments: display.attachments, answers: [], at: Date.now() }
  session.rounds.push(round)
  saveWorkspace()
  renderChat()

  setBusy(true)
  try {
    if (isProject) {
      await streamProjectRound(session, round, question, images)
    } else {
      await streamRound(session, round, question, images)
    }
  } catch (error) {
    failRemaining(round, `连不上本地服务：${error.message}`)
    if (isProject && round.project) {
      for (const task of round.project.tasks) {
        if (task.status !== 'done') {
          task.status = 'error'
          task.ok = false
          task.error = `连不上本地服务：${error.message}`
        }
      }
      round.project.phase = 'done'
      if (!round.project.final) {
        round.project.final = {
          text: '',
          ok: false,
          error: `请求失败：${error.message}`,
          ms: 0,
          usage: null,
          status: 'done',
        }
      }
    }
    setError(`连不上本地服务：${error.message}`)
  } finally {
    failRemaining(round, '没有收到回答')
    setBusy(false)
    round.elapsed = Date.now() - round.at
    requestModelTitle(session, round)
    saveWorkspace()
    renderChat()
    renderSidebar()
    renderHeader()
    renderStatusBar()
    // 停在确认门时这一轮还没真正结束，不提前做压缩/记忆提炼。
    if (!round.project || (!round.project.gate && round.project.phase !== 'awaiting_user')) {
      // Fire-and-forget: near the context limit the old rounds are folded into a
      // rolling summary, and later requests only carry the summary + recent rounds.
      maybeCompactSession(session)
      // Fire-and-forget: distill durable facts/decisions into long-term memory.
      maybeExtractMemories(session)
    }
  }
}

/** 达到 80% 有效输入时，把较早轮次压成摘要（保留最近 4 轮原文）。 */
async function maybeCompactSession(session) {
  if (!session || state.compacting) return
  const plan = compactionPlan(session, state.rows)
  if (!plan.needed) return
  state.compacting = true
  try {
    const transcript = transcriptForSummary(session.rounds, plan.start, plan.end)
    if (!transcript.trim()) {
      session.summaryUpTo = plan.end
      saveWorkspace()
      return
    }
    const targetId = effectiveSeatIds(session, state.rows)[0] || ''
    const { data, response } = await request(`${API}/summarize`, {
      text: transcript,
      summary: session.summary || '',
      targetId,
    })
    if (!response.ok || !data || data.ok !== true || !data.summary) return
    session.summary = String(data.summary).slice(0, 8_000)
    session.summaryUpTo = plan.end
    saveWorkspace()
    renderStatusBar()
    setNote(`上下文已自动压缩：${plan.end - plan.start} 轮旧对话收成了摘要`)
  } catch {
    /* 压缩失败不影响这一轮，下一轮还会再试 */
  } finally {
    state.compacting = false
  }
}

function send() {
  if (state.busy) return
  const input = $('#input')
  const text = input.value.trim()
  const attachments = state.attachments.slice()
  if (!text && !attachments.length) return

  const documents = attachments.filter((item) => item.kind === 'file')
  const images = attachments.filter((item) => item.kind === 'image')

  let question = text
  if (documents.length) {
    const body = documents.map((item) => `【文件：${item.name}】\n${item.text || ''}`).join('\n\n')
    question = `${text || '请阅读下面的文件内容，并据此回答。'}\n\n${body}`.slice(0, MAX_QUESTION_CHARS)
  } else if (!text) {
    question = '请看这些图片。'
  }

  const display = {
    content: text,
    attachments: attachments.map((item) => item.kind === 'image'
      ? { kind: 'image', name: item.name, dataUrl: item.dataUrl }
      : { kind: 'file', name: item.name, chars: item.chars || 0 }),
  }

  input.value = ''
  clearAttachments()
  autosizeInput()
  updateSendState()
  sendRound(display, question, images.map((item) => ({ dataUrl: item.dataUrl })))
}

function retry(index) {
  const session = currentSession()
  if (!session || state.busy) return
  const round = session.rounds[index]
  if (!round) return
  session.rounds = session.rounds.slice(0, index)
  saveWorkspace()
  sendRound({ content: round.content, attachments: round.attachments || [] }, round.content)
}

/** 断点续跑：带上 runId，服务端从检查点跳过已完成的任务，只补未完成/失败的部分。 */
async function resumeRun(index, options = {}) {
  const session = currentSession()
  if (!session || state.busy) return
  const round = session.rounds[index]
  if (!round || !round.runId) return
  setBusy(true)
  try {
    const images = (round.attachments || [])
      .filter((item) => item.kind === 'image' && item.dataUrl)
      .map((item) => ({ dataUrl: item.dataUrl }))
    await streamProjectRound(session, round, round.content || '', images, {
      resumeRunId: round.runId,
      ...(options.clarifyAnswers
        ? { clarifyAnswers: options.clarifyAnswers, gateId: options.gateId || '' }
        : {}),
    })
  } catch (error) {
    setError(`继续运行失败：${error.message}`)
    if (round.project && !round.project.final && !round.project.gate) {
      round.project.phase = 'done'
      round.project.final = {
        text: '',
        ok: false,
        error: `继续运行失败：${error.message}`,
        ms: 0,
        usage: null,
        status: 'done',
      }
    }
  } finally {
    failRemaining(round, '没有收到回答')
    setBusy(false)
    round.elapsed = Date.now() - (round.at || Date.now())
    requestModelTitle(session, round)
    saveWorkspace()
    renderChat()
    renderSidebar()
    renderHeader()
    renderStatusBar()
    if (!round.project || (!round.project.gate && round.project.phase !== 'awaiting_user')) {
      maybeCompactSession(session)
      maybeExtractMemories(session)
    }
  }
}

/* ----------------------------------------------------------------- search */

/** Does a session match a keyword (title or anything said in it)? */
function sessionMatches(session, query) {
  const needle = String(query || '').trim().toLowerCase()
  if (!needle) return true
  if (String(session.title || '').toLowerCase().includes(needle)) return true
  return (session.rounds || []).some((round) =>
    String(round.content || '').toLowerCase().includes(needle) ||
    (round.answers || []).some((answer) => String(answer.text || '').toLowerCase().includes(needle)),
  )
}

/** A centred search box over the workspace; matches jump to the first row. */
function openSearchDialog() {
  const input = el('input', { type: 'search', class: 'dialog-input', placeholder: '搜索课题名或对话内容…' })
  const results = el('div', { class: 'search-results' })

  const render = () => {
    const query = input.value.trim()
    const matches = state.sessions.filter((session) => sessionMatches(session, query))
    if (!matches.length) {
      results.replaceChildren(el('p', { class: 'note' }, query ? '没有匹配的对话' : '输入关键词开始搜索'))
      return
    }
    results.replaceChildren(...matches.map((session) => el('button', {
      class: 'search-result',
      type: 'button',
      onclick: () => {
        closeModal()
        switchSession(session.id)
      },
    },
      el('span', { class: 'search-title' }, session.title),
      el('span', { class: 'note' }, sessionSummary(session, state.rows)),
    )))
  }

  input.addEventListener('input', render)
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    const first = results.querySelector('.search-result')
    if (first) first.click()
  })

  openModal(dialogBox('搜索对话', [input, results], [
    el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '关闭'),
  ]))
  render()
  input.focus()
}

/* ------------------------------------------------------------------- init */

function toggleGearMenu(open) {
  const menu = $('#gear-menu')
  const gear = $('#settings-gear')
  const next = typeof open === 'boolean' ? open : menu.hidden
  menu.hidden = !next
  gear.setAttribute('aria-expanded', String(next))
}

/**
 * Settings live in a centred dialog. The sidebar dims while it is open; the way
 * back is clicking the grey area around the dialog, which asks before discarding
 * unsaved seat edits.
 */
function openSettings() {
  $('#settings-overlay').hidden = false
  document.body.classList.add('settings-open')
  renderSidebar()
}

function closeSettings() {
  $('#settings-overlay').hidden = true
  document.body.classList.remove('settings-open')
  state.settingsDirty = false
  renderSidebar()
}

/** Backdrop click / Esc: ask first when a seat row was edited but not saved. */
function requestCloseSettings() {
  if ($('#settings-overlay').hidden) return
  if (state.settingsDirty) {
    openModal(dialogBox('设置还没保存', [
      el('p', { class: 'hint' }, '有设置还没保存，直接关闭会丢失这些修改。要放弃吗？'),
    ], [
      el('button', { class: 'ghost', type: 'button', onclick: () => closeModal() }, '取消'),
      el('button', { class: 'primary', type: 'button', onclick: () => { closeModal(); closeSettings() } }, '放弃修改并关闭'),
    ]))
    return
  }
  closeSettings()
}

function bind() {
  $('#send').addEventListener('click', send)
  $('#chat').addEventListener('scroll', updateScrollButton)
  $('#scroll-bottom').addEventListener('click', () => {
    const chat = $('#chat')
    chat.scrollTo({ top: chat.scrollHeight, behavior: 'smooth' })
  })
  $('#add-seat').addEventListener('click', addSeat)
  $('#fetch-all').addEventListener('click', fetchAllModels)
  $('#new-session').addEventListener('click', openCreateDialog)
  const debateToggle = $('#debate-toggle')
  if (debateToggle) {
    debateToggle.addEventListener('click', () => {
      state.debateOpen = !state.debateOpen
      saveDebateOpen()
      renderSidebar()
    })
  }
  const newDebate = $('#new-debate')
  if (newDebate) newDebate.addEventListener('click', createDebateSession)
  $('#sidebar-toggle').addEventListener('click', () => toggleSidebar())
  $('#conversation-search').addEventListener('click', openSearchDialog)
  $('#conversation-search').addEventListener('click', openSearchDialog)
  $('#sidebar-backdrop').addEventListener('click', () => toggleSidebar(false))
  $('#attach-btn').addEventListener('click', () => {
    const menu = $('#attach-menu')
    menu.hidden = !menu.hidden
  })
  $('#attach-file').addEventListener('click', () => {
    $('#attach-menu').hidden = true
    $('#file-input').click()
  })
  $('#attach-image').addEventListener('click', () => {
    $('#attach-menu').hidden = true
    $('#image-input').click()
  })
  $('#file-input').addEventListener('change', (event) => {
    addFiles(event.target.files)
    event.target.value = ''
  })
  $('#image-input').addEventListener('change', (event) => {
    addFiles(event.target.files)
    event.target.value = ''
  })

  // Drag and drop anywhere on the page.
  let dragDepth = 0
  document.addEventListener('dragenter', (event) => {
    if (!event.dataTransfer || ![...event.dataTransfer.types].includes('Files')) return
    event.preventDefault()
    dragDepth += 1
    document.body.classList.add('dragging-files')
  })
  document.addEventListener('dragover', (event) => {
    if (!event.dataTransfer || ![...event.dataTransfer.types].includes('Files')) return
    event.preventDefault()
  })
  document.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1)
    if (!dragDepth) document.body.classList.remove('dragging-files')
  })
  document.addEventListener('drop', (event) => {
    if (!event.dataTransfer || !event.dataTransfer.files.length) return
    event.preventDefault()
    dragDepth = 0
    document.body.classList.remove('dragging-files')
    addFiles(event.dataTransfer.files)
  })

  // Paste an image straight from the clipboard.
  $('#input').addEventListener('paste', (event) => {
    const files = [...(event.clipboardData?.files || [])]
    if (files.some((file) => file.type.startsWith('image/'))) {
      event.preventDefault()
      addFiles(files)
    }
  })
  $('#modal').addEventListener('click', (event) => {
    if (event.target === $('#modal')) closeModal()
  })
  $('#settings-gear').addEventListener('click', () => toggleGearMenu())
  $('#trace-btn').addEventListener('click', () => toggleTracePanel())
  document.addEventListener('click', (event) => {
    const panel = $('#trace-panel')
    const button = $('#trace-btn')
    if (!panel || panel.hidden) return
    if (panel.contains(event.target) || event.target === button || button.contains(event.target)) return
    toggleTracePanel(false)
  })
  window.addEventListener('resize', () => {
    if (!$('#trace-panel').hidden) positionTracePanel()
  })
  window.addEventListener('resize', hideUsagePopover)
  document.addEventListener('mousemove', moveApproxTip)
  $('#chat').addEventListener('scroll', () => {
    if (state.usagePopover) hideUsagePopover()
  }, { passive: true })
  $('#menu-api-settings').addEventListener('click', () => {
    toggleGearMenu(false)
    openSettings()
  })
  // The grey area around the dialog is the way back.
  $('#settings-overlay').addEventListener('click', (event) => {
    if (event.target === $('#settings-overlay')) requestCloseSettings()
  })
  // Any edit in the seat editor marks settings dirty until a row saves.
  $('#settings-api').addEventListener('input', () => {
    state.settingsDirty = true
  })
  $('#settings-api').addEventListener('change', () => {
    state.settingsDirty = true
  })
  $('#open-cards').addEventListener('click', () => {
    if (!$('#cards-overlay').hidden) return
    openCardsOverlay()
  })
  // Clicking the grey area outside the card dialog closes it, like Settings.
  $('#cards-overlay').addEventListener('click', (event) => {
    if (event.target === $('#cards-overlay')) closeCardsOverlay()
  })
  $('#new-card').addEventListener('click', createBlankCard)
  $('#add-preset-card').addEventListener('click', openCardPicker)
  $('#card-deck-prev').addEventListener('click', () => shiftDeck(-1))
  $('#card-deck-next').addEventListener('click', () => shiftDeck(1))
  $('#cards-grid').addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    deckDragStart = { x: event.clientX, y: event.clientY }
  })
  window.addEventListener('pointerup', (event) => {
    if (!deckDragStart) return
    const dx = event.clientX - deckDragStart.x
    const dy = event.clientY - deckDragStart.y
    deckDragStart = null
    if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      deckSuppressClick = true
      setTimeout(() => { deckSuppressClick = false }, 0)
      shiftDeck(dx < 0 ? 1 : -1)
    }
  })
  window.addEventListener('pointercancel', () => {
    deckDragStart = null
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ($('#cards-overlay').hidden || !$('#modal').hidden) return
    event.preventDefault()
    shiftDeck(event.key === 'ArrowRight' ? 1 : -1)
  })
  $('#input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      send()
    }
  })
  $('#input').addEventListener('input', () => {
    autosizeInput()
    updateSendState()
  })
  document.addEventListener('click', (event) => {
    // Attach popover.
    const attachMenu = $('#attach-menu')
    const attachBtn = $('#attach-btn')
    if (!attachMenu.hidden && !attachMenu.contains(event.target) && event.target !== attachBtn && !attachBtn.contains(event.target)) {
      attachMenu.hidden = true
    }
    // Gear popover.
    const gearMenu = $('#gear-menu')
    const gear = $('#settings-gear')
    if (!gearMenu.hidden && !gearMenu.contains(event.target) && event.target !== gear && !gear.contains(event.target)) {
      toggleGearMenu(false)
    }
    // Per-session ⋯ menu.
    if (state.menuFor && !event.target.closest?.('.session-more') && !event.target.closest?.('.session-menu')) {
      state.menuFor = null
      renderSidebar()
    }
    // Usage / cost popover.
    if (state.usagePopover) {
      const usageTarget = event.target.closest?.('#usage-popover, .round-usage-btn, .status-usage-btn, .context-usage-btn')
      if (!usageTarget) hideUsagePopover()
    }
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    if (!$('#modal').hidden) {
      closeModal()
      return
    }
    if (!$('#gear-menu').hidden) {
      toggleGearMenu(false)
      return
    }
    if (!$('#attach-menu').hidden) {
      $('#attach-menu').hidden = true
      return
    }
    if (state.menuFor) {
      state.menuFor = null
      renderSidebar()
      return
    }
    if (state.usagePopover) {
      hideUsagePopover()
      return
    }
    if (!$('#trace-panel').hidden) {
      toggleTracePanel(false)
      return
    }
    if (!$('#settings-overlay').hidden) {
      requestCloseSettings()
      return
    }
    if (!$('#cards-overlay').hidden) {
      closeCardsOverlay()
      return
    }
    if (state.sidebar) toggleSidebar(false)
  })
  window.addEventListener('resize', renderSidebar)
}

async function bootstrap() {
  state.sessions = loadSessions(window.localStorage)
  state.cards = loadCards(window.localStorage)
  state.activeId = loadActiveId()
  endpointPresets()
  bind()
  autosizeInput()
  updateSendState()
  ensureSession()
  await refreshSkillCatalog()
  state.forceScrollBottom = true
  renderAll()
  refreshStatus()

  // ?settings=1 opens the panel on load — handy for screenshots and for linking
  // straight to the seat editor.
  if (new URLSearchParams(window.location.search).has('settings')) {
    openSettings()
  }
}

bootstrap()
