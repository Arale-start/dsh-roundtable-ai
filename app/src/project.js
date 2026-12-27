// 项目组模式（主管调度）：主管拆任务 → worker 并行执行、逐任务流水线验收/返工 →
// 主管汇总裁决。成员上游失败后不等待重试：立即改派给空闲的未失败成员，没有空闲
// 成员则由主管接管；失败成员不再接任务。只有主管也失败（没有可继续执行/验收/
// 汇总的人）才中止；用户可随时停止本轮。
//
// 和圆桌不同，这里有一个固定拓扑：一个 lead + 若干 worker。谁来演这些位置
// 由座位决定，每个座位绑定的成员卡只改变它的身份和产出规范，不改变拓扑。
//
// 事件（SSE）：
//   project-start   {lead, workers}
//   plan-delta      {text}                    主管规划/拆解的流式原文
//   plan-context    {context, usage}          主管规划请求的实时上下文
//   project-plan    {tasks:[{id,title,workerId,workerLabel,...,format?}], fallback?}
//   project-question {gate:{id,questions}}  （重大澄清门，流会在这里结束）
//   project-direct-delta {text}               兜底直答的流式正文
//   project-direct-context {context}          兜底直答请求的实时上下文
//   project-direct  {text, ok, error?, usage, context}  最终直答结果
//   tool-call       {phase, taskId?, toolCallId, name, category, summary, arguments}
//   tool-result     {phase, taskId?, toolCallId, name, category, summary, arguments, ok, error, text, ms}
//   reasoning-delta {phase, taskId?, text}   模型的思考/推理流
//   task-start      {taskId, workerId, workerLabel, workerModel, workerColor, attempt, retry}
//   task-delta      {taskId, text}
//   task-context    {taskId, context, iteration}  （本次请求的实时上下文占用）
//   task-done       {taskId, result}
//   task-reassign   {taskId, fromWorkerId, fromWorkerLabel, toWorkerId, toWorkerLabel,
//                    toWorkerModel, toWorkerColor, actor:'supervisor'|'lead', reason, attempt, failedMembers}
//   member-failed   {workerId, label, model, taskId, error, errorKind, failedMembers}
//   verify-start    {round, taskId}           逐项验收，可并行返回
//   verify-context  {taskId, context, usage}
//   verify-done     {verdicts:[该任务的一条裁决], usage, taskId, round}
//   task-rework     {taskId, feedback, round} 验收未通过后立即返工
//   synthesis-start {leadId}
//   synthesis-delta {text}
//   synthesis-context {context}                （最终汇总请求的实时上下文）
//   synthesis-done  {result}
//   project-aborted {report, failure, failures, failedMembers, stopped, leadId, leadLabel, leadModel, usage}
//   all-done        {mode:'project', aborted?, stopped?}
//   failed          {error}

import { callProvider } from './chat.js'
import { userContent } from './roundtable.js'
import { streamProvider } from './stream.js'
import { selectProviders } from './roster.js'
import { pickSkills, resolveCardSkills, skillsByIds, skillsPromptBlock } from './skills.js'
import { memoryPromptBlock } from './memory.js'
import { workerMemoryBlock, verifierMemoryBlock, synthesisMemoryBlock, extractProjectFiles } from './project-memory.js'
import { buildPriorAttemptBlock, buildIncrementalVerifyHint } from './rework.js'
import { preflightPptxDeliverables, formatPptxPreflight } from './pptx-preflight.js'
import { takeGuidance as takeSteeringGuidance, guidancePromptBlock } from './steering.js'
import { createToolEventReporter } from './tool-events.js'
import { looksLikeRawToolMarkup } from '../public/tool-markup.js'

export const PROJECT_LIMITS = Object.freeze({
  maxTasks: 5,
  /** 未通过的任务最多返工几次（不含初次执行）。1 = 失败任务最多执行 2 次。 */
  maxReworks: 1,
  /** 同一批并行执行的任务数上限；与 maxTasks 对齐，尽量把所有可执行任务同时跑起来。 */
  maxConcurrency: 5,
  /** 主管只读初验并发上限，限流时降回 1。 */
  maxReviews: 2,
})

/** How much of the conversation the supervisor and workers get to see. */
export const PROJECT_CONTEXT = Object.freeze({
  maxHistoryRounds: 6,
  maxHistoryChars: 24_000,
  maxQuestionChars: 40_000,
  maxConfirmedChars: 43_020, // question + clarification answers and truncation note
  maxWorkerChars: 3_000,
})

function clip(value, limit) {
  const text = typeof value === 'string' ? value : ''
  return text.length > limit ? `${text.slice(0, limit)}\n（内容已截断）` : text
}

/** Keep the larger request context; tool finalize hops can be smaller. */
function pickContext(current, next) {
  if (!current) return next || null
  if (!next) return current
  return (Number(next.total) || 0) >= (Number(current.total) || 0) ? next : current
}

/** 任务可选的交付格式（只接受这个集合；模型给了别的值就丢弃，交给默认规则兜底）。 */
export const TASK_FORMATS = Object.freeze(['pptx', 'docx', 'xlsx', 'pdf', 'html', 'md', 'txt', 'csv', 'png', 'other'])

const TASK_FORMAT_SET = new Set(TASK_FORMATS)

const FORMAT_LABELS = Object.freeze({
  pptx: 'PPT（pptx）',
  docx: 'Word（docx）',
  xlsx: 'Excel（xlsx）',
  pdf: 'PDF（pdf）',
  html: 'HTML（html）',
  md: 'Markdown（md）',
  txt: '纯文本（txt）',
  csv: 'CSV（csv）',
  png: '图片（png）',
  other: '任务指定格式（other）',
})

/**
 * 规范化 format：去空白、转小写、去掉前导点，只保留合法集合内的值；
 * 其他值一律丢弃（返回空串），不会透传给 worker/提示词。
 */
export function normalizeTaskFormat(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase().replace(/^\./, '') : ''
  return TASK_FORMAT_SET.has(raw) ? raw : ''
}

/** 面向提示词的格式名称，例如 pptx → PPT（pptx）。 */
export function formatDeliveryLabel(value) {
  const format = normalizeTaskFormat(value)
  return format ? FORMAT_LABELS[format] : ''
}

/** 交付格式总规则：计划、验收、worker、汇总共用同一口径。 */
const FORMAT_PRIORITY_RULE = '用户指定格式优先；图表/数据默认 Excel 或 PPT；除非用户明确要求网页/交互页面，禁止用 HTML 替代 PPT/Excel。'

// 0.2.19: stop the planner from adding unrequested companion deliverables
// (the recurring "PPT + extra xlsx data sheet" pattern). The deterministic
// xlsx filter below is the hard backstop; these rules cover other companions.
const DELIVERABLE_SCOPE_RULE = '交付范围：只交付用户明确要求的文件与格式，不擅自增加未要求的配套 xlsx、数据说明表、数据源、报告、脚本或文档。用户只要求 PPT 时，不得把配套数据表/说明表列为额外交付任务；数据口径写在 PPT 页脚或演讲备注里。上一轮出现过的额外交付物不构成本轮默认。只有用户明确要求，或为了完成主交付且用户已同意，才新增文件。'
const WORKER_DELIVERABLE_RULE = '交付范围：只产出本任务要求的文件；不要主动生成未要求的配套 xlsx、数据说明表、数据源、脚本或报告。若任务引用了其他任务或工作区的数值/文件，先用工具读取实际产物，不要凭空另造一套数值；上下游必须逐点一致。'
const SYNTH_DELIVERABLE_RULE = '交付物只列已验收通过、且属于用户明确要求的文件；未验收通过或用户未要求的文件不要做成可点击链接或文件卡片（确需说明未完成时可点名，但不要给路径链接）。用户只要求 PPT 时，不要列出额外 xlsx/说明表。'
const PPT_LAYOUT_GUIDE = [
  'PPT 版式硬约束：生成后必须实际检查版式，不能只凭“按常规边距应无重叠”就交付。',
  '- 不要使用带空占位符的 Title Only / Title and Content 版式后再另叠文本框；优先使用空白版式（默认 python-pptx 模板的 slide_layouts[6]）。若必须用带占位符的版式，必须显式填充 slide.shapes.title，并删除/不使用其余空占位符；绝不能让空白标题占位符与手工标题框同坐标。',
  '- 标题、注释、图表区各占独立区域：标题框高度至少 0.7in；注释放在标题框下方且不能压到标题框或图表标题；不要将注释框 y 坐标放在标题框内部。',
  '- 图表标题、图例、坐标轴标签、数据标签要留白：长类别标签旋转或缩小字号；数据标签只标首末/峰谷或错开，避免数字互相覆盖；图例放底部或右侧并预留宽度。',
  '- 逐页检查页数、16:9 尺寸、标题/注释/图表是否重叠、图表是否为原生可编辑对象；有渲染/预览能力就实际渲染查看，否则用 python-pptx 输出所有 shape 坐标/尺寸/文本核对，重点检查空占位符与标题/注释/图表区交叠。',
  '- 检查后在最终回复里简要报告实测结果；没有实际预览时不要声称“已预览无重叠”。',
].join('\n')
const PPT_VERIFY_GUIDE = 'PPT 验收补充：核对页数/16:9/原生图表；检查是否存在空标题占位符（如 Title Only 版式未填 Title 1）与手工标题叠字、标题框与注释框/图表标题重叠、数据标签/类别标签明显互相覆盖。成员没有实际渲染预览时应要求说明，不能只凭文字描述放行。'

/**
 * Clean the session workspace path before it is put into a prompt. Newlines are
 * collapsed so a path can never smuggle extra instructions into the prompt.
 *
 * @param {unknown} value
 */
export function normalizeWorkspace(value) {
  const text = typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim() : ''
  return text.slice(0, 400)
}

/** 取外部停止信号：优先 request.signal，兼容 request.externalSignal。 */
function pickExternalSignal(request) {
  for (const candidate of [request && request.signal, request && request.externalSignal]) {
    if (candidate && typeof candidate === 'object'
      && typeof candidate.aborted === 'boolean'
      && typeof candidate.addEventListener === 'function') {
      return candidate
    }
  }
  return null
}

/**
 * The 【本次会话工作区】 prompt line. Empty when no workspace was passed, so
 * older callers keep byte-identical prompts.
 */
function workspaceBlock(workspace) {
  if (!workspace) return ''
  return `【本次会话工作区】${workspace}\n文件仅可写入此目录，交付时给相对路径。`
}

/** Emit `reasoning-delta` SSE events for one phase. */
function reasoningEmitter(emit, extra) {
  return (text) => {
    if (typeof text === 'string' && text) emit({ type: 'reasoning-delta', ...extra, text })
  }
}

const LEAD_PROTOCOL = [
  '你是项目组主管（supervisor）。本阶段只规划或直答，不得假称任务已执行。',
  '执行成员会收到完整用户需求，只写各自的输入、产出与可验收条件，不重复粘贴原文。',
  '同一文件的修改交给一个成员。非必要不串行；仅当任务依赖其他产出时写 dependsOn，按任务顺序引用 t1、t2 等。',
].join('\n')

/**
 * 澄清门是编排结构：主管可以提出确认请求，但只有影响方向/架构/运行环境、
 * 明确标为阻塞、且问题格式合法的确认会被服务端接受。
 */
export const CLARIFY_LIMITS = Object.freeze({
  questions: 3,
  options: 6,
  title: 160,
  why: 360,
  label: 80,
  description: 220,
  custom: 600,
})

const CLARIFY_IMPACTS = new Set(['direction', 'architecture', 'environment'])

