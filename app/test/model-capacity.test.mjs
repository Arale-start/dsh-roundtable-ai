import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_CAPACITY, matchCapacity, resolveCapacity } from '../src/model-capacity.js'
import { parseModelCapacities } from '../src/models.js'
import { addProvider, defaultRoster, mergeModelCapacities, normalizeRoster, updateProvider } from '../src/roster.js'

describe('model capacity table', () => {
  it('matches known model families by name pattern', () => {
    assert.equal(matchCapacity('gpt-4o-mini').contextWindow, 131_072)
    assert.equal(matchCapacity('gpt-5').contextWindow, 400_000)
    assert.equal(matchCapacity('claude-3-5-sonnet').contextWindow, 200_000)
    assert.equal(matchCapacity('gemini-2.5-pro').contextWindow, 1_000_000)
    assert.equal(matchCapacity('deepseek-chat').contextWindow, 131_072)
    assert.equal(matchCapacity('grok-4').contextWindow, 131_072)
    assert.equal(matchCapacity('llama3-70b').contextWindow, 32_768)
    assert.equal(matchCapacity('qwen-max').contextWindow, 131_072)
  })

  it('falls back to the conservative default for unknown models', () => {
    const capacity = matchCapacity('some-unknown-model')
    assert.equal(capacity.source, 'default')
    assert.deepEqual({ contextWindow: capacity.contextWindow, maxTokens: capacity.maxTokens }, DEFAULT_CAPACITY)
  })

  it('lets /models metadata win over the table, and ignores broken metadata', () => {
    const known = { 'deepseek-chat': { contextWindow: 999_999, maxTokens: 12_345 } }
    const exact = resolveCapacity('deepseek-chat', known)
    assert.equal(exact.source, 'models')
    assert.equal(exact.contextWindow, 999_999)
    assert.equal(exact.maxTokens, 12_345)
    const fallback = resolveCapacity('deepseek-chat', { 'deepseek-chat': { contextWindow: -1 } })
    assert.equal(fallback.source, 'table')
    assert.equal(fallback.contextWindow, 131_072)
  })
})

describe('model capacities from /models payloads', () => {
  it('parses the OpenAI shape and ignores entries without data', () => {
    const capacities = parseModelCapacities({
      data: [
        { id: 'gpt-4o', context_window: 128_000, max_output_tokens: 16_384 },
        { id: 'gpt-5', context_window: 400_000, max_output_tokens: 128_000 },
        { id: 'no-capacity' },
      ],
    })
    assert.deepEqual(capacities['gpt-4o'], { contextWindow: 128_000, maxTokens: 16_384 })
    assert.equal(capacities['no-capacity'], undefined)
  })

  it('accepts camelCase variants', () => {
    const capacities = parseModelCapacities({ models: [{ name: 'm1', contextWindow: 32_768, maxTokens: 8_192 }] })
    assert.deepEqual(capacities.m1, { contextWindow: 32_768, maxTokens: 8_192 })
  })
})

describe('roster resolves capacities automatically', () => {
  it('assigns the default to an unknown model on add', () => {
    const { provider } = addProvider(defaultRoster(), { label: 'x', endpoint: 'https://x/v1/chat/completions', model: 'mystery-9' })
    assert.equal(provider.contextWindow, DEFAULT_CAPACITY.contextWindow)
    assert.equal(provider.maxTokens, DEFAULT_CAPACITY.maxTokens)
  })

  it('recomputes from the name table when the model changes', () => {
    const [first] = defaultRoster()
    const result = updateProvider(defaultRoster(), first.id, { model: 'deepseek-chat' })
    assert.equal(result.provider.contextWindow, 131_072)
    assert.equal(result.provider.maxTokens, 8_192)
  })

  it('merges fetched metadata and resolves the exact model', () => {
    const roster = normalizeRoster([{ id: 's1', label: 'a', endpoint: 'https://x/v1/chat/completions', model: 'mock-model-a' }])
    const merged = mergeModelCapacities(roster, 's1', { 'mock-model-a': { contextWindow: 20_000, maxTokens: 500 } })
    assert.equal(merged.provider.contextWindow, 20_000)
    assert.equal(merged.provider.maxTokens, 500)
    assert.equal(merged.roster[0].modelCapacities['mock-model-a'].contextWindow, 20_000)
  })

  it('keeps legacy stored capacities out of the way (always re-resolves)', () => {
    const [provider] = normalizeRoster([{
      id: 's1',
      label: 'a',
      endpoint: 'https://x/v1/chat/completions',
      model: 'deepseek-chat',
      contextWindow: 999,
      maxTokens: 1,
    }])
    assert.equal(provider.contextWindow, 131_072)
  })
})
