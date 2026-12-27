// 局部返工与增量验收辅助（0.2.27 后端 helper）：纯函数，不读写文件、不访问网络、
// 不修改入参、不依赖当前时间。把「上一次尝试」压缩成有界的增量返工/复验提示，
// 让 worker 在原有产出上只修失败点、verifier 只复核上次失败点与本次变化证据。
//
// 设计约束：
// - 只使用 previous.ok / previous.text（最终产出）与 task.feedback / previousVerdict；
//   绝不读取 previous.reasoning，并剥离 <think>/<reasoning> 等隐藏推理块；
// - 所有输出都有字符上限；没有 previous / feedback 时安全退化（首轮返回空串）；
// - 文件任务的交付物清单来自 previous.text 和 task.files / task.workProgress 台账。

export const REWORK_LIMITS = Object.freeze({
  /** buildPriorAttemptBlock 的总字符上限（硬上限）。 */
  blockChars: 4200,
  /** 反馈正文最多保留的字符数（与 project.js 的 verdict.feedback 上限一致）。 */
  feedbackChars: 1200,
  /** 文本任务：上一次最终回答最多引用的字符数。 */
  priorTextChars: 2000,
  /** 文件任务：上一次最终回答最多引用的字符数（留出空间给交付物清单）。 */
  priorFileTextChars: 1500,
  /** 截断时保留的结尾字符数（结尾常含交付物清单 / 未解决项）。 */
  priorTailChars: 400,
  /** 至少留出这么多字符才附上次产出正文。 */
  minPriorChars: 120,
  /** 验收点最多解析多少条 / 每条最多字符数。 */
  maxPoints: 8,
  pointChars: 110,
  /** 返工提示里最多列出多少个交付文件 / 路径最大字符数。 */
  promptFiles: 6,
  fileChars: 100,
  /** 台账最多保留的文件数 / 进度条数 / 摘要字符数。 */
  ledgerFiles: 24,
  ledgerEntries: 6,
  ledgerSummaryChars: 160,
  ledgerNoteChars: 240,
  /** buildIncrementalVerifyHint 的总字符上限与分项上限。 */
  verifyHintChars: 2500,
  verifyFeedbackChars: 700,
  verifyPointChars: 90,
  verifyMaxPoints: 8,
  verifyChangedChars: 320,
  verifyChangedLines: 4,
  verifyLineChars: 90,
})

const FILE_STATUS_LABELS = Object.freeze({ fix: '需修复', keep: '保留', pending: '待核对' })
const FILE_STATUSES = new Set(['fix', 'keep', 'pending'])
const ASCII_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'were', 'have', 'has', 'had',
  'not', 'but', 'all', 'any', 'can', 'should', 'must', 'will', 'would', 'could', 'please', 'need', 'needs',
  'file', 'files', 'task', 'tasks', 'format', 'formats', 'output', 'outputs', 'deliverable', 'deliverables',
])
// 过于泛化的中文双字词，不能单独把某个验收点判为失败（避免「文件/格式/内容」等词误伤）。
const GENERIC_BIGRAMS = new Set([
  '必须', '需要', '应当', '应该', '要求', '验收', '标准', '内容', '文件', '格式', '交付', '产出', '输出', '结果', '完成',
  '正确', '清晰', '完整', '准确', '合理', '有效', '相关', '对应', '符合', '通过', '满足', '包括', '包含', '提供', '生成',
  '使用', '进行', '以及', '并且', '或者', '同时', '至少', '最多', '所有', '每个', '每页', '其中', '不能', '不得', '不要',
  '没有', '缺少', '缺失', '问题', '错误', '是否', '可以', '能够', '确保', '保持', '保证', '一致', '统一', '规范', '可读',
  '简洁', '明了', '条理', '逻辑', '还有', '这个', '那个', '这些', '那些', '已经', '明确', '具体', '适当', '基本', '主要',
  '必要', '足够', '详细', '简要', '给出', '注明', '标注', '体现', '呈现', '展示', '说明', '描述', '采用', '按照', '根据',
  '基于', '方便', '直接', '可行', '可靠', '稳定', '安全', '美观', '大方', '整体', '全部', '部分', '方面', '任务', '用户',
  '报告', '文档', '表格', '工作表', '页面', '幻灯片',
])

const DELIVERABLE_EXT = 'pptx?|docx?|xlsx?|pdf|html?|md|txt|csv|png|jpe?g|webp|svg|zip|json|mp4|mp3|wav'
const DELIVERABLE_ANCHORS = 'output|outputs|deliverable|deliverables|data|dist|result|results'
const INLINE_NUMBERED = String.raw`(?:\d{1,2}\s*[.、)）](?!\d)|[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩])`
const LINE_MARKER = String.raw`(?:${INLINE_NUMBERED}|[-*•·●▪])`
const INLINE_SPLIT_RE = new RegExp(
  String.raw`\s+(?=${INLINE_NUMBERED}\s*\S)|\s*(?=(?:[（(]\d{1,2}[)）]|[①②③④⑤⑥⑦⑧⑨⑩])\s*\S)`,
  'gu',
)
const LINE_PREFIX_RE = new RegExp(String.raw`(^|\n)\s*${LINE_MARKER}\s*`, 'gu')
const POINT_MARKER_RE = new RegExp(String.raw`^${LINE_MARKER}\s*`, 'u')
const OMIT_MARK = '\n…（中间内容已省略）…\n'
const HIDDEN_BLOCK_RE = /<(think|thinking|reasoning|analysis|scratchpad|thought)\b[^>]*>[\s\S]*?<\/\1\s*>/giu
const HIDDEN_OPEN_RE = /<(think|thinking|reasoning|analysis|scratchpad|thought)\b[^>]*>[\s\S]*$/iu

function resolveLimits(limits) {
  return { ...REWORK_LIMITS, ...(limits && typeof limits === 'object' ? limits : {}) }
}