function shortText(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/**
 * 过滤主管给出的澄清问题。低影响、非阻塞、缺选项的问题会被直接丢掉；
 * 这让“只在重大方向、架构或环境不确定时才暂停”成为服务端可执行的策略。
 *
 * @param {unknown} raw
 */
export function normalizeClarifyQuestions(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const usedIds = new Set()
  for (let index = 0; index < raw.length && out.length < CLARIFY_LIMITS.questions; index += 1) {
    const item = raw[index]
    if (!item || typeof item !== 'object') continue
    const impact = typeof item.impact === 'string' ? item.impact.trim().toLowerCase() : ''
    if (!CLARIFY_IMPACTS.has(impact)) continue
    if (item.blocking !== true) continue
    const title = shortText(item.title, CLARIFY_LIMITS.title)
    if (!title) continue
    const why = shortText(item.why, CLARIFY_LIMITS.why)
    const options = []
    const optionIds = new Set()
    for (const option of (Array.isArray(item.options) ? item.options : []).slice(0, CLARIFY_LIMITS.options * 2)) {
      if (!option || typeof option !== 'object') continue
      const label = shortText(option.label, CLARIFY_LIMITS.label)
      if (!label) continue
      const id = shortText(option.id, 60) || `option${options.length + 1}`
      if (optionIds.has(id)) continue
      optionIds.add(id)
      options.push({
        id,
        label,
        description: shortText(option.description, CLARIFY_LIMITS.description),
        recommended: option.recommended === true,
      })
      if (options.length >= CLARIFY_LIMITS.options) break
    }
    if (options.length < 2) continue
    let id = shortText(item.id, 60) || `q${out.length + 1}`
    while (usedIds.has(id)) id = `${id}_${out.length + 1}`
    usedIds.add(id)
    out.push({
      id,
      title,
      why,
      impact,
      required: item.required !== false,
      allowCustom: item.allowCustom !== false,
      multi: item.multi === true,
      options,
    })
  }
  return out
}

function newGateId() {
  return `gate_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** 合并两次已归一化的 usage（规划前澄清 + 回答后的重新规划）。 */
function mergeUsage(first, second) {
  if (!first && !second) return null
  if (!first) return second
  if (!second) return first
  const input = (Number(first.input) || 0) + (Number(second.input) || 0)
  const output = (Number(first.output) || 0) + (Number(second.output) || 0)
  return {
    input,
    output,
    total: (Number(first.total) || 0) + (Number(second.total) || 0) || input + output,
    cacheRead: (Number(first.cacheRead) || 0) + (Number(second.cacheRead) || 0),
  }
}

/** Preserve the model actually charged for each attempt, including handoffs. */
function taskUsage(previous, current, worker) {
  if (!previous?.usage) return current
  const attempts = previous.usage.attempts || [{
    model: previous.model || worker.model,
    label: previous.label || worker.label,
    usage: previous.usage,
  }]
  const latest = current ? [{ model: worker.model, label: worker.label, usage: current }] : []
  return { ...mergeUsage(previous.usage, current), attempts: [...attempts, ...latest] }
}

/** 把用户的结构化回答写成可供主管继续规划的上下文。 */
function formatClarifyAnswers(gate, answers) {
  if (!gate || !Array.isArray(gate.questions) || !answers || typeof answers !== 'object') return ''
  const lines = ['用户在确认问题里的回答（这些回答优先于你之前的假设）：']
  for (const question of gate.questions) {
    const answer = answers[question.id]
    const rawOptionIds = answer && Array.isArray(answer.optionIds)
      ? answer.optionIds
      : (answer && answer.optionId ? [answer.optionId] : [])
    const labels = rawOptionIds
      .map((optionId) => (Array.isArray(question.options) ? question.options.find((item) => item.id === optionId) : null))
      .filter(Boolean)
      .map((item) => item.label)
    const custom = answer && typeof answer.custom === 'string'
      ? answer.custom.trim().slice(0, CLARIFY_LIMITS.custom)
      : ''
    const parts = []
    if (labels.length) parts.push(`选择：${labels.join('、')}`)
    if (custom) parts.push(`自定义：${custom}`)
    lines.push(`${question.title}：${parts.length ? parts.join('；') : '（未回答，请按最稳妥的假设继续）'}`)
  }
  return lines.join('\n').slice(0, 3_000)
}

const WORKER_PROTOCOL = [
  '你是这个项目组的执行成员（worker）。你只对主管负责：',
  '1. 只完成主管分给你的那一个子任务，不要越权替用户做全局决定；',
  '2. 给出可验证、可被主管直接使用的结果（结论 + 依据 + 不确定项）；',
  '3. 如果任务信息不足，先说明缺口，再在你做得到的范围内给出结果；',
  '4. 输出保持紧凑：结论先行，不要写大段背景和过程复盘，默认不超过 400 字；',
  '5. 交付前对照「验收标准」逐条自检：不满足就补齐，不要把半成品交上来。',
  '6. 交付文件类任务必须真的用工具把成品写入工作区；写完用工具确认文件存在且大小大于 0，再结束。不要只在回答里声称文件已生成。',
      '7. 回答里引用交付文件时用相对路径（如 output/报告.pptx），不要贴会话根目录的绝对路径或源文件地址；界面会自动生成文件卡片。',
].join('\n')

const SYNTH_PROTOCOL = [
  '你是项目组的主管，现在进入汇总裁决阶段。你面前是用户需求和每个子任务的执行结果。',
  '内部检查（只给你自己看，绝对不要输出给用户）：结论是否一致、有没有冲突、哪里没核实。',
  '然后只输出给用户的最终答案，遵守这些规则：',
  '1. 第一句先给结论或直接可用的答案，不要寒暄、不要复述任务拆解过程；',
  '2. 用自然语言回答，像在跟用户对话；只有真的需要分步骤时才用简短列表；',
  '3. 不要输出“关键分歧/已裁决/成员遗漏/内部检查”这类过程性小标题，也不要写 # 一级标题；',
  '4. 默认控制在 200–400 字；用户明确要求详细时才展开；',
  '5. 不要编造执行成员没有给出的结果，没核实的地方用一句话带过即可。',
      '6. 不要在正文里粘贴会话根目录的绝对路径、源文件地址或中间脚本路径；最终交付文件用相对路径或文件名列出（保留 data/、output/ 等目录前缀），界面会在答案下方自动展示文件卡片。',
].join('\n')

const DIRECT_PROTOCOL = [
  '你是项目组的主管。这次计划阶段没有产出一份可用的任务计划（或者不需要拆任务）。',
  '请直接回答用户的这一轮需求：先给结论，自然语言，默认 200–400 字；不要提任务拆解、不要提执行成员。',
].join('\n')

// 0.2.23: a fast lane for simple file operations that one lead tool loop can
// complete. The plan call has already decided this is small; this call gets the
// lead's normal Harness tools and must actually execute + verify, not just plan.
const DIRECT_EXECUTE_PROTOCOL = [
  '你是项目组的主管。用户的需求足够简单，已经决定由你直接使用 Harness 工具完成，不再分派成员、不单独验收或汇总。',
  '直接执行：先用必要工具读取/修改工作区文件，完成后用工具核实修改已落盘且文件可打开，再给用户简洁的最终答复。不要只给计划，不要假称已完成，也不要把执行推给“成员”。',
  '只做用户明确要求的事；不要额外生成未要求的 xlsx、数据说明表、脚本或报告；不要改动无关文件。',
  '完成前确认交付文件存在、大小合理且可读；最后用相对路径或文件名列出交付物。',
  '如果执行中发现任务其实需要多步/多人或无法在少量工具调用内可靠完成，先说明限制，不要伪造结果。',
].join('\n')

/** 把请求里的卡片映射（seatId → {name,prompt,outputs,skills}）整理成干净数据。 */
export function normalizeCards(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const cards = {}
  for (const [seatId, card] of Object.entries(raw)) {
    if (!card || typeof card !== 'object') continue
    const prompt = typeof card.prompt === 'string' ? card.prompt.trim().slice(0, 4000) : ''
    const name = typeof card.name === 'string' ? card.name.trim().slice(0, 40) : ''
    if (!prompt && !name) continue
    cards[String(seatId)] = {
      name: name || '成员',
      prompt,
      outputs: typeof card.outputs === 'string' ? card.outputs.trim().slice(0, 400) : '',
      skills: resolveCardSkills({ skills: card.skills, skillIds: card.skillIds }),
    }
  }
  return cards
}

function cardBlock(card) {
  if (!card) return ''
  return `\n\n【你的成员卡：${card.name}】\n${card.prompt}${card.outputs ? `\n产出契约：${card.outputs}` : ''}${skillsPromptBlock(card.skills)}`
}

/** 技能由架构自动挂：主管固定规划，worker 按子任务关键词匹配，汇总不挂。 */
function withSkills(card, skills) {
  return { ...(card || { name: '成员', prompt: '' }), skills: resolveCardSkills(card, skills) }
}

const VERIFY_PROTOCOL = [
  '你是项目组的主管，现在进入验收裁决阶段。仅核实当前任务是否满足用户明确要求与验收标准，禁止修改文件或替成员补做。',
  '1. 缺失、跑题、关键依据不足或格式错误才不通过，不能用 HTML 替代 PPT/Excel（用户明确要求除外）。',
  '2. 验收标准没有要求的文件、额外报告或可选改进，不得作为 fail 的理由。',
  '3. 通过时 feedback 留空；否则只给必须修复的阻塞点和可执行动作，最多 5 条。',
  '4. 只输出 JSON，不要解释或 markdown 围栏：',
  '{"verdicts":[{"taskId":"<任务 id>","pass":true,"feedback":""}]}',
].join('\n')

/** 缺失、冲突或非布尔裁决不能作为通过的依据。 */
export function parseVerdicts(text, tasks) {
  if (typeof text !== 'string' || !Array.isArray(tasks)) return []
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return []
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return []
  }
  if (!Array.isArray(data?.verdicts)) return []
  return tasks.flatMap((task) => {
    const entries = data.verdicts.filter((item) => typeof item?.taskId === 'string' && item.taskId.trim() === task.id)
    if (entries.length !== 1 || typeof entries[0].pass !== 'boolean') return []
    const { pass, feedback } = entries[0]
    return [{ taskId: task.id, pass, feedback: typeof feedback === 'string' ? feedback.trim().slice(0, 1200) : '' }]
  })
}

// Keep worker tools intact. The supervisor's review can inspect outputs but
// must never write them. Filtering only schemas would not stop a model from
// returning a different function name, so check each actual call as well.
const REVIEW_READS = new Set(['read', 'glob', 'grep', 'read_image', 'web_search', 'web_fetch'])
const UNSAFE_IN_REVIEW = new Set(['write', 'edit', 'apply_patch', 'pwsh', 'load_workspace_dependencies'])

// Interpret explicit restrictions only in the current subtask. A global
// instruction may refer to a different member who must still create files.
function textOnlyLocal(task) {
  return task.deliverable !== 'file' && [task.brief, task.acceptance].some(text =>
    /(?:^|[，。；、\s（(])(?:(?:不|不要|禁止|不得|无需)读写(?:任何)?文件|无文件操作)(?=$|[，。；、\s）)])/u.test(text || ''))
}

function taskHarness(harness, task) {
  if (!textOnlyLocal(task) || !Array.isArray(harness?.tools)) return harness
  const tools = harness.tools.filter(t => ['web_search', 'web_fetch'].includes(t?.function?.name))
  if (!tools.length || typeof harness.toolExecutor !== 'function') return null
  const names = new Set(tools.map(tool => tool.function.name))
  return {
    ...harness, tools,
    toolExecutor(call, options) {
      if (!names.has(call?.name)) return { isError: true, text: '本子任务要求不读写文件。' }
      return harness.toolExecutor(call, options)
    },
  }
}

function reviewHarness(harness) {
  if (!Array.isArray(harness?.tools) || typeof harness.toolExecutor !== 'function') return null
  const tools = harness.tools.filter(tool => !UNSAFE_IN_REVIEW.has(tool?.function?.name))
  const names = new Set(tools.map(tool => tool?.function?.name))
  return {
    tools,
    maxToolRounds: harness.maxToolRounds,
    toolExecutor(call, options) {
      if (!names.has(call?.name)) return { isError: true, text: '验收阶段仅允许使用已提供的核查工具。' }
      return harness.toolExecutor(call, options)
    },
  }
}

// Independent first reviews can overlap. Rechecks and custom tool catalogs
// with unknown side effects remain exclusive. Each run owns its queue.
function createReviewQueue(review, signal) {
  const queue = []
  const active = new Set()
  let limit = review?.tools.some(tool => !REVIEW_READS.has(tool?.function?.name))
    ? 1
    : PROJECT_LIMITS.maxReviews
  const drain = () => {
    if (signal.aborted) {
      for (const entry of queue.splice(0)) entry.resolve(null)
      return
    }
    while (queue.length && active.size < limit) {
      if (active.size && (queue[0].exclusive || [...active].some(slot => slot.exclusive))) return
      const entry = queue.shift()
      const slot = {
        exclusive: entry.exclusive,
        overlapped: active.size > 0,
        release() {
          active.delete(slot)
          drain()
        },
      }
      for (const other of active) other.overlapped = true
      active.add(slot)
      entry.resolve(slot)
    }
  }
  signal.addEventListener('abort', drain, { once: true })
  return {
    serialize() { limit = 1 },
    acquire(exclusive, unlocks) {
      return new Promise(resolve => {
        queue.push({ exclusive, unlocks, resolve })
        // Unblock dependent workers before spending a free slot on leaf tasks.
        queue.sort((a, b) => Number(b.unlocks) - Number(a.unlocks))
        drain()
      })
    },
  }
}

/** 主管每次只验收一项，事件携带 taskId，以支持独立的验收并行返回。 */
async function verifyWithLead(lead, leadCard, { question, images, tasks, results, correction, dependencyLines = [], fetchImpl, timeoutMs, harness, emit = () => {}, workspace, signal, guidance = '', sharedMemory = '', incrementalVerifyHint = '' }) {
  const workspacePath = normalizeWorkspace(workspace)
  const lines = tasks.map((task, index) => {
    const result = results[index]
    const body = result && result.ok ? result.text : `（失败：${(result && result.error) || '没有结果'}）`
    const format = normalizeTaskFormat(task.format)
    const preflights = result && Array.isArray(result.preflights)
      ? result.preflights
      : (Array.isArray(task.preflights) ? task.preflights : [])
    return [
      `### ${task.id} ${task.title}`,
      `验收标准：${task.acceptance || task.brief}`,
      `交付要求：${task.deliverable === 'file' ? '文件' : '文本'}${format ? ` · 格式 ${formatDeliveryLabel(format)}（必须按此格式交付）` : ''}`,
      ...(textOnlyLocal(task) ? [`本子任务禁止文件操作。仅核对本项文本，去空白后为 ${Array.from(body.replace(/\s/gu, '')).length} 个字符（含标点和数字）。`] : []),
      ...(format === 'pptx' ? ['PPTX 是压缩文件，不要用 grep 搜索二进制正文。依据成员给出的实测数据、可用预览及文件清单核实。未能核实的项目须明确标注。', PPT_VERIFY_GUIDE] : []),
      ...(preflights.length
        ? ['服务端确定性 PPTX 版式预检（OOXML 坐标结果，不依赖模型目测；若 ok=false 必须判不通过）：',
          ...preflights.map((report) => formatPptxPreflight(report, { maxChars: 1000, file: report && report.file }))]
        : []),
      ...(task.feedback ? [`上次验收未通过的原因：${task.feedback}`] : []),
      `执行成员（${task.workerLabel}）产出：`,
      clip(body, PROJECT_CONTEXT.maxWorkerChars),
    ].join('\n')
  })
  const user = [
    sharedMemory ? `${sharedMemory}\n\n` : '',
    `用户这一轮的完整需求：\n${clip(question, PROJECT_CONTEXT.maxConfirmedChars)}`,
    ...(workspacePath ? ['', workspaceBlock(workspacePath)] : []),
    '',
    ...(Array.isArray(dependencyLines) && dependencyLines.length
      ? ['上游依赖状态（未通过验收的依赖产物不能当作可靠输入）：', ...dependencyLines.map((line) => `- ${line}`), '']
      : []),
    '本次要验收的子任务与产出：',
    lines.join('\n\n'),
    '',
    guidance ? `${guidance}\n\n` : '',
    incrementalVerifyHint ? `${incrementalVerifyHint}\n\n` : '',
    '只对这 1 个子任务给出裁决（只输出 JSON，verdicts 里只包含这一个 taskId）。',
    DELIVERABLE_SCOPE_RULE,
    ...(correction ? [`上次回复不能解析为有效验收结果，请纠正。taskId 必须为 "${tasks[0].id}"，pass 必须为布尔值 true 或 false。`] : []),
  ].join('\n')

  let peakContext = null
  const result = await callProvider(lead, {
    messages: projectMessages(VERIFY_PROTOCOL + cardBlock(leadCard), user, images),
    fetchImpl,
    timeoutMs,
    signal,
    onReasoning: reasoningEmitter(emit, { phase: 'verify', taskId: tasks[0].id }),
    onContext: (info) => {
      if (info && info.context) {
        if ((Number(info.context.total) || 0) >= (Number(peakContext && peakContext.total) || 0)) {
          peakContext = info.context
        }
        emit({ type: 'verify-context', taskId: tasks[0].id, context: info.context, usage: info.usage || null })
      }
    },
    ...createToolEventReporter(emit, { phase: 'verify', taskId: tasks[0].id }),
    ...(harness || {}),
  })
  if (!result.ok) {
    return {
      id: lead.id,
      label: lead.label,
      model: lead.model,
      verdicts: null,
      usage: result.usage || null,
      context: peakContext || result.context || null,
      reasoning: result.reasoning || '',
      ok: false,
      error: result.error,
      apiError: result.apiError !== false,
      errorKind: result.errorKind || 'unknown',
      httpStatus: result.httpStatus || 0,
      toolCalls: result.toolCalls || 0,
      aborted: result.aborted === true,
    }
  }
  const verdicts = parseVerdicts(result.text, tasks)
  if (verdicts.length !== tasks.length) {
    return {
      id: lead.id, ok: false, errorKind: 'invalid_verdict', apiError: true,
      error: `主管未返回任务 ${tasks[0].id} 的有效裁决，无法确认验收通过。`,
      usage: result.usage || null,
      context: peakContext || result.context || null,
    }
  }
  return {
    id: lead.id,
    label: lead.label,
    model: lead.model,
    verdicts,
    usage: result.usage || null,
    context: peakContext || result.context || null,
    reasoning: result.reasoning || '',
    ok: true,
  }
}

