import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  applyProviderRemove,
  applyProviderSave,
  providerHasPendingChanges,
  toProviderDraft,
} from '../public/provider-settings.js'

const saved = [
  { id: 'gpt', label: 'GPT', endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4.1', color: '#10a37f', hasKey: true, keyHint: 'sk-gp…test' },
  { id: 'grok', label: 'grok', endpoint: 'https://api.x.ai/v1/chat/completions', model: 'grok-3', color: '#ef4444', hasKey: true, keyHint: 'sk-gr…test' },
  { id: 'gemini', label: 'gemini', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-2.5-pro', color: '#2563eb', hasKey: true, keyHint: 'sk-ge…test' },
]
const draft = {
  id: '', label: 'gemini-test', endpoint: 'https://yuangeluyou.com/v1', model: 'gemini-4-neon',
  color: '', hasKey: false, keyHint: '', keyInput: 'new-key', draft: true,
}

describe('API settings row state', () => {
  it('saving another row keeps the unsaved draft, its key and edits in other rows', () => {
    const rows = saved.map(toProviderDraft)
    rows[1] = { ...rows[1], label: 'grok-edited', keyInput: 'grok-new-key' }
    const updatedProviders = saved.map((provider) => (provider.id === 'gpt' ? { ...provider, label: 'GPT-renamed' } : provider))
    const next = applyProviderSave(rows, draft, updatedProviders, { updatedId: 'gpt' })

    assert.equal(next.rows.length, 3)
    assert.equal(next.draft, draft, 'the draft object must survive saving another row')
    assert.equal(next.draft.label, 'gemini-test')
    assert.equal(next.draft.keyInput, 'new-key')
    assert.equal(next.rows[1].label, 'grok-edited')
    assert.equal(next.rows[1].keyInput, 'grok-new-key')
    assert.equal(next.rows[0].label, 'GPT-renamed')
    assert.equal(next.rows[0].keyInput, '')
    assert.equal(next.rows[0].hasKey, true)
    assert.equal(next.rows.some((row) => row.label === 'gemini-test' && !row.draft), false)
  })

  it('adding the draft appends exactly one saved row and clears only the draft', () => {
    const rows = saved.map(toProviderDraft)
    rows[1] = { ...rows[1], keyInput: 'unsaved-other' }
    const added = {
      id: 'seat_new', label: 'gemini-test', endpoint: 'https://yuangeluyou.com/v1', model: 'gemini-4-neon',
      color: '#d97706', hasKey: true, keyHint: 'sk-ne…test',
    }
    const next = applyProviderSave(rows, draft, [...saved, added], { addedId: 'seat_new' })

    assert.equal(next.rows.length, 4)
    assert.equal(next.draft, null)
    assert.equal(next.rows[3].id, 'seat_new')
    assert.equal(next.rows[3].label, 'gemini-test')
    assert.equal(next.rows[3].hasKey, true)
    assert.equal(next.rows[3].keyInput, '')
    assert.equal(next.rows[1].keyInput, 'unsaved-other')
  })

  it('removing a provider keeps a draft and other rows', () => {
    const rows = saved.map(toProviderDraft)
    const next = applyProviderRemove(rows, draft, 'grok')
    assert.equal(next.rows.length, 2)
    assert.equal(next.rows.some((row) => row.id === 'grok'), false)
    assert.equal(next.draft, draft)
    assert.equal(next.rows[1].label, 'gemini')
  })

  it('reports pending edits so closing cannot silently drop a filled new API', () => {
    const rows = saved.map(toProviderDraft)
    assert.equal(providerHasPendingChanges(rows, null, saved), false)
    assert.equal(providerHasPendingChanges(rows, draft, saved), true)
    assert.equal(providerHasPendingChanges([...rows, draft], null, saved), true)
    const withKey = rows.map((row) => ({ ...row }))
    withKey[0].keyInput = 'new-key'
    assert.equal(providerHasPendingChanges(withKey, null, saved), true)
    assert.equal(providerHasPendingChanges([{ ...rows[0], label: 'edited' }, rows[1], rows[2]], null, saved), true)
  })
})
