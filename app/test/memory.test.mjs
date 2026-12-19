import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { MEMORY_LIMITS, memoryPromptBlock } from '../src/memory.js'
import {
  MEMORY_STORE_LIMITS,
  mergeMemories,
  normalizeMemories,
  queryTokens,
  scoreMemories,
} from '../public/memory.js'
import { roundTableSystemPrompt } from '../src/roundtable.js'
import { seatMessages } from '../src/chat.js'

const seat = (id, label) => ({ id, label, model: 'm', endpoint: 'http://x', apiKey: 'k', color: '#000' })

describe('memory store (client)', () => {
  it('normalizes, dedupes and caps entries', () => {
    const raw = [
      { text: '  用户偏好简洁回答  ', at: 1, round: 1, hits: 2 },
      { text: '用户偏好简洁回答', at: 2, round: 2 },
      { text: '', round: 1 },
    ]
    const memories = normalizeMemories(raw)
    assert.equal(memories.length, 1)
    assert.equal(memories[0].text, '用户偏好简洁回答')
    assert.equal(memories[0].hits, 2)
  })

  it('merges new lines, refreshes rounds and evicts the least useful', () => {
    const base = normalizeMemories([{ text: '旧条目', at: 1, round: 1, hits: 0 }])
    const merged = mergeMemories(base, ['旧条目', '无', '新决定：用 DeepSeek', '  新决定：用 DeepSeek  '], 3)
    assert.equal(merged.length, 2)
    const refreshed = merged.find((memory) => memory.text === '旧条目')
    assert.equal(refreshed.round, 3)
    const many = Array.from({ length: MEMORY_STORE_LIMITS.maxEntries + 10 }, (_, index) => `条目${index}`)
    const capped = mergeMemories([], many, 1)
    assert.equal(capped.length, MEMORY_STORE_LIMITS.maxEntries)
  })

  it('scores by query overlap and prefers hits then recency', () => {
    const memories = normalizeMemories([
      { text: '用户偏好简洁回答', at: 1, round: 1, hits: 0 },
      { text: '偏好详细展开与例子', at: 2, round: 1, hits: 3 },
      { text: '项目使用 Node 与 ESM', at: 3, round: 1, hits: 0 },
    ])
    const picked = scoreMemories(memories, '这个项目用什么技术栈')
    assert.ok(picked.length > 0)
    assert.equal(picked[0].text, '项目使用 Node 与 ESM')
    assert.equal(scoreMemories(memories, 'xyzqrs').length, 0)
    assert.ok(queryTokens('偏好简洁回答').length > 0)
  })
})

describe('memory prompt block (server)', () => {
  it('renders bullets and respects the budgets', () => {
    const block = memoryPromptBlock(['记住这条', ''])
    assert.match(block, /长期记忆/)
    assert.match(block, /- 记住这条/)
    assert.equal(memoryPromptBlock([]), '')
    const huge = memoryPromptBlock(Array.from({ length: 50 }, () => 'x'.repeat(120)))
    assert.ok(huge.length <= MEMORY_LIMITS.blockChars + 100)
  })

  it('is appended to the peer system prompt and the project context', () => {
    const roster = [seat('a', '甲'), seat('b', '乙')]
    const prompt = roundTableSystemPrompt(roster, roster[0], { memories: ['用户喜欢简洁'] })
    assert.match(prompt, /用户喜欢简洁/)

    const messages = seatMessages({ rounds: [], question: '继续', memories: ['用户喜欢简洁'] }, roster, roster[0])
    assert.match(messages[0].content, /用户喜欢简洁/)
  })
})
