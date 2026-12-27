// 文档取文本：把上传的文件变成能给模型看的纯文本。
//
// 只依赖 Node 内置的 zlib：docx / pptx / xlsx 本质是 zip，解出 XML 再抽文字；
// pdf 用最朴素的方式解流和内联文本操作符（够读普通电子文档，不保证中文 CID 字体）。
// 抽不出来的时候明确报错，让前端提示用户换成文本粘贴。

import { inflateRawSync, inflateSync } from 'node:zlib'

export const MAX_TEXT_CHARS = 200_000

// Bound cumulative decompression across the entire upload, including PDF streams.
const DECODE_LIMIT = 64 * 1024 * 1024
function decodePart(raw, inflate, remaining) {
  try {
    const bytes = inflate ? inflate(raw, { maxOutputLength: Math.max(1, remaining) }) : raw
    if (bytes.length > remaining) throw new RangeError()
    return bytes
  } catch (error) {
    if (error instanceof RangeError || error.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error('文档解压后超过 64 MB，请拆分文件')
    }
    return null
  }
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'log',
  'xml', 'html', 'htm', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'go', 'rs',
  'java', 'c', 'h', 'cpp', 'css', 'scss', 'sh', 'bat', 'ps1', 'ini', 'toml', 'sql',
])

/* --------------------------------------------------------------- zip */

/**
 * Read every entry of a ZIP archive into memory.
 *
 * @param {Buffer} buffer
 * @returns {Map<string, Buffer>}
 */
export function readZipEntries(buffer) {
  const EOCD = 0x06054b50
  let eocd = -1
  const lowest = Math.max(0, buffer.length - 65_558)
  for (let index = buffer.length - 22; index >= lowest; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD) {
      eocd = index
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件')

  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = new Map()
  let remaining = DECODE_LIMIT

  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)

    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const raw = buffer.subarray(dataStart, dataStart + compressedSize)
    const bytes = decodePart(raw, method === 0 ? null : inflateRawSync, remaining)
    if (bytes) {
      remaining -= bytes.length
      entries.set(name, bytes)
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/* --------------------------------------------------------------- xml */

function decodeXml(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
}

/** Turn one chunk of OOXML into readable text. */
function xmlToText(xml) {
  return decodeXml(
    String(xml)
      .replace(/<\/w:p>/g, '\n')
      .replace(/<\/a:p>/g, '\n')
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<\/w:tc>/g, '\t')
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/a:tr>/g, '\n')
      .replace(/<\/a:tc>/g, '\t')
      .replace(/<[^>]+>/g, ''),
  )
}

function docxText(entries) {
  const xml = entries.get('word/document.xml')
  if (!xml) throw new Error('docx 里找不到正文')
  return xmlToText(xml.toString('utf8'))
}

function pptxText(entries) {
  const slides = [...entries.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]))
  if (!slides.length) throw new Error('pptx 里找不到幻灯片')
  return slides
    .map((name, index) => `第 ${index + 1} 张\n${xmlToText(entries.get(name).toString('utf8'))}`)
    .join('\n\n')
}

function xlsxText(entries) {
  const shared = []
  const sharedXml = entries.get('xl/sharedStrings.xml')
  if (sharedXml) {
    const body = sharedXml.toString('utf8')
    for (const item of body.match(/<si>[\s\S]*?<\/si>/g) || []) {
      shared.push(decodeXml((item.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((part) => part.replace(/<[^>]+>/g, '')).join('')))
    }
  }

  const sheets = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]))
  if (!sheets.length) throw new Error('xlsx 里找不到工作表')

  const out = []
  let size = 0
  for (const name of sheets) {
    const xml = entries.get(name).toString('utf8')
    out.push(`# ${name.replace(/^xl\/worksheets\//, '').replace(/\.xml$/, '')}`)
    for (const row of xml.match(/<row[\s\S]*?<\/row>/g) || []) {
      const cells = []
      for (const cell of row.match(/<c[\s\S]*?(?:\/>|<\/c>)/g) || []) {
        const type = (cell.match(/\st="([^"]+)"/) || [])[1]
        const value = (cell.match(/<v>([\s\S]*?)<\/v>/) || [])[1]
        const inline = (cell.match(/<is>[\s\S]*?<\/is>/) || [])[0]
        let text = ''
        if (type === 's' && value !== undefined) text = shared[Number(value)] || ''
        else if (inline) text = decodeXml(inline.replace(/<[^>]+>/g, ''))
        else if (value !== undefined) text = decodeXml(value)
        size += text.length + 1
        if (size > MAX_TEXT_CHARS + 1) return [...out, ...cells, text].join('\n').slice(0, MAX_TEXT_CHARS + 1)
        cells.push(text.replace(/\s+/g, ' ').trim())
      }
      if (cells.some(Boolean)) out.push(cells.join('\t'))
    }
    out.push('')
  }
  return out.join('\n')
}

