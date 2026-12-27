import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  CARDS_KEY,
  PRESET_ROLES,
  STAR_COVERS,
  STAR_COVER_IDS,
  cardNamePresentation,
  createCard,
  defaultCards,
  isPresetCardId,
  isStarCoverId,
  loadCards,
  normalizeCard,
  pickStarCover,
  saveCards,
} from '../public/roles.js'

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    dump: () => Object.fromEntries(map),
  }
}

const LEGACY_CUSTOM = {
  id: 'c_legacy-cover-0',
  name: '旧自定义成员',
  title: '旧定位',
  prompt: '旧提示词，仍然要能用。',
  outputs: '结论 / 风险',
  skillIds: ['skill-a'],
}

describe('star covers and card names', () => {
  it('defines five star covers, disjoint from the six built-in cards', () => {
    assert.equal(STAR_COVERS.length, 5)
    assert.deepEqual(STAR_COVER_IDS, [
      'star-host',
      'star-analyst',
      'star-critic',
      'star-engineer',
      'star-researcher',
    ])
    assert.equal(new Set(STAR_COVER_IDS).size, 5)
    assert.equal(PRESET_ROLES.length, 6)
    assert.deepEqual(PRESET_ROLES.map((preset) => preset.id), [
      'preset-host',
      'preset-analyst',
      'preset-critic',
      'preset-engineer',
      'preset-researcher',
      'preset-scribe',
    ])
    assert.ok(PRESET_ROLES.every((preset) => !('coverId' in preset)))
    for (const cover of STAR_COVERS) {
      assert.match(cover.id, /^star-/u)
      assert.match(cover.id, /^star-[a-z]+$/u)
      assert.match(cover.file, /^star-[a-z]+\.svg$/u)
      assert.match(cover.label, /^星图封面 [1-5]$/u)
      assert.equal(isStarCoverId(cover.id), true)
      assert.equal(isPresetCardId(cover.id), false)
      assert.equal(PRESET_ROLES.some((preset) => preset.id === cover.id), false)
    }
  })

  it('picks a uniformly distributed cover with one random draw', () => {
    assert.deepEqual(
      [0, 0.2, 0.4, 0.6, 0.8].map((value) => pickStarCover(() => value)),
      STAR_COVER_IDS,
    )
    assert.equal(pickStarCover(() => 0.199), 'star-host')
    assert.equal(pickStarCover(() => 0.2), 'star-analyst')
    assert.equal(pickStarCover(() => 1), 'star-researcher')
    const counts = new Map(STAR_COVER_IDS.map((id) => [id, 0]))
    for (let index = 0; index < 1000; index += 1) {
      const picked = pickStarCover(() => index / 1000)
      counts.set(picked, counts.get(picked) + 1)
    }
    assert.deepEqual(Object.fromEntries(counts), {
      'star-host': 200,
      'star-analyst': 200,
      'star-critic': 200,
      'star-engineer': 200,
      'star-researcher': 200,
    })
  })

  it('draws once for a new custom card and persists that cover', () => {
    let draws = 0
    const card = createCard({ name: '星图侦探', prompt: '寻找线索' }, () => {
      draws += 1
      return 0.6
    })
    assert.equal(draws, 1)
    assert.match(card.id, /^c_/u)
    assert.equal(card.coverId, 'star-engineer')
    const storage = fakeStorage()
    assert.equal(saveCards(storage, [card]), true)
    const firstReload = loadCards(storage)
    const secondReload = loadCards(storage)
    assert.equal(firstReload[0].coverId, 'star-engineer')
    assert.equal(secondReload[0].coverId, 'star-engineer')
    assert.equal(firstReload[0].name, '星图侦探')
    assert.equal(draws, 1, 'reloading must not call the random source again')
  })

  it('keeps a supplied valid cover and only draws for invalid or missing ones', () => {
    let draws = 0
    const supplied = createCard(
      { name: '指定封面', prompt: 'p', coverId: 'star-critic' },
      () => { draws += 1; return 0 },
    )
    assert.equal(draws, 0)
    assert.equal(supplied.coverId, 'star-critic')

    let rerolls = 0
    const fromInvalid = createCard(
      { name: '坏封面', prompt: 'p', coverId: 'preset-host' },
      () => { rerolls += 1; return 0.4 },
    )
    assert.equal(rerolls, 1)
    assert.equal(fromInvalid.coverId, 'star-critic')

    const legacy = normalizeCard({ ...LEGACY_CUSTOM, coverId: 'not-a-star-cover' })
    assert.equal(legacy.coverId, '')
  })

  it('never rerolls when a custom card is renamed, saved or reloaded', () => {
    let draws = 0
    const created = createCard({ name: '原名', prompt: '原提示词' }, () => {
      draws += 1
      return 0.2
    })
    assert.equal(created.coverId, 'star-analyst')
    const edited = normalizeCard({
      ...created,
      name: '新名字',
      title: '新定位',
      outputs: '结论',
      skillIds: ['skill-b'],
    })
    assert.equal(edited.coverId, 'star-analyst')
    assert.equal(edited.name, '新名字')
    assert.equal(draws, 1)

    const storage = fakeStorage()
    saveCards(storage, [edited])
    const reloaded = loadCards(storage)[0]
    assert.equal(reloaded.coverId, 'star-analyst')
    assert.equal(reloaded.name, '新名字')
    assert.equal(reloaded.title, '新定位')
    assert.equal(draws, 1)
  })

  it('swapping a cover keeps every other field and the old custom card compatible', () => {
    const storage = fakeStorage({ [CARDS_KEY]: JSON.stringify([LEGACY_CUSTOM]) })
    const loaded = loadCards(storage)
    assert.equal(loaded.length, 1)
    const old = loaded[0]
    assert.equal(old.id, LEGACY_CUSTOM.id)
    assert.equal(old.name, LEGACY_CUSTOM.name)
    assert.equal(old.title, LEGACY_CUSTOM.title)
    assert.equal(old.prompt, LEGACY_CUSTOM.prompt)
    assert.equal(old.outputs, LEGACY_CUSTOM.outputs)
    assert.deepEqual(old.skillIds, LEGACY_CUSTOM.skillIds)
    assert.equal(old.coverId, '')
    assert.equal(storage.dump()[CARDS_KEY], JSON.stringify([LEGACY_CUSTOM]), 'loading must not rewrite old data')

    const swapped = normalizeCard({ ...old, coverId: 'star-researcher' })
    for (const key of ['id', 'name', 'title', 'prompt', 'outputs']) {
      assert.equal(swapped[key], old[key], `${key} must survive a cover swap`)
    }
    assert.deepEqual(swapped.skillIds, old.skillIds)
    assert.equal(swapped.coverId, 'star-researcher')
    saveCards(storage, [swapped])
    const reloaded = loadCards(storage)[0]
    assert.equal(reloaded.coverId, 'star-researcher')
    assert.equal(reloaded.name, LEGACY_CUSTOM.name)
    assert.equal(reloaded.title, LEGACY_CUSTOM.title)
  })

  it('keeps all six built-in cards outside the cover pool even with forged data', () => {
    const presets = defaultCards()
    assert.equal(presets.length, 6)
    for (const preset of presets) {
      assert.equal(isPresetCardId(preset.id), true)
      assert.equal('coverId' in preset, false)
      const forged = normalizeCard({ ...preset, coverId: 'star-host' })
      assert.deepEqual(forged, normalizeCard(preset), `${preset.id} must ignore a forged cover`)
      assert.equal('coverId' in forged, false)
    }
    const storage = fakeStorage({
      [CARDS_KEY]: JSON.stringify(PRESET_ROLES.map((preset) => ({ ...preset, coverId: 'star-host' }))),
    })
    const loaded = loadCards(storage)
    assert.equal(loaded.length, 6)
    assert.ok(loaded.every((card) => !('coverId' in card)))
    assert.ok(loaded.every((card) => card.id.startsWith('preset-')))
  })

  it('shows the typed name verbatim, empty when cleared, with no generated English/translation', () => {
    assert.deepEqual(cardNamePresentation(''), { text: '', fit: 'empty' })
    assert.deepEqual(cardNamePresentation('   '), { text: '', fit: 'empty' })
    assert.equal(cardNamePresentation('星图侦探').text, '星图侦探')
    assert.equal(cardNamePresentation('Data Sleuth').text, 'Data Sleuth')
    assert.equal(cardNamePresentation('星图侦探 Data Sleuth').text, '星图侦探 Data Sleuth')
    assert.equal(cardNamePresentation('星图侦探 Data Sleuth').fit, 'compact')
    assert.equal(cardNamePresentation('星图侦探').fit, 'normal')
    assert.equal(cardNamePresentation('超长名字'.repeat(6)).fit, 'tight')
    assert.equal(cardNamePresentation('  Mixed 名称  ').text, 'Mixed 名称')

    const card = normalizeCard({ name: '星图侦探', prompt: 'p' })
    assert.equal(card.name, '星图侦探')
    assert.equal(card.title, '')
    assert.equal('englishName' in card, false)
    assert.equal('english' in card, false)
    assert.equal('translatedName' in card, false)
    assert.equal(Object.values(card).includes('THE ANALYST'), false)
  })

  it('keeps old custom cards and a mixed/new card in the same library', () => {
    const storage = fakeStorage({ [CARDS_KEY]: JSON.stringify([LEGACY_CUSTOM]) })
    const old = loadCards(storage)
    const fresh = createCard({ name: '混排 Data 分析', prompt: '新卡' }, () => 0.8)
    saveCards(storage, [...old, fresh])
    const reloaded = loadCards(storage)
    assert.equal(reloaded.length, 2)
    assert.equal(reloaded[0].coverId, '')
    assert.equal(reloaded[1].coverId, 'star-researcher')
    assert.equal(reloaded[1].name, '混排 Data 分析')
    assert.equal(reloaded[1].prompt, '新卡')
  })
})
