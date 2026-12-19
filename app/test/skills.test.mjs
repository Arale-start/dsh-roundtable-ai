import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  PRESET_SKILLS,
  SKILL_LIMITS,
  normalizeSkills,
  pickSkills,
  resolveCardSkills,
  skillsByIds,
  skillsPromptBlock,
} from '../src/skills.js'
import { roundTableSystemPrompt } from '../src/roundtable.js'
import { seatMessages } from '../src/chat.js'

const seat = (id, label) => ({ id, label, model: 'm', endpoint: 'http://x', apiKey: 'k', color: '#000' })

describe('built-in skills', () => {
  it('ships the agreed presets plus the two card-oriented methods', () => {
    assert.equal(PRESET_SKILLS.length, 7)
    assert.deepEqual(PRESET_SKILLS.map((skill) => skill.id), [
      'skill-fact-check',
      'skill-code-review',
      'skill-planning',
      'skill-data-analysis',
      'skill-writing',
      'skill-in-your-own-words',
      'skill-requirement-translation',
    ])
    assert.deepEqual(PRESET_SKILLS.map((skill) => skill.name), [
      '事实核查与引用',
      '代码审查',
      '结构化拆解与规划',
      '数据分析与表格',
      '写作润色',
      '用自己的话复述',
      '需求术语转译',
    ])
  })

  it('normalizes, dedupes and caps skills', () => {
    const skills = normalizeSkills(PRESET_SKILLS)
    assert.equal(skills.length, SKILL_LIMITS.perCard)
    assert.equal(skills[0].name, '事实核查与引用')
    assert.equal(normalizeSkills([null, { name: 'x' }, PRESET_SKILLS[0], PRESET_SKILLS[0]]).length, 1)
    assert.deepEqual(normalizeSkills('nope'), [])
  })

  it('merges card skills with auto-injected skills', () => {
    const auto = skillsByIds(['skill-planning'])
    const resolved = resolveCardSkills({
      skillIds: ['skill-in-your-own-words', 'skill-requirement-translation'],
    }, auto)
    assert.deepEqual(resolved.map((skill) => skill.id), [
      'skill-planning',
      'skill-in-your-own-words',
      'skill-requirement-translation',
    ])
    assert.deepEqual(
      resolveCardSkills({ skills: [PRESET_SKILLS[0]] }).map((skill) => skill.id),
      ['skill-fact-check'],
    )
    const capped = resolveCardSkills({
      skillIds: ['skill-in-your-own-words', 'skill-requirement-translation', 'skill-writing'],
    }, auto)
    assert.deepEqual(capped.map((skill) => skill.id), [
      'skill-planning',
      'skill-writing',
      'skill-in-your-own-words',
    ])
  })
})

describe('automatic skill selection', () => {
  it('matches a code question to 代码审查', () => {
    assert.deepEqual(pickSkills('帮我审查这段代码，看看有没有 bug').map((skill) => skill.id), ['skill-code-review'])
  })

  it('matches data / fact / planning / writing questions', () => {
    assert.deepEqual(pickSkills('这张表格的数据趋势怎么样').map((skill) => skill.id), ['skill-data-analysis'])
    assert.deepEqual(pickSkills('这个说法有可靠来源吗').map((skill) => skill.id), ['skill-fact-check'])
    assert.deepEqual(pickSkills('给我排一个学习计划').map((skill) => skill.id), ['skill-planning'])
    assert.deepEqual(pickSkills('帮我润色这段文案').map((skill) => skill.id), ['skill-writing'])
  })

  it('returns nothing for ordinary chat, and caps at two skills', () => {
    assert.deepEqual(pickSkills('今天天气怎么样'), [])
    assert.deepEqual(pickSkills(''), [])
    assert.ok(pickSkills('写一份数据报告并核实来源').length <= 2)
  })
})

describe('skill prompt injection', () => {
  it('injects only the selected skills, with full instructions', () => {
    const block = skillsPromptBlock(skillsByIds(['skill-code-review']))
    assert.match(block, /本座位启用的技能/)
    assert.match(block, /代码审查/)
    assert.match(block, /按严重度检查/)
    assert.doesNotMatch(block, /事实核查与引用/)
  })

  it('returns nothing when no skill is selected', () => {
    assert.equal(skillsPromptBlock([]), '')
    assert.equal(skillsPromptBlock(null), '')
  })

  it('never injects more than the block budget', () => {
    const block = skillsPromptBlock(PRESET_SKILLS)
    assert.ok(block.length <= SKILL_LIMITS.blockChars + 200, String(block.length))
  })

  it('is appended to the seat system prompt', () => {
    const roster = [seat('a', '甲'), seat('b', '乙')]
    const prompt = roundTableSystemPrompt(roster, roster[0], { skills: skillsByIds(['skill-fact-check']) })
    assert.match(prompt, /你代表「甲」/)
    assert.match(prompt, /事实核查与引用/)
    assert.match(prompt, /未核实/)
  })

  it('peer requests use the server-picked autoSkills', () => {
    const roster = [seat('a', '甲')]
    const messages = seatMessages({
      rounds: [],
      question: '帮我审查这段代码',
      autoSkills: pickSkills('帮我审查这段代码'),
    }, roster, roster[0])
    assert.match(messages[0].content, /代码审查/)
    assert.match(messages[0].content, /按严重度检查/)
  })
})
