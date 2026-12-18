// 记忆注入（服务端）：把客户端检索到的长期记忆条目拼进 system prompt。
// 只做裁剪，不做检索——检索和存储都在浏览器端 public/memory.js。

export const MEMORY_LIMITS = Object.freeze({
  perEntry: 120,
  blockChars: 600,
})

/** @param {unknown} raw */
export function memoryPromptBlock(raw) {
  const list = Array.isArray(raw) ? raw : []
  const lines = []
  let used = 0
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue
    const entry = item.trim().slice(0, MEMORY_LIMITS.perEntry)
    if (!entry) continue
    const room = MEMORY_LIMITS.blockChars - used
    if (room <= 0) break
    lines.push(`- ${entry}`)
    used += entry.length + 2
  }
  if (!lines.length) return ''
  return `\n\n【长期记忆（按需参考）】\n${lines.join('\n')}`
}