/** 从一段可能带 markdown 围栏的文字里抠出任务计划。 */
export function parsePlan(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let data = null
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!data || !Array.isArray(data.tasks)) return null
  const tasks = []
  for (const raw of data.tasks) {
    if (!raw || typeof raw !== 'object') continue
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 120) : ''
    const brief = typeof raw.brief === 'string' ? raw.brief.trim().slice(0, 2000) : ''
    const acceptance = typeof raw.acceptance === 'string' ? raw.acceptance.trim().slice(0, 400) : ''
    if (!title && !brief) continue
    const dependsOnRaw = (Array.isArray(raw.dependsOn) ? raw.dependsOn : [])
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
      .slice(0, 4)
    const task = {
      title: title || '子任务',
      brief: brief || title,
      acceptance,
      deliverable: raw.deliverable === 'file' ? 'file' : 'text',
      dependsOnRaw,
    }
    // format 是可选的：只保留合法集合里的值；非法/未提供时不写这个字段，
    // 让旧计划与旧测试保持原样。
    const format = normalizeTaskFormat(raw.format)
    if (format) task.format = format
    tasks.push(task)
    if (tasks.length >= PROJECT_LIMITS.maxTasks) break
  }
  return tasks.length ? tasks : null
}

const XLSX_REQUEST_PATTERN = /(?:xlsx|excel|电子表格|工作簿|表格文件|数据表|数据源|明细表|统计表)/iu
const XLSX_TASK_TEXT_PATTERN = /(?:xlsx|excel|电子表格|工作簿|数据说明表|配套数据表|数据表|数据源|明细表|统计表)/iu

/**
 * 0.2.19 hard guard: when the user did not ask for an Excel workbook, drop
 * planner-invented xlsx companion tasks (e.g. "配套数据说明表"). Keeps a task
 * if any kept task depends on it; remaps `dependsOnRaw` so t1/t2 references stay
 * valid after the drop. If everything would be dropped, the original plan is
 * returned untouched (never leave a project round with zero tasks here).
 */
export function filterUnsolicitedXlsxTasks(tasks, question) {
  if (!Array.isArray(tasks) || !tasks.length) return Array.isArray(tasks) ? tasks.slice() : []
  if (XLSX_REQUEST_PATTERN.test(String(question || ''))) return tasks
  const isXlsxTask = (task) => {
    const format = normalizeTaskFormat(task && task.format)
    if (format && format !== 'xlsx') return false
    if (format === 'xlsx') return true
    const text = `${(task && task.title) || ''}\n${(task && task.brief) || ''}`
    return XLSX_TASK_TEXT_PATTERN.test(text)
  }
  const dropped = new Set(tasks.map((task, index) => (isXlsxTask(task) ? index : -1)).filter((index) => index >= 0))
  if (!dropped.size) return tasks
  const keep = new Set(tasks.map((_, index) => index).filter((index) => !dropped.has(index)))
  // Preserve xlsx tasks that a kept task (transitively) depends on as an input.
  let changed = true
  while (changed) {
    changed = false
    for (const index of [...keep]) {
      const deps = Array.isArray(tasks[index] && tasks[index].dependsOnRaw) ? tasks[index].dependsOnRaw : []
      for (const dep of deps) {
        const depIndex = Number(String(dep).replace(/^t/u, '')) - 1
        if (Number.isInteger(depIndex) && depIndex >= 0 && depIndex < tasks.length
          && dropped.has(depIndex) && !keep.has(depIndex)) {
          keep.add(depIndex)
          changed = true
        }
      }
    }
  }
  if (!keep.size) return tasks
  const keptOld = [...keep].sort((a, b) => a - b)
  const remap = new Map(keptOld.map((old, next) => [old, `t${next + 1}`]))
  return keptOld.map((old, next) => {
    const task = tasks[old]
    const rawDeps = Array.isArray(task.dependsOnRaw) ? task.dependsOnRaw : []
    const dependsOnRaw = rawDeps
      .map((dep) => remap.get(Number(String(dep).replace(/^t/u, '')) - 1))
      .filter((dep) => dep && dep !== `t${next + 1}`)
    return { ...task, dependsOnRaw }
  })
}

/** 圆桌历史 → 纯文本，供主管做上下文（有轮数和总字符上限）。 */
export function historyText(rounds) {
  if (!Array.isArray(rounds) || !rounds.length) return ''
  const all = rounds.slice(-PROJECT_CONTEXT.maxHistoryRounds)
  const skipped = rounds.length - all.length
  const parts = []
  let used = 0
  let omitted = skipped
  for (let index = all.length - 1; index >= 0; index -= 1) {
    const round = all[index]
    const question = typeof round.content === 'string' ? round.content.trim() : ''
    const rawFinal = round.project && round.project.final && typeof round.project.final.text === 'string'
      ? round.project.final.text.trim()
      : ''
    // Never feed an old raw-tool-markup answer back to the lead as history: it
    // would both pollute the next plan and make the model more likely to repeat it.
    const final = looksLikeRawToolMarkup(rawFinal)
      ? '（上一轮返回了未结构化的工具调用标记，已隐藏；没有有效答案。）'
      : rawFinal
    const answers = Array.isArray(round.answers)
      ? round.answers
        .filter((answer) => answer && answer.ok && answer.text)
        .map((answer) => `${answer.label || '成员'}：${looksLikeRawToolMarkup(answer.text)
          ? '（返回了未结构化的工具调用标记，已隐藏；没有有效答案。）'
          : answer.text}`)
        .join('\n')
      : ''
    const answerText = final || answers
    if (!question && !answerText) continue
    const part = `【上一轮】\n问：${clip(question, 6000)}\n答：${clip(answerText, 6000)}`
    // Always keep the newest round; older ones stop at the budget.
    if (parts.length && used + part.length > PROJECT_CONTEXT.maxHistoryChars) {
      omitted = skipped + index + 1
      break
    }
    parts.unshift(part)
    used += part.length
  }
  const note = omitted > 0 ? `【提示】更早的 ${omitted} 轮对话因为长度限制已省略。\n\n` : ''
  return note + parts.join('\n\n')
}

function projectMessages(system, user, images) {
  return [
    { role: 'system', content: system },
    { role: 'user', content: userContent(user, images) },
  ]
}

/**
 * Extract a JSON string field from a possibly-partial JSON document. Used to
 * stream the `answer` field of a direct plan without waiting for the JSON to
 * close. The scanner stops at the closing quote and tolerates a trailing
 * incomplete escape (\uXXXX or a chunk boundary) by returning only complete
 * characters; the next call rescans and continues from the longer text.
 *
 * @param {string} source
 * @param {string} key
 * @returns {{found:boolean, complete:boolean, text:string}}
 */
export function extractJsonStringField(source, key) {
  const text = typeof source === 'string' ? source : ''
  const marker = `"${key}"`
  let pos = text.indexOf(marker)
  while (pos >= 0) {
    let index = pos + marker.length
    while (index < text.length && /\s/u.test(text[index])) index += 1
    if (text[index] === ':') {
      index += 1
      while (index < text.length && /\s/u.test(text[index])) index += 1
      if (text[index] === '"') {
        index += 1
        let out = ''
        let escaped = false
        for (; index < text.length; index += 1) {
          const char = text[index]
          if (escaped) {
            if (char === 'u') {
              const hex = text.slice(index + 1, index + 5)
              if (!/^[0-9a-fA-F]{4}$/u.test(hex)) return { found: true, complete: false, text: out }
              out += String.fromCharCode(parseInt(hex, 16))
              index += 4
              escaped = false
              continue
            }
            const simple = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
            out += Object.prototype.hasOwnProperty.call(simple, char) ? simple[char] : char
            escaped = false
            continue
          }
          if (char === '\\') {
            escaped = true
            continue
          }
          if (char === '"') return { found: true, complete: true, text: out }
          out += char
        }
        return { found: true, complete: false, text: out }
      }
    }
    pos = text.indexOf(marker, pos + marker.length)
  }
  return { found: false, complete: false, text: '' }
}

/**
 * 主管先判断复杂度：能直接答就直答，否则给任务计划。
 *
 * @param {unknown} text
 * @returns {{mode:'direct', answer:string} | {mode:'tasks', tasks:any[]} | {mode:'clarify', questions:any[]} | null}
 */
export function parseLeadOutput(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const data = JSON.parse(text.slice(start, end + 1))
      if (data && data.mode === 'direct' && typeof data.answer === 'string' && data.answer.trim()) {
        return { mode: 'direct', answer: data.answer.trim().slice(0, 4_000) }
      }
      if (data && data.mode === 'direct_execute' && typeof data.instruction === 'string' && data.instruction.trim()) {
        return { mode: 'direct_execute', instruction: data.instruction.trim().slice(0, 2_000) }
      }
      if (data && data.mode === 'clarify' && Array.isArray(data.questions)) {
        const questions = normalizeClarifyQuestions(data.questions)
        if (questions.length) return { mode: 'clarify', questions }
      }
    } catch {
      /* fall through to the task parser */
    }
  }
  const tasks = parsePlan(text)
  return tasks ? { mode: 'tasks', tasks } : null
}

/**
 * 主管拆任务。
 * @returns {Promise<{mode:'direct'|'tasks'|'clarify'|null, answer?:string, tasks?:any[], questions?:any[], usage?:any, ok:boolean, error?:string}>}
 */