function safeInt(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

function clip(value, limit) {
  const text = typeof value === 'string' ? value : ''
  const max = Math.max(0, safeInt(limit, 0))
  if (max <= 0) return ''
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

function normalizeFormat(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/^\./u, '') : ''
}

/**
 * 只保留最终回答的可见文本：剥离 <think>/<reasoning>/<analysis> 等隐藏推理块，
 * 只从传入的 text 读取（调用方不要把 previous.reasoning 传进来）。
 */
export function stripHiddenReasoning(value) {
  let text = typeof value === 'string' ? value : ''
  if (!text) return ''
  text = text.replace(HIDDEN_BLOCK_RE, ' ')
  text = text.replace(HIDDEN_OPEN_RE, ' ')
  return text
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/** 把验收标准拆成逐条验收点（支持换行 / 编号 / 分号 / 括号编号 / 圈号）。 */
export function splitAcceptancePoints(task, limits = REWORK_LIMITS) {
  const o = resolveLimits(limits)
  const source = task && typeof task === 'object'
    ? (typeof task.acceptance === 'string' && task.acceptance.trim()
      ? task.acceptance
      : (typeof task.brief === 'string' ? task.brief : ''))
    : ''
  const raw = String(source || '').trim()
  if (!raw) return []
  let text = raw.replace(/\r\n?/gu, '\n')
  text = text.replace(LINE_PREFIX_RE, '$1\n').replace(INLINE_SPLIT_RE, '\n')
  const seen = new Set()
  const points = []
  for (const piece of text.split(/\n+|(?:；|;)/gu)) {
    let point = piece.replace(/^[\s\-*•·●▪:：]+/u, '').trim()
    point = point.replace(POINT_MARKER_RE, '').trim()
    point = point.replace(/\s+/gu, ' ').trim()
    if (point.length < 2) continue
    // 行首的「验收标准：」「要求：」之类标签行不是验收点。
    if (/^[^，。；,;]{1,12}[：:]$/u.test(point)) continue
    const capped = clip(point, o.pointChars)
    const key = capped.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    points.push(capped)
    if (points.length >= o.maxPoints) break
  }
  return points
}

/** 给一段文字打上交付格式标签（PPT/Excel/Word/PDF/HTML/图片等），供别名互认。 */
function formatTokens(value) {
  const text = String(value || '').toLowerCase()
  const tokens = new Set()
  if (/pptx?|幻灯片|演示文稿/u.test(text)) tokens.add('ppt')
  if (/xlsx?|excel|电子表格/u.test(text)) tokens.add('excel')
  if (/docx?|word|文档/u.test(text)) tokens.add('doc')
  if (/pdf/u.test(text)) tokens.add('pdf')
  if (/png|jpe?g|webp|svg|图片|图像/u.test(text)) tokens.add('image')
  if (/html?/u.test(text)) tokens.add('html')
  if (/csv/u.test(text)) tokens.add('csv')
  if (/markdown|\bmd\b/u.test(text)) tokens.add('md')
  if (/zip/u.test(text)) tokens.add('zip')
  if (/json/u.test(text)) tokens.add('json')
  return tokens
}

// 锚定式路径判断（只对 ≤300 字的片段 / 单个 token 使用，避免在超长中文段落上平方级回溯）。
// 长文本（previous.text 可达 16000 字）不走全局回溯正则，而走下面按 token 线性扫描的提取器。
const BARE_DELIVERABLE_RE = new RegExp(
  String.raw`^(?:[\p{L}\p{N}_\-.]+[\\/])*[\p{L}\p{N}_\-.]+\.(?:${DELIVERABLE_EXT})$`,
  'iu',
)
const ANCHORED_DELIVERABLE_RE = new RegExp(
  String.raw`^(?:${DELIVERABLE_ANCHORS})[\\/](?!\s)[^\r\n"'\x60<>|]+?\.(?:${DELIVERABLE_EXT})(?![\p{L}\p{N}])`,
  'iu',
)
const ABSOLUTE_DELIVERABLE_RE = new RegExp(
  String.raw`^[A-Za-z]:[\\/](?!\s)[^\r\n"'\x60<>|]+?\.(?:${DELIVERABLE_EXT})(?![\p{L}\p{N}])`,
  'iu',
)
const QUOTED_DELIVERABLE_RE = new RegExp(String.raw`^[^\r\n"'\x60<>|]+?\.(?:${DELIVERABLE_EXT})$`, 'iu')
const QUOTE_SPAN_RE = /[`"“”'「『]([^`"“”'」』\r\n]{1,240})[`"“”'」』]/gu
const ABSOLUTE_START_RE = /[A-Za-z]:[\\/]/gu
const ANCHOR_START_RE = /(?:outputs?|deliverables?|data|dist|results?)[\\/]/giu
const TOKEN_RE = /[^\s，。；、,;:：!?！？（）()【】\[\]「」『』《》“”"'`<>|]+/gu

function normalizeDeliverablePath(raw) {
  let path = String(raw || '').trim().replace(/\\/gu, '/').replace(/^\.\/+/u, '')
  if (/^(?:[A-Za-z]:\/|\/)/u.test(path)) {
    const segments = path.replace(/^[A-Za-z]:\//u, '').split('/').filter(Boolean)
    const lower = segments.map((part) => part.toLowerCase())
    const anchors = ['output', 'outputs', 'deliverable', 'deliverables', 'data', 'dist', 'result', 'results']
    const at = lower.findIndex((part) => anchors.includes(part))
    path = at >= 0 ? segments.slice(at).join('/') : segments.slice(-2).join('/')
  }
  return path
}

/**
 * 线性扫描一段文本里的交付物候选项（含原文区间），供提取与「去掉文件路径再比对」共用。
 * 依次识别：引号/反引号内路径（可含空格）→ Windows 绝对路径 → 工作区常见目录 → 裸路径 token。
 */
function findDeliverableCandidates(source) {
  if (!source) return []
  // 把 URL 替换成等长空白，保留索引位置。
  const scrubbed = source.replace(/https?:\/\/[^\s<>"'`]+/giu, (match) => ' '.repeat(match.length))
  const candidates = []
  // 1) 引号/反引号包起来的路径（可含空格）；只有确实以交付格式结尾的引号段才从正文里挖掉。
  const quotedSpans = []
  for (const match of scrubbed.matchAll(QUOTE_SPAN_RE)) {
    const content = match[1].trim()
    if (content.length > 240 || !QUOTED_DELIVERABLE_RE.test(content)) continue
    candidates.push({ index: match.index + 1, start: match.index, end: match.index + match[0].length, raw: content })
    quotedSpans.push([match.index, match.index + match[0].length])
  }
  let rest = ''
  let cursor = 0
  for (const [start, end] of quotedSpans) {
    rest += `${scrubbed.slice(cursor, start)}${' '.repeat(end - start)}`
    cursor = end
  }
  rest += scrubbed.slice(cursor)
  // 2) Windows 绝对路径（可含空格）。
  for (const match of rest.matchAll(ABSOLUTE_START_RE)) {
    const found = ABSOLUTE_DELIVERABLE_RE.exec(rest.slice(match.index, match.index + 300))
    if (found) candidates.push({ index: match.index, start: match.index, end: match.index + found[0].length, raw: found[0] })
  }
  // 3) 工作区常见目录（可含空格）。
  for (const match of rest.matchAll(ANCHOR_START_RE)) {
    const before = match.index > 0 ? rest[match.index - 1] : ''
    if (/[A-Za-z0-9_]/u.test(before)) continue
    const found = ANCHORED_DELIVERABLE_RE.exec(rest.slice(match.index, match.index + 300))
    if (found) candidates.push({ index: match.index, start: match.index, end: match.index + found[0].length, raw: found[0] })
  }
  // 被上面 1)–3) 长路径覆盖的区间，不再让裸 token 扫描重复切出后半截文件名。
  const covered = candidates.map((item) => [item.start, item.end])
  // 4) 其余按空白/标点切出的裸路径 token（超过 240 字的长 token 不可能是路径，直接跳过）。
  for (const match of rest.matchAll(TOKEN_RE)) {
    if (covered.some(([start, end]) => match.index >= start && match.index < end)) continue
    const token = match[0].replace(/^[\-*•·●▪]+/u, '').replace(/[.。，；,;:：!?！？]+$/u, '')
    if (!token || token.length > 240) continue
    if (!BARE_DELIVERABLE_RE.test(token)) continue
    const offset = match[0].length - token.length
    candidates.push({ index: match.index, start: match.index + offset, end: match.index + match[0].length, raw: token })
  }
  candidates.sort((a, b) => a.index - b.index)
  return candidates
}

/**
 * 从最终回答里提取交付文件路径（pptx/xlsx/docx/pdf/图片/数据等；不含脚本源码）。
 * 相对路径原样保留，绝对路径尽量收敛到工作区内的相对路径（output/... 等）。
 */
export function extractDeliverables(text, { max = REWORK_LIMITS.ledgerFiles, chars = 160 } = {}) {
  const source = stripHiddenReasoning(text)
  if (!source) return []
  const candidates = findDeliverableCandidates(source)
  const cap = Math.max(1, safeInt(max, 1))
  const seen = new Set()
  const files = []
  for (const candidate of candidates) {
    const path = normalizeDeliverablePath(candidate.raw)
    if (!path) continue
    const key = path.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    files.push(clip(path, chars))
    if (files.length >= cap) break
  }
  return files
}

/** 把文本里已识别的交付文件路径替换成等长空白（保留位置），用于验收点/反馈的关键词比对。 */
function blankDeliverableMentions(text) {
  const source = String(text || '')
  const candidates = findDeliverableCandidates(source)
  if (!candidates.length) return source
  let out = source
  for (const candidate of [...candidates].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, candidate.start)}${' '.repeat(candidate.end - candidate.start)}${out.slice(candidate.end)}`
  }
  return out
}

function feedbackMentionsFile(feedback, path) {
  const fb = String(feedback || '').toLowerCase().replace(/\\/gu, '/')
  if (!fb) return false
  const normalized = normalizeDeliverablePath(path).toLowerCase()
  const base = normalized.split('/').at(-1) || ''
  const stem = base.replace(/\.[^.]+$/u, '')
  const keys = new Set([normalized, base])
  if (stem.length >= 3) keys.add(stem)
  for (const key of keys) {
    if (key.length >= 3 && fb.includes(key)) return true
  }
  return false
}

/** 根据失败反馈推断哪些文件需要修复：先看文件名/路径/主干，其次看文件格式别名。 */
function inferredFixPaths(files, feedback) {
  const fix = new Set()
  const fb = String(feedback || '')
  if (!fb.trim()) return fix
  for (const file of files) {
    if (feedbackMentionsFile(fb, file.path)) fix.add(file.path.toLowerCase())
  }
  if (fix.size) return fix
  const fbFormats = formatTokens(fb)
  if (!fbFormats.size) return fix
  for (const file of files) {
    const tokens = formatTokens(file.path)
    for (const token of tokens) {
      if (fbFormats.has(token)) {
        fix.add(file.path.toLowerCase())
        break
      }
    }
  }
  return fix
}

/** 一个验收点是否被失败反馈点到：格式别名 / 文件名 / ASCII 关键词 / 中文双字词。 */
function matchPoint(point, feedback, o) {
  const fb = String(feedback || '')
  const fbFormats = formatTokens(fb)
  // 反馈里如果只是点名文件（「销售报告.pptx 打不开」），先去掉文件名再做内容关键词匹配，
  // 避免文件名里的「销售」误伤另一个关于「销售数据图表」的验收点。
  const fbTerms = blankDeliverableMentions(fb)
  const fbLower = fbTerms.toLowerCase()
  const hits = []
  for (const path of extractDeliverables(point, { max: 6, chars: 160 })) {
    if (feedbackMentionsFile(fb, path)) hits.push(`file:${path}`)
  }
  for (const token of formatTokens(point)) {
    if (fbFormats.has(token)) hits.push(`format:${token}`)
  }
  const stripped = blankDeliverableMentions(String(point || ''))
  for (const raw of stripped.match(/[A-Za-z0-9][A-Za-z0-9._%\-]*/gu) || []) {
    const token = raw.toLowerCase().replace(/[._%\-]+$/u, '')
    if (token.length < 2 || ASCII_STOPWORDS.has(token)) continue
    if (fbLower.includes(token)) hits.push(token)
  }
  const bigrams = new Set()
  for (const run of stripped.match(/[\u3400-\u9fff]+/gu) || []) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const bg = run.slice(i, i + 2)
      if (!GENERIC_BIGRAMS.has(bg)) bigrams.add(bg)
    }
  }
  for (const bg of bigrams) {
    if (fbTerms.includes(bg)) hits.push(bg)
  }
  if (!hits.length) {
    const compactPoint = stripped.replace(/[\s，。；、,.;:：!?！？（）()【】\[\]「」『』《》“”"'`]/gu, '')
    const compactFb = fbTerms.replace(/[\s，。；、,.;:：!?！？（）()【】\[\]「」『』《》“”"'`]/gu, '')
    if (compactPoint.length >= 2 && compactFb.includes(compactPoint)) hits.push(compactPoint)
  }
  return [...new Set(hits)]
}

/**
 * 推断验收点的通过 / 失败状态：
 * - failed：失败反馈明确点到了该验收点（关键词 / 文件名 / 格式别名）；
 * - passed：反馈点到了别的验收点，但没提这一条（推断为已通过，默认保留）；
 * - unknown：反馈没有逐条对应验收点（或没有反馈），无法判断，仅供对照。
 * 推断仅供参考，提示词里会注明「以反馈原文为准」。
 */
export function inferAcceptancePoints(task, feedback, limits = REWORK_LIMITS) {
  const o = resolveLimits(limits)
  const points = splitAcceptancePoints(task, o)
  if (!points.length) return []
  const fb = typeof feedback === 'string' ? feedback : ''
  if (!fb.trim()) return points.map((text, index) => ({ index, text, status: 'unknown', hits: [] }))
  const analyzed = points.map((text, index) => ({ index, text, hits: matchPoint(text, fb, o) }))
  const anyFailed = analyzed.some((item) => item.hits.length > 0)
  return analyzed.map((item) => ({
    ...item,
    status: item.hits.length ? 'failed' : anyFailed ? 'passed' : 'unknown',
  }))
}

/** 把 task / 台账输入统一成 { files, workProgress }，不修改入参。 */
export function normalizeWorkLedger(taskOrLedger, limits = REWORK_LIMITS) {
  const o = resolveLimits(limits)
  const source = taskOrLedger && typeof taskOrLedger === 'object' ? taskOrLedger : {}
  const rawFiles = Array.isArray(source.files) ? source.files : []
  const rawProgress = Array.isArray(source.workProgress) ? source.workProgress : []
  const files = []
  const seen = new Set()
  for (const item of rawFiles) {
    const raw = typeof item === 'string' ? { path: item } : (item && typeof item === 'object' ? item : null)
    if (!raw) continue
    const rawPath = typeof raw.path === 'string' ? raw.path : (typeof raw.file === 'string' ? raw.file : (typeof raw.name === 'string' ? raw.name : ''))
    const path = clip(normalizeDeliverablePath(rawPath), o.fileChars)
    if (!path || seen.has(path.toLowerCase())) continue
    seen.add(path.toLowerCase())
    const firstAttempt = Math.max(1, safeInt(raw.firstAttempt ?? raw.attempt ?? 1, 1))
    const lastAttempt = Math.max(firstAttempt, safeInt(raw.lastAttempt ?? raw.attempt ?? firstAttempt, firstAttempt))
    files.push({
      path,
      status: FILE_STATUSES.has(raw.status) ? raw.status : 'pending',
      attempts: Math.max(1, safeInt(raw.attempts, lastAttempt - firstAttempt + 1)),
      firstAttempt,
      lastAttempt,
      note: clip(typeof raw.note === 'string' ? raw.note : '', o.ledgerNoteChars),
    })
    if (files.length >= o.ledgerFiles) break
  }
  const byAttempt = new Map()
  for (const item of rawProgress) {
    if (!item || typeof item !== 'object') continue
    const attempt = Math.max(1, safeInt(item.attempt, 1))
    byAttempt.set(attempt, {
      attempt,
      at: safeInt(item.at, 0),
      ok: item.ok === true,
      pass: item.pass === true ? true : item.pass === false ? false : null,
      feedback: clip(typeof item.feedback === 'string' ? item.feedback : '', o.feedbackChars),
      files: Array.isArray(item.files)
        ? item.files.filter((entry) => typeof entry === 'string' && entry.trim()).slice(0, o.ledgerFiles).map((entry) => clip(normalizeDeliverablePath(entry), o.fileChars))
        : [],
      summary: clip(typeof item.summary === 'string' ? item.summary : '', o.ledgerSummaryChars),
    })
  }
  const workProgress = [...byAttempt.values()].sort((a, b) => a.attempt - b.attempt).slice(-o.ledgerEntries)
  return { files, workProgress }
}

function summarizeText(text, limit) {
  return clip(String(text || '').replace(/\s+/gu, ' ').trim(), limit)
}

/** 按优先级取第一段非空反馈：显式参数 → 上次裁决 → task.feedback。 */
function pickFeedback(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

function attemptNumberFrom(ledger, task, explicit) {
  const given = safeInt(explicit, 0)
  if (given > 0) return given
  const taskAttempts = safeInt(task && task.attempts, 0)
  if (taskAttempts > 0) return taskAttempts
  const latest = ledger.workProgress.at(-1)?.attempt || 0
  return latest + 1
}

/**
 * 记录一次 worker 执行尝试（纯函数）：更新文件台账与进度条目。
 * 入参可以是 task 或 { files, workProgress }；返回新的 { files, workProgress }。
 * info: { task?, attempt?, ok, text, at?, feedback?, limits? }
 */
export function recordAttemptLedger(ledgerOrTask, info = {}) {
  const o = resolveLimits(info.limits)
  const ledger = normalizeWorkLedger(ledgerOrTask, o)
  const task = info.task && typeof info.task === 'object' ? info.task : (ledgerOrTask && typeof ledgerOrTask === 'object' ? ledgerOrTask : null)
  const text = stripHiddenReasoning(info.text ?? (task && typeof task.text === 'string' ? task.text : ''))
  const attempt = attemptNumberFrom(ledger, task, info.attempt)
  const ok = info.ok === undefined ? true : info.ok === true
  const extracted = extractDeliverables(text, { max: o.ledgerFiles, chars: o.fileChars })
  const files = ledger.files.map((file) => ({ ...file }))
  const index = new Map(files.map((file, i) => [file.path.toLowerCase(), i]))
  for (const path of extracted) {
    const key = path.toLowerCase()
    if (index.has(key)) {
      const file = files[index.get(key)]
      const sameAttempt = file.lastAttempt === attempt
      files[index.get(key)] = {
        ...file,
        status: 'pending',
        lastAttempt: attempt,
        attempts: file.attempts + (sameAttempt ? 0 : 1),
        firstAttempt: file.firstAttempt || attempt,
      }
    } else {
      index.set(key, files.length)
      files.push({ path, status: 'pending', attempts: 1, firstAttempt: attempt, lastAttempt: attempt, note: '' })
    }
  }
  let capped = files
  if (files.length > o.ledgerFiles) {
    capped = files
      .map((file, i) => ({ file, i }))
      .sort((a, b) => (b.file.lastAttempt - a.file.lastAttempt) || (a.i - b.i))
      .slice(0, o.ledgerFiles)
      .sort((a, b) => a.i - b.i)
      .map((entry) => entry.file)
  }
  const progress = ledger.workProgress
    .filter((entry) => entry.attempt !== attempt)
    .concat([{
      attempt,
      at: safeInt(info.at, 0),
      ok,
      pass: info.pass === true ? true : info.pass === false ? false : null,
      feedback: clip(typeof info.feedback === 'string' ? info.feedback : '', o.feedbackChars),
      files: extracted,
      summary: summarizeText(text, o.ledgerSummaryChars),
    }])
    .sort((a, b) => a.attempt - b.attempt)
    .slice(-o.ledgerEntries)
  return { files: capped, workProgress: progress }
}

/**
 * 记录一次验收裁决（纯函数）：更新进度条目的 pass/feedback，并标记文件状态。
 * 通过 → 所有文件「保留」；未通过 → 反馈点名的文件 / 对应格式的文件「需修复」，
 * 其余本次交付或待核对文件「保留」（反馈没指出问题，不要重做）。
 * info: { task?, attempt?, pass, feedback, at?, limits? }
 */
export function recordVerdictLedger(ledgerOrTask, info = {}) {
  const o = resolveLimits(info.limits)
  const ledger = normalizeWorkLedger(ledgerOrTask, o)
  const task = info.task && typeof info.task === 'object' ? info.task : (ledgerOrTask && typeof ledgerOrTask === 'object' ? ledgerOrTask : null)
  const feedback = clip(typeof info.feedback === 'string' ? info.feedback : '', o.feedbackChars)
  const latest = ledger.workProgress.at(-1)?.attempt || 0
  const attempt = Math.max(1, safeInt(info.attempt, 0) || safeInt(task && task.attempts, 0) || latest || 1)
  const pass = info.pass === true
  const progress = ledger.workProgress.map((entry) => ({ ...entry }))
  const existing = progress.find((entry) => entry.attempt === attempt)
  if (existing) {
    existing.pass = pass
    existing.feedback = feedback
    if (info.at !== undefined) existing.at = safeInt(info.at, existing.at)
  } else {
    progress.push({
      attempt,
      at: safeInt(info.at, 0),
      ok: true,
      pass,
      feedback,
      files: [],
      summary: '',
    })
    progress.sort((a, b) => a.attempt - b.attempt)
  }
  const trimmedProgress = progress.slice(-o.ledgerEntries)
  const files = ledger.files.map((file) => ({ ...file }))
  if (pass) {
    for (const file of files) {
      if (file.lastAttempt <= attempt) {
        file.status = 'keep'
        file.note = ''
      }
    }
  } else {
    const fixPaths = inferredFixPaths(files, feedback)
    for (const file of files) {
      if (fixPaths.has(file.path.toLowerCase())) {
        file.status = 'fix'
        file.note = '上次反馈提及'
      } else if (file.status === 'pending') {
        file.status = 'keep'
        file.note = ''
      }
    }
  }
  return { files, workProgress: trimmedProgress }
}

/** 记录尝试并返回新的 task 对象（不修改入参）：task.files / task.workProgress 一并更新。 */
export function recordAttemptOnTask(task, info = {}) {
  const base = task && typeof task === 'object' ? task : {}
  const ledger = recordAttemptLedger(base, { ...info, task: base })
  return { ...base, files: ledger.files, workProgress: ledger.workProgress }
}

/** 记录裁决并返回新的 task 对象（不修改入参）。 */
export function recordVerdictOnTask(task, info = {}) {
  const base = task && typeof task === 'object' ? task : {}
  const ledger = recordVerdictLedger(base, { ...info, task: base })
  return { ...base, files: ledger.files, workProgress: ledger.workProgress }
}

/**
 * 合并 task 台账与 previous.text 里提取的交付文件，并按失败反馈标注 fix/keep。
 * 返回的每个元素：{ path, status, attempts, firstAttempt, lastAttempt, note }。
 */
function priorLedgerFiles(taskOrLedger, previous, feedback, o) {
  const ledger = normalizeWorkLedger(taskOrLedger, o)
  const files = ledger.files.map((file) => ({ ...file }))
  const prevOk = previous && typeof previous === 'object' && previous.ok === true
  const fromText = prevOk
    ? extractDeliverables(previous.text, { max: o.ledgerFiles, chars: o.fileChars })
    : []
  for (const path of fromText) {
    if (files.some((file) => file.path.toLowerCase() === path.toLowerCase())) continue
    files.push({ path, status: 'pending', attempts: 1, firstAttempt: 1, lastAttempt: 1, note: '' })
  }
  const fix = inferredFixPaths(files, feedback)
  for (const file of files) {
    if (fix.has(file.path.toLowerCase())) {
      file.status = 'fix'
      file.note = '上次反馈提及'
    } else if (file.status === 'pending' && String(feedback || '').trim()) {
      file.status = 'keep'
    }
  }
  return files
}

function formatLedgerLines(files, o) {
  if (!files.length) return ''
  const lines = files.slice(0, o.promptFiles).map((file) => `- ${clip(file.path, o.fileChars)}｜${FILE_STATUS_LABELS[file.status] || '待核对'}`)
  if (files.length > o.promptFiles) lines.push(`- ……另有 ${files.length - o.promptFiles} 个文件未列出（见任务记录或工作区）`)
  return `上次交付文件记录（以工作区实际文件与工具核对为准）：\n${lines.join('\n')}`
}

/** 格式化文件台账（可直接放进提示词）；无文件时返回空串。 */
export function formatFileLedger(taskOrLedger, options = {}) {
  const o = resolveLimits(options.limits)
  const feedback = typeof options.feedback === 'string' ? options.feedback : ''
  const previous = options.previous && typeof options.previous === 'object' ? options.previous : null
  const files = priorLedgerFiles(taskOrLedger, previous, feedback, o)
  return formatLedgerLines(files, o)
}

function excerptForBudget(text, budget, tailChars) {
  if (!text) return ''
  if (text.length <= budget) return text
  if (budget <= OMIT_MARK.length + 12) return text.slice(0, Math.max(0, budget))
  const tail = Math.min(Math.max(10, safeInt(tailChars, 400)), Math.max(10, Math.floor(budget / 4)))
  const head = Math.max(0, budget - tail - OMIT_MARK.length)
  return `${text.slice(0, head).trimEnd()}${OMIT_MARK}${text.slice(text.length - tail).trimStart()}`.slice(0, budget)
}

function binaryFormatNote(format, files) {
  const normalized = normalizeFormat(format)
  const paths = files.map((file) => file.path.toLowerCase())
  if (normalized === 'pptx' || paths.some((path) => /\.pptx?$/u.test(path))) {
    return 'PPTX 是二进制压缩文件，不要用 grep 搜索正文；按反馈修改后用工具核对文件大小、页数、比例、关键文字和图表等实测值。'
  }
  if (normalized === 'xlsx' || paths.some((path) => /\.xlsx?$/u.test(path))) {
    return 'XLSX 是二进制压缩文件，不要用 grep 搜索正文；按反馈修改后用工具核对文件大小、工作表、行列数、关键数值与公式等实测值。'
  }
  return ''
}

function buildReworkRules({ fileTask, format, files, hasText, hasFiles }) {
  const lines = ['【本次返工要求】']
  if (hasText) {
    lines.push('1. 只修复「需修复」的验收点和验收反馈指出的问题；反馈未指出、上次已通过的部分必须保留，不要重写全文或整套重做。')
  } else {
    lines.push('1. 按验收反馈逐条修复，并逐条满足验收标准；不要因为返工就省略原本已满足的内容。')
  }
  lines.push('2. 反馈与「保留」项冲突时，以反馈原文为准；没有要求改的地方不要顺手改动。')
  if (fileTask) {
    lines.push(hasFiles
      ? '3. 文件任务：交付成品在工作区。先检查上次已生成的文件，在原文件上修改；只重新生成失败项，保留其余文件名、目录与内容，不要只在回答里声称已修改。'
      : '3. 文件任务：请用工具把成品实际写入工作区；工作区已有可复用文件时在原文件上继续，不要另起一套。完成后用工具确认交付文件存在且大小大于 0。')
    lines.push('4. 最终回答用相对路径列出全部交付物（含未改动的），并简短说明这次改了哪些点、保留了哪些；不要只贴绝对路径或过程推理。')
    const binary = binaryFormatNote(format, files)
    if (binary) lines.push(`5. ${binary}`)
  } else {
    lines.push('3. 文本任务：在上次产出基础上局部改写，保留原有结构、结论、数据和已通过内容；最终回答仍需是完整可验收的成品（不是 diff），但只在失败点处改动。')
    lines.push('4. 最终回答简短说明这次改了哪些点、保留了哪些；不要复述内部推理或整段旧内容。')
  }
  return lines.join('\n')
}

/**
 * 返工提示块（有界）：上次产出摘要 + 交付文件记录 + 验收点通过/失败推断 +
 * 反馈原文 + 增量修改要求。首轮（没有 previous 且没有 feedback）返回空串。
 *
 * @param {{ task?: object, previous?: { ok?: boolean, text?: string }, feedback?: string,
 *           previousVerdict?: { pass?: boolean, feedback?: string }, previousAttempt?: number,
 *           limits?: object }} options
 */
export function buildPriorAttemptBlock(options = {}) {
  const o = resolveLimits(options.limits)
  const task = options.task && typeof options.task === 'object' ? options.task : {}
  const previousVerdict = options.previousVerdict && typeof options.previousVerdict === 'object' ? options.previousVerdict : null
  const previous = options.previous && typeof options.previous === 'object' ? options.previous : null
  const prevOk = previous?.ok === true
  // 只读取 previous.text；previous.reasoning 等内部字段一律不碰。
  const prevText = prevOk ? stripHiddenReasoning(previous.text) : ''
  const feedback = clip(pickFeedback(options.feedback, previousVerdict?.feedback, task.feedback), o.feedbackChars)
  const hasFeedback = feedback.length > 0
  const hasText = prevText.length > 0
  if (!hasFeedback && !hasText) return ''
  const fileTask = task.deliverable === 'file'
  const format = normalizeFormat(task.format)
  const files = priorLedgerFiles(task, prevOk ? previous : null, feedback, o)
  const hasFiles = files.length > 0
  const prevAttempt = Math.max(0, safeInt(options.previousAttempt ?? (safeInt(task.attempts, 0) - 1), 0))
  const attemptLabel = prevAttempt > 0 ? `第 ${prevAttempt} 次尝试` : '上一次尝试'

  const pre = ['【返工｜基于上次产出做增量修改，不要从零重做】']
  if (hasFeedback) pre.push(`主管验收未通过，请按反馈返工：\n${feedback}`)
  else pre.push('本次没有新的失败反馈：请对照验收标准，在上次产出上做增量修改，只修未达标项。')
  if (!hasText) {
    pre.push('上次没有留下可复用的最终回答（可能上游失败或输出为空）。请按验收反馈重新完成；工作区已有文件时先检查并在原文件上继续，不要重复生成。')
  }

  const post = []
  if (hasFeedback) {
    const pts = inferAcceptancePoints(task, feedback, o)
    if (pts.length) {
      const failed = pts.filter((item) => item.status === 'failed')
      const passed = pts.filter((item) => item.status === 'passed')
      const unknown = pts.filter((item) => item.status === 'unknown')
      const lines = []
      if (failed.length) {
        lines.push('上次失败点（本次必须逐条修复）：', ...failed.map((item) => `- [需修复] ${item.text}`))
      }
      if (passed.length) {
        lines.push('上次反馈未指出问题的验收点（默认视为已通过，本次必须保留、不要重做）：', ...passed.map((item) => `- [保留·勿重做] ${item.text}`))
      }
      if (unknown.length) {
        lines.push('待核对的验收点（失败反馈未逐条对应，仅供对照，以反馈原文为准）：', ...unknown.map((item) => `- [待核对] ${item.text}`))
        if (!failed.length) lines.push('提示：反馈未逐条对应验收点，请先按反馈原文修复；未被反馈提及的部分保持原样，不要整篇重做。')
      }
      post.push(`验收点核对（根据验收标准与上次失败反馈推断，以反馈原文为准）：\n${lines.join('\n')}`)
    }
  }
  if (hasFiles) post.push(formatLedgerLines(files, o))
  post.push(buildReworkRules({ fileTask, format, files, hasText, hasFiles }))

  const core = [...pre, ...post].join('\n\n')
  let priorSection = ''
  if (hasText) {
    const cap = fileTask ? o.priorFileTextChars : o.priorTextChars
    let header = `上次产出（${attemptLabel}的最终回答，共 ${prevText.length} 字，不含内部推理）：`
    const budget = Math.min(cap, o.blockChars - core.length - header.length - 20)
    const excerpt = budget >= o.minPriorChars ? excerptForBudget(prevText, budget, o.priorTailChars) : ''
    if (excerpt) {
      if (excerpt.length < prevText.length) {
        header = `上次产出（${attemptLabel}的最终回答，共 ${prevText.length} 字，以下为节选，不含内部推理）：`
      }
      priorSection = `${header}\n<<<\n${excerpt}\n>>>`
    } else {
      const note = '（上次产出较长，受长度限制未附正文；请直接查看工作区成品并依据反馈修改。）'
      if (core.length + note.length + 2 <= o.blockChars) priorSection = note
    }
  }
  const out = [...pre, priorSection, ...post].filter(Boolean).join('\n\n')
  return out.length > o.blockChars ? `${out.slice(0, Math.max(0, o.blockChars - 1))}…` : out
}

/**
 * 增量返工提示：把 buildPriorAttemptBlock 追加在已有 worker 提示词之后。
 * 传入 basePrompt 时返回 basePrompt + 块；不传时等价于 buildPriorAttemptBlock。
 * 首轮（没有 previous 且没有 feedback）原样返回 basePrompt。
 */
export function buildIncrementalReworkPrompt(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const { basePrompt = '', ...rest } = opts
  const base = typeof basePrompt === 'string' ? basePrompt : ''
  const block = buildPriorAttemptBlock(rest)
  if (!block) return base
  if (!base.trim()) return block
  return `${base.replace(/\s+$/u, '')}\n\n${block}`
}

/** 语义别名：appendIncrementalReworkPrompt(basePrompt, { task, previous, feedback, ... })。 */
export function appendIncrementalReworkPrompt(basePrompt, options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  return buildIncrementalReworkPrompt({ ...opts, basePrompt })
}

function comparableLines(text) {
  return String(text || '')
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .filter(Boolean)
}

function normalizeComparable(text) {
  return comparableLines(text).join('\n')
}

function addedLines(previousText, currentText, maxLines) {
  const previousSet = new Set(comparableLines(previousText))
  const seen = new Set()
  const out = []
  for (const line of comparableLines(currentText)) {
    if (previousSet.has(line) || seen.has(line)) continue
    seen.add(line)
    out.push(line)
    if (out.length >= maxLines) break
  }
  return out
}

/**
 * 增量复验提示（有界）：告诉 verifier 上次裁决/失败反馈、上次失败点与已通过点，
 * 以及本次变化证据（新文件、新增/变化的表述），只复核失败点与变化，不重验未改动部分。
 * 首次验收（没有失败裁决且没有 feedback）返回空串。
 *
 * @param {{ task?: object, previousVerdict?: { pass?: boolean, feedback?: string },
 *           feedback?: string, previous?: { ok?: boolean, text?: string },
 *           current?: { ok?: boolean, text?: string }, attempt?: number, limits?: object }} options
 */
export function buildIncrementalVerifyHint(options = {}) {
  const o = resolveLimits(options.limits)
  const task = options.task && typeof options.task === 'object' ? options.task : {}
  const previousVerdict = options.previousVerdict && typeof options.previousVerdict === 'object' ? options.previousVerdict : null
  const feedback = clip(pickFeedback(options.feedback, previousVerdict?.feedback, task.feedback), o.verifyFeedbackChars)
  const failedBefore = previousVerdict ? previousVerdict.pass === false : Boolean(feedback)
  if (!failedBefore) return ''
  const fileTask = task.deliverable === 'file'
  const previousArg = options.previous && typeof options.previous === 'object' ? options.previous : null
  const previous = previousArg && previousArg.ok === true ? previousArg : null
  const current = options.current && typeof options.current === 'object' && options.current.ok === true ? options.current : null
  const prevText = previous ? stripHiddenReasoning(previous.text) : ''
  const curText = current ? stripHiddenReasoning(current.text) : ''
  const attempt = Math.max(0, safeInt(options.attempt ?? task.attempts ?? 0, 0))
  const sections = ['【增量复验｜只复核上次失败点与本次变化证据】']

  const verdictLines = [`- 上次裁决：未通过${attempt > 1 ? `（本次是第 ${attempt} 次尝试的返工产出）` : ''}`]
  verdictLines.push(`- 上次失败反馈：${feedback || '（未说明，按验收标准复核本次改动）'}`)
  sections.push(verdictLines.join('\n'))

  const pointLimits = { ...o, pointChars: o.verifyPointChars, maxPoints: o.verifyMaxPoints }
  const pts = inferAcceptancePoints(task, feedback, pointLimits)
  if (pts.length) {
    const failedPts = pts.filter((item) => item.status === 'failed')
    const keptPts = pts.filter((item) => item.status === 'passed')
    const unknownPts = pts.filter((item) => item.status === 'unknown')
    if (failedPts.length) {
      sections.push(['上次失败点（逐条核对本次是否已修复；仍未修复即不通过）：', ...failedPts.map((item) => `- ${item.text}`)].join('\n'))
    }
    if (keptPts.length) {
      sections.push(['上次未指出问题（默认已通过；除非本次改动删改/破坏了它们，否则不必重验、不得据此判不通过）：', ...keptPts.map((item) => `- ${item.text}`)].join('\n'))
    }
    if (unknownPts.length && !failedPts.length) {
      sections.push(['失败反馈未逐条对应验收点：以反馈原文为准逐条核对，其余部分保持原样，不要因未提及的细节判不通过。', ...unknownPts.map((item) => `- ${item.text}`)].join('\n'))
    }
  }

  const evidence = []
  let budget = Math.max(0, safeInt(o.verifyChangedChars, 0))
  const pushEvidence = (label, items) => {
    if (!items.length || budget <= 0) return
    const shown = []
    for (const item of items) {
      if (budget <= 0 || shown.length >= o.verifyChangedLines) break
      const text = clip(item, Math.min(o.verifyLineChars, budget))
      if (!text) continue
      shown.push(`  - ${text}`)
      budget -= text.length + 6
    }
    if (shown.length) evidence.push(`${label}\n${shown.join('\n')}`)
  }
  // 交付文件台账里的 fix 文件不依赖 previous/current 文本，单独列出。
  const prevFiles = prevText ? extractDeliverables(prevText, { max: o.ledgerFiles, chars: o.fileChars }) : []
  const curFiles = curText ? extractDeliverables(curText, { max: o.ledgerFiles, chars: o.fileChars }) : []
  const prevKeys = new Set(prevFiles.map((path) => path.toLowerCase()))
  // 没有提供上次产出时不能声称某文件是「新出现」的：只有确实拿到上次文本才做差集。
  const newFiles = previous ? curFiles.filter((path) => !prevKeys.has(path.toLowerCase())) : []
  const ledgerFixFiles = normalizeWorkLedger(task, o).files.filter((file) => file.status === 'fix').map((file) => file.path)
  if (newFiles.length) pushEvidence('本次新出现的交付文件：', newFiles)
  if (ledgerFixFiles.length) pushEvidence('上次反馈指向、需要重点复核的文件：', ledgerFixFiles)
  if (previousArg || current) {
    if (prevText && curText) {
      if (normalizeComparable(prevText) === normalizeComparable(curText)) {
        evidence.push('本次最终回答与上次相同（未检测到文字改动）：请重点判断上次失败点是否仍未修复。')
      } else {
        evidence.push(`本次最终回答有改动（上次 ${prevText.length} 字 → 本次 ${curText.length} 字）。`)
        const added = addedLines(prevText, curText, o.verifyChangedLines)
        if (added.length) pushEvidence('本次新增/变化的表述节选（只核对与失败点相关的部分）：', added)
      }
    } else if (curText && previous) {
      evidence.push('上次产出没有可用的最终文本（可能为空）：请按失败点核对本次产出。')
    } else if (curText && previousArg) {
      evidence.push('本次有新的最终产出（上次没有可用的最终产出）：请按失败点核对本次产出。')
    } else if (curText) {
      evidence.push('未提供上次产出文本，无法对比本次变化：请直接依据本次产出与上次失败反馈复核。')
    } else if (current && !curText) {
      evidence.push('本次最终回答为空：请结合工作区实际文件与工具结果核实失败点是否修复。')
    }
  }
  if (!evidence.length) {
    evidence.push('没有可用的上次/本次产出文本对比：请直接依据本次产出与上次失败点复核，不要求重验未改动且上次已通过的内容。')
  }
  sections.push(['本次变化证据（只把这些当作复验重点；上次已通过且未改动的部分不再逐条重验）：', ...evidence].join('\n'))

  const rules = ['【复验口径】']
  rules.push('1. 以本次返工后的新产出为准，只判断两件事：上次失败点是否已修复；本次改动是否引入新问题或删掉已通过内容。')
  rules.push('2. 上次已通过且本次未改动的部分不再作为 fail 理由；不要重复挑错，也不要追加验收标准之外的新要求。')
  if (fileTask) {
    rules.push('3. 文件任务：用工具核对本次改动后的实际文件（存在、大小 > 0、页数/工作表/关键内容等实测证据）；PPTX/XLSX 是二进制压缩文件，不要用 grep 读正文，也不要因无法 grep 判不通过。未改动且上次未指出问题的文件不要求逐页重验。')
  } else {
    rules.push('3. 文本任务：重点核对新回答中针对失败点的改动；未改动且上次未指出问题的内容不重复挑错。')
  }
  rules.push('4. 仍只输出原 JSON 裁决格式（verdicts 只含当前 taskId）。')
  sections.push(rules.join('\n'))

  const out = sections.filter(Boolean).join('\n\n')
  return out.length > o.verifyHintChars ? `${out.slice(0, Math.max(0, o.verifyHintChars - 1))}…` : out
}
