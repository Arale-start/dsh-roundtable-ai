// 0.2.25 · 项目共享工作记忆（SharedProjectMemory）
//
// 现状：project.js 只把 history 传给 planWithLead / answerDirectly；runTask、
// verifyWithLead、synthesize 拿不到前情，导致「前情里约定过的标记/数据」只有主管
// 规划时看得到。本模块把同一轮公开事实压成一份有界的纯文本底稿，供四段请求共用：
//   (a) 已确认的本轮需求；(b) 前情（历史/摘要，保留 marker）；
//   (c) 任务分工（成员、简报、验收、依赖、交付格式）；(d) 已验收产出与文件位置；
//   (e) 进度、裁决与反馈。
//
// 约定：
//   - 纯函数：不读全局、不调用模型、不改入参（也不给 task 补字段）。
//   - 只搬运公开事实：不读取/不输出 reasoning、thinking、plan 原文等思考过程；
//     result/history 里的 <think>…</think> 也会被剥掉。
//   - 有界：默认 ≤ 7,500 字符；任务简报/验收/每条结果/反馈/文件各有独立裁剪上限；
//     任何入参（含超长对抗输入）下输出都不会超过 maxChars。
//   - 确定性：任务按入参数组顺序、结果按任务对齐、文件按发现顺序去重；同入参同输出。
//   - 不 import project.js（避免循环依赖）；PROJECT_CONTEXT 的口径由调用方保持：
//     本记忆只是叠加的紧凑前情，project.js 里「用户这一轮的完整需求」等完整正文行
//     保持不变，不因本模块而缩短。
//
// 推荐接入（runProjectStream）：
//   import { buildSharedProjectMemory } from './project-memory.js'
//   const sharedMemoryNow = (extra = {}) => buildSharedProjectMemory({
//     question: confirmedQuestion, history, tasks,
//     results: tasks.map((task) => resultsByTask.get(task.id)),
//     round: verifyRounds, workspace, ...extra,
//   })
//   - runTask(...) / verifyWithLead(...) / synthesize(...) 各加一个 sharedMemory 参数，
//     并把 `sharedMemory ? `${sharedMemory}\n\n` : ''` 放到各 user 提示词最前面。
//   - 每个阶段调用 sharedMemoryNow() 现算（纯函数、很便宜）：这样 t2 执行时能看到
//     已验收的 t1 产出，返工后的验收也能看到最新 verdict/feedback。
//   - planWithLead / answerDirectly 已收到 history，不必再叠 sharedMemory（避免重复）。
//
// 兼容性：本模块生成的文本刻意不使用「### tN」行首格式（project.js 验收提示用
// `### tN 标题` 定位当前任务，旧测试按 /^### (t\d+) /m 取 taskId），也不在模板里
// 使用「」引号（旧测试 workerTaskTitle 取第一个「…」作子任务标题）。

export const PROJECT_MEMORY_LIMITS = Object.freeze({
  /** 共享底稿总字符上限（含标题与规则）。 */
  maxChars: 7_500,
  /** 最多列出多少个任务；与 project.js 的 maxTasks 对齐。 */
  maxTasks: 5,
  /** 已确认需求 / 前情各自的裁剪上限。 */
  questionChars: 1_000,
  historyChars: 1_000,
  titleChars: 64,
  workerChars: 24,
  modelChars: 24,
  briefChars: 180,
  acceptanceChars: 100,
  scopeChars: 40,
  forbiddenChars: 40,
  /** 任务卡总预算（5 个任务时每卡约 525 字符）。 */
  tasksBudget: 2_625,
  /** 已验收产出整节预算（还会受 maxChars 剩余量约束）。 */
  acceptedTotalChars: 1_800,
  /** 单条已验收结果正文的裁剪上限。 */
  resultChars: 320,
  filesPerResult: 4,
  fileChars: 64,
  feedbackChars: 120,
  errorChars: 100,
  progressTotalChars: 500,
  workspaceChars: 100,
  versionChars: 36,
  constraintsChars: 120,
  forbiddenTotalChars: 120,
  constraintsBudget: 480,
  /** 阶段焦点提示上限（阶段块 = 共享底稿 + 焦点，≤ maxChars + focusChars）。 */
  focusChars: 600,
})