export async function planWithLead(lead, leadCard, { question, images, history, seats, memories, fetchImpl, timeoutMs, clarify = null, harness, canDirectExecute = false, emit = () => {}, workspace, signal, guidance = '' }) {
  const workspacePath = normalizeWorkspace(workspace)
  const rosterText = seats
    .map((seat) => `${seat.label}（${seat.model || '模型未知'}${seat.id === lead.id ? '，主管' : '，执行成员'}）`)
    .join('\n')
  const answered = clarify && clarify.gate ? formatClarifyAnswers(clarify.gate, clarify.answers) : ''
  const canAsk = !answered
  const user = [
    history ? `${history}\n\n` : '',
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户这一轮的需求：\n${clip(question, PROJECT_CONTEXT.maxConfirmedChars)}`,
    '',
    `项目组成员：\n${rosterText}`,
    '',
    answered ? `${answered}\n\n` : '',
    guidance ? `${guidance}\n\n` : '',
    '寒暄、单一事实、简短建议等简单问题直接回答，不拆任务。',
    '只有复杂问题才拆成 2–' + PROJECT_LIMITS.maxTasks + ' 个可以并行执行的子任务。',
    canDirectExecute
      ? '如果需求只需一次即可完成的简单工具操作（例如改一处标题、改一个文件、查一个文件），且不需要并行分工或独立验收，可直接输出 direct_execute，由主管自己用 Harness 工具执行并回答；不要把这种小事拆成任务。'
      : '',
    '验收、复核、检查、质检、报告存档由系统完成，不要单独拆成任务。',
    DELIVERABLE_SCOPE_RULE,
    `${FORMAT_PRIORITY_RULE}文件任务写明 format，文本可省略。`,
    canAsk
      ? '仅在方向、架构或环境有阻塞性歧义时确认。能合理推断的细节不问。'
      : '用户已经完成确认。不要再输出 clarify，必须直接输出 direct 或 tasks。',
    canAsk
      ? '确认：{"mode":"clarify","questions":[{"id":"env","title":"部署环境？","why":"影响依赖","impact":"environment","blocking":true,"required":true,"options":[{"id":"docker","label":"Docker","recommended":true},{"id":"local","label":"本机"}]}]}'
      : '',
    canAsk
      ? '提问约束：最多 3 个问题；每个问题至少 2 个不同选项，标 blocking=true，并写清 impact（direction / architecture / environment）；不要询问 API Key、密码等敏感信息。'
      : '',
    '只输出 JSON，不要解释、不要 markdown 围栏，' + (canDirectExecute
      ? (canAsk ? '四种格式选一种：' : '在 direct、direct_execute 和 tasks 中选一种：')
      : (canAsk ? '三种格式选一种：' : '在 direct 和 tasks 中选一种：')),
    '简单：{"mode":"direct","answer":"给用户的最终回答"}',
    canDirectExecute ? '直接执行：{"mode":"direct_execute","instruction":"主管要自己用工具完成的动作与检查点"}' : '',
    '复杂：{"mode":"tasks","tasks":[{"title":"标题","brief":"输入与产出","acceptance":"验收点","deliverable":"text 或 file","format":"pptx|docx|xlsx|pdf|html|md|txt|csv|png|other","dependsOn":[]}]}',
  ].join('\n')

  // 规划走流式：`plan-delta` 让主管的拆解过程也滚动可见；最终仍从完整文本
  // 里解析 JSON，parseLeadOutput 的契约不变。
  // 0.2.18: direct answers are streamed from the `answer` field while the JSON
  // is still arriving; no waiting for the closing braces and no duplicate send.
  let rawPlan = ''
  let streamedDirect = ''
  const handlePlanDelta = (delta) => {
    const text = typeof delta === 'string' ? delta : ''
    emit({ type: 'plan-delta', text })
    rawPlan += text
    const modeMatch = /"mode"\s*:\s*"direct"/u.exec(rawPlan)
    if (!modeMatch) return
    const rest = rawPlan.slice(modeMatch.index + modeMatch[0].length)
    const extracted = extractJsonStringField(rest, 'answer')
    if (!extracted.found || extracted.text.length <= streamedDirect.length) return
    if (!extracted.text.startsWith(streamedDirect)) return
    const next = extracted.text.slice(streamedDirect.length)
    streamedDirect = extracted.text
    if (next) emit({ type: 'project-direct-delta', text: next })
  }
  const result = await streamProvider(lead, {
    messages: projectMessages(LEAD_PROTOCOL + cardBlock(leadCard), user, images),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: handlePlanDelta,
    onReasoning: reasoningEmitter(emit, { phase: 'plan' }),
    onContext: (info) => {
      if (info && info.context) {
        emit({ type: 'plan-context', context: info.context, usage: info.usage || null })
      }
    },
    ...createToolEventReporter(emit, { phase: 'plan' }),
    ...(harness || {}),
  })
  if (!result.ok) {
    return {
      id: lead.id,
      label: lead.label,
      model: lead.model,
      mode: null,
      usage: result.usage || null,
      context: result.context || null,
      reasoning: result.reasoning || '',
      ok: false,
      error: result.error,
      apiError: result.apiError !== false,
      errorKind: result.errorKind || 'unknown',
      httpStatus: result.httpStatus || 0,
      aborted: result.aborted === true,
    }
  }
  return {
    id: lead.id,
    label: lead.label,
    model: lead.model,
    ...(parseLeadOutput(result.text) || { mode: null }),
    usage: result.usage || null,
    context: result.context || null,
    reasoning: result.reasoning || '',
    streamedDirect: streamedDirect.slice(0, 4_000),
    ok: true,
  }
}

/**
 * 计划失败/无法解析时的兜底：让主管直接答一次，保证这一轮一定有答案（或明确的错误）。
 * 同样走流式：正文通过 `project-direct-delta` 逐块下发，最后仍有 `project-direct`。
 *
 * @returns {Promise<{ok:boolean, text:string, error?:string, usage?:any, context?:any}>}
 */
async function answerDirectly(lead, leadCard, { question, images, history, memories, fetchImpl, timeoutMs, emit = () => {}, workspace, signal, protocol = DIRECT_PROTOCOL, instruction = '', harness = null, maxToolRounds = 0, guidance = '' }) {
  const workspacePath = normalizeWorkspace(workspace)
  const user = [
    history ? `${history}\n\n` : '',
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户这一轮的需求：\n${clip(question, PROJECT_CONTEXT.maxConfirmedChars)}`,
    instruction ? `\n【直接执行指令】\n${clip(instruction, 2_000)}` : '',
    guidance ? `\n${guidance}` : '',
  ].join('\n')
  const result = await streamProvider(lead, {
    messages: projectMessages(protocol + cardBlock(leadCard), user, images),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => emit({ type: 'project-direct-delta', text }),
    onReasoning: reasoningEmitter(emit, { phase: 'direct' }),
    onContext: (info) => {
      if (info && info.context) emit({ type: 'project-direct-context', context: info.context })
    },
    ...createToolEventReporter(emit, { phase: 'direct' }),
    ...(harness
      ? { ...harness, maxToolRounds: Math.max(Number(harness.maxToolRounds) || 0, maxToolRounds || 12) }
      : {}),
  })
  return {
    id: lead.id,
    label: lead.label,
    model: lead.model,
    ok: result.ok === true && typeof result.text === 'string' && result.text.trim() !== '',
    text: result.ok && typeof result.text === 'string' ? result.text : '',
    error: result.ok ? (result.text?.trim() ? '' : '主管返回了空答案') : (result.error || '主管调用失败'),
    usage: result.usage || null,
    context: result.context || null,
    reasoning: result.reasoning || '',
    apiError: result.ok ? false : result.apiError !== false,
    errorKind: result.errorKind || 'unknown',
    httpStatus: result.httpStatus || 0,
    aborted: result.aborted === true,
  }
}

/** 每个子任务分给一个执行成员（轮询分配）。 */
export function assignTasks(tasks, lead, workers) {
  const pool = workers.length ? workers : [lead]
  return tasks.map((task, index) => {
    const worker = pool[index % pool.length]
    return {
      id: `t${index + 1}`,
      title: task.title,
      brief: task.brief,
      acceptance: task.acceptance || '',
      deliverable: task.deliverable === 'file' ? 'file' : 'text',
      format: normalizeTaskFormat(task.format),
      dependsOnRaw: Array.isArray(task.dependsOnRaw) ? task.dependsOnRaw.slice() : [],
      workerId: worker.id,
      workerLabel: worker.label,
      workerColor: worker.color || '',
      workerModel: worker.model || '',
    }
  })
}

/** 把任务计划里的 "t1" 依赖解析成真实任务 id，去掉自环/不存在的边，并剔除成环边。 */
export function resolveDependencies(tasks) {
  const ids = new Set(tasks.map((task) => task.id))
  for (const task of tasks) {
    const seen = new Set()
    const deps = []
    for (const raw of task.dependsOnRaw || []) {
      if (!raw || !ids.has(raw) || raw === task.id || seen.has(raw)) continue
      seen.add(raw)
      deps.push(raw)
      if (deps.length >= 4) break
    }
    task.dependsOn = deps
    delete task.dependsOnRaw
  }
  const graph = new Map(tasks.map((task) => [task.id, (task.dependsOn || []).slice()]))
  const reaches = (start, target, seen) => {
    if (start === target) return true
    if (seen.has(start)) return false
    seen.add(start)
    return (graph.get(start) || []).some((next) => reaches(next, target, seen))
  }
  for (const task of tasks) {
    task.dependsOn = (task.dependsOn || []).filter((dep) => !reaches(dep, task.id, new Set()))
  }
  return tasks
}

/**
 * All transitive dependencies of a task (ancestors first, direct last).
 * A downstream verifier/worker needs to see that an ancestor failed even when
 * the direct dependency itself passed against the broken upstream output.
 */
export function dependencyClosure(tasks, target) {
  const byId = new Map((Array.isArray(tasks) ? tasks : []).map((task) => [task.id, task]))
  const taskId = typeof target === 'string' ? target : (target && target.id)
  const task = byId.get(taskId)
  if (!task) return []
  const ordered = []
  const seen = new Set()
  const visit = (id) => {
    if (!id || seen.has(id)) return
    const source = byId.get(id)
    if (!source) return
    seen.add(id)
    for (const parent of source.dependsOn || []) visit(parent)
    ordered.push(source)
  }
  for (const id of task.dependsOn || []) visit(id)
  return ordered
}

/** 有并发上限的 map：最多同时跑 `limit` 个任务（Promise.all 会一次全开）。 */
export async function mapLimit(items, limit, fn, shouldStop) {
  const results = new Array(items.length)
  let index = 0
  const count = Math.min(Math.max(1, limit), items.length || 1)
  async function workerLoop() {
    while (index < items.length && !(typeof shouldStop === 'function' && shouldStop())) {
      const current = index
      index += 1
      results[current] = await fn(items[current], current)
    }
  }
  await Promise.all(Array.from({ length: count }, workerLoop))
  return results
}

const FAILURE_PHASE_LABELS = Object.freeze({
  plan: '主管拆解',
  task: '成员执行',
  verify: '主管验收',
  synthesis: '主管汇总',
  direct: '主管直答',
})

function cleanFailureText(value, limit = 260) {
  return String(value || '')
    .replace(/<[^>]{1,200}>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, limit)
}

function usageTokensOf(...items) {
  let total = 0
  for (const item of items) {
    if (!item) continue
    if (Array.isArray(item)) {
      total += usageTokensOf(...item)
      continue
    }
    const value = Number(item.total ?? item) || 0
    if (value > 0) total += value
  }
  return Math.round(total)
}

export function makeFailure({ result, phase, seat, task }) {
  return {
    phase: phase || 'unknown',
    seatId: String((result && result.id) || (seat && seat.id) || ''),
    label: String((result && result.label) || (seat && seat.label) || '成员'),
    model: String((result && result.model) || (seat && seat.model) || ''),
    errorKind: String((result && result.errorKind) || 'unknown'),
    error: cleanFailureText(result && result.error),
    httpStatus: Number(result && result.httpStatus) || 0,
    taskId: task ? String(task.id || '') : '',
    taskTitle: task ? String(task.title || '') : '',
    attempt: task ? Number(task.attempts) || 0 : 0,
    at: Date.now(),
  }
}

function failureKindLabel(failure) {
  const status = failure && failure.httpStatus
  switch (failure && failure.errorKind) {
    case 'invalid_verdict': return '主管验收结果格式不正确'
    case 'truncated': return '上游回复被截断'
    case 'stream': return '上游输出中断'
    case 'protocol': return '模型返回了未结构化的工具调用标记（DSML），本轮已中止'
    case 'network': return '上游 API / 网络连接失败'
    case 'http': return status ? `上游 API 返回 HTTP ${status}` : '上游 API 返回错误'
    case 'auth': return status ? `API Key 被拒绝（HTTP ${status}）` : 'API Key 被拒绝'
    case 'rate_limit': return status ? `上游限流（HTTP ${status}）` : '上游限流'
    case 'timeout': return '上游请求超时'
    case 'no_key': return '该座位还没有配置 API Key'
    case 'empty': return '上游返回空内容'
    default: return '上游 API 调用失败'
  }
}

function failureAdvice(failure) {
  const status = failure && failure.httpStatus
  switch (failure && failure.errorKind) {
    case 'invalid_verdict':
      return '请选择能稳定返回 JSON 格式的主管模型后重试。'
    case 'truncated':
      return '请缩小任务范围，或检查模型的输出长度限制。'
    case 'stream':
      return '检查上游服务与网络后重试。'
    case 'protocol':
      return '请更换支持结构化工具调用的模型；或在设置里换一个座位后重试。'
    case 'auth':
      return '检查该座位的 API Key、余额/权限以及模型名。'
    case 'rate_limit':
      return '该座位被限流；稍后再试，或先换一个可用座位。'
    case 'timeout':
      return '上游响应超时；检查网络/中转站，或换模型后重试。'
    case 'network':
      return '检查本机网络、代理/中转站和 API 地址；恢复后重新发送。'
    case 'http':
      return status >= 500
        ? '上游返回 5xx，通常是中转站或模型服务故障；等它恢复或换一个可用座位再试。'
        : '检查接口地址、模型名和请求参数后重试。'
    case 'no_key':
      return '到设置里给这个座位配置 API Key。'
    case 'empty':
      return '上游返回空内容；稍后重试或换一个模型。'
    default:
      return '检查该座位的 API 配置，或换一个可用座位后重试。'
  }
}

/**
 * Deterministic lead-voice abort/stop notice. No extra model call is made: the
 * user asked for the round to stop and explain what happened immediately.
 *
 * Two shapes share this builder:
 *   - 用户停止（stopped）：「本轮已由用户停止」，不算故障、不发 failure；
 *   - 主管也失败（没有可继续执行/验收/汇总的人）：说明失败、改派/接管情况。
 */
