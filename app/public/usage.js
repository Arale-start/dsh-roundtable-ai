// 用量与费用估算。只依赖纯数据：把各个座位的 usage 归并成 token 明细，
// 再按模型公开价估算美元成本。金额只用于界面参考，真实账单以供应商为准。

export const COST_CURRENCY = 'USD'

/**
 * When a project run is stopped/aborted, its final.usage is the run aggregate
 * (plan + tasks + verify + final), already itemized on the round. Counting it
 * again doubles the token ledger. Only a successful, non-stopped final is a
 * single synthesis request that belongs in usage entries.
 */
export function finalUsageIsSingle(final) {
  return Boolean(final && final.usage && final.ok !== false && final.aborted !== true && final.stopped !== true)
}

const PRICE_LIMITS = Object.freeze({
  input: 100,
  output: 500,
  cacheRead: 100,
})

const MODEL_PRICES = Object.freeze([
  [/deepseek-flash|deepseek-chat|deepseek-reasoner|deepseek-v3|deepseek-r1/i, { input: 0.28, output: 0.42, cacheRead: 0.028 }],
  [/gpt-5\.2|gpt-5|gpt-4\.1/i, { input: 1.25, output: 10, cacheRead: 0.125 }],
  [/gpt-4o|gpt-4-turbo/i, { input: 2.5, output: 10, cacheRead: 1.25 }],
  [/o1|o3|o4/i, { input: 3, output: 15, cacheRead: 0.75 }],
  [/grok-4|grok-3/i, { input: 3, output: 15, cacheRead: 0.75 }],
  [/gemini/i, { input: 1.25, output: 10, cacheRead: 0.3125 }],
  [/claude/i, { input: 3, output: 15, cacheRead: 0.3 }],
  [/qwen|kimi|glm|siliconflow|deepseek/i, { input: 0.5, output: 2, cacheRead: 0.1 }],
])

const FALLBACK_PRICE = Object.freeze({ input: 0.5, output: 2, cacheRead: 0.1 })

function number(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** @param {unknown} model */
export function priceForModel(model) {
  const name = typeof model === 'string' ? model : ''
  const match = MODEL_PRICES.find(([pattern]) => pattern.test(name))
  const price = match ? match[1] : FALLBACK_PRICE
  return {
    input: Math.min(PRICE_LIMITS.input, price.input),
    output: Math.min(PRICE_LIMITS.output, price.output),
    cacheRead: Math.min(PRICE_LIMITS.cacheRead, price.cacheRead),
    currency: COST_CURRENCY,
    matched: Boolean(match),
  }
}

/**
 * 美元估算。usage.input 按“包含缓存命中”的 prompt_tokens 口径处理：
 * 未缓存 = input − cacheRead，缓存与输出分别按各自单价计费。
 *
 * @param {unknown} usage
 * @param {unknown} model
 */
export function costForUsage(usage, model) {
  if (!usage || typeof usage !== 'object') return 0
  const record = /** @type {Record<string, any>} */ (usage)
  const input = number(record.input)
  const cacheRead = Math.min(input, number(record.cacheRead))
  const uncached = Math.max(0, input - cacheRead)
  const output = number(record.output)
  const price = priceForModel(model)
  return (uncached * price.input + cacheRead * price.cacheRead + output * price.output) / 1_000_000
}

/** @param {number} amount */
export function formatCost(amount) {
  const value = Number(amount) || 0
  if (!value) return '$0'
  if (value < 0.0001) return '<$0.0001'
  if (value < 0.01) return `$${value.toFixed(4)}`
  if (value < 1) return `$${value.toFixed(3)}`
  return `$${value.toFixed(2)}`
}

function addUsage(target, usage) {
  if (!usage || typeof usage !== 'object') return
  target.requests += 1
  target.input += number(usage.input)
  target.output += number(usage.output)
  target.total += number(usage.total) || number(usage.input) + number(usage.output)
  target.cacheRead += number(usage.cacheRead)
  target.cacheWrite += number(usage.cacheWrite)
}

function emptyUsage() {
  return { requests: 0, input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 }
}

function seatOf(seats, id) {
  return (Array.isArray(seats) ? seats : []).find((seat) => seat && seat.id === id) || null
}

/**
 * 一轮里所有有 usage 的来源：项目组包括规划、任务、验收、汇总；辩论会和
 * 并行问答包括每个回答与主持人。模型字段缺失时退回座位表。
 *
 * @param {any} round
 * @param {any[]} seats
 */
export function usageEntriesForRound(round, seats = []) {
  if (!round || typeof round !== 'object') return []
  const entries = []
  const push = (usage, label, model, source) => {
    if (usage && typeof usage === 'object') entries.push({
      source,
      label: label || '成员',
      model: model || '',
      usage,
    })
  }

  if (round.project && typeof round.project === 'object') {
    const project = round.project
    const leadLabel = project.leadLabel || '主管'
    const leadModel = project.leadModel || ''
    if (project.planUsage) push(project.planUsage, leadLabel, leadModel, 'plan')
    for (const task of (Array.isArray(project.tasks) ? project.tasks : [])) {
      if (!task) continue
      const attempts = task.usage?.attempts
      if (Array.isArray(attempts) && attempts.length) {
        for (const attempt of attempts) {
          if (attempt) push(attempt.usage, attempt.label, attempt.model, 'task')
        }
        continue
      }
      const seat = seatOf(seats, task.workerId)
      push(task.usage, task.workerLabel || (seat && seat.label) || '成员',
        task.workerModel || (seat && seat.model) || '', 'task')
    }
    for (const usage of (Array.isArray(project.verifyUsage) ? project.verifyUsage : [])) {
      push(usage, leadLabel, leadModel, 'verify')
    }
    if (finalUsageIsSingle(project.final)) push(project.final.usage, leadLabel, leadModel, 'final')
    return entries
  }

  for (const answer of (Array.isArray(round.answers) ? round.answers : [])) {
    if (!answer) continue
    push(answer.usage, answer.label || answer.id || '成员', answer.model || '', 'answer')
  }
  if (round.host) push(round.host.usage, round.host.label || '主持人', round.host.model || '', 'host')
  return entries
}

/**
 * 把多个 usage 归并成总量和按“座位 / 模型”分组的明细。
 *
 * @param {any[]} entries
 */
export function summarizeUsage(entries = []) {
  const totals = emptyUsage()
  const groups = new Map()
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.usage) continue
    addUsage(totals, entry.usage)
    const label = String(entry.label || '成员')
    const model = String(entry.model || '')
    const key = `${label}\u0000${model}`
    let group = groups.get(key)
    if (!group) {
      group = { label, model, usage: emptyUsage() }
      groups.set(key, group)
    }
    addUsage(group.usage, entry.usage)
  }

  const models = [...groups.values()].map((group) => ({
    label: group.label,
    model: group.model,
    usage: group.usage,
    cost: costForUsage(group.usage, group.model),
  }))
  models.sort((a, b) => b.usage.total - a.usage.total)
  const currency = COST_CURRENCY
  return {
    totals,
    models,
    cost: {
      total: models.reduce((sum, item) => sum + item.cost, 0),
      currency,
      approximate: true,
    },
  }
}

/** @param {any} round @param {any[]} seats */
export function roundUsage(round, seats = []) {
  return summarizeUsage(usageEntriesForRound(round, seats))
}

/** @param {any} session @param {any[]} seats */
export function sessionUsage(session, seats = []) {
  const rounds = session && Array.isArray(session.rounds) ? session.rounds : []
  return summarizeUsage(rounds.flatMap((round) => usageEntriesForRound(round, seats)))
}
