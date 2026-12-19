import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { RAW_TOOL_MARKUP_NOTICE, looksLikeRawToolMarkup } from '../public/tool-markup.js'

const rawExample = `\n<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="pwsh">
<｜｜DSML｜｜ parameter name="description" string="true">Print user message</｜｜DSML｜｜ parameter>
<｜｜DSML｜｜ parameter name="command" string="true">Get-ChildItem</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`

describe('raw tool-call markup detection', () => {
  it('recognizes the DSML block that used to leak into final answers', () => {
    assert.equal(looksLikeRawToolMarkup(rawExample), true)
  })

  it('recognizes ASCII bars and alternate tool-call wrappers', () => {
    assert.equal(looksLikeRawToolMarkup('<|DSML| calls><|DSML| invoke name="read">'), true)
    assert.equal(looksLikeRawToolMarkup('<|tool▁calls▁begin|>'), true)
    assert.equal(looksLikeRawToolMarkup('<tool_call>{"name":"read"}</tool_call>'), true)
  })

  it('does not flag ordinary answers, including prose about DSML', () => {
    assert.equal(looksLikeRawToolMarkup('已完成，产物在 README.md。'), false)
    assert.equal(looksLikeRawToolMarkup(''), false)
    assert.equal(looksLikeRawToolMarkup('这个字段叫 DSML，是模型内部格式。'), false)
    assert.equal(
      looksLikeRawToolMarkup('下面是一段示例：\n\n```\nconst x = 1\n```\n\n这只是代码，不是工具调用。'),
      false,
    )
  })

  it('exposes a user-facing notice without raw markup', () => {
    assert.match(RAW_TOOL_MARKUP_NOTICE, /DSML/)
    assert.doesNotMatch(RAW_TOOL_MARKUP_NOTICE, /<｜｜/)
  })
})
