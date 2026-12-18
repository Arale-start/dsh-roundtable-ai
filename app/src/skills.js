// 技能（Skill）：可复用的「做事方法包」。它只描述方法，不绑定任何编排：
// 成员卡通过 skillIds 引用技能，服务端在拼 system prompt 时把技能全文注入。
//
// 纯数据模块：不碰 DOM、不发请求，方便直接跑测试。

export const SKILL_LIMITS = Object.freeze({
  name: 40,
  emoji: 8,
  description: 120,
  instructions: 2400,
  perCard: 3,
  /** Total characters of the injected skill block for one seat. */
  blockChars: 3200,
})

/**
 * The built-in skill library.
 *
 * @type {ReadonlyArray<{id:string, emoji:string, name:string, description:string, instructions:string}>}
 */
export const PRESET_SKILLS = Object.freeze([
  {
    id: 'skill-fact-check',
    emoji: '🔎',
    name: '事实核查与引用',
    description: '把可核查断言拆开，标来源、时效与未核实项，不编造引用。',
    instructions: [
      '适用：回答里出现数字、时间、出处、「最新 / 第一 / 唯一」等可核查断言时。',
      '步骤：',
      '1. 把断言拆成可核查的小句，分别标成「事实 / 观点 / 预测」。',
      '2. 对每个事实句问：来源是什么？一手还是二手？发布时间？适用范围？',
      '3. 来源优先级：官方文档 / 论文 / 一手数据 > 权威媒体 / 行业报告 > 个人博客 / 论坛。',
      '4. 无法确认的写「未核实」；不要编造链接、论文名、法条编号或精确数字。',
      '5. 给结论时用「已核实 / 部分核实 / 未核实」三档标注，并说明它对结论的影响。',
      '输出：结论；证据（逐条带来源和时效）；未核实项；对结论的影响。',
    ].join('\n'),
  },
  {
    id: 'skill-code-review',
    emoji: '🧪',
    name: '代码审查',
    description: '按严重度查正确性、安全、性能与可维护性，给可执行的改法。',
    instructions: [
      '适用：用户贴代码 / diff / 报错，或要求 review、找 bug、优化实现时。',
      '步骤：',
      '1. 先复述代码意图和输入输出，确认你理解的和用户说的是同一件事。',
      '2. 按严重度检查：正确性（边界、空值、并发、错误处理）> 安全（注入、越权、密钥）> 性能 > 可维护性 > 风格。',
      '3. 每条问题写清：位置（函数/行）、触发条件、后果、具体改法；能写补丁就写补丁。',
      '4. 区分「必须改」和「建议改」，别用风格偏好淹没真问题。',
      '5. 信息不足（版本、运行环境、复现步骤）时，先列出你需要的信息。',
      '输出：结论；必须改；建议改；验证方式（测试或命令）。',
    ].join('\n'),
  },
  {
    id: 'skill-planning',
    emoji: '🧭',
    name: '结构化拆解与规划',
    description: '先定目标和验收标准，再拆里程碑、依赖、风险与下一步。',
    instructions: [
      '适用：目标大、步骤多，需要排期 / 分工 / 路线图时。',
      '步骤：',
      '1. 写清目标与验收标准（做到什么算完成），列出约束（时间、预算、人力、依赖）。',
      '2. 拆成 3–7 个里程碑，每个里程碑有可交付物和完成判据。',
      '3. 标依赖关系，找出关键路径；能并行的标出来。',
      '4. 列风险：最可能出错的点、触发信号、兜底方案。',
      '5. 给出下一步：今天 / 本周能做的第一件事。',
      '输出：目标与验收；里程碑表（阶段 / 产出 / 判据 / 依赖）；风险与兜底；下一步。',
    ].join('\n'),
  },
  {
    id: 'skill-data-analysis',
    emoji: '📈',
    name: '数据分析与表格',
    description: '先对齐口径，再清洗、对比、找异常，结论必须带数字依据。',
    instructions: [
      '适用：用户给数据 / 表格 / 指标，要求分析、对比、找原因或出表格时。',
      '步骤：',
      '1. 先确认口径：指标定义、时间范围、单位、样本量；口径不明先问，或假设并明确标注。',
      '2. 清洗：缺失、重复、异常值、幸存者偏差；说明处理方式。',
      '3. 分析顺序：总体趋势 → 分组对比 → 相关 vs 因果 → 异常点。',
      '4. 每个结论都给数据依据（数字、对比基准、变化幅度），不要只给形容词。',
      '5. 输出表格时用 Markdown 表格，列名带单位；给出如何复核。',
      '输出：结论；关键数字；口径与假设；异常 / 限制；复核方式。',
    ].join('\n'),
  },
  {
    id: 'skill-writing',
    emoji: '✍️',
    name: '写作润色',
    description: '先定读者和目的，再给结构、删空话、改具体，必要时给两个版本。',
    instructions: [
      '适用：用户要写 / 改文案、报告、邮件、说明文，或要求润色、精简、换语气时。',
      '步骤：',
      '1. 先定读者、目的、语气（正式 / 口语 / 说服 / 告知）和篇幅。',
      '2. 先给结构：开头一句结论，中间 2–4 个要点，结尾行动项。',
      '3. 删空话和重复；长句拆短；被动改主动；抽象词换成具体动作。',
      '4. 保留原意和事实，不新增未提供的信息；术语前后一致。',
      '5. 需要时给两个版本（如正式版 / 口语版），并说明差别。',
      '输出：改写结果；主要改动说明；仍需用户确认的信息。',
    ].join('\n'),
  },
  {
    id: 'skill-in-your-own-words',
    emoji: '🗣️',
    name: '用自己的话复述',
    description: '先复述目标、成功标准和关键假设，确认没有理解偏差。',
    instructions: [
      '适用：在给方案、拆任务、写总结之前，尤其是用户需求口语化或跨度较大时。',
      '步骤：',
      '1. 用 2–3 句自己的话复述：用户真正要的结果、要解决的问题、成功标准和硬约束。不要逐字照抄用户原话。',
      '2. 列出关键假设；如果有会改变方向但还不确定的点，明确指出它影响什么。',
      '3. 只有在理解有歧义、且会影响方向、架构或运行环境时才提问；能合理假设的不要停下来问。',
      '4. 如果当前调用要求输出 JSON，把复述写进 JSON 的 answer / understanding 或任务说明里，不要输出 JSON 之外的文字，不要改变 JSON 结构。',
      '输出：目标复述（2–3 句）＋关键假设＋必要时的确认问题。',
    ].join('\n'),
  },
  {
    id: 'skill-requirement-translation',
    emoji: '🧩',
    name: '需求术语转译',
    description: '把口语需求翻译成可执行的专业术语、约束和验收点。',
    instructions: [
      '适用：需要把用户的口语化描述转成任务简报、技术方案、验收标准或给其他成员的指令时。',
      '步骤：',
      '1. 保留用户原意和边界，不擅自扩展范围；区分「用户明确说的」和「为了可执行而补充的假设」。',
      '2. 把口语词汇映射成专业概念：输入/输出、约束、依赖、状态、接口、验收标准、风险等；不要堆术语。',
      '3. 为每个关键术语给出简短定义或例子；存在歧义时标明可选解释。',
      '4. 输出一份「专业版需求摘要」：目标、范围、关键概念、约束、验收标准、未决问题。',
      '5. 如果当前调用要求输出 JSON（例如主管计划），只把必要的转译写进任务 brief 或验收标准，不要输出 JSON 之外的文字。',
      '输出：专业版需求摘要（目标 / 范围 / 概念与定义 / 约束 / 验收 / 未决）。',
    ].join('\n'),
  },
])

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/** @param {unknown} raw */
export function normalizeSkill(raw) {
  if (!raw || typeof raw !== 'object') return null
  const name = text(raw.name, SKILL_LIMITS.name)
  const instructions = text(raw.instructions, SKILL_LIMITS.instructions)
  if (!name || !instructions) return null
  return {
    id: text(raw.id, 80) || name,
    emoji: text(raw.emoji, SKILL_LIMITS.emoji) || '🧰',
    name,
    description: text(raw.description, SKILL_LIMITS.description),
    instructions,
  }
}

