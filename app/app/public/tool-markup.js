// Detect raw tool-call markup that some models/relays put in `content` instead
// of structured `tool_calls`. It must never be shown to the user as an answer.
//
// DeepSeek's DSML form looks like:
//   <｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="pwsh">...
// Older/alternate forms use `|` or `tool▁calls` markers. Full-width and ASCII
// bars are normalized before matching so both spellings work.

/**
 * @param {unknown} text
 * @returns {boolean}
 */
export function looksLikeRawToolMarkup(text) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  if (!value.trim()) return false
  const normalized = value.replace(/[｜|]/gu, '|')
  if (/<\s*\|{1,2}\s*DSML\s*\|{1,2}/iu.test(normalized)) {
    if (/\b(?:calls?|invoke|parameter)\b/iu.test(normalized)) return true
    // A short answer that is only the DSML wrapper is also raw markup.
    if (normalized.trim().length < 80) return true
  }
  if (/<\s*\|{1,2}\s*tool[▁_\s-]*calls?[▁_\s-]*(?:begin|end)?\s*\|{1,2}/iu.test(normalized)) return true
  if (/<\s*tool_call\b/iu.test(value)) return true
  if (/^\s*<\s*(?:tool_call|function_call|invoke)\b[^>]*\bname\s*=/iu.test(value)) return true
  return false
}

export const RAW_TOOL_MARKUP_NOTICE =
  '模型返回了未结构化的工具调用标记（DSML），不是最终答案；原始标记已隐藏。'