/* --------------------------------------------------------------- pdf */

function decodePdfString(raw) {
  let out = ''
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char !== '\\') {
      out += char
      continue
    }
    const next = raw[index + 1]
    if (next === undefined) break
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'b') out += '\b'
    else if (next === 'f') out += '\f'
    else if (next === '(' || next === ')' || next === '\\') out += next
    else if (/[0-7]/.test(next)) {
      const octal = raw.slice(index + 1, index + 4).match(/^[0-7]{1,3}/)
      if (octal) {
        out += String.fromCharCode(parseInt(octal[0], 8))
        index += octal[0].length - 1
        continue
      }
      out += next
    } else out += next
    index += 1
  }
  return out
}

function textFromPdfContent(content) {
  const pieces = []
  const inline = /\(((?:\\.|[^\\()])*)\)\s*Tj/g
  let match
  while ((match = inline.exec(content))) pieces.push(decodePdfString(match[1]))

  const arrays = /\[((?:\((?:\\.|[^\\()])*\)|[^\]])*)\]\s*TJ/g
  while ((match = arrays.exec(content))) {
    const parts = match[1].match(/\(((?:\\.|[^\\()])*)\)/g) || []
    for (const part of parts) pieces.push(decodePdfString(part.slice(1, -1)))
  }

  const hex = /<([0-9A-Fa-f\s]+)>\s*Tj/g
  while ((match = hex.exec(content))) {
    const bytes = match[1].replace(/\s+/g, '')
    let decoded = ''
    for (let index = 0; index + 3 < bytes.length; index += 4) {
      const code = parseInt(bytes.slice(index, index + 4), 16)
      if (code >= 32) decoded += String.fromCharCode(code)
    }
    if (decoded) pieces.push(decoded)
  }
  return pieces.join(' ')
}

export function extractPdfText(buffer) {
  let remaining = DECODE_LIMIT
  const source = buffer.toString('latin1')
  const pieces = []
  let index = 0
  for (;;) {
    const streamAt = source.indexOf('stream', index)
    if (streamAt === -1) break
    let start = streamAt + 'stream'.length
    if (source[start] === '\r') start += 1
    if (source[start] === '\n') start += 1
    const end = source.indexOf('endstream', start)
    if (end === -1) break
    const raw = buffer.subarray(start, end)
    const bytes = decodePart(raw, inflateSync, remaining) ?? decodePart(raw, null, remaining)
    remaining -= bytes.length
    const content = bytes.toString('latin1')
    if (content.includes('Tj') || content.includes('TJ')) pieces.push(textFromPdfContent(content))
    index = end + 'endstream'.length
  }
  return pieces.join(' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
}

/* --------------------------------------------------------------- entry */

function extensionOf(name) {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(name || ''))
  return match ? match[1].toLowerCase() : ''
}

function looksLikeText(buffer) {
  const sample = buffer.subarray(0, 4000)
  return !sample.includes(0)
}

/**
 * Extract readable text from one uploaded file.
 *
 * @param {{ name: string, data: Buffer }} file
 * @returns {{ text: string, kind: string }}
 */
export function extractText(file) {
  const extension = extensionOf(file.name)
  const buffer = file.data

  if (TEXT_EXTENSIONS.has(extension)) {
    return { text: buffer.toString('utf8').replace(/\u0000/g, ''), kind: 'text' }
  }

  if (extension === 'docx') return { text: docxText(readZipEntries(buffer)), kind: 'docx' }
  if (extension === 'pptx') return { text: pptxText(readZipEntries(buffer)), kind: 'pptx' }
  if (extension === 'xlsx' || extension === 'xlsm') return { text: xlsxText(readZipEntries(buffer)), kind: 'xlsx' }
  if (extension === 'pdf') return { text: extractPdfText(buffer), kind: 'pdf' }

  // Unknown extension: accept it if it is plainly text, otherwise refuse.
  if (looksLikeText(buffer)) return { text: buffer.toString('utf8'), kind: 'text' }
  throw new Error(`暂不支持 .${extension || '未知'} 格式，可以另存为 txt/docx/pdf 再试`)
}

/** Clip to the cap and say whether anything was cut. */
export function clipText(text, limit = MAX_TEXT_CHARS) {
  const value = String(text || '').replace(/\u0000/g, '')
  return { text: value.slice(0, limit), truncated: value.length > limit }
}
