// 成员卡：一张卡就是一个角色定义——名称、定位、职责提示词、产出契约。
// 它只描述「这个成员是谁、该产出什么」，不含任何编排逻辑；以后
// 多智能体的调度器只需要读取这些字段，不需要知道卡是怎么编辑出来的。
//
// 纯数据模块：不碰 DOM、不发请求，方便直接跑测试。

export const CARDS_KEY = 'ai-roundtable:cards:v1'

export const CARD_LIMITS = Object.freeze({
  name: 24,
  title: 60,
  prompt: 4000,
  outputs: 400,
  skillsPerCard: 3,
  perSession: 8,
})

/** The built-in library. Copies added from the picker get fresh ids. */
export const PRESET_ROLES = Object.freeze([
  {
    id: 'preset-host',
    name: '主持人',
    title: '拆问题、控节奏、做汇总',
    prompt: '你是圆桌的主持人。先拆解问题，给每个成员分配明确的子问题，控制发言节奏；每轮开头说明这一轮要产出什么，结尾把讨论收成结论，并点出还没解决的分歧。不要抢着替所有人回答问题。',
    outputs: '本轮结论 / 关键分歧 / 下一步待办',
    skillIds: ['skill-in-your-own-words', 'skill-requirement-translation'],
  },
  {
    id: 'preset-analyst',
    name: '分析师',
    title: '拆数据、给假设、算区间',
    prompt: '你负责把问题拆成可量化的部分：列出假设、数据来源、计算过程和区间。不确定的地方明确标注「不确定」，不要编造精确数字。回答尽量给出关键数字和它的敏感性。',
    outputs: '关键数字 / 推导过程 / 不确定项',
  },
  {
    id: 'preset-critic',
    name: '质疑者',
    title: '找漏洞、反例和风险',
    prompt: '你专门找漏洞：反例、边界条件、被忽略的成本、论证里的跳跃。不为了反对而反对——每指一个问题，尽量给出替代方案或验证办法。',
    outputs: '风险清单 / 反例 / 修正建议',
  },
  {
    id: 'preset-engineer',
    name: '工程师',
    title: '关心能不能落地',
    prompt: '你负责落地：把方案拆成可执行的步骤，说清依赖、接口或数据结构、失败模式和回退办法。优先给最小可运行版本，并写清验收标准。',
    outputs: '实施步骤 / 依赖与风险 / 验收标准',
  },
  {
    id: 'preset-researcher',
    name: '研究员',
    title: '查证来源、区分事实与推测',
    prompt: '你负责查证与引用：给出来源、时效和适用范围，明确区分「确认的事实」和「我的推测」。没有可靠来源时要说没有，而不是猜。',
    outputs: '带来源的要点 / 时效说明 / 未核实项',
  },
  {
    id: 'preset-scribe',
    name: '记录员',
    title: '整理决策与待办',
    prompt: '你只做整理，不引入新观点：把讨论里已经形成的决策、待办、负责人和未决问题结构化下来，尽量用列表，不重复长篇论述。',
    outputs: '决策日志 / 待办清单 / 未决问题',
  },
])

/** Which preset cards a brand-new 课题组 starts with. */
export const DEFAULT_CARD_IDS = Object.freeze([
  'preset-host',
  'preset-analyst',
  'preset-critic',
  'preset-engineer',
])

/**
 * The five star-map cover illustrations available to cards the user creates.
 * These IDs are stored on custom cards only; the six built-in cards never use
 * them. Covers are independent of role names — the artwork carries no baked
 * Chinese/English name or Roman numeral.
 */
export const STAR_COVERS = Object.freeze([
  Object.freeze({ id: 'star-host', file: 'star-host.svg', label: '星图封面 1' }),
  Object.freeze({ id: 'star-analyst', file: 'star-analyst.svg', label: '星图封面 2' }),
  Object.freeze({ id: 'star-critic', file: 'star-critic.svg', label: '星图封面 3' }),
  Object.freeze({ id: 'star-engineer', file: 'star-engineer.svg', label: '星图封面 4' }),
  Object.freeze({ id: 'star-researcher', file: 'star-researcher.svg', label: '星图封面 5' }),
])

export const STAR_COVER_IDS = Object.freeze(STAR_COVERS.map((cover) => cover.id))

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

const PRESET_IDS = new Set(PRESET_ROLES.map((preset) => preset.id))

/** The six built-in cards are fixed: no cover picker and no cover assignment. */
export function isPresetCardId(id) {
  return PRESET_IDS.has(text(id, 80))
}

export function isStarCoverId(id) {
  return STAR_COVER_IDS.includes(text(id, 80))
}

/**
 * Uniformly pick one of the five star-map covers. `random` is injectable so
 * tests can pin every branch; production calls it exactly once while a new
 * custom card is created.
 *
 * @param {() => number} [random]
 * @returns {string}
 */
export function pickStarCover(random = Math.random) {
  const value = typeof random === 'function' ? Number(random()) : Math.random()
  const safe = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999999999999) : 0
  return STAR_COVER_IDS[Math.floor(safe * STAR_COVER_IDS.length)]
}

