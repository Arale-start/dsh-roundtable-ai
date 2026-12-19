import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CARD_LIMITS,
  CARDS_KEY,
  DEFAULT_CARD_IDS,
  PRESET_ROLES,
  createCard,
  defaultCards,
  effectiveCardIds,
  loadCards,
  normalizeCard,
  normalizeCards,
  saveCards,
  summarizeCardOutputs,
  summarizeCardPrompt,
} from '../public/roles.js'

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    dump: () => Object.fromEntries(map),
  }
}

describe('member cards', () => {
  it('ships a handful of usable presets', () => {
    assert.ok(PRESET_ROLES.length >= 5)
    for (const preset of PRESET_ROLES) {
      assert.ok(preset.id && preset.name && preset.title && preset.prompt, preset.id)
      assert.ok(preset.outputs, `${preset.id} 应该有产出契约`)
      assert.equal('emoji' in preset, false, `${preset.id} 不应该再有图标字段`)
      assert.equal('tools' in preset, false, `${preset.id} 不应该再有可用能力字段`)
    }
    assert.ok(DEFAULT_CARD_IDS.every((id) => PRESET_ROLES.some((preset) => preset.id === id)))
    const host = PRESET_ROLES.find((preset) => preset.id === 'preset-host')
    assert.ok(host.skillIds.includes('skill-in-your-own-words'))
    assert.ok(host.skillIds.includes('skill-requirement-translation'))
  })

  it('normalizes a card and fills missing pieces', () => {
    const card = normalizeCard({
      name: '  审稿人  ',
      prompt: '  挑错  ',
      title: '找问题',
      emoji: '📊',
      tools: '旧字段',
      deliverable: 'file',
      skillIds: ['a', 'a', 'b', 'c', 'd'],
    })
    assert.equal(card.name, '审稿人')
    assert.equal(card.prompt, '挑错')
    assert.equal('emoji' in card, false)
    assert.equal('tools' in card, false)
    assert.equal('deliverable' in card, false)
    assert.deepEqual(card.skillIds, ['a', 'b', 'c'])
    assert.ok(card.id)
    assert.equal(normalizeCard(null), null)
    assert.equal(normalizeCard({}), null)
    assert.equal(normalizeCard({ name: '' }), null)
  })

  it('trims overly long fields', () => {
    const card = normalizeCard({ name: 'x'.repeat(200), prompt: 'y'.repeat(9000) })
    assert.equal(card.name.length, CARD_LIMITS.name)
    assert.equal(card.prompt.length, CARD_LIMITS.prompt)
  })

  it('summarizes a role prompt into a positioning line', () => {
    assert.equal(summarizeCardPrompt(''), '')
    assert.equal(summarizeCardPrompt('你负责把问题拆成可量化的部分：列出假设、数据来源和区间'), '把问题拆成可量化的部分')
    assert.match(summarizeCardPrompt('你是圆桌的主持人。先拆解问题，给每个成员分配明确的子问题'), /拆解问题/)
    assert.match(summarizeCardPrompt('你是一个专注风险审查的专家，负责找出方案中的隐藏风险'), /隐藏风险/)
    assert.ok(summarizeCardPrompt('你负责' + '整理决策待办'.repeat(20)).length <= CARD_LIMITS.title)
  })

  it('summarizes a role prompt into an output contract', () => {
    assert.equal(summarizeCardOutputs(''), '')
    assert.equal(
      summarizeCardOutputs('你是圆桌的主持人。先拆解问题，给每个成员分配明确的子问题，控制发言节奏；每轮开头说明这一轮要产出什么，结尾把讨论收成结论，并点出还没解决的分歧。不要抢着替所有人回答问题。'),
      '本轮结论 / 关键分歧 / 下一步待办',
    )
    const analyst = summarizeCardOutputs('你负责把问题拆成可量化的部分：列出假设、数据来源、计算过程和区间。不确定的地方明确标注「不确定」。')
    assert.match(analyst, /关键数字/)
    assert.match(analyst, /不确定项/)
    const fallback = summarizeCardOutputs('请帮忙看看。')
    assert.equal(fallback, '结论 / 依据 / 下一步')
  })

  it('creates a fresh id for copies and de-duplicates the library', () => {
    const card = createCard({ name: '临时成员', prompt: '做点事' })
    assert.match(card.id, /^c_/)
    const list = normalizeCards([card, { ...card }, { name: '另一个', prompt: 'p' }])
    assert.equal(list.length, 2)
  })

  it('keeps only ids that still exist, de-duplicated and capped', () => {
    const cards = [{ id: 'a' }, { id: 'b' }]
    assert.deepEqual(effectiveCardIds(['a', 'a', 'gone', 'b'], cards), ['a', 'b'])
    assert.deepEqual(effectiveCardIds([], cards), [])
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `c${index}` }))
    assert.equal(effectiveCardIds(many.map((card) => card.id), many).length, CARD_LIMITS.perSession)
  })

  it('seeds the preset library the first time and round-trips through storage', () => {
    const storage = fakeStorage()
    const seeded = loadCards(storage)
    assert.equal(seeded.length, PRESET_ROLES.length)
    seeded.push(createCard({ name: '新卡', prompt: '做什么' }))
    assert.equal(saveCards(storage, seeded), true)
    const reloaded = loadCards(storage)
    assert.equal(reloaded.length, seeded.length)
    assert.ok(reloaded.some((card) => card.name === '新卡'))
    assert.ok(storage.dump()[CARDS_KEY])
  })

  it('falls back to the presets when storage is broken', () => {
    const storage = fakeStorage({ [CARDS_KEY]: '{not json' })
    assert.equal(loadCards(storage).length, PRESET_ROLES.length)
    assert.equal(defaultCards().length, PRESET_ROLES.length)
  })
})
