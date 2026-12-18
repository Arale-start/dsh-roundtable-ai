// 项目组模式（主管调度）：主管拆任务 → worker 并行执行 → 主管汇总裁决。
//
// 和圆桌不同，这里有一个固定拓扑：一个 lead + 若干 worker。谁来演这些位置
// 由座位决定，每个座位绑定的成员卡只改变它的身份和产出规范，不改变拓扑。
//
// 事件（SSE）：
//   project-start   {lead, workers}
//   plan-delta      {text}                    主管规划/拆解的流式原文
//   project-plan    {tasks:[{id,title,workerId,workerLabel,...}], fallback?}
//   project-question {gate:{id,questions}}  （重大澄清门，流会在这里结束）
//   project-direct-delta {text}               兜底直答的流式正文
//   project-direct  {text, ok, error?, usage, context}  最终直答结果
//   tool-call       {phase, taskId?, toolCallId, name, category, summary, arguments}
//   tool-result     {phase, taskId?, toolCallId, name, category, summary, arguments, ok, error, text, ms}
//   reasoning-delta {phase, taskId?, text}   模型的思考/推理流
//   task-start      {taskId, workerId}
//   task-delta      {taskId, text}
//   task-done       {taskId, result}
//   synthesis-start {leadId}
//   synthesis-delta {text}
//   synthesis-done  {result}
//   project-aborted {report, failure, leadId, leadLabel, leadModel, usage}
//   all-done        {mode:'project', aborted?}
//   failed          {error}

import { callProvider } from './chat.js'
import { streamProvider } from './stream.js'
import { selectProviders } from './roster.js'
import { pickSkills, resolveCardSkills, skillsByIds, skillsPromptBlock } from './skills.js'
import { memoryPromptBlock } from './memory.js'
import { createToolEventReporter } from './tool-events.js'
import { looksLikeRawToolMarkup } from '../public/tool-markup.js'

export const PROJECT_LIMITS = Object.freeze({
  maxTasks: 5,
  /** 未通过的任务最多返工几次（不含初次执行）。1 = 失败任务最多执行 2 次。 */
  maxReworks: 1,
  /** 同一批并行执行的任务数上限（接 Harness 子进程后防止资源爆炸）。 */
  maxConcurrency: 3,
})

/** How much of the conversation the supervisor and workers get to see. */
export const PROJECT_CONTEXT = Object.freeze({
  maxHistoryRounds: 6,
  maxHistoryChars: 24_000,
  maxQuestionChars: 24_000,
  maxWorkerChars: 3_000,
})

function clip(value, limit) {
  const text = typeof value === 'string' ? value : ''
  return text.length > limit ? `${text.slice(0, limit)}\n（内容已截断）` : text
}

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

/**
 * The 【本次会话工作区】 prompt line. Empty when no workspace was passed, so
 * older callers keep byte-identical prompts.
 */
function workspaceBlock(workspace) {
  if (!workspace) return ''
  return `【本次会话工作区】${workspace}\n文件型产物请写入该目录并在结果中给出完整文件路径；不要写到该目录之外。`
}

/** Emit `reasoning-delta` SSE events for one phase. */
function reasoningEmitter(emit, extra) {
  return (text) => {
    if (typeof text === 'string' && text) emit({ type: 'reasoning-delta', ...extra, text })
  }
}

const LEAD_PROTOCOL = [
  '你是这个项目组的主管（supervisor）。你的职责：',
  '1. 先判断问题复杂度：寒暄、单一事实、简短建议这类**简单问题**，你直接回答，不要拆任务；',
  '2. 复杂问题才拆成可以并行执行的子任务，给每个执行成员写清楚任务说明（输入、产出要求、验收点）；',
  '3. 收齐结果后统一校验：结论是否一致、有没有冲突或遗漏，最后给出完整答案；',
  '4. 不要把所有工作都自己做完，也不要假装执行成员已经做过你没看到的事。',
  '5. 缺信息时先看能不能合理假设；只有答案会改变方向、架构或运行环境的阻塞问题才值得先问用户，用户回答后不得再次提问；',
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
].join('\n')