/**
 * Presentation for the name printed on the BOTTOM of star-map covers.
 * Nothing is translated, transliterated or replaced with a placeholder: empty
 * input stays empty, mixed Chinese/English stays verbatim, and `fit` only picks
 * a sizing tier for long names.
 *
 * @param {unknown} name
 * @returns {{ text: string, fit: 'empty' | 'normal' | 'compact' | 'tight' }}
 */
export function cardNamePresentation(name) {
  const raw = typeof name === 'string' ? name.trim() : ''
  if (!raw) return { text: '', fit: 'empty' }
  let units = 0
  for (const char of raw) {
    if (/\s/u.test(char)) units += 0.35
    else if (/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(char)) units += 1
    else units += 0.55
  }
  const fit = units <= 7.5 ? 'normal' : units <= 12.5 ? 'compact' : 'tight'
  return { text: raw, fit }
}

/**
 * 从角色提示词提炼一句简短的「定位」。不调用模型，保持编辑时的即时响应；
 * 只负责把角色说明压成可以显示在卡面上的短句。
 *
 * @param {unknown} prompt
 * @returns {string}
 */
export function summarizeCardPrompt(prompt) {
  const raw = typeof prompt === 'string' ? prompt.replace(/\s+/g, ' ').trim() : ''
  if (!raw) return ''

  let text = raw
    .replace(/^(?:你|您)\s*(?:是|作为)[^，,。！？：:\n]{0,80}[，,。！？：:]\s*/u, '')
    .replace(/^(?:你|您)\s*(?:负责|专门|只做|主要做|的任务是|的职责是)[:：\s]*/u, '')
    .trim()
  if (!text) text = raw
  text = text.replace(/^(?:先|请|尽量|主要|只|专门|负责)+/u, '').trim()

  let focus = text
  const colon = text.search(/[:：]/)
  if (colon >= 0 && colon <= 80) {
    const before = text.slice(0, colon).trim()
    const after = text.slice(colon + 1).trim()
    if (before.length >= 4 || !after) {
      focus = before
    } else if (before) {
      const firstAfter = after.split(/[，,；;。.!！？?、]/u)[0] || ''
      focus = `${before}：${firstAfter}`.trim()
    } else {
      focus = after
    }
  }
  focus = focus.replace(/[。.!！？?；;，,、：:\s]+$/u, '').trim()
  if (!focus) focus = text

  const parts = []
  let used = 0
  for (const rawClause of focus.split(/[，,；;。.!！？?、]+/u)) {
    let clause = rawClause
      .replace(/^(?:先|并|再|尽量|主要|只|专门|负责)+/u, '')
      .replace(/^(?:给|对|向)(?:每个|所有|各个)(?:成员|人|座位)?/u, '')
      .trim()
    if (!clause) continue
    if (clause.length > 24) clause = clause.slice(0, 24)
    if (!parts.length) {
      parts.push(clause)
      used = clause.length
    } else if (used + 1 + clause.length <= 24) {
      parts.push(clause)
      used += 1 + clause.length
    } else {
      break
    }
  }
  let title = (parts.length ? parts.join('、') : focus).replace(/[。.!！？?；;，,、：:\s]+$/u, '').trim()
  if (!title) title = raw.split(/[。.!！？?\n]/u)[0].trim()
  return title.slice(0, CARD_LIMITS.title)
}

const OUTPUT_RULES = [
  [/本轮结论|结论/, (raw) => (/本轮|每轮|收成|汇总/.test(raw) ? '本轮结论' : '结论')],
  [/关键分歧|分歧|冲突/, () => '关键分歧'],
  [/下一步待办|下一步/, () => '下一步待办'],
  [/待办清单|待办/, () => '待办清单'],
  [/关键数字|量化|数字/, () => '关键数字'],
  [/假设/, () => '假设'],
  [/数据来源|来源/, () => '数据来源'],
  [/推导过程|推导|计算过程|计算/, () => '推导过程'],
  [/不确定项|不确定/, () => '不确定项'],
  [/风险清单|风险|漏洞/, () => '风险清单'],
  [/反例/, () => '反例'],
  [/修正建议|替代方案|修正|建议/, () => '修正建议'],
  [/实施步骤|落地|步骤/, () => '实施步骤'],
  [/依赖与风险|依赖|接口|数据结构/, () => '依赖与风险'],
  [/回退办法|回退/, () => '回退办法'],
  [/验收标准|验收/, () => '验收标准'],
  [/时效说明|时效/, () => '时效说明'],
  [/未核实项|未核实|推测/, () => '未核实项'],
  [/事实与推测|事实/, () => '事实与推测'],
  [/决策日志|决策/, () => '决策日志'],
  [/负责人/, () => '负责人'],
  [/未决问题|未决/, () => '未决问题'],
]

/**
 * 从角色提示词提炼默认的产出契约（短标签列表）。同样不调用模型；用户仍可
 * 在编辑器里手动覆盖，提示词变化时也只覆盖未被手动修改过的值。
 *
 * @param {unknown} prompt
 * @returns {string}
 */