/** @param {unknown} raw */
export function normalizeSkills(raw) {
  const list = Array.isArray(raw) ? raw : []
  const skills = []
  const seen = new Set()
  for (const item of list) {
    const skill = normalizeSkill(item)
    if (!skill || seen.has(skill.id)) continue
    seen.add(skill.id)
    skills.push(skill)
    if (skills.length >= SKILL_LIMITS.perCard) break
  }
  return skills
}

/** Look up skills by id from the preset library. */
export function skillsByIds(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : [])
  return PRESET_SKILLS.filter((skill) => wanted.has(skill.id))
}

/**
 * 把成员卡自带的技能（可存完整对象或只存 id）与架构自动技能合并。
 * 自动技能放在前面：总数被 SKILL_LIMITS.perCard 限制时先保留架构必需的方法。
 *
 * @param {unknown} card
 * @param {unknown} autoSkills
 */
export function resolveCardSkills(card, autoSkills = []) {
  const source = card && typeof card === 'object' ? card : {}
  const cardSkillIds = Array.isArray(source.skillIds) ? source.skillIds : []
  const explicit = [
    ...(Array.isArray(source.skills) ? source.skills : []),
    ...skillsByIds(cardSkillIds),
  ]
  return normalizeSkills([
    ...(Array.isArray(autoSkills) ? autoSkills : []),
    ...explicit,
  ])
}