const DIRECT_PROTOCOL = [
  '你是项目组的主管。这次计划阶段没有产出一份可用的任务计划（或者不需要拆任务）。',
  '请直接回答用户的这一轮需求：先给结论，自然语言，默认 200–400 字；不要提任务拆解、不要提执行成员。',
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
  '你是项目组的主管，现在进入验收裁决阶段。逐个检查执行成员的产出是否满足用户需求和该任务的验收标准。',
  '1. 满足验收标准才 pass；缺失、跑题、关键信息不足则 fail，并给出可执行的重做反馈；',
  '2. 不要自己替成员补产出，不要因为“差不多”就放行；',
  '3. 只输出 JSON，不要解释、不要 markdown 围栏，格式：',
  '{"verdicts":[{"taskId":"t1","pass":true,"feedback":""}]}',
].join('\n')

/** 从验收裁决文本里抠出每个任务的结论；解析失败时全部放行（不阻塞主流程）。 */
export function parseVerdicts(text, tasks) {
  const all = Array.isArray(tasks) ? tasks : []
  const defaults = all.map((task) => ({ taskId: task.id, pass: true, feedback: '' }))
  if (typeof text !== 'string' || !text.trim()) return defaults
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return defaults
  let data = null
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return defaults
  }
  if (!data || !Array.isArray(data.verdicts)) return defaults
  const byId = new Map()
  for (const raw of data.verdicts) {
    if (!raw || typeof raw !== 'object') continue
    const id = typeof raw.taskId === 'string' ? raw.taskId.trim() : ''
    if (!id) continue
    byId.set(id, {
      taskId: id,
      pass: raw.pass !== false,
      feedback: typeof raw.feedback === 'string' ? raw.feedback.trim().slice(0, 600) : '',
    })
  }
  return defaults.map((fallback) => byId.get(fallback.taskId) || fallback)
}

/**
 * 主管验收：读全部产出 + 验收标准，输出每个任务的 pass/feedback。
 */