const TRUNCATION_MARK = '…（已截断）'
const LIMIT_MARK = '\n…（共享记忆已达长度上限，后文截断）'
const HISTORY_SUMMARY_PREFIX = '【更早对话的摘要】'

const THINK_BLOCK_RE = /<(?:think|thinking|reasoning)>[\s\S]*?<\/(?:think|thinking|reasoning)>/giu
const THINK_OPEN_RE = /^\s*<(?:think|thinking|reasoning)>[\s\S]*$/iu
const URL_RE = /https?:\/\/[^\s)）\]】]+/giu
const FILE_REF_RE = /(?:^|[\s`"'“”‘’（(【\[：:，,；;])((?:[A-Za-z0-9_\u4e00-\u9fff.-]+\/)*[A-Za-z0-9_\u4e00-\u9fff.-]+\.(?:pptx|docx|xlsx|pdf|html?|md|txt|csv|png|jpe?g|svg|json|zip|js|mjs|cjs|ts|tsx|jsx|css|py|yml|yaml|sh))/giu

const EXPLICIT_FILE_KEYS = Object.freeze(['files', 'artifacts', 'outputs', 'deliverables', 'changedFiles'])

function textOf(value) {
  return typeof value === 'string' ? value : ''
}

/** 清理多行正文：统一换行、去行尾空白、压缩连续空行，不改内容。 */
function cleanBlock(value) {
  return textOf(value)
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/** 单行化：把换行/制表/多空格折叠为一个空格（用于标题、简报、反馈、文件路径）。 */
function inlineText(value) {
  return cleanBlock(value).replace(/\s+/gu, ' ').trim()
}

/**
 * 安全裁剪：返回值长度（UTF-16 码元）严格 ≤ limit，含截断标记；
 * 不会把代理对切成半个字符。
 */
function clipText(value, limit) {
  const text = textOf(value)
  const max = Math.max(0, Math.floor(Number(limit) || 0))
  if (text.length <= max) return text
  if (max <= 0) return ''
  if (max <= TRUNCATION_MARK.length) return text.slice(0, max)
  let cut = text.slice(0, max - TRUNCATION_MARK.length)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}${TRUNCATION_MARK}`
}

function inlineClip(value, limit) {
  return clipText(inlineText(value), limit)
}

/** 剥掉模型可能漏进正文/历史里的思考块；reasoning 字段本身从不读取。 */
function stripReasoningTags(value) {
  let out = textOf(value).replace(THINK_BLOCK_RE, '')
  if (THINK_OPEN_RE.test(out)) out = out.replace(THINK_OPEN_RE, '')
  return out.trim()
}

function limitsOf(input) {
  const raw = Number(input && input.maxChars)
  if (!Number.isFinite(raw) || raw <= 0) return PROJECT_MEMORY_LIMITS
  return { ...PROJECT_MEMORY_LIMITS, maxChars: Math.max(600, Math.min(12_000, Math.floor(raw))) }
}

function listText(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : item && typeof item === 'object' ? textOf(item.text).trim() : ''))
      .filter(Boolean)
      .join('；')
  }
  return inlineText(value)
}

// ---------------------------------------------------------------------------
// verdict / result / files 归一化
// ---------------------------------------------------------------------------

function normalizeVerdict(value) {
  if (typeof value === 'boolean') return { pass: value, feedback: '' }
  if (value && typeof value === 'object' && typeof value.pass === 'boolean') {
    return { pass: value.pass, feedback: textOf(value.feedback) }
  }
  return null
}

