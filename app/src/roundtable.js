// The table's ground rules.
//
// Models are trained to believe they are the only assistant in the transcript.
// Handed a history where assistant turns are prefixed with `[GPT]` they tend to
// say "I can't see other models" or quietly treat those turns as their own.
// A short system message fixes both: it names the table, names the speaker, and
// says explicitly that `[X] …` assistant turns are other members talking.

import { skillsPromptBlock } from './skills.js'
import { memoryPromptBlock } from './memory.js'

/** @typedef {import('./roster.js').Provider} Provider */

/**
 * How much history one seat gets in 辩论会. 项目组会话上限的一半（6 轮 / 2.4 万字符
 * → 3 轮 / 1.2 万字符）。
 */
export const HISTORY_LIMITS = Object.freeze({
  maxRounds: 3,
  maxChars: 12_000,
  noteOmitted: '【提示】更早的 {count} 轮对话因为长度限制已省略。',
})

/**
 * System prompt for one seat.
 *
 * @param {Provider[]} roster every seat at the table
 * @param {Provider} self the seat that is about to answer
 * @param {{ answerStyle?: 'concise'|'detailed', skills?: unknown, memories?: unknown }} [options]
 */
export function roundTableSystemPrompt(roster, self, options = {}) {
  const others = roster.filter((provider) => provider.id !== self.id).map((provider) => provider.label)
  const othersText = others.length ? others.join('、') : '（这一桌只有你）'
  const base = [
    '你现在在一场名为「辩论会」的圆桌上，和其他 AI 一起回答同一位用户。',
    `桌上的成员有：${roster.map((provider) => provider.label).join('、')}。你代表「${self.label}」，其他成员是：${othersText}。`,
    '规则：',
    '1. 只代表你自己发言。不要模仿其他成员，也不要写「[其他成员]：」这种前缀。',
    '2. 对话里以「[成员名]」开头的同伴发言是其他成员已经说过的话，把它们当作其他成员的观点，可以引用、补充、反驳或指出分歧。',
    '3. 你看不到其他成员的内部推理和私下对话，只看得到这段对话里公开出现的内容。',
    '4. 用 Markdown 让重点清楚：关键结论、数字、取舍用 **加粗**；分点用列表。',
    '5. 这是「辩论会」的架构规则：每位成员发言必须简洁——不超过 200 字（2–3 句），先给观点，再给 1–2 条理由；不要长篇论述、不要展开背景。',
  ].join('\n')
  return base + skillsPromptBlock(options.skills) + memoryPromptBlock(options.memories)
}

/**
 * 辩论会主持人（3 人以上由架构自动指定）。职责是汇总其他成员的意见。
 *
 * @param {Provider[]} roster
 * @param {Provider} self
 * @param {{ skills?: unknown, memories?: unknown }} [options]
 */
export function roundTableHostPrompt(roster, self, options = {}) {
  const others = roster.filter((provider) => provider.id !== self.id).map((provider) => provider.label)
  const othersText = others.length ? others.join('、') : '（没有其他成员）'
  return [
    `你是这场「辩论会」的主持人（${self.label}），这是架构自动指定的分工。`,
    `其他成员是：${othersText}。`,
    '你的职责是汇总其他成员的意见，不是再发表一轮新观点：',
    '1. 先列共同点，再列分歧（谁和谁在什么问题上不一致）；',
    '2. 最后给出结论或建议，指出还待确认的点；',
    '3. 简洁：整体控制在 300 字以内，用 Markdown 分点；不要复述每个人的全文。',
  ].join('\n') + skillsPromptBlock(options.skills) + memoryPromptBlock(options.memories)
}

/**
 * The wire messages for one seat: system prompt + the shared transcript.
 *
 * @param {{role: string, content: string}[]} messages shared history
 * @param {Provider[]} roster
 * @param {Provider} self
 * @param {{ answerStyle?: 'concise'|'detailed', skills?: unknown, memories?: unknown }} [options]
 */
export function messagesForSeat(messages, roster, self, options = {}) {
  return [{ role: 'system', content: roundTableSystemPrompt(roster, self, options) + debateCard(options.card) }, ...messages]
}

/** Keep plain text payloads compatible with providers that do not implement vision. */
export function userContent(text, images) {
  const parts = (Array.isArray(images) ? images : [])
    .filter((image) => typeof image?.dataUrl === 'string' && image.dataUrl.startsWith('data:image/'))
    .slice(0, 6)
    .map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } }))
  return parts.length ? [{ type: 'text', text }, ...parts] : text
}

function debateCard(card) {
  if (!card || typeof card !== 'object') return ''
  const field = (key, length) => typeof card[key] === 'string' ? card[key].trim().slice(0, length) : ''
  const instructions = [field('prompt', 4000), field('outputs', 400)].filter(Boolean)
  if (!instructions.length) return ''
  return '\n\n【成员卡：' + (field('name', 40) || '成员') + '】在本轮分工和篇幅限制内参考以下要求：\n' + instructions.join('\n')
}

