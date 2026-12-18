// 模型能力表：按模型名模式匹配上下文窗口和最大输出。
//
// 生效优先级（在 roster.js 里组装）：
//   1. /models 接口返回的精确元数据（存在座位上的 modelCapacities 里）
//   2. 这张表按名称模式匹配
//   3. 保守默认值 128k / 4k
//
// 新模型 = 在这里加一行规则；新家族没命中就走默认值，不会往大猜。

export const DEFAULT_CAPACITY = Object.freeze({ contextWindow: 131072, maxTokens: 4096 })

/**
 * @type {ReadonlyArray<{pattern: RegExp, contextWindow: number, maxTokens: number, note: string}>}
 */
export const MODEL_CAPACITY_TABLE = Object.freeze([
  // OpenAI
  { pattern: /^gpt-5(\.|-|$)/i, contextWindow: 400_000, maxTokens: 32_768, note: 'GPT-5 系列' },
  { pattern: /^o\d/i, contextWindow: 200_000, maxTokens: 32_768, note: 'o 系列推理模型' },
  { pattern: /^gpt-4\.?1(\.|-|$)/i, contextWindow: 1_047_576, maxTokens: 32_768, note: 'GPT-4.1' },
  { pattern: /^gpt-4o/i, contextWindow: 131_072, maxTokens: 16_384, note: 'GPT-4o 系列' },
  { pattern: /^gpt-4/i, contextWindow: 131_072, maxTokens: 8_192, note: 'GPT-4 系列' },
  { pattern: /^gpt-/i, contextWindow: 131_072, maxTokens: 8_192, note: '其他 GPT 系列' },
  // Anthropic
  { pattern: /^claude-/i, contextWindow: 200_000, maxTokens: 8_192, note: 'Claude 系列' },
  // Google
  { pattern: /^gemini-3/i, contextWindow: 1_000_000, maxTokens: 65_536, note: 'Gemini 3' },
  { pattern: /^gemini-2\.?5/i, contextWindow: 1_000_000, maxTokens: 65_536, note: 'Gemini 2.5' },
  { pattern: /^gemini-/i, contextWindow: 1_000_000, maxTokens: 8_192, note: 'Gemini 系列' },
  // xAI
  { pattern: /^grok-/i, contextWindow: 131_072, maxTokens: 32_768, note: 'Grok 系列' },
  // DeepSeek
  { pattern: /^deepseek-/i, contextWindow: 131_072, maxTokens: 8_192, note: 'DeepSeek 系列' },
  // 国内主流
  { pattern: /^glm-/i, contextWindow: 128_000, maxTokens: 8_192, note: '智谱 GLM' },
  { pattern: /^qwen/i, contextWindow: 131_072, maxTokens: 8_192, note: '通义千问' },
  { pattern: /^moonshot|^kimi/i, contextWindow: 131_072, maxTokens: 8_192, note: 'Kimi' },
  { pattern: /^doubao/i, contextWindow: 128_000, maxTokens: 8_192, note: '豆包' },
  { pattern: /^ernie/i, contextWindow: 128_000, maxTokens: 8_192, note: '文心一言' },
  { pattern: /^hunyuan/i, contextWindow: 256_000, maxTokens: 8_192, note: '混元' },
  // 本地/开源
  { pattern: /^llama|^mistral|^mixtral|^codestral|^phi-?3|^phi-?4/i, contextWindow: 32_768, maxTokens: 4_096, note: '开源模型（默认 32k）' },
  { pattern: /^codellama|^deepseek-coder/i, contextWindow: 16_384, maxTokens: 4_096, note: '代码小模型' },
])

/**
 * Match a model name against the built-in table.
 *
 * @param {unknown} model
 * @returns {{contextWindow: number, maxTokens: number, source: 'table'|'default', note: string}}
 */
export function matchCapacity(model) {
  const name = typeof model === 'string' ? model.trim() : ''
  for (const rule of MODEL_CAPACITY_TABLE) {
    if (rule.pattern.test(name)) {
      return { contextWindow: rule.contextWindow, maxTokens: rule.maxTokens, source: 'table', note: rule.note }
    }
  }
  return { ...DEFAULT_CAPACITY, source: 'default', note: '未识别的模型，按保守默认值' }
}

/**
 * Merge the three sources into one capacity.
 *
 * @param {unknown} model
 * @param {Record<string, {contextWindow?: unknown, maxTokens?: unknown}>} [known] exact metadata from /models
 */
export function resolveCapacity(model, known = {}) {
  const name = typeof model === 'string' ? model.trim() : ''
  const exact = known && known[name]
  const window = Number(exact && exact.contextWindow)
  const tokens = Number(exact && exact.maxTokens)
  if (Number.isFinite(window) && window > 0 && Number.isFinite(tokens) && tokens > 0) {
    return { contextWindow: Math.round(window), maxTokens: Math.round(tokens), source: 'models', note: '/models 接口元数据' }
  }
  return matchCapacity(model)
}
