import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'
import { describe, it } from 'node:test'

import { MAX_TEXT_CHARS, clipText, extractPdfText, extractText, readZipEntries } from '../src/extract.js'

/** Minimal ZIP writer (stored entries) so the tests need no fixtures. */
function storedZip(entries) {
  const locals = []
  const central = []
  let offset = 0
  const names = Object.keys(entries)

  for (const name of names) {
    const data = Buffer.from(entries[name])
    const nameBuffer = Buffer.from(name)
    const checksum = crc32(data)

    const local = Buffer.alloc(30 + nameBuffer.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    nameBuffer.copy(local, 30)
    locals.push(local, data)

    const entry = Buffer.alloc(46 + nameBuffer.length)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt32LE(checksum, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBuffer.length, 28)
    entry.writeUInt32LE(offset, 42)
    nameBuffer.copy(entry, 46)
    central.push(entry)
    offset += local.length + data.length
  }

  const centralBuffer = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(names.length, 8)
  eocd.writeUInt16LE(names.length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuffer, eocd])
}

describe('readZipEntries', () => {
  it('reads stored entries', () => {
    const zip = storedZip({ 'a.txt': 'hello', 'dir/b.txt': 'world' })
    const entries = readZipEntries(zip)
    assert.equal(entries.get('a.txt').toString(), 'hello')
    assert.equal(entries.get('dir/b.txt').toString(), 'world')
  })

  it('rejects a non-zip buffer', () => {
    assert.throws(() => readZipEntries(Buffer.from('not a zip')), /ZIP/)
  })
})

describe('extractText', () => {
  it('reads plain text formats', () => {
    const result = extractText({ name: 'notes.md', data: Buffer.from('# 标题\n正文', 'utf8') })
    assert.equal(result.kind, 'text')
    assert.match(result.text, /标题/)
  })

  it('reads docx paragraphs', () => {
    const zip = storedZip({
      'word/document.xml': '<w:document><w:body>' +
        '<w:p><w:r><w:t>第一段</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>第二段</w:t></w:r></w:p>' +
        '</w:body></w:document>',
    })
    const result = extractText({ name: 'a.docx', data: zip })
    assert.equal(result.kind, 'docx')
    assert.match(result.text, /第一段/)
    assert.match(result.text, /第二段/)
  })

  it('reads pptx slides in order', () => {
    const zip = storedZip({
      'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>封面</a:t></a:r></a:p></p:sld>',
      'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>第二页</a:t></a:r></a:p></p:sld>',
    })
    const result = extractText({ name: 'a.pptx', data: zip })
    assert.equal(result.kind, 'pptx')
    assert.match(result.text, /第 1 张[\s\S]*封面/)
    assert.match(result.text, /第 2 张[\s\S]*第二页/)
  })

  it('reads xlsx shared strings and numbers', () => {
    const zip = storedZip({
      'xl/sharedStrings.xml': '<sst><si><t>姓名</t></si><si><t>张三</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' +
        '<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
        '<row><c r="A2"><v>42</v></c></row>' +
        '</sheetData></worksheet>',
    })
    const result = extractText({ name: 'a.xlsx', data: zip })
    assert.equal(result.kind, 'xlsx')
    assert.match(result.text, /姓名\t张三/)
    assert.match(result.text, /42/)
  })

  it('extracts text from a simple pdf', () => {
    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n' +
      '2 0 obj<</Length 44>>stream\nBT /F1 12 Tf (Hello PDF) Tj ET\nendstream\nendobj\n%%EOF',
      'latin1',
    )
    assert.match(extractPdfText(pdf), /Hello PDF/)
    assert.equal(extractText({ name: 'a.pdf', data: pdf }).kind, 'pdf')
  })

  it('refuses unknown binary formats', () => {
    assert.throws(
      () => extractText({ name: 'x.bin', data: Buffer.from([0, 1, 2, 3, 4]) }),
      /暂不支持/,
    )
  })

  it('clips long text and reports truncation', () => {
    const long = 'x'.repeat(MAX_TEXT_CHARS + 10)
    const clipped = clipText(long)
    assert.equal(clipped.text.length, MAX_TEXT_CHARS)
    assert.equal(clipped.truncated, true)
    assert.equal(clipText('short').truncated, false)
  })
})