/**
 * Build one seat's messages from the structured conversation.
 *
 * Own answers go back as `assistant` turns (that is what they are, from this
 * seat's point of view). Other members' answers go in as `user` turns labelled
 * `[甲] …`: models read assistant turns as their own words, so putting peers
 * there is what made them answer "I can't see the other models".
 *
 * @param {{
 *   rounds: {content: string, answers?: {id: string, label?: string, ok?: boolean, text?: string}[]}[],
 *   card?: object,
 *   question: string,
 *   images?: {dataUrl: string}[],
 *   roster: Provider[],
 *   self: Provider,
 *   peerNotes?: string[],
 *   answerStyle?: 'concise'|'detailed',
 *   skills?: unknown,
 *   summary?: string,
 *   memories?: unknown,
 * }} input
 */
export function roundMessages(input) {
  const { roster, self } = input
  const host = input.debateHost === true
  const messages = [{
    role: 'system',
    content: (host
      ? roundTableHostPrompt(roster, self, { skills: input.skills, memories: input.memories })
      : roundTableSystemPrompt(roster, self, { answerStyle: input.answerStyle, skills: input.skills, memories: input.memories })) + debateCard(input.card),
  }]

  const allRounds = (Array.isArray(input.rounds) ? input.rounds : []).slice(-HISTORY_LIMITS.maxRounds)
  const skippedRounds = (Array.isArray(input.rounds) ? input.rounds.length : 0) - allRounds.length
  let omitted = skippedRounds
  let used = 0
  /** @type {{role: string, content: any}[]} */
  const history = []
  for (let index = allRounds.length - 1; index >= 0; index -= 1) {
    const round = allRounds[index]
    const chunk = []
    const content = round && typeof round.content === 'string' ? round.content.trim() : ''
    if (content) chunk.push({ role: 'user', content: content.slice(0, 16_000) })

    const answers = (Array.isArray(round && round.answers) ? round.answers : [])
      .filter((answer) => answer && answer.ok === true && typeof answer.text === 'string' && answer.text.trim())
    const own = answers.find((answer) => answer.id === self.id)
    if (own) chunk.push({ role: 'assistant', content: own.text.slice(0, 16_000) })

    const peers = answers.filter((answer) => answer.id !== self.id)
    if (peers.length) {
      const body = peers.map((peer) => `[${peer.label || peer.id}] ${peer.text}`).join('\n\n')
      chunk.push({ role: 'user', content: `【其他成员的回答】\n${body}`.slice(0, 16_000) })
    }
    const hostSummary = round && round.host && round.host.ok === true && typeof round.host.text === 'string'
      ? round.host.text.trim()
      : ''
    if (hostSummary) {
      chunk.push(self.id === (round.host.id || '')
        ? { role: 'assistant', content: hostSummary.slice(0, 16_000) }
        : { role: 'user', content: `【主持人汇总】\n${hostSummary}`.slice(0, 16_000) })
    }
    if (!chunk.length) continue
    const size = chunk.reduce((total, message) => total + String(message.content).length, 0)
    // Always keep at least the newest round; older ones stop at the budget.
    if (history.length && used + size > HISTORY_LIMITS.maxChars) {
      omitted = skippedRounds + index + 1
      break
    }
    history.unshift(...chunk)
    used += size
  }
  const summary = typeof input.summary === 'string' ? input.summary.trim() : ''
  if (summary) {
    messages.push({ role: 'user', content: `【更早对话的摘要】\n${summary.slice(0, 8_000)}` })
  }
  if (omitted > 0) {
    messages.push({
      role: 'user',
      content: HISTORY_LIMITS.noteOmitted.replace('{count}', String(omitted)),
    })
  }
  messages.push(...history)

  const question = typeof input.question === 'string' ? input.question.trim() : ''
  if (question) messages.push({ role: 'user', content: userContent(question.slice(0, 40_000), input.images) })

  const peerNotes = Array.isArray(input.peerNotes) ? input.peerNotes : []
  if (peerNotes.length) {
    messages.push({
      role: 'user',
      content: host
        ? `【本轮其他成员发言】\n${peerNotes.join('\n\n')}\n\n现在请你（主持人 ${self.label}）汇总其他成员的意见。`
        : `【这一轮在你之前说话的成员】\n${peerNotes.join('\n\n')}\n\n现在轮到你（${self.label}）发言。`,
    })
  }
  if (host) {
    const hostNotes = Array.isArray(input.hostNotes) ? input.hostNotes : []
    if (hostNotes.length) {
      messages.push({
        role: 'user',
        content: `【本轮其他成员发言】\n${hostNotes.join('\n\n')}\n\n现在请你（主持人 ${self.label}）汇总其他成员的意见。`,
      })
    }
  }

  return messages
}