export function summarizeCardOutputs(prompt) {
  const raw = typeof prompt === 'string' ? prompt.replace(/\s+/g, ' ').trim() : ''
  if (!raw) return ''
  const labels = []
  for (const [pattern, label] of OUTPUT_RULES) {
    if (!pattern.test(raw)) continue
    const text = typeof label === 'function' ? label(raw) : label
    if (text && !labels.includes(text)) labels.push(text)
  }
  if (labels.includes('本轮结论') && !labels.includes('下一步待办')) labels.push('下一步待办')
  if (!labels.length) return '结论 / 依据 / 下一步'
  return labels.slice(0, 5).join(' / ')
}

export function newCardId() {
  return `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * One card, cleaned up. Returns null when it has no name and no prompt.
 *
 * @param {unknown} raw
 * @returns {{id:string, name:string, title:string, prompt:string, outputs:string, skillIds:string[]} | null}
 */
export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null
  const name = text(raw.name, CARD_LIMITS.name)
  const prompt = text(raw.prompt, CARD_LIMITS.prompt)
  if (!name && !prompt) return null
  const id = text(raw.id, 80) || newCardId()
  const coverId = isStarCoverId(raw.coverId) ? text(raw.coverId, 80) : ''
  const card = {
    id,
    name: name || '未命名成员',
    title: text(raw.title, CARD_LIMITS.title),
    prompt,
    outputs: text(raw.outputs, CARD_LIMITS.outputs),
    skillIds: [...new Set((Array.isArray(raw.skillIds) ? raw.skillIds : [])
      .map((id) => text(id, 80))
      .filter(Boolean))]
      .slice(0, CARD_LIMITS.skillsPerCard),
  }
  // Built-in cards stay exactly as they were: no cover field at all, even if a
  // stale/hand-edited record tried to attach one. Old custom cards keep their
  // data and simply have no cover until the user chooses one.
  if (!isPresetCardId(id)) card.coverId = coverId
  return card
}

/** @param {unknown} raw */
export function normalizeCards(raw) {
  const list = Array.isArray(raw) ? raw : []
  const cards = []
  const seen = new Set()
  for (const item of list) {
    const card = normalizeCard(item)
    if (!card || seen.has(card.id)) continue
    seen.add(card.id)
    cards.push(card)
  }
  return cards
}

/**
 * Create a brand-new custom card. A random star cover is chosen exactly once
 * here (unless the caller already supplied a valid coverId); editing, saving
 * and reloading never re-roll it.
 *
 * @param {{name?:string, title?:string, prompt?:string, outputs?:string, coverId?:string}} input
 * @param {() => number} [random]
 */
export function createCard(input = {}, random = Math.random) {
  const source = input && typeof input === 'object' ? input : {}
  const id = newCardId()
  const requested = text(source.coverId, 80)
  const coverId = isStarCoverId(requested) ? requested : pickStarCover(random)
  const normalized = normalizeCard({ ...source, id, coverId })
  if (normalized) return { ...normalized, coverId }
  return {
    id,
    name: '未命名成员',
    title: '',
    prompt: '',
    outputs: '',
    skillIds: [],
    coverId,
  }
}

/** Seed the library with the built-in cards the first time. */
export function defaultCards() {
  return PRESET_ROLES.map((card) => normalizeCard(card)).filter(Boolean)
}

function storageFrom(storage) {
  return storage && typeof storage.getItem === 'function' ? storage : null
}

/**
 * Read the card library. An empty/absent store seeds the presets.
 *
 * @param {{getItem: (key: string) => string|null}} storage
 * @returns {ReturnType<typeof normalizeCards>}
 */
export function loadCards(storage) {
  const store = storageFrom(storage)
  if (!store) return defaultCards()
  try {
    const raw = store.getItem(CARDS_KEY)
    if (raw) {
      const cards = normalizeCards(JSON.parse(raw))
      if (cards.length) return cards
    }
  } catch {
    /* unreadable: fall back to the presets */
  }
  return defaultCards()
}

/** @param {{setItem: (key: string, value: string) => void}} storage */
export function saveCards(storage, cards) {
  const store = storageFrom(storage)
  if (!store) return false
  try {
    store.setItem(CARDS_KEY, JSON.stringify(normalizeCards(cards)))
    return true
  } catch {
    return false
  }
}

/**
 * Keep only card ids that exist, de-duplicated and capped for the bar.
 *
 * @param {unknown} rawIds
 * @param {{id:string}[]} cards
 */
export function effectiveCardIds(rawIds, cards) {
  const available = new Set((Array.isArray(cards) ? cards : []).map((card) => card.id))
  const ids = []
  for (const raw of Array.isArray(rawIds) ? rawIds : []) {
    const id = text(raw, 80)
    if (!id || !available.has(id) || ids.includes(id)) continue
    ids.push(id)
    if (ids.length >= CARD_LIMITS.perSession) break
  }
  return ids
}