/** 把 verified/verdicts 的多种写法归一成 Map<taskId, {pass, feedback}>。 */
function verdictMapOf(raw) {
  const map = new Map()
  if (!raw || typeof raw === 'boolean') return map
  if (raw instanceof Map) {
    for (const [id, value] of raw) {
      const verdict = normalizeVerdict(value)
      if (id != null && verdict) map.set(String(id), verdict)
    }
    return map
  }
  if (raw instanceof Set) {
    for (const id of raw) if (id != null) map.set(String(id), { pass: true, feedback: '' })
    return map
  }
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') {
        if (item) map.set(item, { pass: true, feedback: '' })
        continue
      }
      const verdict = normalizeVerdict(item)
      const id = item && typeof item === 'object' ? (item.taskId ?? item.id) : null
      if (id != null && verdict) map.set(String(id), verdict)
    }
    return map
  }
  if (typeof raw === 'object') {
    for (const [id, value] of Object.entries(raw)) {
      const verdict = normalizeVerdict(value)
      if (verdict) map.set(String(id), verdict)
    }
  }
  return map
}

function resultKey(value) {
  if (!value || typeof value !== 'object') return null
  if (value.taskId != null) return String(value.taskId)
  if (typeof value.id === 'string' && /^t\d+$/u.test(value.id)) return value.id
  return null
}

/** results 支持：按任务顺序对齐的数组、Map<taskId, result>、或 { t1: result } 记录。 */
function resultFor(taskId, index, results) {
  if (results == null) return null
  if (results instanceof Map) return results.get(taskId) ?? null
  if (Array.isArray(results)) {
    const direct = results[index]
    // 数组默认按任务顺序对齐（project.js 用 tasks.map(...) 生成，result 上的 id 是
    // 座位 id，可能是任意字符串，不能拿来当 taskId）。只有显式带 taskId 且对不上
    // 时才按 taskId 查找；数组缺位时再退回 id/taskId 查找。
    if (direct && typeof direct === 'object' && direct.taskId != null && String(direct.taskId) !== taskId) {
      return results.find((item) => item && typeof item === 'object' && item.taskId != null && String(item.taskId) === taskId) ?? null
    }
    if (direct !== undefined) return direct
    return results.find((item) => resultKey(item) === taskId) ?? null
  }
  if (typeof results === 'object') {
    return Object.prototype.hasOwnProperty.call(results, taskId) ? results[taskId] : null
  }
  return null
}

function fileStrings(value) {
  if (typeof value === 'string') return value.trim() ? [value] : []
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item === 'string') {
      if (item.trim()) out.push(item)
    } else if (item && typeof item === 'object') {
      const candidate = item.path ?? item.file ?? item.name ?? item.href ?? item.url ?? ''
      if (typeof candidate === 'string' && candidate.trim()) out.push(candidate)
    }
  }
  return out
}

/**
 * 从产出正文里提取相对文件路径（只在正文里出现过的才算；过滤 URL/绝对路径）。
 * 导出供测试与其它只读辅助复用。
 */
