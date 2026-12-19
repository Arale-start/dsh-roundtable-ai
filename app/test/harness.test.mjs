import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  parseHarnessLine,
  summarizeHarnessEvents,
  writeModelPatch,
} from '../src/harness.js'
import { readFileSync } from 'node:fs'

describe('harness NDJSON parsing', () => {
  it('parses one line and ignores noise', () => {
    assert.deepEqual(parseHarnessLine('{"type":"session","cwd":"C:/x"}'), { type: 'session', cwd: 'C:/x' })
    assert.equal(parseHarnessLine(''), null)
    assert.equal(parseHarnessLine('not json'), null)
    assert.equal(parseHarnessLine('  '), null)
  })

  it('summarizes events into a final result with usage and error', () => {
    const ok = summarizeHarnessEvents([
      { type: 'session', sessionId: 's1', cwd: 'C:/w' },
      { type: 'status', phase: 'step_end', usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheReadTokens: 80 } },
      { type: 'final', text: '答案是 X' },
    ])
    assert.equal(ok.ok, true)
    assert.equal(ok.text, '答案是 X')
    assert.equal(ok.cwd, 'C:/w')
    assert.deepEqual(ok.usage, { input: 100, output: 20, total: 120, cacheRead: 80 })
    assert.equal(ok.error, '')
  })

  it('reports the terminal error when the agent fails', () => {
    const failed = summarizeHarnessEvents([
      { type: 'status', phase: 'turn_end', reason: { kind: 'error', error: { message: 'no API key', code: 'MISSING_CREDENTIAL' } } },
      { type: 'final', text: '' },
    ])
    assert.equal(failed.ok, false)
    assert.equal(failed.error, 'no API key')
  })

  it('returns a dead-end error when there is no final text', () => {
    const empty = summarizeHarnessEvents([{ type: 'session', cwd: 'C:/w' }])
    assert.equal(empty.ok, false)
    assert.equal(empty.error, '没有返回答案')
  })

  it('takes the last final text and last usage', () => {
    const events = [
      { type: 'final', text: '第一段' },
      { type: 'status', phase: 'step_end', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
      { type: 'final', text: '最终答案' },
      { type: 'status', phase: 'step_end', usage: { inputTokens: 9, outputTokens: 3, totalTokens: 12 } },
    ]
    const result = summarizeHarnessEvents(events)
    assert.equal(result.text, '最终答案')
    assert.equal(result.usage.input, 9)
  })
})

describe('model override patch', () => {
  it('writes a --patch YAML overriding agent-default-model', () => {
    const file = writeModelPatch('deepseek-chat', 'deepseek-official')
    const yaml = readFileSync(file, 'utf8')
    assert.match(yaml, /id: agent-default-model/)
    assert.match(yaml, /provider: deepseek-official/)
    assert.match(yaml, /model: deepseek-chat/)
    assert.match(yaml, /@deepseek-ai\/dsh-agent-default-model/)
  })
})