async function verifyWithLead(lead, leadCard, { question, tasks, results, fetchImpl, timeoutMs, harness, emit = () => {}, workspace, signal }) {
  const workspacePath = normalizeWorkspace(workspace)
  const lines = tasks.map((task, index) => {
    const result = results[index]
    const body = result && result.ok ? result.text : `（失败：${(result && result.error) || '没有结果'}）`
    return [
      `### ${task.id} ${task.title}`,
      `验收标准：${task.acceptance || task.brief}`,
      `执行成员（${task.workerLabel}）产出：`,
      clip(body, PROJECT_CONTEXT.maxWorkerChars),
    ].join('\n')
  })
  const user = [
    `用户这一轮的完整需求：\n${clip(question, PROJECT_CONTEXT.maxQuestionChars)}`,
    ...(workspacePath ? ['', workspaceBlock(workspacePath)] : []),
    '',
    '子任务与产出：',
    lines.join('\n\n'),
    '',
    '逐项裁决（只输出 JSON）。',
  ].join('\n')

  const result = await callProvider(lead, {
    messages: plainMessages(VERIFY_PROTOCOL + cardBlock(leadCard), user),
    fetchImpl,
    timeoutMs,
    signal,
    onReasoning: reasoningEmitter(emit, { phase: 'verify' }),
    ...createToolEventReporter(emit, { phase: 'verify' }),
    ...(harness || {}),
  })
  if (!result.ok) {
    return {
      id: lead.id,
      label: lead.label,
      model: lead.model,
      verdicts: null,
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
    verdicts: parseVerdicts(result.text, tasks),
    usage: result.usage || null,
    context: result.context || null,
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
    tasks.push({
      title: title || '子任务',
      brief: brief || title,
      acceptance,
      deliverable: raw.deliverable === 'file' ? 'file' : 'text',
      dependsOnRaw,
    })
    if (tasks.length >= PROJECT_LIMITS.maxTasks) break
  }
  return tasks.length ? tasks : null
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

function plainMessages(system, user) {
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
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
export async function planWithLead(lead, leadCard, { question, history, seats, memories, fetchImpl, timeoutMs, clarify = null, harness, emit = () => {}, workspace, signal }) {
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
    `用户这一轮的需求：\n${clip(question, PROJECT_CONTEXT.maxQuestionChars)}`,
    '',
    `项目组成员：\n${rosterText}`,
    '',
    answered ? `${answered}\n\n` : '',
    '先判断复杂度：如果是简单问题（寒暄、单一事实、简短建议，不需要多人分工/验收），你自己直接回答，不要拆任务；',
    '只有复杂问题才拆成 2–' + PROJECT_LIMITS.maxTasks + ' 个可以并行执行的子任务。',
    canAsk
      ? '如果缺少会实质改变制作方向、整体架构或运行环境的阻塞信息，你可以先问用户；能合理假设的不要问，风格偏好等低影响细节不要问。'
      : '用户已经完成确认。不要再输出 clarify，必须直接输出 direct 或 tasks。',
    canAsk
      ? '确认：{"mode":"clarify","questions":[{"id":"env","title":"部署环境选哪一个？","why":"它会改变依赖和验收方式","impact":"environment","blocking":true,"required":true,"options":[{"id":"docker","label":"Docker Compose","description":"本地和服务器一致","recommended":true},{"id":"local","label":"本地直接运行","description":"最快开始，但迁移要再处理"}]}]}'
      : '',
    canAsk
      ? '提问约束：最多 3 个问题；每个问题至少 2 个不同选项，标 blocking=true，并写清 impact（direction / architecture / environment）；不要询问 API Key、密码等敏感信息。'
      : '',
    '只输出 JSON，不要解释、不要 markdown 围栏，' + (canAsk ? '三种格式选一种：' : '在 direct 和 tasks 中选一种：'),
    '简单：{"mode":"direct","answer":"给用户的最终回答"}',
    '复杂：{"mode":"tasks","tasks":[{"title":"子任务标题","brief":"给执行成员的完整说明：要做什么、输入、产出格式","acceptance":"怎么算完成：可验证的验收点","deliverable":"text 或 file","dependsOn":["t1"]}]}',
  ].join('\n')

  // 规划走流式：`plan-delta` 让主管的拆解过程也滚动可见；最终仍从完整文本
  // 里解析 JSON，parseLeadOutput 的契约不变。
  const result = await streamProvider(lead, {
    messages: plainMessages(LEAD_PROTOCOL + cardBlock(leadCard), user),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => emit({ type: 'plan-delta', text }),
    onReasoning: reasoningEmitter(emit, { phase: 'plan' }),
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
    ok: true,
  }
}

/**
 * 计划失败/无法解析时的兜底：让主管直接答一次，保证这一轮一定有答案（或明确的错误）。
 * 同样走流式：正文通过 `project-direct-delta` 逐块下发，最后仍有 `project-direct`。
 *
 * @returns {Promise<{ok:boolean, text:string, error?:string, usage?:any, context?:any}>}
 */
async function answerDirectly(lead, leadCard, { question, history, memories, fetchImpl, timeoutMs, emit = () => {}, workspace, signal }) {
  const workspacePath = normalizeWorkspace(workspace)
  const user = [
    history ? `${history}\n\n` : '',
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户这一轮的需求：\n${clip(question, PROJECT_CONTEXT.maxQuestionChars)}`,
  ].join('\n')
  const result = await streamProvider(lead, {
    messages: plainMessages(DIRECT_PROTOCOL + cardBlock(leadCard), user),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => emit({ type: 'project-direct-delta', text }),
    onReasoning: reasoningEmitter(emit, { phase: 'direct' }),
    ...createToolEventReporter(emit, { phase: 'direct' }),
  })
  return {
    id: lead.id,
    label: lead.label,
    model: lead.model,
    ok: result.ok === true && typeof result.text === 'string' && result.text.trim() !== '',
    text: result.ok && typeof result.text === 'string' ? result.text : '',
    error: result.ok ? '主管返回了空答案' : (result.error || '主管调用失败'),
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
 * Deterministic lead-voice failure notice. No extra model call is made: the
 * user asked for the round to stop and explain the failure immediately.
 */
export function buildAbortReport({ failure, tasks, resultsByTask, usage }) {
  const list = Array.isArray(tasks) ? tasks : []
  const results = resultsByTask instanceof Map ? resultsByTask : new Map()
  const done = list.filter((task) => {
    const result = results.get(task.id)
    return result && result.ok === true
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
  const phase = FAILURE_PHASE_LABELS[failure.phase] || '任务执行'
  const taskText = failure.taskId
    ? ` · 子任务 ${failure.taskId}${failure.taskTitle ? `「${failure.taskTitle}」` : ''}${failure.attempt ? ` · 第 ${failure.attempt} 次尝试` : ''}`
    : ''
  const lines = [
    '**本轮已中止。** 主管在收到第一个 API/协议失败后立即停止：没有继续执行剩余子任务，没有进入验收、返工或再次汇总。',
    '',
    `- 失败阶段：${phase}`,
    `- 失败成员：${failure.label}${failure.model ? `（${failure.model}）` : ''}${taskText}`,
    `- 错误类型：${failureKindLabel(failure)}`,
    `- 错误详情：${failure.error || '上游没有给出可用错误信息'}`,
  ]
  if (list.length) {
    lines.push(`- 子任务状态：${done} 项完成 / ${failed} 项失败 / ${cancelled} 项已中止 / ${pending} 项未开始`)
  }
  if (usage > 0) {
    lines.push(`- 本轮已用：约 ${Number(usage).toLocaleString('en-US')} tokens；没有产生新的验收/返工/汇总调用。`)
  }
  lines.push(
    '',
    '这不是任务内容质量问题，所以没有返工；上游 API 已经失败，继续重跑只会重复消耗时间和 token。',
    '',
    `建议：${failureAdvice(failure)}`,
  )
  return lines.join('\n')
}

/** 执行一个子任务（流式）。feedback 存在时是返工，说明会拼进任务。 */
export async function runTask(worker, workerCard, task, { question, memories, fetchImpl, timeoutMs, emit, harness, workspace, signal }) {
  const workspacePath = normalizeWorkspace(workspace)
  emit({ type: 'task-start', taskId: task.id, workerId: worker.id, attempt: task.attempts })
  const user = [
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户这一轮的完整需求：\n${clip(question, PROJECT_CONTEXT.maxQuestionChars)}`,
    '',
    `主管分给你的子任务「${task.title}」：\n${task.brief}`,
    task.deliverable === 'file'
      ? workspacePath
        ? `\n产出类型：文件。请把成品文件写入本次会话工作区（${workspacePath}），并在回答里给出完整文件路径；不要写到该目录之外。`
        : '\n产出类型：文件。请在回答里给出成品内容和建议文件名（接工具后由你落盘并给出路径）。'
      : '\n产出类型：文本。',
    task.feedback ? `\n主管验收未通过，请按反馈返工：\n${task.feedback}` : '',
    '',
    '只完成这个子任务，输出可以直接交给主管验收的结果。',
  ].join('\n')
  const result = await streamProvider(worker, {
    messages: plainMessages(WORKER_PROTOCOL + cardBlock(workerCard), user),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => emit({ type: 'task-delta', taskId: task.id, text }),
    onReasoning: reasoningEmitter(emit, { phase: 'task', taskId: task.id }),
    ...createToolEventReporter(emit, { phase: 'task', taskId: task.id }),
    ...(harness || {}),
  })
  emit({ type: 'task-done', taskId: task.id, result })
  return result
}

/** 主管汇总（流式），把最终答案交给用户。 */
async function synthesize(lead, leadCard, { question, tasks, results, memories, fetchImpl, timeoutMs, emit, workspace, signal }) {
  const workspacePath = normalizeWorkspace(workspace)
  emit({ type: 'synthesis-start', leadId: lead.id })
  const lines = tasks.map((task, index) => {
    const result = results[index]
    const body = result && result.ok ? result.text : `（失败：${(result && result.error) || '没有结果'}）`
    const verdictText = task.verdict
      ? (task.verdict.pass ? '验收：通过' : '验收：未通过')
      : ''
    const title = `## ${task.title}（执行成员：${task.workerLabel}${verdictText ? `，${verdictText}` : ''}）`
    return `${title}\n${clip(body, PROJECT_CONTEXT.maxWorkerChars)}`
  })
  const user = [
    memories ? `${memoryPromptBlock(memories).trim()}\n\n` : '',
    workspacePath ? `${workspaceBlock(workspacePath)}\n\n` : '',
    `用户的需求：\n${clip(question, PROJECT_CONTEXT.maxQuestionChars)}`,
    '',
    '执行成员的产出：',
    lines.join('\n\n'),
    '',
    '请按主管职责汇总裁决，给用户一个完整答案。',
  ].join('\n')

  const result = await streamProvider(lead, {
    messages: plainMessages(SYNTH_PROTOCOL + cardBlock(leadCard), user),
    fetchImpl,
    timeoutMs,
    signal,
    onDelta: (text) => emit({ type: 'synthesis-delta', text }),
    onReasoning: reasoningEmitter(emit, { phase: 'synthesis' }),
    ...createToolEventReporter(emit, { phase: 'synthesis' }),
  })
  emit({ type: 'synthesis-done', result })
  return result
}

/**
 * 项目组的一轮完整流程。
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
 *   harness?: { tools: any[], toolExecutor: (call: any) => Promise<any>, maxToolRounds?: number },
 * }} request
 */
export async function runProjectStream(request) {
  const emit = typeof request.emit === 'function' ? request.emit : () => {}
  const harness = request.harness && typeof request.harness === 'object' ? request.harness : null
  // P0 会话产物工作区：只作为 prompt 里的提示传给主管/worker/验收/汇总，
  // 服务端本身不落盘；为空时 prompt 与旧版完全一致。
  const workspace = normalizeWorkspace(request.workspace || (request.resume && request.resume.workspace) || '')
  const question = typeof request.question === 'string' ? request.question.trim() : ''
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

  let tasks = []
  const resultsByTask = new Map()
  let finalResult = null
  let verifyRounds = 0
  let reworks = 0
  let planUsage = resume && resume.planUsage ? resume.planUsage : null
  let verifyUsage = resume && Array.isArray(resume.verifyUsage) ? resume.verifyUsage.slice(-12) : []

  const snapshot = (phase) => ({
    phase,
    verifyRounds,
    reworks,
    planUsage,
    verifyUsage,
    gate,
    tasks: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      brief: task.brief,
      acceptance: task.acceptance || '',
      deliverable: task.deliverable === 'file' ? 'file' : 'text',
      dependsOn: task.dependsOn || [],
      workerId: task.workerId,
      workerLabel: task.workerLabel,
      workerColor: task.workerColor || '',
      workerModel: task.workerModel || '',
      attempts: task.attempts || 0,
      verdict: task.verdict || null,
      feedback: task.feedback || '',
    })),
    results: Object.fromEntries([...resultsByTask.entries()].map(([id, result]) => [id, {
      ok: result && result.ok === true,
      text: String((result && result.text) || '').slice(0, 24_000),
      error: String((result && result.error) || '').slice(0, 2_000),
      apiError: result && result.apiError === true,
      errorKind: (result && result.errorKind) || '',
      aborted: result && result.aborted === true,
      ms: (result && result.ms) || 0,
      usage: (result && result.usage) || null,
    }])),
    final: finalResult,
  })

  const runStartedAt = Date.now()
  const runAbort = new AbortController()
  let fatalFailure = null
  const recordFailure = (result, phase, seat, task) => {
    if (fatalFailure || !result || result.ok === true) return false
    if (result.apiError === false) return false
    fatalFailure = makeFailure({ result, phase, seat, task })
    try {
      runAbort.abort()
    } catch {
      /* already aborted */
    }
    return true
  }
  const usageOfRun = () => usageTokensOf(
    planUsage,
    [...resultsByTask.values()],
    verifyUsage,
    finalResult && finalResult.usage,
  )
  const finishAborted = () => {
    if (!fatalFailure) return false
    const usage = usageOfRun()
    const report = buildAbortReport({
      failure: fatalFailure,
      tasks,
      resultsByTask,
      usage,
    })
    finalResult = {
      ok: false,
      aborted: true,
      failure: fatalFailure,
      error: fatalFailure.error,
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
      failure: fatalFailure,
      usage: usage || null,
    })
    saveCheckpoint(snapshot('done'))
    emit({ type: 'all-done', mode: 'project', aborted: true })
    return true
  }

  // 没有带回答的续跑：直接把等待中的确认门重新交给客户端，不重复调用模型。
  if (!resumeTasks && gate && !clarifyAnswers) {
    saveCheckpoint(snapshot('awaiting-user'))
    emit({ type: 'project-question', gate, usage: planUsage, context: null })
    return { awaitingUser: true }
  }

  if (resumeTasks) {
    tasks = resumeTasks.map((task, index) => ({
      id: String(task.id || `t${index + 1}`),
      title: String(task.title || '子任务'),
      brief: String(task.brief || ''),
      acceptance: String(task.acceptance || ''),
      deliverable: task.deliverable === 'file' ? 'file' : 'text',
      dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn.slice(0, 4) : [],
      workerId: String(task.workerId || ''),
      workerLabel: String(task.workerLabel || '成员'),
      workerColor: String(task.workerColor || ''),
      workerModel: String(task.workerModel || ''),
      attempts: Number.isFinite(task.attempts) ? task.attempts : 0,
      verdict: task.verdict && typeof task.verdict === 'object'
        ? { pass: task.verdict.pass !== false, feedback: String(task.verdict.feedback || '') }
        : null,
      feedback: String(task.feedback || ''),
    }))
    const savedResults = resume.results && typeof resume.results === 'object' ? resume.results : {}
    for (const task of tasks) {
      const result = savedResults[task.id]
      if (result && result.ok === true && typeof result.text === 'string' && result.text.trim()) {
        resultsByTask.set(task.id, {
          ok: true,
          text: result.text,
          error: '',
          ms: Number(result.ms) || 0,
          usage: result.usage || null,
        })
      }
    }
    const planTasks = tasks.map((task) => {
      const result = resultsByTask.get(task.id)
      return result
        ? { ...task, text: result.text, ok: true, status: 'done', error: '', ms: result.ms, usage: result.usage }
        : { ...task, text: '', ok: true, status: 'pending', error: '', ms: 0, usage: null }
    })
    emit({ type: 'project-plan', tasks: planTasks, fallback: false, resumed: true, usage: planUsage })
    saveCheckpoint(snapshot('executing'))
  } else {
    const plan = await planWithLead(lead, leadPlanCard, {
      question,
      history,
      seats,
      memories: memoriesText ? request.memories : null,
      fetchImpl: request.fetchImpl,
      timeoutMs: request.timeoutMs,
      clarify: gate && clarifyAnswers ? { gate, answers: clarifyAnswers } : null,
      harness,
      emit,
      workspace,
      signal: runAbort.signal,
    })
    const planCallUsage = mergeUsage(planUsage, plan.usage || null)
    planUsage = planCallUsage
    if (plan.ok === false) {
      recordFailure(plan, 'plan', lead)
      finishAborted()
      return
    }

    // 主管判断为简单问题：直接回答，不拆任务、不验收、不汇总。
    if (plan.mode === 'direct' && plan.answer) {
      // 规划阶段的流是带 JSON 外壳的原文；这里再补一个干净的直答增量，
      // 让前端可以把它当作最终答案流来渲染。
      emit({ type: 'project-direct-delta', text: plan.answer })
      emit({
        type: 'project-direct',
        leadId: lead.id,
        text: plan.answer,
        ok: true,
        usage: planCallUsage,
        context: plan.context || null,
      })
      emit({ type: 'all-done', mode: 'project' })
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
        question,
        history,
        memories: memoriesText ? request.memories : null,
        fetchImpl: request.fetchImpl,
        timeoutMs: request.timeoutMs,
        emit,
        workspace,
        signal: runAbort.signal,
      })
      if (fallback.ok === false) {
        planUsage = mergeUsage(planCallUsage, fallback.usage || null)
        recordFailure(fallback, 'direct', lead)
        finishAborted()
        return
      }
      emit({
        type: 'project-direct',
        leadId: lead.id,
        text: fallback.text,
        ok: fallback.ok,
        error: fallback.error || '',
        usage: mergeUsage(planCallUsage, fallback.usage || null),
        context: fallback.context || plan.context || null,
      })
      emit({ type: 'all-done', mode: 'project' })
      return
    }

    tasks = assignTasks(plan.tasks, lead, workers)
    resolveDependencies(tasks)
    planUsage = planCallUsage
    gate = null
    for (const task of tasks) {
      task.attempts = 0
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

  /** 跑一个任务（含技能匹配），结果写回 resultsByTask。 */
  const runOne = async (task) => {
    task.attempts += 1
    const worker = seats.find((seat) => seat.id === task.workerId) || lead
    const workerCard = withSkills(cards[worker.id], pickSkills(`${task.title}\n${task.brief}`, { max: 1 }))
    const result = await runTask(worker, workerCard, task, {
      question,
      memories: memoriesText ? request.memories : null,
      fetchImpl: request.fetchImpl,
      timeoutMs: request.timeoutMs,
      emit,
      harness,
      workspace,
      signal: runAbort.signal,
    })
    recordFailure(result, 'task', worker, task)
    return result
  }

  // 1) 按依赖拓扑执行：已经成功完成的任务（来自检查点）跳过，只跑未完成/失败的。
  const attempted = new Set(resultsByTask.keys())
  while (!fatalFailure && attempted.size < tasks.length) {
    let batch = tasks.filter((task) => !attempted.has(task.id) && (task.dependsOn || []).every((id) => attempted.has(id)))
    if (!batch.length) batch = tasks.filter((task) => !attempted.has(task.id)) // 成环兜底：照跑，避免死锁
    const batchResults = await mapLimit(
      batch,
      PROJECT_LIMITS.maxConcurrency,
      runOne,
      () => Boolean(fatalFailure),
    )
    batch.forEach((task, index) => {
      const result = batchResults[index]
      if (!result) return
      resultsByTask.set(task.id, result)
      attempted.add(task.id)
    })
    if (fatalFailure) {
      finishAborted()
      return
    }
    saveCheckpoint(snapshot('executing'))
  }

  // 2) 主管验收；未通过的任务最多返工 maxReworks 次（只重做失败任务本身，不连锁下游）。
  verifyRounds = 0
  reworks = 0
  let pending = tasks
  while (pending.length) {
    emit({ type: 'verify-start', round: verifyRounds + 1 })
    const verification = await verifyWithLead(lead, withSkills(cards[lead.id], []), {
      question,
      tasks,
      results: tasks.map((task) => resultsByTask.get(task.id)),
      fetchImpl: request.fetchImpl,
      timeoutMs: request.timeoutMs,
      harness,
      emit,
      workspace,
      signal: runAbort.signal,
    })
    verifyRounds += 1
    if (verification.usage) verifyUsage.push(verification.usage)
    if (!verification.ok) {
      recordFailure(verification, 'verify', lead)
      if (finishAborted()) return
    }
    // A verification call that returns no usable verdicts (but did not hit an
    // API failure) is treated as pass-all; API failures already aborted above.
    const verdicts = verification.ok && verification.verdicts ? verification.verdicts : parseVerdicts(null, tasks)
    tasks.forEach((task, index) => {
      task.verdict = verdicts[index] || { taskId: task.id, pass: true, feedback: '' }
    })
    emit({ type: 'verify-done', verdicts, usage: verification.usage || null })
    saveCheckpoint(snapshot('verifying'))

    const failed = tasks.filter((task) => task.verdict && task.verdict.pass === false)
    if (!failed.length || reworks >= PROJECT_LIMITS.maxReworks) break
    reworks += 1
    for (const task of failed) {
      task.feedback = task.verdict.feedback || '按验收标准重做。'
      emit({ type: 'task-rework', taskId: task.id, feedback: task.feedback, round: reworks })
    }
    const reworkResults = await mapLimit(
      failed,
      PROJECT_LIMITS.maxConcurrency,
      runOne,
      () => Boolean(fatalFailure),
    )
    failed.forEach((task, index) => {
      if (reworkResults[index]) resultsByTask.set(task.id, reworkResults[index])
    })
    if (fatalFailure) {
      finishAborted()
      return
    }
    saveCheckpoint(snapshot('executing'))
    pending = failed
  }

  finalResult = await synthesize(lead, withSkills(cards[lead.id], []), {
    question,
    tasks,
    results: tasks.map((task) => resultsByTask.get(task.id)),
    memories: memoriesText ? request.memories : null,
    fetchImpl: request.fetchImpl,
    timeoutMs: request.timeoutMs,
    emit,
    workspace,
    signal: runAbort.signal,
  })
  if (finalResult.ok === false) {
    recordFailure(finalResult, 'synthesis', lead)
    if (finishAborted()) return
  }
  saveCheckpoint(snapshot('done'))

  emit({ type: 'all-done', mode: 'project' })
}

export { callProvider }
