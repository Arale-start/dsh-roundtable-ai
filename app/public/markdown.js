// 极简 Markdown → DOM。模型默认会写 `#`、`**`、列表，聊天里如果按纯文本
// 显示就是一堆符号；这里只解析最常见的几种，够聊天用又不引入依赖。

import { RAW_TOOL_MARKUP_NOTICE, looksLikeRawToolMarkup } from './tool-markup.js'

/**
 * @param {string} text
 * @param {(tag: string, props?: object, ...children: any[]) => HTMLElement} el
 * @returns {Node[]}
 */
export function markdownNodes(text, el) {
  const source = typeof text === 'string' ? text : ''
  if (!source.trim()) return []
  if (looksLikeRawToolMarkup(source)) {
    return [
      el('div', { class: 'raw-tool-warning' },
        el('strong', null, '未解析的工具调用标记已隐藏'),
        el('p', null, RAW_TOOL_MARKUP_NOTICE),
      ),
    ]
  }

  const nodes = []
  const lines = source.split(/\r?\n/)
  let index = 0

  const inline = (value) => {
    // **bold** and `code`, built as DOM nodes (never innerHTML).
    const chunks = []
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
    let last = 0
    let match
    while ((match = pattern.exec(value)) !== null) {
      if (match.index > last) chunks.push(document.createTextNode(value.slice(last, match.index)))
      const token = match[0]
      if (token.startsWith('**')) chunks.push(el('strong', null, token.slice(2, -2)))
      else chunks.push(el('code', null, token.slice(1, -1)))
      last = match.index + token.length
    }
    if (last < value.length) chunks.push(document.createTextNode(value.slice(last)))
    return chunks
  }

  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()

    if (!trimmed) {
      index += 1
      continue
    }

    if (trimmed.startsWith('```')) {
      const code = []
      index += 1
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        code.push(lines[index])
        index += 1
      }
      index += 1
      nodes.push(el('pre', { class: 'md-pre' }, el('code', null, code.join('\n'))))
      continue
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
    if (heading) {
      const level = Math.min(4, Math.max(3, heading[1].length + 2))
      nodes.push(el(`h${level}`, { class: 'md-heading' }, ...inline(heading[2])))
      index += 1
      continue
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items = []
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(el('li', null, ...inline(lines[index].trim().replace(/^[-*]\s+/, ''))))
        index += 1
      }
      nodes.push(el('ul', { class: 'md-list' }, ...items))
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = []
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(el('li', null, ...inline(lines[index].trim().replace(/^\d+\.\s+/, ''))))
        index += 1
      }
      nodes.push(el('ol', { class: 'md-list' }, ...items))
      continue
    }

    if (trimmed.startsWith('>')) {
      nodes.push(el('blockquote', { class: 'md-quote' }, ...inline(trimmed.replace(/^>\s?/, ''))))
      index += 1
      continue
    }

    // Paragraph: keep consecutive plain lines together.
    const paragraph = []
    while (index < lines.length) {
      const next = lines[index].trim()
      if (!next || next.startsWith('```') || /^#{1,4}\s+/.test(next) || /^[-*]\s+/.test(next) || /^\d+\.\s+/.test(next) || next.startsWith('>')) break
      paragraph.push(next)
      index += 1
    }
    nodes.push(el('p', { class: 'md-p' }, ...inline(paragraph.join(' '))))
  }

  return nodes
}

/** Replace a container's content with rendered markdown. */
export function renderMarkdown(container, text, el) {
  container.replaceChildren(...markdownNodes(text, el))
}