export function buildAbortReport({
  failure,
  failures,
  failedMembers,
  tasks,
  resultsByTask,
  usage,
  stopped = false,
  reassignments,
  allExecutorsFailed = false,
}) {
  const list = Array.isArray(tasks) ? tasks : []
  const results = resultsByTask instanceof Map ? resultsByTask : new Map()
  const failureList = (Array.isArray(failures) ? failures : (failure ? [failure] : [])).filter(Boolean)
  const memberIds = Array.isArray(failedMembers) ? failedMembers : []
  const reassignList = Array.isArray(reassignments) ? reassignments : []
  const done = list.filter((task) => {
    const result = results.get(task.id)
    // "完成" means executed AND accepted. A successful execution that is
    // waiting for verification, or was cleared for rework, is not done.
    return result && result.ok === true && task.verdict?.pass === true
  }).length
  const unaccepted = list.filter((task) => {
    const result = results.get(task.id)
    if (!result || result.ok !== true) return false
    // A cleared verdict with previous failure feedback means the task is in a
    // rework/re-verification cycle, not a fresh task awaiting first review.
    return task.verdict?.pass === false || (task.verdict === null && Boolean(task.feedback))
  }).length
  const awaiting = list.filter((task) => {
    const result = results.get(task.id)
    return result && result.ok === true
      && (task.verdict?.pass === undefined || task.verdict === null)
      && !task.feedback
  }).length
  const failed = list.filter((task) => {
    const result = results.get(task.id)
    return result && result.ok === false && result.aborted !== true
  }).length
  const cancelled = list.filter((task) => {
    const result = results.get(task.id)
    return result && result.aborted === true
  }).length
  const pending = Math.max(0, list.length - results.size)
  const statusLine = `- 子任务状态：${done} 项完成 / ${unaccepted} 项未通过验收 / ${awaiting} 项待验收 / ${failed} 项失败 / ${cancelled} 项已中止 / ${pending} 项未开始`
  const usageLine = usage > 0 ? `- 本轮已用：约 ${Number(usage).toLocaleString('en-US')} tokens。` : ''
  const memberLabel = (id) => {
    const record = failureList.find((item) => (item.seatId || item.workerId) === id)
    return (record && record.label) || id
  }
  const memberLine = memberIds.length
    ? `- 已失败成员：${memberIds.map((id) => memberLabel(id)).join('、')}（${memberIds.length} 个不同成员）`
    : ''
  const reassignLine = `- 改派/接管情况：${reassignList.length
    ? reassignList.map((item) => (item.actor === 'lead'
      ? `${item.taskId} 由 ${item.fromWorkerLabel} 改由主管接管执行`
      : `${item.taskId} 由 ${item.fromWorkerLabel} 改派给 ${item.toWorkerLabel}`)).join('；')
    : '本轮没有发生改派或主管接管'}`

  if (stopped) {
    const lines = [
      '**本轮已由用户停止。** 已取消在途调用、停止调度剩余任务；未完成的任务不再验收/返工，也没有生成最终汇总。',
      '',
    ]
    if (memberLine) lines.push(memberLine)
    if (reassignList.length) lines.push(reassignLine)
    if (list.length) lines.push(statusLine)
    if (usageLine) lines.push(usageLine)
    lines.push('', '本轮是你主动停止的，不是上游故障；需要继续时请重新发送消息。')
    return lines.join('\n')
  }

  const safeFailure = failure || failureList[failureList.length - 1] || {}
  const phase = FAILURE_PHASE_LABELS[safeFailure.phase] || '任务执行'
  const taskText = safeFailure.taskId
    ? ` · 子任务 ${safeFailure.taskId}${safeFailure.taskTitle ? `「${safeFailure.taskTitle}」` : ''}${safeFailure.attempt ? ` · 第 ${safeFailure.attempt} 次尝试` : ''}`
    : ''
  const failureHead = [
    `- 失败阶段：${phase}`,
    `- 失败成员：${safeFailure.label || '成员'}${safeFailure.model ? `（${safeFailure.model}）` : ''}${taskText}`,
    `- 错误类型：${failureKindLabel(safeFailure)}`,
    `- 错误详情：${safeFailure.error || '上游没有给出可用错误信息'}`,
  ]

  // 主管失败意味着没有可继续执行/验收/汇总的人，立即中止。
  let intro = '**本轮已中止。** 主管在收到 API/协议失败后立即停止：没有继续执行剩余子任务，没有进入验收、返工或再次汇总。'
  if (allExecutorsFailed) {
    intro = '**本轮已中止。** 所有成员（含主管）都已失败，没有可继续执行、验收或汇总的人：立即停止，不再调度剩余任务，未完成的任务不再验收/返工，没有生成最终汇总。'
  } else if (safeFailure.phase === 'plan' || safeFailure.phase === 'direct') {
    intro = '**本轮已中止。** 主管在规划阶段就遇到上游 API/协议失败，立即停止：没有拆解任务，没有进入验收、返工或汇总。'
  } else if (safeFailure.phase === 'verify') {
    intro = '**本轮已中止。** 主管在验收阶段遇到上游 API/协议失败，立即停止：没有完成验收或返工，也没有进入最终汇总。'
  } else if (safeFailure.phase === 'synthesis') {
    intro = '**本轮已中止。** 主管在汇总阶段遇到上游 API/协议失败，立即停止：没有产出最终汇总。'
  } else if (safeFailure.phase === 'task') {
    intro = '**本轮已中止。** 主管在接管执行子任务时遇到上游 API/协议失败，立即停止：不再调度剩余任务，未完成的任务不再验收/返工，没有进入最终汇总。'
  }
  const lines = [intro, '', ...failureHead]
  if (memberLine) lines.push(memberLine)
  if (reassignList.length) lines.push(reassignLine)
  if (list.length) lines.push(statusLine)
  if (usageLine) {
    lines.push(`${usageLine}没有产生新的验收/返工/汇总调用。`)
  }
  lines.push(
    '',
    '这不是任务内容质量问题，所以没有返工；上游 API 已经失败，继续重跑只会重复消耗时间和 token。',
    '',
    `建议：${allExecutorsFailed
      ? '所有可用座位（含主管）都失败了；请分别检查这些座位的 API 地址、Key 余额/权限、限流/超时和模型名，修复后再试。'
      : failureAdvice(safeFailure)}`,
  )
  return lines.join('\n')
}

/**
 * 执行一个子任务（流式）。feedback 存在时是返工；handoffNote 是改派/主管接管说明；
 * retry 仅为旧事件字段保留兼容；上游失败不再自动重试，新运行恒为 false。
 */