export function extractProjectFiles(value) {
  const source = textOf(value).replace(URL_RE, ' ')
  const found = []
  const seen = new Set()
  for (const match of source.matchAll(FILE_REF_RE)) {
    let item = textOf(match[1]).replace(/^\.\//u, '')
    if (!item || item.includes('://')) continue
    if (/^[A-Za-z]:[\\/]/u.test(item) || item.startsWith('/') || item.startsWith('\\')) continue
    if (item.includes('node_modules/')) continue
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    found.push(item)
  }
  return found
}

function collectFiles(task, result, body, limits) {
  const out = []
  const seen = new Set()
  const push = (raw, inferred) => {
    let item = textOf(raw).trim().replace(/^[`'"“”‘’]+|[`'"“”‘’]+$/gu, '').replace(/^\.\//u, '')
    if (!item || item.length > 300) return
    if (inferred && (item.includes('://') || /^[A-Za-z]:[\\/]/u.test(item) || item.startsWith('/') || item.startsWith('\\') || item.includes('node_modules/'))) return
    item = clipText(inlineText(item), limits.fileChars)
    if (!item) return
    const key = item.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(item)
  }
  for (const key of EXPLICIT_FILE_KEYS) {
    if (result && typeof result === 'object') for (const value of fileStrings(result[key])) push(value, false)
    if (task && typeof task === 'object') for (const value of fileStrings(task[key])) push(value, false)
  }
  for (const value of extractProjectFiles(body)) push(value, true)
  return out
}

// ---------------------------------------------------------------------------
// 任务记录
// ---------------------------------------------------------------------------

function dependsOf(task) {
  const raw = Array.isArray(task.dependsOn) ? task.dependsOn : (Array.isArray(task.dependsOnRaw) ? task.dependsOnRaw : [])
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = inlineText(item)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(clipText(id, 12))
    if (out.length >= 4) break
  }
  return out
}

function deliveryOf(task, limits) {
  const format = inlineText(task.format).toLowerCase().replace(/^\./u, '')
  const formatText = format ? `（${clipText(format, 12)}）` : ''
  return task.deliverable === 'file' ? `文件${formatText}` : (format ? `文本${formatText}` : '文本')
}

function makeRecord(task, index, results, verdictMap, limits) {
  const rawId = task.id != null && String(task.id).trim() ? String(task.id).trim() : `t${index + 1}`
  const id = inlineClip(rawId, 16) || `t${index + 1}`
  const title = inlineClip(task.title ?? '', limits.titleChars) || '未命名任务'
  const worker = inlineClip(task.workerLabel ?? task.worker ?? task.assignee ?? '', limits.workerChars)
  const model = inlineClip(task.workerModel ?? task.model ?? '', limits.modelChars)
  const verdict = normalizeVerdict(task.verdict) || verdictMap.get(rawId) || null
  const result = resultFor(rawId, index, results)
  const resultRaw = result && typeof result === 'object' ? result : null
  const resultText = resultRaw ? cleanBlock(stripReasoningTags(resultRaw.text)) : ''
  const resultOk = Boolean(resultRaw && resultRaw.ok !== false && resultText)
  const resultError = resultRaw && resultRaw.ok === false
    ? inlineClip(resultRaw.error ?? resultRaw.errorKind ?? '未说明原因', limits.errorChars) || '未说明原因'
    : ''
  const files = resultRaw ? collectFiles(task, resultRaw, resultText, limits) : []
  const accepted = Boolean(verdict && verdict.pass === true && resultRaw && resultRaw.ok !== false && (resultText || files.length))
  const feedback = inlineText(task.feedback ?? '')
  const verdictFeedback = inlineText(verdict && verdict.feedback)
  const reworksRaw = Number(task.reworks)
  const verifyRoundRaw = Number(task.verifyRound)
  return {
    raw: task,
    rawId,
    id,
    title,
    worker,
    model,
    delivery: deliveryOf(task, limits),
    dependsOn: dependsOf(task),
    brief: cleanBlock(task.brief ?? task.description ?? ''),
    acceptance: cleanBlock(task.acceptance ?? ''),
    scope: listText(task.modifyScope ?? task.scope ?? task.writeScope ?? ''),
    forbidden: listText(task.forbidden ?? task.forbiddenNotes ?? ''),
    feedback,
    verdictFeedback,
    reworks: Number.isFinite(reworksRaw) && reworksRaw > 0 ? Math.floor(reworksRaw) : 0,
    verifyRound: Number.isFinite(verifyRoundRaw) && verifyRoundRaw > 0 ? Math.floor(verifyRoundRaw) : 0,
    reworking: task.reworking === true,
    status: inlineText(task.status ?? ''),
    hasResult: Boolean(resultRaw && resultRaw.ok !== false),
    resultOk,
    resultText,
    resultError,
    files,
    verdict,
    accepted,
  }
}

function collectRecords(input, limits) {
  const rawTasks = Array.isArray(input.tasks) ? input.tasks.filter((task) => task && typeof task === 'object') : []
  const capped = rawTasks.slice(0, limits.maxTasks)
  const source = input.verified != null && typeof input.verified !== 'boolean' ? input.verified : input.verdicts
  const verdictMap = verdictMapOf(source)
  const records = capped.map((task, index) => makeRecord(task, index, input.results, verdictMap, limits))
  return { records, omitted: rawTasks.length - capped.length }
}

// ---------------------------------------------------------------------------
// 各节构建
// ---------------------------------------------------------------------------

const MEMORY_RULE = '本记忆汇总本轮已确认需求、前情、分工、已验收产出与验收记录，供所有执行成员、验收与汇总共用；只含公开事实，不含内部思考过程。未通过验收的产出不得当作可靠输入；未列出的文件与数据不要臆造。'

function buildHeader(input) {
  const bits = []
  const round = Number(input.round)
  if (Number.isFinite(round) && round > 0) bits.push(`第 ${Math.floor(round)} 轮`)
  if (input.verified === true) bits.push('验收后快照')
  const tail = bits.length ? `${bits.join(' · ')}｜` : ''
  return `【项目共享工作记忆｜${tail}全员统一事实底稿】\n${MEMORY_RULE}`
}

function combinedHistory(input) {
  const history = cleanBlock(stripReasoningTags(input.history))
  const summary = cleanBlock(stripReasoningTags(input.summary))
  if (!summary) return history
  // 调用方（project.js）通常已把摘要拼进 history：避免重复注入。
  if (history && history.includes(summary)) return history
  return [`${HISTORY_SUMMARY_PREFIX}\n${summary}`, history].filter(Boolean).join('\n\n')
}

function buildTaskMeta(record, maxLen) {
  const model = record.model ? `（${record.model}）` : ''
  const deps = record.dependsOn.length ? record.dependsOn.join('、') : '无'
  const full = `- ${record.id}｜${record.title}｜执行：${record.worker || '未分配'}${model}｜交付：${record.delivery}｜依赖：${deps}`
  return clipText(full, maxLen)
}

function buildTaskBlock(record, budget, limits) {
  const meta = buildTaskMeta(record, Math.max(48, Math.min(170, budget)))
  const lines = [meta]
  let remaining = budget - meta.length - 1
  const field = (label, value, want) => {
    const room = remaining - label.length - 1
    if (room < 8) return
    const text = inlineClip(value, Math.min(want, room))
    if (!text) return
    lines.push(`${label}${text}`)
    remaining -= label.length + text.length + 1
  }
  field('  简报：', record.brief || '（未提供简报）', limits.briefChars)
  field('  验收：', record.acceptance || '（未单列，按简报与用户需求验收）', limits.acceptanceChars)
  if (record.scope) field('  范围：', record.scope, limits.scopeChars)
  if (record.forbidden) field('  禁止：', record.forbidden, limits.forbiddenChars)
  return lines.join('\n')
}

function buildTasksBody(records, omitted, limits) {
  if (!records.length) return '（尚无任务分工；规划或直答阶段只依据已确认需求与前情。）'
  const perTask = Math.max(160, Math.floor(Math.min(limits.tasksBudget, Math.floor(limits.maxChars * 0.35)) / records.length))
  const blocks = records.map((record) => buildTaskBlock(record, perTask, limits))
  if (omitted > 0) blocks.push(`- （另有 ${omitted} 个任务超出上限，未列出）`)
  return blocks.join('\n')
}

function buildAcceptedBody(records, budget, limits) {
  const accepted = records.filter((record) => record.accepted)
  if (!accepted.length) return '（暂无已验收产出；未通过验收或尚未验收的产出不得当作可靠输入。）'
  if (budget < 40) return '（长度上限不足，已验收产出未展开；以主提示中的结果为准。）'

  const titles = accepted.map((record) => clipText(`- [${record.id}] ${record.title}（${record.worker || '成员'}；验收通过）`, 100))
  const separator = 2 // 标题→正文、正文→文件行最多两条换行
  const between = 2 // 项与项之间的空行
  const reservedTitles = titles.reduce((sum, line) => sum + line.length, 0) + between * (accepted.length - 1) + separator * accepted.length
  let rest = Math.max(0, budget - reservedTitles)

  const blocks = []
  for (let index = 0; index < accepted.length; index += 1) {
    const record = accepted[index]
    const itemsLeft = accepted.length - index
    const share = Math.floor(rest / itemsLeft)
    let blockRest = share

    let fileLine = ''
    if (record.files.length) {
      const shown = record.files.slice(0, limits.filesPerResult)
      const extra = record.files.length > shown.length ? ` 等 ${record.files.length} 个` : ''
      const full = `  文件：${shown.join('、')}${extra}`
      // 文件位置优先占本项约 40% 预算（但不超过整行长度）；正文拿剩下的。
      const fileBudget = Math.min(full.length, Math.max(24, Math.floor(share * 0.4)))
      if (fileBudget >= 12) fileLine = clipText(full, fileBudget)
    }

    const textBudget = Math.min(limits.resultChars, Math.max(0, blockRest - (fileLine ? fileLine.length + 1 : 0)))
    let body = ''
    if (record.resultText) body = clipText(record.resultText, textBudget)
    // 正文被预算压没时仍保留文件行：文件位置本身就是有效事实。
    const lines = [titles[index]]
    if (body) lines.push(body)
    if (fileLine) lines.push(fileLine)
    const block = lines.join('\n')
    blocks.push(block)
    rest = Math.max(0, rest - (body.length + (fileLine ? fileLine.length + 1 : 0)))
  }
  return blocks.join('\n\n')
}

function progressText(record, limits) {
  const feedback = record.feedback || record.verdictFeedback
  const fb = feedback ? inlineClip(feedback, limits.feedbackChars) : ''
  if (record.verdict) {
    if (record.verdict.pass === true) {
      return record.reworks > 0 ? `已验收通过（返工 ${record.reworks} 次后）` : '已验收通过'
    }
    const bits = ['验收未通过']
    if (fb) bits.push(`反馈：${fb}`)
    if (record.reworks > 0) bits.push(`已返工 ${record.reworks} 次`)
    if (record.reworking) bits.push('返工中')
    return bits.join('；')
  }
  if (record.resultError) return `执行失败：${record.resultError}`
  if (record.status === 'running') return fb ? `返工中（上次验收未通过：${fb}）` : '执行中'
  if (fb) return `待复验（上次验收未通过：${fb}）`
  if (record.resultOk || record.resultText || record.hasResult || record.status === 'done') return '已产出，待验收'
  return '尚未开始'
}

function buildProgressBody(records, limits) {
  if (!records.length) return '（尚无执行与验收记录。）'
  const budget = limits.progressTotalChars
  const lineCap = Math.max(24, Math.floor((budget - (records.length - 1)) / records.length))
  return records.map((record) => clipText(`- ${record.id}：${progressText(record, limits)}`, lineCap)).join('\n')
}

function joinNotes(value, limit) {
  const joined = listText(value)
  return joined ? inlineClip(joined, limit) : ''
}

function buildConstraintsBody(input, limits) {
  const parts = []
  const workspace = inlineClip(input.workspace, limits.workspaceChars)
  if (workspace) parts.push(`- 工作区：${workspace}（交付物用相对路径，不贴会话根目录绝对路径）`)
  const version = inlineClip(input.version, limits.versionChars)
  if (version) parts.push(`- 版本：${version}`)
  const constraints = joinNotes(input.constraints, limits.constraintsChars)
  if (constraints) parts.push(`- 约束：${constraints}`)
  const forbidden = joinNotes(input.forbidden, limits.forbiddenTotalChars)
  if (forbidden) parts.push(`- 禁止：${forbidden}`)
  parts.push('- 只引用本记忆与主提示中的公开事实；不要复述、推测或要求其他成员输出内部推理过程；未列出的文件与数据不要臆造。')
  return clipText(parts.join('\n'), limits.constraintsBudget)
}

function enforceLimit(text, maxChars) {
  if (text.length <= maxChars) return text
  if (maxChars <= LIMIT_MARK.length) return text.slice(0, Math.max(0, maxChars))
  const room = maxChars - LIMIT_MARK.length
  let cut = text.slice(0, room)
  const newline = cut.lastIndexOf('\n')
  if (newline >= Math.floor(room * 0.4)) cut = cut.slice(0, newline)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}${LIMIT_MARK}`.slice(0, maxChars)
}

/**
 * 构建一份共享项目工作记忆（纯文本，无前导/尾随空行；空入参返回 ''）。
 *
 * @param {{
 *   question?: string,              // 已确认的本轮需求（通常是 confirmedQuestion）
 *   history?: string,               // 前情（通常是 runProjectStream 拼好的 history）
 *   summary?: string,               // 或单独传更早对话摘要（会加【更早对话的摘要】前缀）
 *   tasks?: any[],                  // assignTasks + resolveDependencies 后的任务
 *   results?: any[] | Map<string, any> | Record<string, any>, // 结果，按 task.id 对齐
 *   round?: number,                 // 可选：当前轮次（仅显示，供验收/汇总快照）
 *   verified?: boolean | Iterable<string> | Map<string, any> | Record<string, any> | any[],
 *                                   // 可选：true=验收后快照标注；集合=缺省 verdict 兜底
 *   verdicts?: Iterable<string> | Map<string, any> | Record<string, any> | any[],
 *                                   // 可选：与 verified 等价的裁决兜底
 *   workspace?: string,
 *   version?: string,
 *   constraints?: string | string[],
 *   forbidden?: string | string[],
 *   maxChars?: number,              // 可选：覆盖总上限（600..12000）
 * }} input
 * @returns {string}
 */
export function buildSharedProjectMemory(input = {}) {
  const source = input && typeof input === 'object' ? input : {}
  const limits = limitsOf(source)
  const question = cleanBlock(textOf(source.question))
  const history = combinedHistory(source)
  const { records, omitted } = collectRecords(source, limits)
  const hasExtras = [source.workspace, source.version, source.constraints, source.forbidden]
    .some((value) => (Array.isArray(value) ? value.length > 0 : textOf(value).trim() !== ''))
  if (!question && !history && !records.length && !hasExtras) return ''

  const preamble = buildHeader(source)
  const section1 = `一、已确认的本轮需求\n${question ? clipText(question, limits.questionChars) : '（未单独提供需求文本；以主提示中的用户需求为准。）'}`
  const section2 = `二、前情（历史对话 / 摘要）\n${history ? clipText(history, limits.historyChars) : '（无更早对话记录；仅以本轮需求为准。）'}`
  const section3 = `三、任务分工与验收口径\n${buildTasksBody(records, omitted, limits)}`
  const section5 = `五、进度与验收记录\n${buildProgressBody(records, limits)}`
  const section6 = `六、范围与约束\n${buildConstraintsBody(source, limits)}`

  const fixed = [preamble, section1, section2, section3, section5, section6]
  const fixedLength = fixed.reduce((sum, part) => sum + part.length, 0) + 2 * (fixed.length - 1)
  const resultsHeading = '四、已验收产出与文件（仅这些可当作已确认事实）'
  const section4Overhead = resultsHeading.length + 1 + 2 // 标题 + 换行 + 与下一节的空行
  const available = limits.maxChars - fixedLength - section4Overhead
  const resultsBudget = Math.max(0, Math.min(limits.acceptedTotalChars, available))
  const section4 = `${resultsHeading}\n${buildAcceptedBody(records, resultsBudget, limits)}`

  const text = [preamble, section1, section2, section3, section4, section5, section6].join('\n\n')
  return enforceLimit(text, limits.maxChars)
}

// ---------------------------------------------------------------------------
// 阶段块：同一份共享底稿 + 该阶段的轻量焦点提示
// ---------------------------------------------------------------------------

function normalizePhase(phase) {
  const key = textOf(phase).trim().toLowerCase()
  if (['plan', 'planning', 'lead', 'direct'].includes(key)) return 'plan'
  if (['worker', 'task', 'execute', 'execution'].includes(key)) return 'worker'
  if (['verify', 'verifier', 'review', 'acceptance'].includes(key)) return 'verify'
  if (['synthesis', 'synth', 'summary', 'final', 'synthesize'].includes(key)) return 'synthesis'
  return ''
}

function focusRecord(input, target, limits) {
  const { records } = collectRecords(input, limits)
  if (!target) return null
  if (typeof target === 'string') {
    const id = target.trim()
    if (!id) return null
    return records.find((record) => record.rawId === id || record.id === id) || null
  }
  if (typeof target === 'object') {
    const id = target.id != null ? String(target.id) : ''
    const found = records.find((record) => (id && record.rawId === id) || record.raw === target)
    if (found) return found
    // target 不在 tasks 里（调用方只传了当前任务）：单独归一化一份。
    const { records: single } = collectRecords({ ...input, tasks: [target] }, limits)
    return single[0] || null
  }
  return null
}

function phaseFocus(phase, input, target, limits) {
  if (phase !== 'worker' && phase !== 'verify' && phase !== 'synthesis') return ''
  if (phase === 'synthesis') {
    return '【本阶段焦点｜汇总】请按任务分工与验收记录逐项汇总：说明已通过/未通过及阻塞点；未通过项不得声称已交付；只引用已验收产出与主提示中的结果，不要输出内部推理过程。'
  }
  const record = focusRecord(input, target, limits)
  if (!record) {
    return phase === 'worker'
      ? '【本阶段焦点｜执行】只完成分给你的子任务并直接交付可验收的结果；其他任务只作共享背景，未通过验收的产出不得当作可靠输入，不要输出内部推理过程。'
      : '【本阶段焦点｜验收】只验收本次指定的子任务并给出裁决；未通过验收的依赖产出不得当作可靠输入，不要输出内部推理过程。'
  }
  if (phase === 'worker') {
    const deps = record.dependsOn.length ? record.dependsOn.join('、') : '无'
    return clipText(
      `【本阶段焦点｜执行】当前子任务：${record.id}｜${record.title}｜执行成员：${record.worker || '未分配'}｜依赖：${deps}。只完成并直接交付本子任务；其他任务只作共享背景，上游产出以第四节已验收产出为准，未通过验收的不得引用；不要改动其他成员负责的文件，不要输出内部推理过程。`,
      limits.focusChars,
    )
  }
  const acceptance = inlineClip(record.acceptance || record.brief, 160) || '（按任务简报与用户需求验收）'
  const fb = record.feedback || (record.verdict && record.verdict.pass === false ? record.verdict.feedback : '')
  const previous = inlineClip(fb, 140)
  const prevText = previous ? `上次验收未通过：${previous}` : '首次验收（无上次反馈）'
  return clipText(
    `【本阶段焦点｜验收】本次只验收：${record.id}｜${record.title}。验收标准：${acceptance}。${prevText}。只对该子任务给出裁决；未通过验收的依赖产出不得当作可靠输入，不要输出内部推理过程。`,
    limits.focusChars,
  )
}

/**
 * 按阶段构建块：共享底稿 + 轻量焦点（共享底稿在各阶段逐字一致）。
 * phase 取 'plan' | 'worker' | 'verify' | 'synthesis'（未知阶段只返回共享底稿）。
 * target 为当前任务 id 或 task 对象；worker/verify 用。
 *
 * @param {string} phase
 * @param {object} input  与 buildSharedProjectMemory 相同
 * @param {string|object} [target]
 * @returns {string}
 */
export function buildPhaseMemory(phase, input = {}, target = '') {
  const source = input && typeof input === 'object' ? input : {}
  const shared = buildSharedProjectMemory(source)
  if (!shared) return ''
  const kind = normalizePhase(phase)
  const limits = limitsOf(source)
  const focus = phaseFocus(kind, source, target, limits)
  return focus ? `${shared}\n\n${focus}` : shared
}

/** 执行成员：共享底稿 + 当前子任务焦点。 */
export function workerMemoryBlock(input = {}, target = '') {
  return buildPhaseMemory('worker', input, target)
}

/** 验收主管：共享底稿 + 本次验收对象/上次反馈焦点。 */
export function verifierMemoryBlock(input = {}, target = '') {
  return buildPhaseMemory('verify', input, target)
}

/** 汇总主管：共享底稿 + 汇总焦点。 */
export function synthesisMemoryBlock(input = {}) {
  return buildPhaseMemory('synthesis', input)
}