/**
 * The text injected into a seat's system prompt: only the skills that seat has,
 * full instructions, hard-capped so a skill can never blow up the context.
 *
 * @param {unknown} raw
 */
export function skillsPromptBlock(raw) {
  const skills = normalizeSkills(raw)
  if (!skills.length) return ''
  const lines = ['', '', '【本座位启用的技能】按任务需要选用，不必强行套用；技能和你的角色卡冲突时以角色卡为准。']
  let used = 0
  for (const skill of skills) {
    const head = `\n◆ ${skill.name}${skill.description ? `：${skill.description}` : ''}`
    const body = `\n${skill.instructions}`
    const piece = head + body
    const room = SKILL_LIMITS.blockChars - used
    if (room <= head.length) break
    const clipped = piece.length > room ? piece.slice(0, room) : piece
    lines.push(clipped)
    used += clipped.length
  }
  return lines.join('')
}

/**
 * Keyword matchers used to pick skills automatically — no user configuration.
 * Matching happens per message / per sub-task; a miss simply injects nothing.
 */
const SKILL_MATCHERS = Object.freeze([
  {
    id: 'skill-code-review',
    pattern: /代码|函数|报错|异常|bug|接口|审查|review|diff|重构|性能|单元测试|堆栈/gi,
  },
  {
    id: 'skill-data-analysis',
    pattern: /数据|表格|指标|统计|占比|增长|趋势|样本|Excel|CSV|报表|平均值|同比/gi,
  },
  {
    id: 'skill-fact-check',
    pattern: /来源|出处|真的|可靠|核实|最新|政策|论文|引用|链接|事实|是不是真/gi,
  },
  {
    id: 'skill-planning',
    pattern: /计划|路线|排期|步骤|拆分|方案|怎么做|规划|学习路径|里程碑/gi,
  },
  {
    id: 'skill-writing',
    pattern: /写|润色|文案|邮件|报告|总结|改写|语气|措辞|稿件|介绍/gi,
  },
])

/**
 * Pick the skills that fit a piece of text (a user question or a sub-task).
 * Deterministic keyword scoring: no extra model call, no user setting.
 *
 * @param {unknown} text
 * @param {{ max?: number }} [options]
 */
export function pickSkills(text, options = {}) {
  const value = typeof text === 'string' ? text : ''
  const max = Number.isFinite(options.max) && options.max > 0 ? Math.min(options.max, 2) : 2
  if (!value.trim()) return []
  const scored = []
  for (const matcher of SKILL_MATCHERS) {
    const matches = value.match(matcher.pattern)
    if (!matches) continue
    scored.push({ id: matcher.id, score: matches.length, order: scored.length })
  }
  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  return skillsByIds(scored.slice(0, max).map((item) => item.id))
}