export async function runTask(worker, workerCard, task, {
  question,
  images,
  dependencies = [],
  previous,
  memories,
  fetchImpl,
  timeoutMs,
  emit,
  harness,
  workspace,
  signal,
  retry = false,
  handoffNote = '',
  guidance = '',
  sharedMemory = '',
}) {
  const workspacePath = normalizeWorkspace(workspace)
  task.status = 'running'
  task.text = ''
  task.currentTool = ''
  task.reasoning = ''
  task.preflights = []
  task.context = null
  task.usage = null
  task.verifying = false
  emit({
    type: 'task-start',
    taskId: task.id,
    workerId: worker.id,
    workerLabel: worker.label,
    workerModel: worker.model || '',
    workerColor: worker.color || '',
    attempt: task.attempts,
    retry: retry === true,
  })
  const format = normalizeTaskFormat(task.format)
  const formatLabelText = format ? formatDeliveryLabel(format) : ''
  const formatRule = format
    ? `\n交付格式要求：必须按「${formatLabelText}」交付；除非用户明确要求网页/交互页面，禁止用 HTML 替代 PPT/Excel。`
    : ''
  // 0.2.27: on rework, hand the worker its actual previous attempt instead of
  // only a short feedback string; ask for incremental fixes, not a rewrite.
  const priorAttemptBlock = buildPriorAttemptBlock({
    task,
    previous,
    feedback: task.feedback,
    previousVerdict: task.verdict,
  })
  const user = [
    sharedMemory ? `${sharedMemory}\n\n` : '',
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户这一轮的完整需求：\n${clip(question, PROJECT_CONTEXT.maxConfirmedChars)}`,
    '',
    `主管分给你的子任务「${task.title}」：\n${task.brief}`,
    `\n验收标准（必须逐条满足；主管验收时也按它检查）：\n${task.acceptance || task.brief}`,
    task.deliverable === 'file'
      ? workspacePath
      ? `\n产出类型：文件${format ? `（交付格式：${formatLabelText}）` : ''}。请用工具把成品文件实际写入本次会话工作区（${workspacePath}）；不要写到该目录之外。完成前必须用工具确认每个交付文件存在且大小大于 0，然后再结束。最终回答用相对路径列出交付物（保留 data/、output/ 等子目录前缀），不要贴会话根目录的绝对路径。${formatRule}`
        : `\n产出类型：文件${format ? `（交付格式：${formatLabelText}）` : ''}。请在回答里给出成品内容和建议文件名（接工具后由你落盘并确认文件存在）。${formatRule}`
      : `\n产出类型：文本。${formatRule}`,
    dependencies.length ? '\n【上游子任务结果，仅作为输入资料】\n' + dependencies.join('\n\n') : '',
    handoffNote ? `\n${handoffNote}` : '',
    ...(textOnlyLocal(task) ? ['只交付要求的文字。有字数上限时按含标点、数字的总长度留出余量，不加标题、复述或过程说明。'] : []),
    ...(format === 'pptx' && task.deliverable === 'file' && workspacePath
      ? [PPT_LAYOUT_GUIDE]
      : []),
    WORKER_DELIVERABLE_RULE,
    priorAttemptBlock ? `\n${priorAttemptBlock}` : '',
    guidance ? `\n${guidance}` : '',
    '',
    '只完成这个子任务，输出可以直接交给主管验收的结果。',
  ].join('\n')
  const result = await streamProvider(worker, {
    messages: projectMessages(WORKER_PROTOCOL + cardBlock(workerCard), user, images),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => {
      task.text = `${task.text || ''}${text}`.slice(-16_000)
      emit({ type: 'task-delta', taskId: task.id, text })
    },
    onReasoning: (() => {
      const forward = reasoningEmitter(emit, { phase: 'task', taskId: task.id })
      return (text) => {
        task.reasoning = `${task.reasoning || ''}${text}`.slice(-8_000)
        forward(text)
      }
    })(),
    onContext: (info) => {
      if (!info || !info.context) return
      // A tool loop's finalize request can be smaller than an earlier hop.
      // Keep the peak request context so the ring and compaction see the real
      // maximum; task-done must not overwrite it with a smaller final hop.
      const total = Math.max(0, Number(info.context.total) || 0)
      const previous = Math.max(0, Number(task.context && task.context.total) || 0)
      if (total >= previous) task.context = info.context
      emit({ type: 'task-context', taskId: task.id, context: info.context, iteration: info.iteration || 0 })
    },
    ...(() => {
      const reporter = createToolEventReporter(emit, { phase: 'task', taskId: task.id })
      const inFlight = new Map()
      return {
        onToolStart: (info) => {
          task.currentTool = info.summary || info.name || ''
          inFlight.set(info.id, task.currentTool)
          reporter.onToolStart(info)
        },
        onToolEnd: (info, toolResult) => {
          inFlight.delete(info.id)
          task.currentTool = [...inFlight.values()].at(-1) || ''
          reporter.onToolEnd(info, toolResult)
        },
      }
    })(),
    ...(taskHarness(harness, task) || {}),
    // File tasks often need more than one tool round to write and verify the
    // deliverable; giving a little more headroom avoids a full rework caused by
    // a report/secondary file missing at the old 16-round cap.
    maxToolRounds: Math.max(Number(harness && harness.maxToolRounds) || 0, task.deliverable === 'file' ? 24 : 16),
  })
  result.usage = taskUsage(previous, result.usage, worker)
  // 0.2.20: deterministic PPTX preflight after the worker reports success.
  // It catches empty title placeholders / title-note overlap that a model
  // tends to miss; verification below turns a failed preflight into a hard
  // rework feedback instead of trusting the worker's "looks fine" claim.
  const pptxDeliverable = format === 'pptx' || /\.pptx\b/iu.test(result?.text || '')
  if (result && result.ok === true && pptxDeliverable && task.deliverable === 'file' && workspacePath) {
    try {
      const candidates = [
        ...extractProjectFiles(result.text || ''),
        ...extractProjectFiles(task.brief || ''),
      ]
      // Resolve bare names to the real file (prefer output/), skip missing /
      // temporary / out-of-workspace candidates; only existing files report.
      const reports = preflightPptxDeliverables(workspacePath, candidates, { maxFiles: 4 })
      if (reports.length) {
        result.preflights = reports
        task.preflights = reports
      }
    } catch {
      /* preflight is an extra guard; never fail the run because it could not read a file */
    }
  }
  task.status = result && result.ok === true ? 'done' : 'error'
  task.currentTool = ''
  task.usage = result.usage || null
  task.context = pickContext(task.context, result.context)
  if (result && typeof result.text === 'string') task.text = result.text.slice(0, 16_000)
  emit({ type: 'task-done', taskId: task.id, result })
  return result
}

/** 主管汇总（流式），把最终答案交给用户。 */
async function synthesize(lead, leadCard, { question, images, tasks, results, memories, fetchImpl, timeoutMs, emit, workspace, signal, guidance = '', sharedMemory = '' }) {
  const workspacePath = normalizeWorkspace(workspace)
  emit({ type: 'synthesis-start', leadId: lead.id })
  const lines = tasks.map((task, index) => {
    const result = results[index]
    const body = result && result.ok ? result.text : `（失败：${(result && result.error) || '没有结果'}）`
    const verdictText = task.verdict
      ? (task.verdict.pass ? '验收：通过' : '验收：未通过，阻塞点：' + (task.verdict.feedback || '未说明'))
      : ''
    const format = normalizeTaskFormat(task.format)
    const formatText = format ? `交付格式：${formatDeliveryLabel(format)}` : ''
    const title = `## ${task.title}（执行成员：${task.workerLabel}${formatText ? `，${formatText}` : ''}${verdictText ? `，${verdictText}` : ''}）`
    return `${title}\n${clip(body, PROJECT_CONTEXT.maxWorkerChars)}`
  })
  const requestedFormats = tasks
    .map((task) => ({ id: task.id, format: normalizeTaskFormat(task.format) }))
    .filter((item) => item.format)
    .map((item) => `${item.id}=${item.format}`)
  const user = [
    sharedMemory ? `${sharedMemory}\n\n` : '',
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户的需求：\n${clip(question, PROJECT_CONTEXT.maxConfirmedChars)}`,
    '',
    '执行成员的产出：',
    lines.join('\n\n'),
    '',
    `交付物要求：${FORMAT_PRIORITY_RULE}最终答案里用相对路径列出最终交付物（保留 data/、output/ 等子目录前缀，不要写会话根目录绝对路径或中间脚本路径）；界面会自动生成文件卡片。`,
    SYNTH_DELIVERABLE_RULE,
    ...(requestedFormats.length ? [`本轮任务的交付格式：${requestedFormats.join('、')}；必须按这些格式交付，不能擅自用 HTML 替代 PPT/Excel。`] : []),
    '',
    ...(tasks.some((task) => task.verdict?.pass === false)
      ? ['有任务未通过验收，请在最终答案中明确说明未完成项及阻塞点，不得声称已全部交付。'] : []),
    guidance ? `${guidance}\n` : '',
    '请按主管职责汇总裁决，给用户一个完整答案。',
  ].join('\n')

  const result = await streamProvider(lead, {
    messages: projectMessages(SYNTH_PROTOCOL + cardBlock(leadCard), user, images),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => emit({ type: 'synthesis-delta', text }),
    onReasoning: reasoningEmitter(emit, { phase: 'synthesis' }),
    onContext: (info) => {
      if (info && info.context) emit({ type: 'synthesis-context', context: info.context })
    },
    ...createToolEventReporter(emit, { phase: 'synthesis' }),
  })
  emit({ type: 'synthesis-done', result })
  return result
}

/**
 * 项目组的一轮完整流程。
 *
 * 执行段采用「按任务 flow」的流水线：
 *   - 每个任务：等依赖任务验收结束 → 执行（失败立即改派/主管接管）→ 立即验收；
 *   - 验收未通过且未超过 maxReworks 时立即返工，再验收；
 *   - 只读初验受 maxReviews 限制，复验及纠偏独占验收通道；worker 并行受 maxConcurrency 限制；
 *   - 全部任务验收/返工结束后才进入汇总裁决。
 *
 * 容错：
 *   - worker 失败：不等待重试，立即记录 member-failed 并改派给当前空闲且未失败的
 *     worker；没有空闲则由主管接管（用 lead 的 seat/card）。失败成员不再被分配任务，
 *     其 pending 任务立即改派；只有主管也失败（没有可继续执行/验收/汇总的人）才中止；
 *   - 主管 plan/verify/synthesis（以及主管接管执行）失败立即中止；
 *   - request.signal（或 request.externalSignal）触发时按用户停止处理：取消在途、停止调度、
 *     发 project-aborted{stopped:true, failure:null} 与 all-done{stopped:true}，不算故障。
 *
 * @param {{
 *   question: string,
 *   rounds?: any[],
 *   targets?: string[],
 *   roster: import('./roster.js').Provider[],
 *   cards?: object,
 *   leadId?: string,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 *   emit?: (event: object) => void,
 *   workspace?: string,
 *   signal?: AbortSignal,
 *   externalSignal?: AbortSignal,
 *   harness?: { tools: any[], toolExecutor: (call: any) => Promise<any>, maxToolRounds?: number },
 * }} request
 */
export async function runProjectStream(request) {
  const emit = typeof request.emit === 'function' ? request.emit : () => {}
  const harness = request.harness && typeof request.harness === 'object' ? request.harness : null
  // P0 会话产物工作区：只作为 prompt 里的提示传给主管/worker/验收/汇总，
  // 服务端本身不落盘；为空时 prompt 与旧版完全一致。
  const workspace = normalizeWorkspace(request.workspace || (request.resume && request.resume.workspace) || '')
  // 0.2.26: mid-run user guidance. Drain new messages at each model-request
  // boundary, then keep the cumulative block in every later phase so an
  // instruction consumed by one parallel worker is not lost for the others.
  const appliedGuidance = []
  const takeGuidanceNow = () => {
    let items = []
    try {
      if (request.steering && typeof request.steering.take === 'function') items = request.steering.take()
      else if (typeof request.takeGuidance === 'function') items = request.takeGuidance()
      else if (request.runId) items = takeSteeringGuidance(request.runId)
    } catch {
      items = []
    }
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item === 'string' && item.trim()) appliedGuidance.push(item.trim())
      }
    } else if (typeof request.takeGuidanceBlock === 'function') {
      try {
        const block = request.takeGuidanceBlock()
        if (typeof block === 'string' && block.trim()) appliedGuidance.push(block.trim())
      } catch {
        /* guidance is best-effort; never abort the run */
      }
    }
    return guidancePromptBlock(appliedGuidance)
  }
  const externalSignal = pickExternalSignal(request)
  const runAbort = new AbortController()
  let stopped = false
  let liveCheckpointTimer = 0
  let fatalFailure = null
  /** 去重后的失败成员 id（按失败顺序），主管失败时也包含主管。 */
  const failedMembers = Array.isArray(request.resume?.failedMembers) ? [...request.resume.failedMembers] : []
  /** 每个失败成员对应的 failure 记录（project-aborted.failures 与中止报告用）。 */
  const memberFailures = []
  const reassignRecords = []
  let wakeWaiters = () => {}
  const abortRun = () => {
    try {
      runAbort.abort()
    } catch {
      /* already aborted */
    }
    wakeWaiters()
  }
  const onExternalAbort = () => {
    if (stopped) return
    stopped = true
    abortRun()
  }
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort()
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }
  const shouldStop = () => stopped || Boolean(fatalFailure)

  try {
    const images = request.images
    const question = typeof request.question === 'string' ? clip(request.question.trim(), PROJECT_CONTEXT.maxQuestionChars) : ''
    if (!question) {
      emit({ type: 'failed', error: '没有问题内容' })
      return
    }

    const roster = Array.isArray(request.roster) ? request.roster : []
    const seats = selectProviders(roster, request.targets)
    if (!seats.length) {
      emit({ type: 'failed', error: '没有选中任何 API' })
      return
    }

    const cards = normalizeCards(request.cards)
    const requestedLead = seats.find((seat) => seat.id === request.leadId)
    const lead = requestedLead || seats[0]
    const workers = seats.filter((seat) => seat.id !== lead.id)
    emit({
      type: 'project-start',
      lead: { id: lead.id, label: lead.label, color: lead.color, model: lead.model },
      workers: workers.map((worker) => ({ id: worker.id, label: worker.label, color: worker.color, model: worker.model })),
    })

    const rawSummary = typeof request.summary === 'string' ? request.summary.trim() : ''
    const summary = looksLikeRawToolMarkup(rawSummary) ? '' : rawSummary
    const roundHistory = historyText(request.rounds)
    const history = [
      summary ? `【更早对话的摘要】\n${summary.slice(0, 8_000)}` : '',
      roundHistory,
    ].filter(Boolean).join('\n\n')
    // 长期记忆注入：有内容才拼，plan / worker / 汇总三段共用。
    const memoriesText = memoryPromptBlock(request.memories)
    // 架构硬绑定：主管永远带规划技能（不需要用户配置）。
    const leadPlanCard = withSkills(cards[lead.id], skillsByIds(['skill-planning']))
    const saveCheckpoint = typeof request.onCheckpoint === 'function' ? request.onCheckpoint : () => {}

    // 断点续跑：检查点里已有任务与已完成结果时跳过拆解，只补未完成/失败的任务。
    const resume = request.resume && typeof request.resume === 'object' ? request.resume : null
    const resumeTasks = resume && Array.isArray(resume.tasks) && resume.tasks.length ? resume.tasks : null
    const clarifyAnswers = request.clarifyAnswers && typeof request.clarifyAnswers === 'object'
      ? request.clarifyAnswers
      : null
    let gate = resume && resume.gate && typeof resume.gate === 'object' ? resume.gate : null
    // Keep confirmed constraints in every downstream phase, even when the
    // planner omitted one from the task brief.
    const decisions = formatClarifyAnswers(gate, clarifyAnswers) || String(resume?.decisions || '').slice(0, 3000)
    const confirmedQuestion = decisions ? `${decisions}\n\n${question}` : question

    let tasks = []
    const resultsByTask = new Map()
    let finalResult = null
    let synthesisStarted = false
    const livePhaseNow = () => {
      if (synthesisStarted) return 'synthesizing'
      if (tasks.some((task) => task.verifying === true)) return 'verifying'
      return 'executing'
    }
    let verifyRounds = Number(resume?.verifyRounds) || 0
    let reworks = Number(resume?.reworks) || 0
    // 0.2.25: one bounded, facts-only shared project memory for every phase.
    // Recomputed per request so later tasks/verifications see fresh verdicts.
    const sharedMemoryInput = () => ({
      question: confirmedQuestion,
      history,
      tasks,
      results: tasks.map((task) => resultsByTask.get(task.id)),
      round: verifyRounds,
      workspace,
    })
    let planUsage = resume && resume.planUsage ? resume.planUsage : null
    let planContext = resume && resume.planContext ? resume.planContext : null
    let verifyContext = resume && resume.verifyContext ? resume.verifyContext : null
    const verifyUsage = resume && Array.isArray(resume.verifyUsage) ? resume.verifyUsage.slice(-12) : []
    // 流水线状态：执行完成（含断点续跑恢复）的任务、已开始执行的任务、占用执行阶段的 worker。
    const executedTasks = new Set()
    // Dependents consume the latest reviewed output, never the initial draft.
    const reviewedTasks = new Set()
    const startedTasks = new Set()
    const busyWorkers = new Map()
    const reviewWaiters = new Map()
    const snapshot = (phase) => ({
      phase,
      leadId: lead.id,
      leadLabel: lead.label,
      leadModel: lead.model,
      verifyRounds,
      reworks,
      planUsage,
      planContext,
      verifyContext,
      verifyUsage: verifyUsage.slice(),
      decisions,
      gate,
      failedMembers: failedMembers.slice(),
      stopped,
      tasks: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        brief: task.brief,
        acceptance: task.acceptance || '',
        deliverable: task.deliverable === 'file' ? 'file' : 'text',
        format: task.format || '',
        dependsOn: task.dependsOn || [],
        workerId: task.workerId,
        workerLabel: task.workerLabel,
        workerColor: task.workerColor || '',
        workerModel: task.workerModel || '',
        attempts: task.attempts || 0,
        reworks: task.reworks || 0,
        verifyRound: task.verifyRound || 0,
        usage: task.usage || null,
        context: task.context || null,
        verdict: task.verdict || null,
        feedback: task.feedback || '',
        // Live progress is checkpointed while the run is active so a panel
        // remount can still show which worker is doing what.
        status: task.status || 'pending',
        text: String(task.text || '').slice(0, 4000),
        currentTool: task.currentTool || '',
        reasoning: String(task.reasoning || '').slice(-1200),
        verifying: task.verifying === true,
        reworking: task.reworking === true,
      })),
      results: Object.fromEntries([...resultsByTask.entries()].map(([id, result]) => [id, {
        model: result?.model || '',
        label: result?.label || '',
        ok: result && result.ok === true,
        text: String((result && result.text) || '').slice(0, 24_000),
        error: String((result && result.error) || '').slice(0, 2_000),
        apiError: result && result.apiError === true,
        errorKind: (result && result.errorKind) || '',
        aborted: result && result.aborted === true,
        ms: (result && result.ms) || 0,
        usage: (result && result.usage) || null,
        context: (result && result.context) || null,
      }])),
      final: finalResult,
    })

    const runStartedAt = Date.now()
    const usageOfRun = () => usageTokensOf(
      planUsage,
      [...resultsByTask.values()].map((result) => result && result.usage),
      verifyUsage,
      finalResult && finalResult.usage,
    )
    const recordFatalFailure = (result, phase, seat, task) => {
      if (stopped || fatalFailure) return false
      if (!result || result.ok === true) return false
      if (result.apiError === false || result.aborted === true) return false
      fatalFailure = makeFailure({ result, phase, seat, task })
      if (seat && seat.id && !failedMembers.includes(seat.id)) {
        failedMembers.push(seat.id)
      }
      abortRun()
      return true
    }
    /** 用户主动停止：不算故障，failure 为 null，不发合成。 */
    const finishStopped = () => {
      const usage = usageOfRun()
      const failures = memberFailures.slice()
      const report = buildAbortReport({
        failure: null,
        failures,
        failedMembers: failedMembers.slice(),
        tasks,
        resultsByTask,
        usage,
        stopped: true,
        reassignments: reassignRecords,
      })
      finalResult = {
        ok: false,
        aborted: true,
        stopped: true,
        failure: null,
        failures,
        failedMembers: failedMembers.slice(),
        error: '本轮已由用户停止',
        text: report,
        usage: usage || null,
        ms: Math.max(0, Date.now() - runStartedAt),
        status: 'done',
      }
      emit({
        type: 'project-aborted',
        leadId: lead.id,
        leadLabel: lead.label,
        leadModel: lead.model,
        report,
        failure: null,
        failures,
        failedMembers: failedMembers.slice(),
        stopped: true,
        usage: usage || null,
      })
      saveCheckpoint(snapshot('done'))
      emit({ type: 'all-done', mode: 'project', stopped: true })
      return true
    }
    /** 主管失败：没有可继续执行/验收/汇总的人，中止并给出确定性报告。 */
    const finishAborted = () => {
      if (stopped) return finishStopped()
      const failure = fatalFailure
      if (!failure) return false
      const allExecutorsFailed = workers.length === 0
        || workers.every((worker) => failedMembers.includes(worker.id))
      const failures = [...memberFailures, fatalFailure]
      const usage = usageOfRun()
      const report = buildAbortReport({
        failure,
        failures,
        failedMembers: failedMembers.slice(),
        tasks,
        resultsByTask,
        usage,
        stopped: false,
        reassignments: reassignRecords,
        allExecutorsFailed,
      })
      finalResult = {
        ok: false,
        aborted: true,
        stopped: false,
        failure,
        failures,
        failedMembers: failedMembers.slice(),
        error: failure.error,
        text: report,
        usage: usage || null,
        ms: Math.max(0, Date.now() - runStartedAt),
        status: 'done',
      }
      emit({
        type: 'project-aborted',
        leadId: lead.id,
        leadLabel: lead.label,
        leadModel: lead.model,
        report,
        failure,
        failures,
        failedMembers: failedMembers.slice(),
        stopped: false,
        usage: usage || null,
      })
      saveCheckpoint(snapshot('done'))
      emit({ type: 'all-done', mode: 'project', aborted: true, stopped: false })
      return true
    }

    const finishDirect = (text, usage, context) => {
      // The direct response includes planning and clarification tokens once.
      planUsage = null
      gate = null
      finalResult = { text, ok: true, error: '', usage, context, status: 'done', ms: Date.now() - runStartedAt }
      saveCheckpoint({ ...snapshot('done'), direct: true })
      emit({ type: 'project-direct', leadId: lead.id, ...finalResult })
      emit({ type: 'all-done', mode: 'project', stopped: false })
    }

    // 没有带回答的续跑：直接把等待中的确认门重新交给客户端，不重复调用模型。
    if (!stopped && !resumeTasks && gate && !clarifyAnswers) {
      saveCheckpoint(snapshot('awaiting-user'))
      emit({ type: 'project-question', gate, usage: planUsage, context: null })
      return { awaitingUser: true }
    }

    // 外部 signal 在开始前就已经停止：不调用任何模型，直接按用户停止收尾。
    if (stopped) {
      finishStopped()
      return
    }

    if (resumeTasks) {
      tasks = resumeTasks.map((task, index) => ({
        id: String(task.id || `t${index + 1}`),
        title: String(task.title || '子任务'),
        brief: String(task.brief || ''),
        acceptance: String(task.acceptance || ''),
        deliverable: task.deliverable === 'file' ? 'file' : 'text',
        format: normalizeTaskFormat(task.format),
        dependsOnRaw: Array.isArray(task.dependsOn) ? [...new Set(task.dependsOn)] : [],
        workerId: String(task.workerId || ''),
        workerLabel: String(task.workerLabel || '成员'),
        workerColor: String(task.workerColor || ''),
        workerModel: String(task.workerModel || ''),
        attempts: Number.isFinite(task.attempts) ? task.attempts : 0,
        reworks: Number.isFinite(task.reworks) ? task.reworks : 0,
        verifyRound: Number.isFinite(task.verifyRound) ? task.verifyRound : 0,
        verdict: typeof task.verdict?.pass === 'boolean'
          ? { pass: task.verdict.pass !== false, feedback: String(task.verdict.feedback || '') }
          : null,
        feedback: String(task.feedback || ''),
        usage: task.usage && typeof task.usage === 'object' ? task.usage : null,
        context: task.context && typeof task.context === 'object' ? task.context : null,
        reworking: task.reworking === true,
      }))
      // Old or damaged checkpoints can otherwise wait forever on a missing
      // dependency or cycle. Refuse to run them out of order.
      const dependencyCounts = tasks.map((task) => task.dependsOnRaw.length)
      resolveDependencies(tasks)
      if (new Set(tasks.map((task) => task.id)).size !== tasks.length
        || tasks.some((task, index) => task.dependsOn.length !== dependencyCounts[index])) {
        throw new Error('检查点任务依赖无效，无法安全续跑。请重新发送任务。')
      }
      const savedResults = resume.results && typeof resume.results === 'object' ? resume.results : {}
      for (const task of tasks) {
        const result = savedResults[task.id]
        if (result?.usage && (task.reworking || !result.ok)) {
          resultsByTask.set(task.id, { ok: false, usage: result.usage, context: result.context || null, label: result.label || task.workerLabel, model: result.model || task.workerModel })
        }
        if (!task.reworking && result && result.ok === true && typeof result.text === 'string' && result.text.trim()) {
          task.status = 'done'
          task.text = result.text
          task.usage = result.usage || task.usage || null
          task.context = pickContext(task.context, result.context)
          resultsByTask.set(task.id, {
            ok: true,
            model: result.model || task.workerModel,
            label: result.label || task.workerLabel,
            text: result.text,
            error: '',
            ms: Number(result.ms) || 0,
            usage: result.usage || null,
            context: result.context || null,
          })
        }
      }
      for (const [id, saved] of resultsByTask) if (saved.ok) executedTasks.add(id)
      const planTasks = tasks.map((task) => {
        const result = resultsByTask.get(task.id)
        return result?.ok
          ? {
            ...task,
            text: result.text,
            ok: true,
            status: 'done',
            error: '',
            ms: result.ms,
            usage: result.usage || task.usage || null,
            context: pickContext(task.context, result.context),
          }
          : {
            ...task,
            text: '',
            ok: true,
            status: 'pending',
            error: '',
            ms: 0,
            usage: task.usage || null,
            context: task.context || null,
          }
      })
      emit({ type: 'project-plan', tasks: planTasks, fallback: false, resumed: true, usage: planUsage, context: planContext })
      saveCheckpoint(snapshot('executing'))
    } else {
      const plan = await planWithLead(lead, leadPlanCard, {
        question,
        images,
        history,
        seats,
        memories: memoriesText ? request.memories : null,
        fetchImpl: request.fetchImpl,
        timeoutMs: request.timeoutMs,
        canDirectExecute: Boolean(harness),
        guidance: takeGuidanceNow(),
        clarify: gate && clarifyAnswers ? { gate, answers: clarifyAnswers } : null,
        // 规划阶段故意不挂 Harness 工具：拆解只需要用户需求/历史，不需要
        // 调用工具；带工具会让部分模型（如 DeepSeek）返回非结构化 DSML，
        // 既触发协议中止又白白消耗大量 token。工具留给成员执行与验收。
        harness: null,
        emit,
        workspace,
        signal: runAbort.signal,
      })
      const planCallUsage = mergeUsage(planUsage, plan.usage || null)
      planUsage = planCallUsage
      planContext = plan.context || null
      if (plan.ok === false) {
        if (stopped || plan.aborted === true) {
          finishStopped()
          return
        }
        recordFatalFailure(plan, 'plan', lead)
        finishAborted()
        return
      }

      // 主管判断为简单问题：直接回答，不拆任务、不验收、不汇总。
      if (plan.mode === 'direct' && plan.answer) {
        // 规划阶段的流是带 JSON 外壳的原文；这里再补一个干净的直答增量，
        // 让前端可以把它当作最终答案流来渲染。
        // 0.2.18: the answer field was already streamed while the plan JSON was
        // arriving; only send the not-yet-streamed remainder. This keeps a fast
        // direct answer immediate and avoids sending it twice.
        if (!plan.streamedDirect) emit({ type: 'project-direct-delta', text: plan.answer })
        else if (plan.answer.startsWith(plan.streamedDirect)) {
          const rest = plan.answer.slice(plan.streamedDirect.length)
          if (rest) emit({ type: 'project-direct-delta', text: rest })
        }
        finishDirect(plan.answer, planCallUsage, plan.context || null)
        return
      }

      // 0.2.23: simple tool-sized asks skip the worker/verify/synthesis pipeline.
      // The lead executes with its native Harness tools and answers directly.
      if (plan.mode === 'direct_execute' && plan.instruction && harness) {
        const executed = await answerDirectly(lead, withSkills(cards[lead.id], []), {
          question: confirmedQuestion,
          images,
          history,
          memories: memoriesText ? request.memories : null,
          fetchImpl: request.fetchImpl,
          timeoutMs: request.timeoutMs,
          emit,
          workspace,
          signal: runAbort.signal,
          protocol: DIRECT_EXECUTE_PROTOCOL,
          instruction: plan.instruction,
          guidance: takeGuidanceNow(),
          harness,
          maxToolRounds: 12,
        })
        const executedUsage = mergeUsage(planCallUsage, executed.usage || null)
        planUsage = executedUsage
        if (executed.ok === false) {
          if (stopped || executed.aborted === true) {
            finishStopped()
            return
          }
          recordFatalFailure(executed, 'direct', lead)
          finishAborted()
          return
        }
        finishDirect(executed.text, executedUsage, executed.context || plan.context || null)
        return
      }

      // 只有第一次规划会进入澄清门；用户已经回答后仍未给出计划时，不再追问。
      if (plan.mode === 'clarify' && !clarifyAnswers && Array.isArray(plan.questions) && plan.questions.length) {
        planUsage = planCallUsage
        gate = {
          id: newGateId(),
          questions: plan.questions,
          createdAt: Date.now(),
        }
        saveCheckpoint(snapshot('awaiting-user'))
        emit({ type: 'project-question', gate, usage: planUsage, context: plan.context || null })
        return { awaitingUser: true }
      }

      // 计划调用失败或无法解析：不让这一轮空着，让主管直接答一次兜底。
      if (plan.mode !== 'tasks' || !Array.isArray(plan.tasks) || !plan.tasks.length) {
        const fallback = await answerDirectly(lead, withSkills(cards[lead.id], []), {
          question: confirmedQuestion,
          images,
          history,
          memories: memoriesText ? request.memories : null,
          fetchImpl: request.fetchImpl,
          timeoutMs: request.timeoutMs,
          emit,
          workspace,
          signal: runAbort.signal,
          guidance: takeGuidanceNow(),
        })
        if (fallback.ok === false) {
          planUsage = mergeUsage(planCallUsage, fallback.usage || null)
          if (stopped || fallback.aborted === true) {
            finishStopped()
            return
          }
          recordFatalFailure(fallback, 'direct', lead)
          finishAborted()
          return
        }
        finishDirect(fallback.text, mergeUsage(planCallUsage, fallback.usage), fallback.context || plan.context || null)
        return
      }

      // 0.2.19: drop planner-invented xlsx companion tasks unless the user
      // actually asked for an Excel workbook; keep dependency inputs intact.
      const keptPlanTasks = filterUnsolicitedXlsxTasks(plan.tasks, question)
      tasks = assignTasks(keptPlanTasks, lead, workers)
      resolveDependencies(tasks)
      planUsage = planCallUsage
      gate = null
      for (const task of tasks) {
        task.attempts = 0
        task.reworks = 0
        task.verifyRound = 0
        task.verdict = null
        task.feedback = ''
      }
      emit({
        type: 'project-plan',
        tasks,
        fallback: !plan.tasks,
        usage: planUsage,
        context: plan.context || null,
      })
      saveCheckpoint(snapshot('executing'))
    }

    // Keep the run checkpoint fresh while workers are running. A panel remount
    // can then show live task status/current tool instead of an all-pending plan,
    // and a crashed/closed panel can resume with the latest progress.
    if (!liveCheckpointTimer) {
      liveCheckpointTimer = setInterval(() => {
        if (shouldStop() || !tasks.length) return
        try {
          saveCheckpoint(snapshot(livePhaseNow()))
        } catch {
          /* checkpoint write failures must not stop the run */
        }
      }, 1200)
      if (typeof liveCheckpointTimer.unref === 'function') liveCheckpointTimer.unref()
    }

    if (stopped) {
      finishStopped()
      return
    }

    // ===== 流水线执行：每个任务 等依赖验收结束 → 执行/容错 → 立即验收 → 立即返工 =====
    const seatsById = new Map(seats.map((seat) => [seat.id, seat]))
    const workerSeats = workers.slice()

    wakeWaiters = () => {
      for (const [id, waiters] of reviewWaiters) {
        reviewWaiters.delete(id)
        for (const resolve of waiters) resolve()
      }
    }
    const waitForReview = (taskId) => new Promise((resolve) => {
      if (reviewedTasks.has(taskId) || shouldStop()) return resolve()
      let waiters = reviewWaiters.get(taskId)
      if (!waiters) {
        waiters = new Set()
        reviewWaiters.set(taskId, waiters)
      }
      waiters.add(resolve)
    })
    const notifyReviewed = (taskId) => {
      const waiters = reviewWaiters.get(taskId)
      if (!waiters) return
      reviewWaiters.delete(taskId)
      for (const resolve of waiters) resolve()
    }

    // 执行信号量：worker 并行执行最多 maxConcurrency 个；runAbort 触发时唤醒所有等待者。
    let activeExecutions = 0
    const executionQueue = []
    const releaseExecution = () => {
      activeExecutions = Math.max(0, activeExecutions - 1)
      while (executionQueue.length && activeExecutions < PROJECT_LIMITS.maxConcurrency) {
        const next = executionQueue.shift()
        activeExecutions += 1
        next(releaseExecution)
      }
    }
    const acquireExecution = () => new Promise((resolve) => {
      if (runAbort.signal.aborted) return resolve(null)
      if (activeExecutions < PROJECT_LIMITS.maxConcurrency) {
        activeExecutions += 1
        return resolve(releaseExecution)
      }
      executionQueue.push(resolve)
    })
    runAbort.signal.addEventListener('abort', () => {
      while (executionQueue.length) executionQueue.shift()(null)
    }, { once: true })

    const review = reviewHarness(harness)
    const reviews = createReviewQueue(review, runAbort.signal)
    const prerequisites = new Set(tasks.flatMap(task => task.dependsOn))

    // worker 忙碌标记：执行阶段视为忙；验收/等待依赖不算忙。
    const holdWorker = (workerId) => {
      if (!workerId) return
      busyWorkers.set(workerId, (busyWorkers.get(workerId) || 0) + 1)
    }
    const releaseWorker = (workerId) => {
      if (!workerId) return
      const next = (busyWorkers.get(workerId) || 1) - 1
      if (next > 0) busyWorkers.set(workerId, next)
      else busyWorkers.delete(workerId)
    }
    const isWorkerBusy = (workerId) => (busyWorkers.get(workerId) || 0) > 0

    /** 空闲且未失败的 worker 优先（多个空闲时选任务最少的）；都忙（或没有）则由主管接管。 */
    const chooseReassignTarget = (fromWorker) => {
      const pendingLoad = (worker) => tasks.filter((task) => task.workerId === worker.id
        && !executedTasks.has(task.id)).length
      const idle = workerSeats
        .filter((worker) => worker.id !== fromWorker.id
          && !failedMembers.includes(worker.id)
          && !isWorkerBusy(worker.id))
        .sort((left, right) => pendingLoad(left) - pendingLoad(right))[0]
      if (idle) return { to: idle, actor: 'supervisor' }
      return { to: lead, actor: 'lead' }
    }

    const applyReassign = (task, fromWorker, { kind = 'failed', failure = null } = {}) => {
      const { to, actor } = chooseReassignTarget(fromWorker)
      const attempt = (Number(task.attempts) || 0) + 1
      const tail = actor === 'lead' ? '没有空闲成员，由主管接管' : `改派给空闲成员 ${to.label}`
      const head = kind === 'pending'
        ? `原执行成员 ${fromWorker.label} 已失败`
        : kind === 'failed-member'
          ? `成员 ${fromWorker.label} 已失败`
          : `成员 ${fromWorker.label} 上游失败${failure && failure.errorKind ? `（${failure.errorKind}）` : ''}`
      const event = {
        type: 'task-reassign',
        taskId: task.id,
        fromWorkerId: fromWorker.id,
        fromWorkerLabel: fromWorker.label,
        toWorkerId: to.id,
        toWorkerLabel: to.label,
        toWorkerModel: to.model || '',
        toWorkerColor: to.color || '',
        actor,
        reason: `${head}，${tail}`,
        attempt,
        failedMembers: failedMembers.slice(),
      }
      emit(event)
      reassignRecords.push(event)
      task.workerId = to.id
      task.workerLabel = to.label
      task.workerModel = to.model || ''
      task.workerColor = to.color || ''
      task.takeover = actor === 'lead'
      task.status = 'pending'
      task.currentTool = ''
      if (actor === 'lead') {
        task.handoffNote = `【接管说明】原执行成员 ${fromWorker.label} 上游失败，本任务改由主管接管执行；请直接完成本任务并给出可验收的结果。`
      } else {
        task.handoffNote = `【改派说明】原执行成员 ${fromWorker.label} 上游失败，本任务改派给你；请直接完成本任务并给出可验收的结果。`
      }
      return event
    }

    /** 失败成员不再被分配任务：当前失败任务 + 该成员名下尚未开始的 pending 任务立即改派。 */
    const reassignAfterFailure = (failedWorker, currentTask, failure, workerAlreadyFailed = false) => {
      const pending = tasks.filter((task) => task !== currentTask
        && task.workerId === failedWorker.id
        && !startedTasks.has(task.id)
        && !executedTasks.has(task.id))
      applyReassign(currentTask, failedWorker, { kind: workerAlreadyFailed ? 'failed-member' : 'failed', failure })
      for (const task of pending) applyReassign(task, failedWorker, { kind: 'pending' })
    }

    /**
     * 执行一个任务（含容错）：上游失败立即标记 member-failed，并改派给空闲的
     * 未失败 worker；没有空闲 worker 时由主管接管。成功时把结果写入 resultsByTask
     * 并返回；停止或主管失败时返回 null（由调用方收尾）。
     */
    const executeTask = async (task) => {
      let heldWorkerId = null
      let handoffNote = task.handoffNote || ''
      const setHold = (workerId) => {
        if (heldWorkerId === workerId) return
        if (heldWorkerId) releaseWorker(heldWorkerId)
        heldWorkerId = workerId
        holdWorker(workerId)
      }
      try {
        while (!shouldStop()) {
          const worker = seatsById.get(task.workerId) || lead
          const isLead = worker.id === lead.id
          // 兜底：本任务被分给了一个已被判定失败的成员（如等待依赖期间它在别的任务上失败）。
          if (!isLead && failedMembers.includes(worker.id)) {
            applyReassign(task, worker, { kind: 'failed-member' })
            setHold(task.workerId)
            handoffNote = task.handoffNote || ''
            continue
          }
          const release = await acquireExecution()
          if (!release) return null
          if (shouldStop()) {
            release()
            return null
          }
          setHold(worker.id)
          startedTasks.add(task.id)
          task.verdict = null
          task.attempts = (Number(task.attempts) || 0) + 1
          let result = null
          try {
            const workerCard = withSkills(cards[worker.id], pickSkills(`${task.title}\n${task.brief}`, { max: 1 }))
            result = await runTask(worker, workerCard, task, {
              question: confirmedQuestion,
              images,
              memories: memoriesText ? request.memories : null,
              fetchImpl: request.fetchImpl,
              timeoutMs: request.timeoutMs,
              emit,
              harness,
              workspace,
              signal: runAbort.signal,
              handoffNote,
              guidance: takeGuidanceNow(),
              sharedMemory: workerMemoryBlock(sharedMemoryInput(), task),
              previous: resultsByTask.get(task.id),
              dependencies: dependencyClosure(tasks, task).map((source) => {
                const id = source.id
                const note = source?.verdict?.pass === false
                  ? `（未通过验收：${clip(source.verdict.feedback || '未说明原因', 300)}；请核实）`
                  : ''
                return `[${id}] ${source?.title || ''}${note}\n${clip(resultsByTask.get(id)?.text, PROJECT_CONTEXT.maxWorkerChars)}`
              }),
            })
          } finally {
            release()
          }
          handoffNote = ''
          task.handoffNote = ''
          // 成功：记录结果；依赖方在 runFlow 中等待验收/返工后的结果。
          if (result && result.ok === true) {
            task.reworking = false
            resultsByTask.set(task.id, result)
            return result
          }
          // 用户停止，或别处触发的中止：只保存结果，不当作成员失败。
          if (stopped || fatalFailure) {
            if (result) resultsByTask.set(task.id, result)
            return null
          }
          // 主管自己执行（接管，或没有 worker 时）失败 → 致命，不重试不改派。
          if (isLead) {
            if (result) resultsByTask.set(task.id, result)
            recordFatalFailure(result, 'task', lead, task)
            return null
          }
          const workerFailure = makeFailure({ result, phase: 'task', seat: worker, task })
          const workerAlreadyFailed = failedMembers.includes(worker.id)
          // 上游失败立即记录 member-failed（成员去重）；不再等待/重试。
          if (!workerAlreadyFailed) {
            failedMembers.push(worker.id)
            memberFailures.push(workerFailure)
            emit({
              type: 'member-failed',
              workerId: worker.id,
              label: worker.label,
              model: worker.model || '',
              taskId: task.id,
              taskTitle: task.title || '',
              attempt: Number(task.attempts) || 0,
              phase: 'task',
              error: workerFailure.error,
              errorKind: workerFailure.errorKind,
              failedMembers: failedMembers.slice(),
            })
          }
          if (result) resultsByTask.set(task.id, result)
          reassignAfterFailure(worker, task, workerFailure, workerAlreadyFailed)
          setHold(task.workerId)
          handoffNote = task.handoffNote || ''
        }
        return null
      } finally {
        if (heldWorkerId) releaseWorker(heldWorkerId)
      }
    }

    /** 每个任务各自验收；只重试因并发返回 429 且尚未执行工具的初验。 */
    const verifyTask = async (task) => {
      const trackVerifyContext = (result) => {
        const context = result && result.context
        if (context && Number(context.total) > Number(verifyContext && verifyContext.total || 0)) {
          verifyContext = context
        }
      }
      // 0.2.27: keep the pre-rework output/verdict so the incremental verifier
      // can diff failed points and changed evidence instead of only seeing the
      // new output with no "before" snapshot.
      let priorAttempt = null
      while (!shouldStop()) {
        const round = (Number(task.verifyRound) || 0) + 1
        const verifyOnce = async ({ correction = false, limited = false } = {}) => {
          const exclusive = round > 1 || correction || limited
          const slot = await reviews.acquire(exclusive, prerequisites.has(task.id))
          if (!slot) return null
          try {
            if (shouldStop()) return null
            task.verifyRound = round
            task.verifying = true
            if (!correction && !limited) emit({ type: 'verify-start', round, taskId: task.id })
            // 0.2.20: deterministic layout failures bypass the model verdict and
            // go straight to rework with concrete OOXML issues. A corrected
            // file (or a non-PPT task) goes through normal verification.
            const taskPreflights = (() => {
              const current = resultsByTask.get(task.id)
              if (current && Array.isArray(current.preflights)) return current.preflights
              return Array.isArray(task.preflights) ? task.preflights : []
            })()
            const hardPreflightIssue = (report) => Boolean(report && report.ok === false
              && Array.isArray(report.issues)
              && report.issues.some((issue) => issue && issue.code !== 'pptx-unreadable' && issue.code !== 'preflight-incomplete'))
            const failedPreflights = !correction
              ? taskPreflights.filter(hardPreflightIssue)
              : []
            if (failedPreflights.length) {
              const detail = failedPreflights
                .map((report) => formatPptxPreflight(report, { maxChars: 900, file: report.file }))
                .join('\n')
              return {
                ok: true,
                verdicts: [{
                  taskId: task.id,
                  pass: false,
                  feedback: clip(`PPT 版式确定性预检未通过：\n${detail}`, 1180),
                }],
                usage: null,
                context: null,
                preflight: true,
              }
            }
            const priorVerdict = priorAttempt && priorAttempt.verdict && priorAttempt.verdict.pass === false
              ? priorAttempt.verdict
              : null
            const previousVerdict = priorVerdict
              || (task.verdict && task.verdict.pass === false ? task.verdict : null)
            const incrementalVerifyHint = buildIncrementalVerifyHint({
              task,
              previousVerdict,
              feedback: task.feedback,
              previous: priorAttempt && priorAttempt.result ? priorAttempt.result : null,
              current: resultsByTask.get(task.id),
              attempt: task.attempts,
            })
            const result = await verifyWithLead(lead, withSkills(cards[lead.id], []), {
              question: confirmedQuestion,
              images,
              tasks: [task],
              results: [resultsByTask.get(task.id)],
              dependencyLines: dependencyClosure(tasks, task).map((source) => {
                const id = source.id
                const title = source && source.title ? `「${source.title}」` : ''
                if (source && source.verdict && source.verdict.pass === false) {
                  return `${id}${title}：未通过验收 — ${clip(source.verdict.feedback || '未说明原因', 300)}`
                }
                if (source && source.verdict && source.verdict.pass === true) return `${id}${title}：已通过验收`
                return `${id}${title}：尚未验收`
              }),
              fetchImpl: request.fetchImpl,
              timeoutMs: request.timeoutMs,
              correction,
              harness: correction ? null : taskHarness(review, task),
              emit,
              workspace,
              signal: runAbort.signal,
              guidance: takeGuidanceNow(),
              sharedMemory: verifierMemoryBlock(sharedMemoryInput(), task),
              incrementalVerifyHint,
            })
            if (!shouldStop() && !result.ok) {
              if (result.httpStatus === 429 && slot.overlapped && !result.toolCalls && !exclusive) {
                reviews.serialize()
                result.retryAlone = true
              } else if (!correction && (result.errorKind === 'invalid_verdict'
                || result.errorKind === 'empty' || (result.errorKind === 'protocol' && review))) {
                result.correct = true
              } else {
                // Abort queued reviews before freeing this slot.
                recordFatalFailure(result, 'verify', lead, task)
              }
            }
            return result
          } finally {
            task.verifying = false
            slot.release()
          }
        }
        let verification = await verifyOnce()
        trackVerifyContext(verification)
        if (verification?.retryAlone) {
          verification = await verifyOnce({ limited: true })
          trackVerifyContext(verification)
        }
        // Let the lead correct an invalid verdict once, without tools.
        if (!shouldStop() && verification?.correct) {
          const priorUsage = verification.usage
          verification = await verifyOnce({ correction: true })
          trackVerifyContext(verification)
          if (verification) verification.usage = mergeUsage(priorUsage, verification.usage)
          else if (priorUsage) verifyUsage.push(priorUsage)
        }
        if (!verification) return
        verifyRounds += 1
        if (verification.usage) verifyUsage.push(verification.usage)
        if (!verification.ok || shouldStop()) return
        const [parsed] = verification.verdicts
        task.verdict = {
          taskId: task.id,
          pass: parsed.pass === true,
          feedback: clip(parsed.feedback || '', 1200),
        }
        emit({
          type: 'verify-done',
          verdicts: [{ taskId: task.id, pass: task.verdict.pass, feedback: task.verdict.feedback }],
          usage: verification.usage || null,
          taskId: task.id,
          round,
        })
        saveCheckpoint(snapshot(livePhaseNow()))
        if (task.verdict.pass) return
        task.reworks = Number(task.reworks) || 0
        if (task.reworks >= PROJECT_LIMITS.maxReworks) return
        task.reworking = true
        task.reworks += 1
        reworks += 1
        task.feedback = task.verdict.feedback || '按验收标准重做。'
        emit({ type: 'task-rework', taskId: task.id, feedback: task.feedback, round: task.reworks })
        saveCheckpoint(snapshot(livePhaseNow()))
        // 立即返工（失败同样走改派/主管接管容错），通过后马上重新验收。
        priorAttempt = {
          verdict: task.verdict ? { ...task.verdict } : null,
          result: resultsByTask.get(task.id) || null,
        }
        const reworked = await executeTask(task)
        if (!reworked || shouldStop()) return
      }
    }

    /** 任务 flow：等依赖验收结束 → 执行 → 立即验收/返工。 */
    const runFlow = async (task) => {
      try {
        for (const depId of task.dependsOn || []) {
          while (!reviewedTasks.has(depId) && !shouldStop()) {
            await waitForReview(depId)
          }
          if (shouldStop() || !reviewedTasks.has(depId)) return
        }
        if (shouldStop()) return
        // 断点续跑里已有成功结果的任务跳过执行，直接进入验收。
        if (!executedTasks.has(task.id)) {
          const result = await executeTask(task)
          if (!result || shouldStop()) return
          executedTasks.add(task.id)
        }
        if (task.verdict?.pass !== true) await verifyTask(task)
        if (!shouldStop()) {
          reviewedTasks.add(task.id)
          notifyReviewed(task.id)
        }
      } catch (error) {
        if (!shouldStop()) {
          const worker = seatsById.get(task.workerId) || lead
          recordFatalFailure({
            id: worker.id,
            label: worker.label,
            model: worker.model,
            ok: false,
            error: String((error && error.message) || error),
            errorKind: 'unknown',
            apiError: true,
          }, 'task', worker, task)
        }
      }
    }

    await Promise.all(tasks.map((task) => runFlow(task)))

    if (stopped) {
      finishStopped()
      return
    }
    if (fatalFailure) {
      finishAborted()
      return
    }

    // ===== 全部任务验收/返工结束后，才由主管汇总裁决 =====
    synthesisStarted = true
    finalResult = await synthesize(lead, withSkills(cards[lead.id], []), {
      question: confirmedQuestion,
      images,
      tasks,
      results: tasks.map((task) => resultsByTask.get(task.id)),
      memories: memoriesText ? request.memories : null,
      fetchImpl: request.fetchImpl,
      timeoutMs: request.timeoutMs,
      emit,
      workspace,
      signal: runAbort.signal,
      guidance: takeGuidanceNow(),
      sharedMemory: synthesisMemoryBlock(sharedMemoryInput()),
    })
    if (stopped || (finalResult && finalResult.aborted === true)) {
      finishStopped()
      return
    }
    if (finalResult.ok === false) {
      recordFatalFailure(finalResult, 'synthesis', lead)
      if (finishAborted()) return
    }
    saveCheckpoint(snapshot('done'))

    emit({ type: 'all-done', mode: 'project', stopped: false })
  } finally {
    if (liveCheckpointTimer) clearInterval(liveCheckpointTimer)
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
  }
}

export { callProvider }
