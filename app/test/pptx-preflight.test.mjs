// 0.2.20 · pptx-preflight 自包含测试
//
// 三层夹具：
//   1. 手工构造的极小 PPTX（stored ZIP + 真实 OOXML 片段）：不依赖任何外部
//      工具，覆盖空标题占位符继承、近/远、重叠阈值、图表类型、页数/尺寸、
//      坏 ZIP/坏 XML/缺 rels/layout/master/chart、大小与数量上限、文件 API。
//   2. 本机 bundled python-pptx 生成的端到端夹具（坏件 / 空白版式修好件 /
//      已填标题占位符件）：验证真实 PPTX 的 layout/master 继承链与 chart XML。
//      python/pptx 不存在时仅跳过这一组。
//   3. 真实故障件（存在时）：断言空标题占位符 + 标题/注释重叠 + 图表类型。
//      不依赖它在 CI 存在。

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { crc32 } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  PPTX_PREFLIGHT_DEFAULTS,
  PPTX_PREFLIGHT_ISSUE_CODES,
  PPTX_PREFLIGHT_VERSION,
  formatPptxPreflight,
  preflightPptx,
  preflightPptxBuffer,
  preflightPptxDeliverables,
  preflightPptxFile,
} from '../src/pptx-preflight.js'

const PYTHON = 'C:/Users/Administrator/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe'
const ARTIFACT = 'C:/Users/Administrator/.dsh/profiles/desktop/roundtable/s_mxx95op170rmvz/服装出口与国内市场_两页版.pptx'

/* ------------------------------------------------------------ ZIP 写入 */

/** Minimal ZIP writer (stored entries) so fixtures need no binary files. */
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

/* ------------------------------------------------------------ XML 夹具 */

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
  + 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
  + 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"'

const REL = {
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  chart: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
}

const SLIDE_W = 12192000 / 914400 // 13.3333in，按 EMU 取整后正好 12192000
const SLIDE_H = 7.5

function emu(inches) {
  return Math.round(inches * 914400)
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function xfrmXml(x, y, w, h) {
  return `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>`
}

function slideXml(inner) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<p:sld ${NS}><p:cSld><p:spTree>`
    + '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
    + inner
    + '</p:spTree></p:cSld></p:sld>'
}

function layoutXml(inner) {
  return `<p:sldLayout ${NS} type="titleOnly"><p:cSld name="Title Only"><p:spTree>`
    + '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
    + inner
    + '</p:spTree></p:cSld></p:sldLayout>'
}

function masterXml(inner) {
  return `<p:sldMaster ${NS}><p:cSld><p:spTree>`
    + '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
    + inner
    + '</p:spTree></p:cSld></p:sldMaster>'
}

function relsXml(rels) {
  return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + rels.map((rel) => `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${escapeXml(rel.target)}"/>`).join('')
    + '</Relationships>'
}

/** 普通文本框（txBox=1）。坐标单位为英寸。 */
function textBoxXml({ id = 3, name = 'TextBox 2', x, y, w, h, text = '', size = 1600 } = {}) {
  return '<p:sp><p:nvSpPr>'
    + `<p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/>`
    + `</p:nvSpPr><p:spPr>${xfrmXml(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
    + '<p:txBody><a:bodyPr wrap="none"/><a:lstStyle/>'
    + `<a:p><a:pPr algn="l"><a:defRPr sz="${size}"/></a:pPr><a:r><a:rPr sz="${size}"/><a:t>${escapeXml(text)}</a:t></a:r></a:p>`
    + '</p:txBody></p:sp>'
}

/**
 * 占位符。默认不带 xfrm（模拟 Title Only 版式里的 Title 1：坐标继承自 layout/master）。
 * 传 x/y/w/h 时才在 slide/layout 上显式声明几何。type=null + idx=0 用于验证“idx 0 也算标题占位符”。
 */
function placeholderXml({ id = 2, name = 'Title 1', type = 'title', idx = null, x = null, y = null, w = null, h = null, text = '', size = 3200 } = {}) {
  const typeAttr = type === null || type === undefined ? '' : ` type="${type}"`
  const idxAttr = idx === null || idx === undefined ? '' : ` idx="${idx}"`
  const geometry = x !== null && x !== undefined
    ? `<p:spPr>${xfrmXml(x, y, w, h)}</p:spPr>`
    : '<p:spPr/>'
  const body = text
    ? `<a:p><a:pPr algn="l"><a:defRPr sz="${size}"/></a:pPr><a:r><a:rPr sz="${size}"/><a:t>${escapeXml(text)}</a:t></a:r></a:p>`
    : '<a:p/>'
  return '<p:sp><p:nvSpPr>'
    + `<p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph${typeAttr}${idxAttr}/></p:nvPr>`
    + `</p:nvSpPr>${geometry}<p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`
}

function chartFrameXml({ id = 4, name = 'Chart 3', x, y, w, h, rid = 'rId1' } = {}) {
  return '<p:graphicFrame><p:nvGraphicFramePr>'
    + `<p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/>`
    + `</p:nvGraphicFramePr><p:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></p:xfrm>`
    + '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
    + `<c:chart r:id="${rid}"/>`
    + '</a:graphicData></a:graphic></p:graphicFrame>'
}

/** 组合形状：子形状坐标在 chOff/chExt 坐标系里，需按 grpSp 的 off/ext 缩放/平移。 */
function groupXml({ id = 10, name = 'Group 1', x, y, w, h, chX = 0, chY = 0, chW, chH, inner = '' } = {}) {
  return '<p:grpSp><p:nvGrpSpPr>'
    + `<p:cNvPr id="${id}" name="${escapeXml(name)}"/><p:cNvGrpSpPr/><p:nvPr/>`
    + '</p:nvGrpSpPr><p:grpSpPr><a:xfrm>'
    + `<a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/>`
    + `<a:chOff x="${emu(chX)}" y="${emu(chY)}"/><a:chExt cx="${emu(chW)}" cy="${emu(chH)}"/>`
    + `</a:xfrm></p:grpSpPr>${inner}</p:grpSp>`
}

function chartXml({ kind = 'line', marker = true, barDir = 'col', grouping = null, title = null, axisTitles = [] } = {}) {
  const lineGroup = `<c:lineChart><c:grouping val="${grouping || 'standard'}"/>${marker ? '<c:marker val="1"/>' : ''}`
    + '<c:ser><c:idx val="0"/><c:order val="0"/></c:ser><c:axId val="1"/><c:axId val="2"/></c:lineChart>'
  const barGroup = `<c:barChart><c:barDir val="${barDir}"/><c:grouping val="${grouping || 'clustered'}"/>`
    + '<c:ser><c:idx val="0"/><c:order val="0"/></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>'
  let groups
  if (kind === 'line') groups = lineGroup
  else if (kind === 'bar') groups = barGroup
  else if (kind === 'combo') groups = lineGroup + barGroup
  else throw new Error(`unknown fixture chart kind: ${kind}`)
  const richTitle = (text) => (text
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(text)}</a:t></a:r></a:p></c:rich></c:tx></c:title>`
    : '')
  const axes = `<c:catAx><c:axId val="1"/>${richTitle(axisTitles[0] || '')}</c:catAx>`
    + `<c:valAx><c:axId val="2"/>${richTitle(axisTitles[1] || '')}</c:valAx>`
  return `<c:chartSpace ${NS}><c:chart>${richTitle(title || '')}<c:plotArea>${groups}${axes}</c:plotArea></c:chart></c:chartSpace>`
}

/**
 * 组装一份最小 PPTX（stored ZIP）。
 * layout 存在时 slide rels 的 rId1 = layout，图表 rId 从 rId2 开始；无 layout 时由 perSlideRels 自己指定。
 */
function makeDeck({
  width = SLIDE_W,
  height = SLIDE_H,
  slideBodies = [],
  layoutInner = null,
  masterInner = null,
  perSlideRels = [],
  chartParts = {},
  extraEntries = {},
} = {}) {
  const entries = {}
  const slideXmls = slideBodies.map((body) => slideXml(body))
  entries['ppt/presentation.xml'] = `<p:presentation ${NS}><p:sldIdLst>`
    + slideXmls.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join('')
    + `</p:sldIdLst><p:sldSz cx="${emu(width)}" cy="${emu(height)}"/></p:presentation>`
  entries['ppt/_rels/presentation.xml.rels'] = relsXml(slideXmls.map((_, index) => ({
    id: `rId${index + 1}`,
    type: REL.slide,
    target: `slides/slide${index + 1}.xml`,
  })))

  slideXmls.forEach((xml, index) => {
    const n = index + 1
    entries[`ppt/slides/slide${n}.xml`] = xml
    const rels = []
    if (layoutInner !== null) rels.push({ id: 'rId1', type: REL.slideLayout, target: '../slideLayouts/slideLayout6.xml' })
    for (const rel of perSlideRels[index] || []) rels.push(rel)
    if (rels.length) entries[`ppt/slides/_rels/slide${n}.xml.rels`] = relsXml(rels)
  })

  if (layoutInner !== null) {
    entries['ppt/slideLayouts/slideLayout6.xml'] = layoutXml(layoutInner)
    if (masterInner !== null) {
      entries['ppt/slideLayouts/_rels/slideLayout6.xml.rels'] = relsXml([
        { id: 'rId1', type: REL.slideMaster, target: '../slideMasters/slideMaster1.xml' },
      ])
      entries['ppt/slideMasters/slideMaster1.xml'] = masterXml(masterInner)
    }
  }

  for (const [name, xml] of Object.entries(chartParts)) {
    entries[name.startsWith('ppt/') ? name : `ppt/charts/${name}`] = xml
  }
  for (const [name, value] of Object.entries(extraEntries)) entries[name] = value
  return storedZip(entries)
}

/** 空白版式下安全的一页：标题 y=.3..1.0，注释 y=1.05..1.35，图表 y=1.5..6.7。 */
function safeSlideBody({ chart = false, chartRid = 'rId1' } = {}) {
  const parts = [
    textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12.33, h: 0.7, text: '中国服装出口额走势', size: 3200 }),
    textBoxXml({ id: 3, name: 'Note Box', x: 0.5, y: 1.05, w: 12.33, h: 0.3, text: '注：示意数据，正式发布前需替换。', size: 1200 }),
  ]
  if (chart) parts.push(chartFrameXml({ id: 4, name: 'Chart 1', x: 0.7, y: 1.5, w: 11.93, h: 5.2, rid: chartRid }))
  return parts.join('')
}

/** 真实故障件的结构：Title Only 空占位符（layout 无 xfrm -> master 坐标）+ 手工标题 + 压进标题区的注释。 */
function buggyDeck() {
  const layout = placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
  const master = placeholderXml({ id: 2, name: 'Title Placeholder 1', type: 'title', x: 0.5, y: 0.3, w: 9, h: 1.25 })
  const body = () => [
    placeholderXml({ id: 2, name: 'Title 1', type: 'title' }),
    textBoxXml({ id: 3, name: 'TextBox 2', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '中国服装出口额走势', size: 3200 }),
    textBoxXml({ id: 4, name: 'TextBox 4', x: 0.7, y: 0.8, w: 11.93, h: 0.3, text: '注：示意数据，正式发布前需替换。', size: 1200 }),
  ].join('')
  return makeDeck({ layoutInner: layout, masterInner: master, slideBodies: [body(), body()] })
}

/** 两页各有 1 张原生图表：折线带标记 + 簇状柱形。 */
function twoChartDeck() {
  return makeDeck({
    slideBodies: [
      safeSlideBody({ chart: true, chartRid: 'rId1' }),
      safeSlideBody({ chart: true, chartRid: 'rId1' }),
    ],
    perSlideRels: [
      [{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }],
      [{ id: 'rId1', type: REL.chart, target: '../charts/chart2.xml' }],
    ],
    chartParts: {
      'chart1.xml': chartXml({ kind: 'line', marker: true, axisTitles: ['年份', '亿美元'] }),
      'chart2.xml': chartXml({ kind: 'bar', barDir: 'col', grouping: 'clustered', axisTitles: ['年份', '亿元'] }),
    },
  })
}

/* ------------------------------------------------------------ 手工夹具测试 */

describe('pptx-preflight: 版本/默认值/导出', () => {
  it('导出 0.2.20 常量与 issue codes', () => {
    assert.equal(PPTX_PREFLIGHT_VERSION, '0.2.20')
    assert.ok(Object.isFrozen(PPTX_PREFLIGHT_DEFAULTS))
    assert.equal(PPTX_PREFLIGHT_DEFAULTS.expectedAspect, 16 / 9)
    assert.equal(PPTX_PREFLIGHT_DEFAULTS.nearSlackEmu, 45720)
    assert.equal(PPTX_PREFLIGHT_DEFAULTS.hardOverlapRatio, 0.85)
    assert.ok(Object.isFrozen(PPTX_PREFLIGHT_ISSUE_CODES))
    for (const code of [
      'invalid-pptx', 'missing-presentation', 'aspect-not-16-9', 'slide-count-mismatch',
      'empty-title-placeholder', 'overlapping-text',
    ]) {
      assert.ok(PPTX_PREFLIGHT_ISSUE_CODES.includes(code), `缺少 issue code: ${code}`)
    }
    // “没查完”不是“查出问题”：preflight-incomplete 只进 warnings + complete=false。
    assert.equal(PPTX_PREFLIGHT_ISSUE_CODES.includes('preflight-incomplete'), false)
  })

  it('合法空白版式：报告顶层字段齐全', () => {
    const report = preflightPptxBuffer(makeDeck({ slideBodies: [safeSlideBody()] }))
    assert.equal(report.ok, true)
    assert.equal(report.file, null)
    assert.equal(report.slides, 1)
    assert.equal(report.widthEmu, 12192000)
    assert.equal(report.heightEmu, 6858000)
    assert.equal(report.widthInches, 13.333)
    assert.equal(report.heightInches, 7.5)
    assert.equal(report.aspect, '16:9')
    assert.equal(report.aspectRatio, 1.7778)
    assert.equal(report.widescreen, true)
    assert.equal(report.expectedAspect, '16:9')
    assert.equal(report.expectedSlides, null)
    assert.equal(report.sizeMatchesExpected, true)
    assert.deepEqual(report.issues, [])
    assert.deepEqual(report.warnings, [])
    assert.deepEqual(report.charts, [])
    assert.equal(report.complete, true)
    assert.equal(report.issuesTruncated, false)
    assert.deepEqual(report.stats, { shapes: 2, textShapes: 2, placeholders: 0, emptyTitlePlaceholders: 0 })
  })
})

describe('pptx-preflight: 空标题占位符 + 标题/注释重叠', () => {
  it('两页故障形态都报 empty-title-placeholder 和 title-note 重叠', () => {
    const report = preflightPptxBuffer(buggyDeck())
    assert.equal(report.ok, false)
    assert.equal(report.slides, 2)
    assert.equal(report.aspect, '16:9')
    assert.equal(report.complete, true)
    assert.deepEqual(report.warnings, [])
    assert.deepEqual(report.charts, [])

    const empties = report.issues.filter((item) => item.code === 'empty-title-placeholder')
    assert.equal(empties.length, 2)
    assert.deepEqual(empties.map((item) => item.slide), [1, 2])
    for (const issue of empties) {
      assert.equal(issue.severity, 'error')
      assert.equal(issue.placeholder.name, 'Title 1')
      assert.equal(issue.placeholder.geometrySource, 'master')
      assert.equal(issue.near, false)
      assert.equal(issue.assumed, false)
      assert.ok(issue.overlap && issue.overlap.ratio > 0.7)
      // 手工标题 + 注释框都与空标题占位符重叠，primary=面积更大的标题框。
      assert.deepEqual(issue.shapes.map((shape) => shape.name), ['TextBox 2', 'TextBox 4'])
      assert.deepEqual(issue.shapes.map((shape) => shape.role), ['title', 'note'])
      assert.match(issue.message, /Click to add Title/)
      assert.match(issue.message, /空白版式/)
    }

    const overlaps = report.issues.filter((item) => item.code === 'overlapping-text')
    assert.equal(overlaps.length, 2)
    for (const issue of overlaps) {
      assert.equal(issue.relation, 'title-note')
      assert.deepEqual(issue.roles, ['title', 'note'])
      assert.equal(issue.overlap.ratio, 1)
      assert.ok(issue.overlap.cx > 10_000_000)
      assert.equal(issue.shapes[0].name, 'TextBox 2')
      assert.equal(issue.shapes[1].name, 'TextBox 4')
      assert.match(issue.message, /标题与注释文本框重叠/)
    }
    assert.equal(report.issues.length, 4)
    for (const issue of report.issues) assert.ok(PPTX_PREFLIGHT_ISSUE_CODES.includes(issue.code))
  })

  it('修复件（空白版式 + 标题/注释/图表分区）通过且无告警', () => {
    const report = preflightPptxBuffer(makeDeck({
      slideBodies: [safeSlideBody({ chart: true }), safeSlideBody({ chart: true })],
      perSlideRels: [
        [{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }],
        [{ id: 'rId1', type: REL.chart, target: '../charts/chart2.xml' }],
      ],
      chartParts: {
        'chart1.xml': chartXml({ kind: 'line', marker: true }),
        'chart2.xml': chartXml({ kind: 'bar' }),
      },
    }))
    assert.equal(report.ok, true, formatPptxPreflight(report))
    assert.deepEqual(report.issues, [])
    assert.deepEqual(report.warnings, [])
    assert.equal(report.slides, 2)
    assert.equal(report.complete, true)
    assert.deepEqual(report.charts.map((chart) => [chart.slide, chart.type]), [[1, 'lineMarkers'], [2, 'columnClustered']])
  })

  it('空标题占位符与文本框“过近”也报；远离时只给提醒', () => {
    const layout = placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
    const master = placeholderXml({ id: 2, name: 'Title Placeholder 1', type: 'title', x: 0.5, y: 0.3, w: 9, h: 1.25 })
    const deck = (titleY) => makeDeck({
      layoutInner: layout,
      masterInner: master,
      slideBodies: [
        placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
        + textBoxXml({ id: 3, name: 'Near Title', x: 0.5, y: titleY, w: 9, h: 0.3, text: '独立标题文本框', size: 3200 }),
      ],
    })

    const near = preflightPptxBuffer(deck(1.56)) // 占位符底 1.55in，间距 0.01in < 0.05in
    assert.equal(near.ok, false)
    const nearIssue = near.issues.find((item) => item.code === 'empty-title-placeholder')
    assert.ok(nearIssue)
    assert.equal(nearIssue.near, true)
    assert.equal(nearIssue.assumed, false)
    assert.equal(nearIssue.overlap, null)
    assert.equal(nearIssue.gapEmu, 9144)
    assert.deepEqual(nearIssue.shapes.map((shape) => shape.name), ['Near Title'])
    assert.deepEqual(near.warnings, [])

    const far = preflightPptxBuffer(deck(1.8)) // 间距 0.25in > 0.05in
    assert.equal(far.ok, true)
    assert.deepEqual(far.issues, [])
    assert.deepEqual(far.warnings.map((item) => item.code), ['unused-title-placeholder'])

    // nearSlackEmu 可调：把容差收紧到 0.005in，0.01in 的间距就不再升级为问题。
    const tighter = preflightPptxBuffer(deck(1.56), { nearSlackEmu: 0.005 * 914400 })
    assert.equal(tighter.ok, true)
    assert.deepEqual(tighter.warnings.map((item) => item.code), ['unused-title-placeholder'])
  })

  it('已填写标题占位符不误报；与注释明显重叠时仍报 overlapping-text', () => {
    const layout = placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
    const master = placeholderXml({ id: 2, name: 'Title Placeholder 1', type: 'title', x: 0.5, y: 0.3, w: 9, h: 1.25 })
    const deck = (noteY) => makeDeck({
      layoutInner: layout,
      masterInner: master,
      slideBodies: [
        placeholderXml({ id: 2, name: 'Title 1', type: 'title', text: '中国服装出口额走势', size: 3200 })
        + textBoxXml({ id: 3, name: 'Note Box', x: 0.5, y: noteY, w: 9, h: 0.3, text: '注：示意数据。', size: 1200 }),
      ],
    })

    const safe = preflightPptxBuffer(deck(1.7))
    assert.equal(safe.ok, true, formatPptxPreflight(safe))
    assert.deepEqual(safe.issues, [])
    assert.deepEqual(safe.warnings, [])
    assert.equal(safe.stats.emptyTitlePlaceholders, 0)

    const overlapping = preflightPptxBuffer(deck(1.2)) // 注释 1.2..1.5 落在标题占位符 .3..1.55 内
    assert.equal(overlapping.ok, false)
    assert.equal(overlapping.issues.some((item) => item.code === 'empty-title-placeholder'), false)
    const overlap = overlapping.issues.find((item) => item.code === 'overlapping-text')
    assert.ok(overlap)
    assert.equal(overlap.relation, 'title-note')
    assert.equal(overlap.overlap.ratio, 1)
    assert.equal(overlap.shapes[0].role, 'title')
    assert.equal(overlap.shapes[0].placeholder, true)
    assert.equal(overlap.shapes[0].geometrySource, 'master')
  })

  it('重叠阈值：0.05in 轻微重叠不误报，0.1in 才报', () => {
    const deck = (noteY) => makeDeck({
      slideBodies: [
        textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '标题', size: 3200 })
        + textBoxXml({ id: 3, name: 'Note Box', x: 0.5, y: noteY, w: 12.33, h: 0.3, text: '注：示意数据。', size: 1200 }),
      ],
    })

    const slight = preflightPptxBuffer(deck(1.05)) // 覆盖 0.05in：ratio≈0.167，但 0.05in < 0.1in 低档；<0.25 强档
    assert.equal(slight.ok, true, formatPptxPreflight(slight))
    assert.deepEqual(slight.issues, [])

    const clear = preflightPptxBuffer(deck(1.0)) // 覆盖 0.1in：ratio≈0.333；title-note 语义直接硬判
    assert.equal(clear.ok, false)
    const issue = clear.issues.find((item) => item.code === 'overlapping-text')
    assert.ok(issue)
    assert.equal(issue.relation, 'title-note')
    assert.ok(issue.overlap.ratio > 0.3)

    // 阈值可调：把低档收紧到 0.1in/0.05，0.05in 的轻微重叠也会被报出来。
    const strict = preflightPptxBuffer(deck(1.05), { strongOverlapRatio: 0.9, minOverlapRatio: 0.1, minOverlapExtentEmu: 0.05 * 914400 })
    assert.equal(strict.ok, false)
    assert.ok(strict.issues.some((item) => item.code === 'overlapping-text'))
  })

  it('普通文本框几何相交只进提醒；近乎完全重叠才硬判（避免 KPI 卡片/热力图误报）', () => {
    const cardDeck = (secondX, secondY) => makeDeck({
      slideBodies: [
        textBoxXml({ id: 2, name: 'Card A', x: 1, y: 3, w: 3, h: 0.8, text: '四月 客流 4000 人', size: 1200 })
        + textBoxXml({ id: 3, name: 'Card B', x: secondX, y: secondY, w: 3, h: 0.8, text: '五月 客流 5000 人', size: 1200 }),
      ],
    })

    // 并排卡片框交叠 2.0×0.8in（ratio≈0.667）：可能是留白框相交、字并未压住，
    // 只进 warning，不硬判；ok 仍为 true，但 format 会把提醒带给主管/验收。
    const partial = preflightPptxBuffer(cardDeck(2, 3))
    assert.equal(partial.ok, true, formatPptxPreflight(partial))
    assert.deepEqual(partial.issues, [])
    assert.equal(partial.warnings.length, 1)
    const risk = partial.warnings[0]
    assert.equal(risk.code, 'overlapping-text-risk')
    assert.equal(risk.relation, 'text-text')
    assert.deepEqual(risk.roles, ['text', 'text'])
    assert.deepEqual(risk.shapes.map((shape) => shape.name), ['Card A', 'Card B'])
    assert.ok(risk.overlap.ratio > 0.6 && risk.overlap.ratio < 0.85)
    assert.match(risk.message, /未必真压字/)
    const riskText = formatPptxPreflight(partial)
    assert.match(riskText, /结果：通过/)
    assert.match(riskText, /另有 1 条提醒/)
    assert.match(riskText, /\[overlapping-text-risk\]/)

    // 几乎完全叠在一起（ratio≈0.92 >= hardOverlapRatio 0.85）→ 硬判 overlapping-text。
    const stacked = preflightPptxBuffer(cardDeck(1.05, 3.05))
    assert.equal(stacked.ok, false)
    assert.equal(stacked.issues.length, 1)
    assert.equal(stacked.issues[0].code, 'overlapping-text')
    assert.equal(stacked.issues[0].relation, 'text-text')
    assert.ok(stacked.issues[0].overlap.ratio >= 0.85)
    assert.deepEqual(stacked.warnings, [])

    // 阈值可调：把 hardOverlapRatio 调到 0.6，partial 也会硬判。
    const strict = preflightPptxBuffer(cardDeck(2, 3), { hardOverlapRatio: 0.6 })
    assert.equal(strict.ok, false)
    assert.equal(strict.issues[0].code, 'overlapping-text')
  })

  it('p:ph idx="0" 也被当作标题占位符（坐标来自 layout）', () => {
    const report = preflightPptxBuffer(makeDeck({
      layoutInner: placeholderXml({ id: 2, name: 'Title 1', type: null, idx: 0, x: 0.5, y: 0.3, w: 9, h: 1.25 }),
      slideBodies: [
        placeholderXml({ id: 2, name: 'Title 1', type: null, idx: 0 })
        + textBoxXml({ id: 3, name: 'Manual Title', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '手工标题', size: 3200 }),
      ],
    }))
    assert.equal(report.ok, false)
    const issue = report.issues.find((item) => item.code === 'empty-title-placeholder')
    assert.ok(issue)
    assert.equal(issue.placeholder.idx, 0)
    assert.equal(issue.placeholder.type, null)
    assert.equal(issue.placeholder.geometrySource, 'layout')
    assert.equal(issue.assumed, false)
    assert.deepEqual(report.warnings, [])
  })

  it('组合形状（grpSp）按 chOff/chExt 映射坐标后再比较重叠', () => {
    // 组：off=(.5,1.0) ext=(6,3)，子坐标空间 chExt=(12,6) → 缩放 0.5；
    // 组内标题框 (0,0,12,6) → 实际 (.5,1.0,6,3)；组外注释 (.9,1.4,3,.5) 压进组内标题。
    const group = groupXml({
      x: 0.5,
      y: 1.0,
      w: 6,
      h: 3,
      chW: 12,
      chH: 6,
      inner: textBoxXml({ id: 11, name: 'Group Title', x: 0, y: 0, w: 12, h: 6, text: '组内标题', size: 3200 }),
    })
    const report = preflightPptxBuffer(makeDeck({
      slideBodies: [
        group + textBoxXml({ id: 12, name: 'Outside Note', x: 0.9, y: 1.4, w: 3, h: 0.5, text: '注：组外注释', size: 1200 }),
      ],
    }))
    assert.equal(report.ok, false)
    assert.deepEqual(report.warnings, [])
    const issue = report.issues.find((item) => item.code === 'overlapping-text')
    assert.ok(issue)
    assert.equal(issue.relation, 'title-note')
    assert.equal(issue.overlap.ratio, 1)
    assert.deepEqual(issue.shapes[0].geometry, { x: emu(0.5), y: emu(1.0), cx: emu(6), cy: emu(3) })
    assert.deepEqual(issue.shapes[1].geometry, { x: emu(0.9), y: emu(1.4), cx: emu(3), cy: emu(0.5) })
  })
})

describe('pptx-preflight: 原生图表', () => {
  it('识别 lineMarkers / columnClustered、坐标轴标题与 series 数', () => {
    const report = preflightPptxBuffer(twoChartDeck())
    assert.equal(report.ok, true, formatPptxPreflight(report))
    assert.deepEqual(report.issues, [])
    assert.deepEqual(report.warnings, [])
    assert.equal(report.charts.length, 2)
    const [first, second] = report.charts
    assert.equal(first.slide, 1)
    assert.equal(first.type, 'lineMarkers')
    assert.equal(first.name, 'Chart 1')
    assert.equal(first.chartPath, 'ppt/charts/chart1.xml')
    assert.deepEqual(first.axisTitles, ['年份', '亿美元'])
    assert.equal(first.seriesCount, 1)
    assert.equal(first.title, null)
    assert.equal(first.hasTitle, false)
    assert.equal(first.geometry.x, emu(0.7))
    assert.equal(first.geometry.y, emu(1.5))
    assert.equal(second.slide, 2)
    assert.equal(second.type, 'columnClustered')
    assert.deepEqual(second.axisTitles, ['年份', '亿元'])
  })

  it('组合图：type 取首个图组，types 列出全部图组', () => {
    const report = preflightPptxBuffer(makeDeck({
      slideBodies: [safeSlideBody({ chart: true, chartRid: 'rId1' })],
      perSlideRels: [[{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }]],
      chartParts: { 'chart1.xml': chartXml({ kind: 'combo' }) },
    }))
    assert.equal(report.ok, true)
    assert.equal(report.charts.length, 1)
    assert.equal(report.charts[0].type, 'lineMarkers')
    assert.deepEqual(report.charts[0].types, ['lineMarkers', 'columnClustered'])
    assert.equal(report.charts[0].seriesCount, 2)
  })

  it('图表标题从 chart XML 提取；文本框压到带标题图表只提醒，不判失败', () => {
    const titleOnly = preflightPptxBuffer(makeDeck({
      slideBodies: [safeSlideBody({ chart: true, chartRid: 'rId1' })],
      perSlideRels: [[{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }]],
      chartParts: { 'chart1.xml': chartXml({ kind: 'line', title: '出口额走势', axisTitles: ['年份', '亿美元'] }) },
    }))
    assert.equal(titleOnly.ok, true, formatPptxPreflight(titleOnly))
    assert.equal(titleOnly.charts[0].hasTitle, true)
    assert.equal(titleOnly.charts[0].title, '出口额走势')
    assert.deepEqual(titleOnly.warnings, [])

    const risky = preflightPptxBuffer(makeDeck({
      slideBodies: [
        textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12.33, h: 0.7, text: '标题', size: 3200 })
        + chartFrameXml({ id: 4, name: 'Chart 1', x: 0.7, y: 1.5, w: 11.93, h: 5.2, rid: 'rId1' })
        + textBoxXml({ id: 3, name: 'Note Box', x: 0.7, y: 1.6, w: 11.93, h: 0.3, text: '注：压进图表区。', size: 1200 }),
      ],
      perSlideRels: [[{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }]],
      chartParts: { 'chart1.xml': chartXml({ kind: 'line', title: '出口额走势' }) },
    }))
    // 只有警告（不判失败）：图表标题/绘图区的真实遮挡仍需渲染核对。
    assert.equal(risky.ok, true)
    assert.deepEqual(risky.issues, [])
    assert.equal(risky.warnings.length, 1)
    assert.equal(risky.warnings[0].code, 'chart-title-overlap-risk')
    assert.equal(risky.warnings[0].chart, 'Chart 1')
    assert.equal(risky.warnings[0].shape, 'Note Box')
  })

  it('图表部件缺失 / rel 缺失 / chart XML 损坏：只告警，type=unknown，不抛错', () => {
    const missingPart = preflightPptxBuffer(makeDeck({
      slideBodies: [safeSlideBody({ chart: true, chartRid: 'rId1' })],
      perSlideRels: [[{ id: 'rId1', type: REL.chart, target: '../charts/nope.xml' }]],
    }))
    assert.equal(missingPart.ok, true)
    assert.equal(missingPart.charts.length, 1)
    assert.equal(missingPart.charts[0].type, 'unknown')
    assert.equal(missingPart.charts[0].chartPath, 'ppt/charts/nope.xml')
    assert.deepEqual(missingPart.warnings.map((item) => item.code), ['missing-chart-part'])

    const missingRel = preflightPptxBuffer(makeDeck({
      slideBodies: [safeSlideBody({ chart: true, chartRid: 'rId9' })],
      perSlideRels: [[{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }]],
      chartParts: { 'chart1.xml': chartXml({}) },
    }))
    assert.equal(missingRel.ok, true)
    assert.equal(missingRel.charts[0].type, 'unknown')
    assert.equal(missingRel.charts[0].chartPath, null)
    assert.deepEqual(missingRel.warnings.map((item) => item.code), ['chart-rel-unresolved'])

    const brokenXml = preflightPptxBuffer(makeDeck({
      slideBodies: [safeSlideBody({ chart: true, chartRid: 'rId1' })],
      perSlideRels: [[{ id: 'rId1', type: REL.chart, target: '../charts/chart1.xml' }]],
      chartParts: { 'chart1.xml': '<c:chartSpace' },
    }))
    assert.equal(brokenXml.ok, true)
    assert.equal(brokenXml.charts[0].type, 'unknown')
    assert.deepEqual(brokenXml.warnings.map((item) => item.code), ['chart-parse-failed'])
  })
})

describe('pptx-preflight: 页数与尺寸', () => {
  it('4:3 报 aspect-not-16-9；expectedAspect=null 关闭；自定义 4:3 通过', () => {
    const deck = makeDeck({
      width: 10,
      height: 7.5,
      slideBodies: [textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 9, h: 0.8, text: '标题', size: 3200 })],
    })
    const report = preflightPptxBuffer(deck)
    assert.equal(report.ok, false)
    assert.equal(report.aspect, '4:3')
    assert.equal(report.aspectRatio, 1.3333)
    assert.equal(report.widescreen, false)
    assert.equal(report.sizeMatchesExpected, false)
    assert.equal(report.expectedAspect, '16:9')
    assert.deepEqual(report.issues.map((item) => item.code), ['aspect-not-16-9'])
    assert.equal(report.issues[0].slide, null)
    assert.match(report.issues[0].message, /16:9/)

    const off = preflightPptxBuffer(deck, { expectedAspect: null })
    assert.equal(off.ok, true)
    assert.equal(off.expectedAspect, null)
    assert.equal(off.sizeMatchesExpected, null)
    assert.equal(off.widescreen, false)
    assert.deepEqual(off.issues, [])

    const custom = preflightPptxBuffer(deck, { expectedAspect: '4:3' })
    assert.equal(custom.ok, true)
    assert.equal(custom.expectedAspect, '4:3')
    assert.equal(custom.sizeMatchesExpected, true)
    assert.equal(custom.widescreen, false)

    const mismatch = preflightPptxBuffer(makeDeck({ slideBodies: [safeSlideBody()] }), { expectedAspect: '4:3' })
    assert.equal(mismatch.ok, false)
    assert.deepEqual(mismatch.issues.map((item) => item.code), ['aspect-mismatch'])
    assert.equal(mismatch.expectedAspect, '4:3')

    // 容差可调：13.3x7.5（约 1.7733，相对 16:9 偏差 0.25%）在默认 3% 内通过，
    // 把 aspectTolerance 收紧到 0.1% 就会报 aspect-not-16-9。
    const nearWidescreen = makeDeck({
      width: 13.3,
      slideBodies: [textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12, h: 0.8, text: '标题', size: 3200 })],
    })
    assert.equal(preflightPptxBuffer(nearWidescreen).ok, true)
    const tight = preflightPptxBuffer(nearWidescreen, { aspectTolerance: 0.001 })
    assert.equal(tight.ok, false)
    assert.deepEqual(tight.issues.map((item) => item.code), ['aspect-not-16-9'])
  })

  it('expectedSlides（expectedPages 别名）页数不符才报', () => {
    const deck = makeDeck({ slideBodies: [safeSlideBody()] })
    const exact = preflightPptxBuffer(deck, { expectedSlides: 1 })
    assert.equal(exact.ok, true)
    assert.equal(exact.expectedSlides, 1)
    assert.equal(exact.slides, 1)

    const wrong = preflightPptxBuffer(deck, { expectedSlides: 2 })
    assert.equal(wrong.ok, false)
    assert.deepEqual(wrong.issues.map((item) => item.code), ['slide-count-mismatch'])
    assert.deepEqual({ expected: wrong.issues[0].expected, actual: wrong.issues[0].actual }, { expected: 2, actual: 1 })

    const alias = preflightPptxBuffer(deck, { expectedPages: 3 })
    assert.equal(alias.expectedSlides, 3)
    assert.equal(alias.ok, false)
    assert.equal(alias.issues[0].code, 'slide-count-mismatch')
  })

  it('没有幻灯片 / 缺 presentation 但仍能读 slide', () => {
    const emptyDeck = storedZip({
      'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst/><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': relsXml([]),
    })
    const none = preflightPptxBuffer(emptyDeck)
    assert.equal(none.ok, false)
    assert.equal(none.slides, 0)
    assert.deepEqual(none.issues.map((item) => item.code), ['no-slides'])

    const orphan = storedZip({
      'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst/><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': relsXml([]),
      'ppt/slides/slide1.xml': slideXml(textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '标题', size: 3200 })),
    })
    const orphanReport = preflightPptxBuffer(orphan)
    assert.equal(orphanReport.ok, false)
    assert.equal(orphanReport.slides, 0)
    assert.ok(orphanReport.issues.some((item) => item.code === 'no-slides'))
    assert.ok(orphanReport.warnings.some((item) => item.code === 'orphan-slide-parts'))

    const noPresentation = storedZip({
      'ppt/slides/slide1.xml': slideXml(
        textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '手工标题', size: 3200 })
        + textBoxXml({ id: 3, name: 'Note Box', x: 0.5, y: 0.9, w: 12.33, h: 0.3, text: '注：与标题重叠。', size: 1200 }),
      ),
    })
    const noPres = preflightPptxBuffer(noPresentation)
    assert.equal(noPres.ok, false)
    assert.equal(noPres.slides, 1)
    assert.equal(noPres.widthEmu, null)
    assert.equal(noPres.aspect, null)
    assert.equal(noPres.widescreen, null)
    const codes = noPres.issues.map((item) => item.code)
    assert.ok(codes.includes('missing-presentation'))
    assert.ok(codes.includes('overlapping-text'))
    assert.equal(noPres.complete, true)
  })
})

describe('pptx-preflight: 坏输入与缺部件宽容', () => {
  it('非 ZIP / 空 buffer / 空 ZIP / 非 PPTX 的 ZIP / 截断 ZIP 都返回 invalid-pptx', () => {
    const badInputs = [
      Buffer.from('not a zip at all'),
      Buffer.alloc(0),
      storedZip({}),
      storedZip({ 'hello.txt': 'hello' }),
      buggyDeck().subarray(0, 120),
    ]
    for (const input of badInputs) {
      const report = preflightPptxBuffer(input)
      assert.equal(report.ok, false)
      assert.equal(report.slides, 0)
      assert.equal(report.widthEmu, null)
      assert.equal(report.aspect, null)
      assert.deepEqual(report.charts, [])
      assert.equal(report.issues[0].code, 'invalid-pptx')
      assert.equal(report.complete, true)
    }
    assert.throws(() => preflightPptxBuffer('not a buffer'), TypeError)
  })

  it('坏 slide XML -> malformed-slide-xml；坏 presentation XML -> malformed-presentation', () => {
    const badSlide = storedZip({
      'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
      'ppt/slides/slide1.xml': '<p:sld',
    })
    const slideReport = preflightPptxBuffer(badSlide)
    assert.equal(slideReport.ok, false)
    assert.equal(slideReport.slides, 1)
    assert.ok(slideReport.issues.some((item) => item.code === 'malformed-slide-xml'))
    assert.equal(slideReport.issues.find((item) => item.code === 'malformed-slide-xml').slide, 1)
    assert.ok(slideReport.warnings.some((item) => item.code === 'slide-order-fallback'))

    const badPresentation = storedZip({
      'ppt/presentation.xml': '<p:presentation',
      'ppt/slides/slide1.xml': slideXml(textBoxXml({ id: 2, name: 'Title Box', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '标题', size: 3200 })),
    })
    const presReport = preflightPptxBuffer(badPresentation)
    assert.equal(presReport.ok, false)
    assert.equal(presReport.slides, 1)
    assert.equal(presReport.aspect, null)
    assert.deepEqual(presReport.issues.map((item) => item.code), ['malformed-presentation'])
    assert.deepEqual(presReport.warnings, [])
  })

  it('缺 master：空标题占位符走兜底（assumed）并告警；缺 layout 且无文本时仅提醒', () => {
    const noMaster = preflightPptxBuffer(makeDeck({
      layoutInner: placeholderXml({ id: 2, name: 'Title 1', type: 'title' }),
      masterInner: null,
      slideBodies: [
        placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
        + textBoxXml({ id: 3, name: 'Manual Title', x: 0.5, y: 0.3, w: 12.33, h: 0.8, text: '手工标题', size: 3200 }),
      ],
    }))
    assert.equal(noMaster.ok, false)
    const assumed = noMaster.issues.find((item) => item.code === 'empty-title-placeholder')
    assert.ok(assumed)
    assert.equal(assumed.assumed, true)
    assert.equal(assumed.near, false)
    assert.equal(assumed.overlap, null)
    assert.equal(assumed.placeholder.geometry, null)
    const warningCodes = noMaster.warnings.map((item) => item.code)
    assert.ok(warningCodes.includes('missing-master'))
    assert.ok(warningCodes.includes('placeholder-geometry-unresolved'))
    assert.equal(noMaster.complete, true)

    const noLayout = preflightPptxBuffer(makeDeck({
      slideBodies: [placeholderXml({ id: 2, name: 'Title 1', type: 'title' })],
    }))
    assert.equal(noLayout.ok, true)
    assert.deepEqual(noLayout.issues, [])
    const codes = noLayout.warnings.map((item) => item.code)
    assert.ok(codes.includes('missing-slide-rels'))
    assert.ok(codes.includes('unused-title-placeholder'))
    assert.equal(noLayout.complete, true)
  })

  it('大小/数量/节点上限：ok 不因“没查完”变 false，以 complete=false + warning 表达', () => {
    const deck = makeDeck({ slideBodies: [safeSlideBody(), safeSlideBody()] })

    const slidesLimited = preflightPptxBuffer(deck, { maxSlides: 1 })
    assert.equal(slidesLimited.ok, true)
    assert.equal(slidesLimited.slides, 2)
    assert.equal(slidesLimited.complete, false)
    assert.deepEqual(slidesLimited.issues, [])
    assert.deepEqual(slidesLimited.warnings.find((item) => item.code === 'preflight-incomplete').reasons, ['slide-limit'])
    assert.ok(slidesLimited.warnings.some((item) => item.code === 'slide-limit'))
    const limitedText = formatPptxPreflight(slidesLimited)
    assert.match(limitedText, /预检未完整覆盖/)
    assert.match(limitedText, /\[preflight-incomplete\]/)
    assert.ok(!limitedText.includes('结果：通过'))

    const slideTooLarge = preflightPptxBuffer(deck, { maxSlideXmlBytes: 20 })
    assert.equal(slideTooLarge.ok, true)
    assert.equal(slideTooLarge.slides, 2)
    assert.equal(slideTooLarge.complete, false)
    assert.deepEqual(slideTooLarge.issues, [])
    assert.deepEqual(slideTooLarge.warnings.find((item) => item.code === 'preflight-incomplete').reasons, ['slide-too-large'])
    assert.equal(slideTooLarge.warnings.filter((item) => item.code === 'slide-not-analyzed').length, 2)

    const shapesLimited = preflightPptxBuffer(makeDeck({ slideBodies: [safeSlideBody()] }), { maxShapesPerSlide: 1 })
    assert.equal(shapesLimited.ok, true)
    assert.equal(shapesLimited.complete, false)
    assert.deepEqual(shapesLimited.issues, [])
    assert.ok(shapesLimited.warnings.some((item) => item.code === 'shape-limit'))
    assert.deepEqual(shapesLimited.warnings.find((item) => item.code === 'preflight-incomplete').reasons, ['shape-limit'])

    const overlapLimited = preflightPptxBuffer(makeDeck({ slideBodies: [safeSlideBody()] }), { maxTextShapesForOverlap: 1 })
    assert.equal(overlapLimited.ok, true)
    assert.equal(overlapLimited.complete, false)
    assert.deepEqual(overlapLimited.issues, [])
    assert.ok(overlapLimited.warnings.some((item) => item.code === 'overlap-scan-limit'))
    assert.deepEqual(overlapLimited.warnings.find((item) => item.code === 'preflight-incomplete').reasons, ['overlap-scan-limit'])

    const tinyNodes = preflightPptxBuffer(makeDeck({ slideBodies: [safeSlideBody()] }), { maxXmlNodes: 3 })
    assert.equal(tinyNodes.ok, false)
    assert.equal(tinyNodes.complete, false)
    assert.ok(tinyNodes.issues.some((item) => item.code === 'malformed-presentation'))
    assert.ok(tinyNodes.warnings.some((item) => item.code === 'preflight-incomplete'))

    const truncated = preflightPptxBuffer(buggyDeck(), { maxIssues: 1 })
    assert.equal(truncated.ok, false)
    assert.equal(truncated.issues.length, 1)
    assert.equal(truncated.issuesTruncated, true)
    assert.equal(truncated.complete, true)

    const tooBig = preflightPptxBuffer(deck, { maxFileBytes: 100 })
    assert.equal(tooBig.ok, false)
    assert.deepEqual(tooBig.issues.map((item) => item.code), ['pptx-too-large'])
    assert.equal(tooBig.slides, 0)
    assert.equal(tooBig.complete, true)
  })
})

describe('pptx-preflight: 文件 API', () => {
  it('文件不存在/目录 -> pptx-unreadable；正常文件走 preflightPptx 分发', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'rtn-pptx-preflight-file-'))
    try {
      const missing = preflightPptxFile(join(workDir, 'nope.pptx'))
      assert.equal(missing.ok, false)
      assert.equal(missing.issues[0].code, 'pptx-unreadable')
      assert.equal(missing.slides, 0)
      assert.equal(missing.aspect, null)
      assert.equal(missing.charts.length, 0)
      assert.equal(missing.file, 'nope.pptx')

      const directory = preflightPptxFile(workDir)
      assert.equal(directory.ok, false)
      assert.equal(directory.issues[0].code, 'pptx-unreadable')

      const good = makeDeck({ slideBodies: [safeSlideBody()] })
      const goodPath = join(workDir, 'good.pptx')
      writeFileSync(goodPath, good)

      const fromFile = preflightPptxFile(goodPath)
      assert.equal(fromFile.ok, true)
      assert.equal(fromFile.file, 'good.pptx')
      assert.equal(preflightPptx(goodPath).ok, true)
      assert.equal(preflightPptx(good).ok, true)

      const labelled = preflightPptxFile(goodPath, { file: 'output/演示.pptx' })
      assert.equal(labelled.file, 'output/演示.pptx')
      assert.equal(labelled.ok, true)

      const tooBig = preflightPptxFile(goodPath, { maxFileBytes: 100 })
      assert.equal(tooBig.ok, false)
      assert.equal(tooBig.issues[0].code, 'pptx-too-large')
      assert.equal(tooBig.slides, 0)

      const buggyPath = join(workDir, 'bad.pptx')
      writeFileSync(buggyPath, buggyDeck())
      const fromBad = preflightPptxFile(buggyPath)
      assert.equal(fromBad.ok, false)
      assert.equal(fromBad.file, 'bad.pptx')
      assert.equal(fromBad.issues.length, 4)
      assert.ok(fromBad.issues.every((item) => item.slide === 1 || item.slide === 2))
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})

describe('pptx-preflight: preflightPptxDeliverables 工作区交付解析', () => {
  it('裸文件名解析到 output/、basename 有界搜索、跳过不存在/临时/越界/重复', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'rtn-pptx-deliverables-'))
    try {
      const good = makeDeck({ slideBodies: [safeSlideBody()] })
      const bad = buggyDeck()
      mkdirSync(join(workDir, 'output'), { recursive: true })
      mkdirSync(join(workDir, '资料', 'old'), { recursive: true })
      writeFileSync(join(workDir, 'output', '演示.pptx'), good)
      writeFileSync(join(workDir, '根目录.pptx'), good)
      writeFileSync(join(workDir, 'output', 'bad.pptx'), bad)
      writeFileSync(join(workDir, '资料', 'old', '嵌套演示.pptx'), good)
      writeFileSync(join(workDir, 'output', 'draft.pptx'), bad)
      // 裸文件名在根目录与 output/ 都有：取 mtime 较新的（这里 output 是好的、根目录是旧的坏件）。
      writeFileSync(join(workDir, '同名.pptx'), bad)
      writeFileSync(join(workDir, 'output', '同名.pptx'), good)
      const oldDate = new Date('2026-01-01T00:00:00Z')
      const newDate = new Date('2026-02-01T00:00:00Z')
      utimesSync(join(workDir, '同名.pptx'), oldDate, oldDate)
      utimesSync(join(workDir, 'output', '同名.pptx'), newDate, newDate)

      const bare = preflightPptxDeliverables(workDir, ['演示.pptx'])
      assert.equal(bare.length, 1)
      assert.equal(bare[0].ok, true)
      assert.equal(bare[0].file, 'output/演示.pptx')
      const summary = formatPptxPreflight(bare[0])
      assert.match(summary, /（output\/演示\.pptx）/)
      assert.ok(!summary.includes(workDir.replace(/\\/g, '/')), '摘要里不应出现工作区绝对路径')

      const root = preflightPptxDeliverables(workDir, ['根目录.pptx'])
      assert.equal(root.length, 1)
      assert.equal(root[0].file, '根目录.pptx')
      assert.equal(root[0].ok, true)

      const explicit = preflightPptxDeliverables(workDir, ['output/bad.pptx'])
      assert.equal(explicit.length, 1)
      assert.equal(explicit[0].ok, false)
      assert.equal(explicit[0].file, 'output/bad.pptx')
      assert.ok(explicit[0].issues.some((item) => item.code === 'empty-title-placeholder'))

      const bareBad = preflightPptxDeliverables(workDir, ['bad.pptx'])
      assert.equal(bareBad.length, 1)
      assert.equal(bareBad[0].file, 'output/bad.pptx')
      assert.equal(bareBad[0].ok, false)

      const nested = preflightPptxDeliverables(workDir, ['嵌套演示.pptx'])
      assert.equal(nested.length, 1)
      assert.equal(nested[0].file, '资料/old/嵌套演示.pptx')
      assert.equal(nested[0].ok, true)

      const byMtime = preflightPptxDeliverables(workDir, ['同名.pptx'])
      assert.equal(byMtime.length, 1)
      assert.equal(byMtime[0].file, 'output/同名.pptx')
      assert.equal(byMtime[0].ok, true)

      // 不存在 / 越界 / 绝对路径 / 非 pptx / 非字符串：一律跳过，绝不报 pptx-unreadable。
      assert.deepEqual(
        preflightPptxDeliverables(workDir, ['不存在.pptx', '../outside.pptx', 'C:/Windows/System32/x.pptx', 'notes.txt', '', null, 42]),
        [],
      )
      // 临时/备份文件默认不预检（裸名与显式路径都跳过）。
      assert.deepEqual(preflightPptxDeliverables(workDir, ['draft.pptx']), [])
      assert.deepEqual(preflightPptxDeliverables(workDir, ['output/draft.pptx']), [])
      // 确需预检临时名时显式 includeTemp。
      const withTemp = preflightPptxDeliverables(workDir, ['draft.pptx'], { includeTemp: true })
      assert.deepEqual(withTemp.map((item) => item.file), ['output/draft.pptx'])
      assert.equal(withTemp[0].ok, false)

      // 同一真实文件（裸名 / output 路径 / 反斜杠）只预检一次。
      const dedup = preflightPptxDeliverables(workDir, ['演示.pptx', 'output/演示.pptx', 'output\\演示.pptx'])
      assert.equal(dedup.length, 1)
      assert.equal(dedup[0].file, 'output/演示.pptx')
      const backslash = preflightPptxDeliverables(workDir, ['output\\演示.pptx'])
      assert.equal(backslash.length, 1)
      assert.equal(backslash[0].file, 'output/演示.pptx')

      const limited = preflightPptxDeliverables(workDir, ['根目录.pptx', '演示.pptx'], { maxFiles: 1 })
      assert.equal(limited.length, 1)
      assert.equal(limited[0].file, '根目录.pptx')

      const ignored = preflightPptxDeliverables(workDir, ['嵌套演示.pptx'], { ignore: /old\// })
      assert.deepEqual(ignored, [])

      // 单字符串候选、空候选、缺失工作区都安全。
      assert.deepEqual(preflightPptxDeliverables(workDir, '演示.pptx').map((item) => item.file), ['output/演示.pptx'])
      assert.deepEqual(preflightPptxDeliverables(workDir, []), [])
      assert.deepEqual(preflightPptxDeliverables(join(workDir, '不存在目录'), ['演示.pptx']), [])
      assert.deepEqual(preflightPptxDeliverables('', ['演示.pptx']), [])
    } finally {
      rmSync(workDir, { recursive: true, force: true })
    }
  })
})

describe('pptx-preflight: formatPptxPreflight', () => {
  it('摘要包含页数/尺寸/图表/问题 code，可截断问题数与总长度', () => {
    const report = preflightPptxBuffer(buggyDeck())
    const text = formatPptxPreflight(report)
    assert.match(text, /^【PPTX 版式预检】/)
    assert.match(text, /页数：2/)
    assert.match(text, /13\.333×7\.5 in（16:9）/)
    assert.match(text, /结果：未通过——4 项硬问题/)
    assert.match(text, /\[empty-title-placeholder\]/)
    assert.match(text, /\[overlapping-text\]/)
    assert.match(text, /标题与注释文本框重叠/)
    assert.match(text, /实际渲染核对/)
    assert.ok(!text.includes('C:/Users'))
    assert.ok(!text.includes('C:\\Users'))

    const clipped = formatPptxPreflight(report, { maxIssues: 1 })
    assert.match(clipped, /另有 3 项未列出/)
    assert.equal((clipped.match(/^\d+\. \[/gm) || []).length, 1)

    const short = formatPptxPreflight(report, { maxChars: 120 })
    assert.ok(short.length < 220)
    assert.match(short, /预检摘要过长，已截断/)

    const labelled = formatPptxPreflight(report, { file: 'output/演示.pptx' })
    assert.match(labelled, /（output\/演示\.pptx）/)

    assert.equal(formatPptxPreflight(null), '【PPTX 版式预检】没有可用的预检结果。')
  })

  it('通过件摘要含通过/图表统计；仅有提醒时仍是通过', () => {
    const pass = preflightPptxBuffer(twoChartDeck())
    const passText = formatPptxPreflight(pass)
    assert.match(passText, /结果：通过/)
    assert.match(passText, /lineMarkers×1、columnClustered×1/)
    assert.match(passText, /原生图表：2 个/)
    assert.ok(!passText.includes('未通过'))

    const layout = placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
    const master = placeholderXml({ id: 2, name: 'Title Placeholder 1', type: 'title', x: 0.5, y: 0.3, w: 9, h: 1.25 })
    const warned = preflightPptxBuffer(makeDeck({
      layoutInner: layout,
      masterInner: master,
      slideBodies: [
        placeholderXml({ id: 2, name: 'Title 1', type: 'title' })
        + textBoxXml({ id: 3, name: 'Far Title', x: 0.5, y: 1.8, w: 9, h: 0.3, text: '独立标题', size: 3200 }),
      ],
    }))
    const warnedText = formatPptxPreflight(warned)
    assert.equal(warned.ok, true)
    assert.match(warnedText, /结果：通过/)
    assert.match(warnedText, /另有 1 条提醒/)
    assert.match(warnedText, /\[unused-title-placeholder\]/)
    assert.match(warnedText, /提醒（不单独判失败/)
  })
})

/* ------------------------------------------------------------ python-pptx 端到端 */

const PYTHON_FIXTURE_SCRIPT = [
  'import sys',
  'from pathlib import Path',
  'from pptx import Presentation',
  'from pptx.util import Inches, Pt',
  'from pptx.chart.data import CategoryChartData',
  'from pptx.enum.chart import XL_CHART_TYPE',
  '',
  'out = Path(sys.argv[1])',
  '',
  'def new_prs():',
  '    prs = Presentation()',
  '    prs.slide_width = Inches(13.333)',
  '    prs.slide_height = Inches(7.5)',
  '    return prs',
  '',
  'def add_chart(slide, kind, top, height, title=None):',
  '    data = CategoryChartData()',
  '    data.categories = ["2015", "2016", "2017"]',
  '    data.add_series("系列一", [1.0, 2.0, 3.0])',
  '    chart_type = XL_CHART_TYPE.LINE_MARKERS if kind == "line" else XL_CHART_TYPE.COLUMN_CLUSTERED',
  '    shape = slide.shapes.add_chart(chart_type, Inches(0.7), Inches(top), Inches(11.93), Inches(height), data)',
  '    chart = shape.chart',
  '    if title is not None:',
  '        chart.has_title = True',
  '        chart.chart_title.text_frame.text = title',
  '    return shape',
  '',
  'def add_textbox(slide, name, x, y, w, h, text, size):',
  '    box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))',
  '    box.name = name',
  '    p = box.text_frame.paragraphs[0]',
  '    p.text = text',
  '    p.font.size = Pt(size)',
  '    return box',
  '',
  '# 1) bad: Title Only, empty Title 1 + manual title + note inside title box',
  'prs = new_prs()',
  'for i, kind in enumerate(["line", "column"]):',
  '    slide = prs.slides.add_slide(prs.slide_layouts[5])',
  '    add_textbox(slide, "Manual Title", 0.5, 0.3, 12.33, 0.8, "第 %d 页 手工标题" % (i + 1), 32)',
  '    add_textbox(slide, "Note Box", 0.7, 0.8, 11.93, 0.3, "注：第 %d 页示意数据，正式发布前替换。" % (i + 1), 12)',
  '    add_chart(slide, kind, 1.2, 5.0)',
  'prs.save(str(out / "bad.pptx"))',
  '',
  '# 2) fixed: Blank layout, no placeholder, title/note/chart in separate bands',
  'prs = new_prs()',
  'for i, kind in enumerate(["line", "column"]):',
  '    slide = prs.slides.add_slide(prs.slide_layouts[6])',
  '    add_textbox(slide, "Title Box", 0.5, 0.3, 12.33, 0.7, "第 %d 页 标题" % (i + 1), 32)',
  '    add_textbox(slide, "Note Box", 0.5, 1.15, 12.33, 0.3, "注：第 %d 页示意数据。" % (i + 1), 12)',
  '    add_chart(slide, kind, 1.6, 5.2)',
  'prs.save(str(out / "fixed.pptx"))',
  '',
  '# 3) filled: Title Only with the title placeholder filled; note/chart below it',
  'prs = new_prs()',
  'for i, kind in enumerate(["line", "column"]):',
  '    slide = prs.slides.add_slide(prs.slide_layouts[5])',
  '    slide.shapes.title.text = "第 %d 页 占位符标题" % (i + 1)',
  '    add_textbox(slide, "Note Box", 0.7, 1.7, 11.93, 0.3, "注：第 %d 页示意数据。" % (i + 1), 12)',
  '    add_chart(slide, kind, 2.1, 4.9, title="图表标题 %d" % (i + 1))',
  'prs.save(str(out / "filled.pptx"))',
].join('\n')

let pythonReady = false
if (existsSync(PYTHON)) {
  try {
    const probe = spawnSync(PYTHON, ['-c', 'import pptx'], { encoding: 'utf8', timeout: 60_000 })
    pythonReady = probe.status === 0
  } catch {
    pythonReady = false
  }
}

describe('pptx-preflight: python-pptx 端到端夹具', pythonReady ? {} : { skip: 'bundled python-pptx 不可用（仅跳过本组）' }, () => {
  let workDir = ''

  before(() => {
    workDir = mkdtempSync(join(tmpdir(), 'rtn-pptx-e2e-'))
    const scriptPath = join(workDir, 'make_fixtures.py')
    writeFileSync(scriptPath, PYTHON_FIXTURE_SCRIPT, 'utf8')
    const result = spawnSync(PYTHON, [scriptPath, workDir], { encoding: 'utf8', timeout: 120_000 })
    assert.equal(result.status, 0, `python-pptx 生成夹具失败：\n${result.stderr || ''}\n${result.stdout || ''}`)
  })

  after(() => {
    if (workDir) rmSync(workDir, { recursive: true, force: true })
  })

  it('bad.pptx：Title Only 空标题 + 注释压标题 -> 空占位符 + title-note 重叠', () => {
    const report = preflightPptxFile(join(workDir, 'bad.pptx'))
    assert.equal(report.ok, false)
    assert.equal(report.slides, 2)
    assert.equal(report.aspect, '16:9')
    assert.equal(report.widescreen, true)
    assert.equal(report.complete, true)
    assert.deepEqual(report.warnings, [])
    assert.equal(report.stats.emptyTitlePlaceholders, 2)

    const empties = report.issues.filter((item) => item.code === 'empty-title-placeholder')
    assert.equal(empties.length, 2)
    assert.deepEqual(empties.map((item) => item.slide), [1, 2])
    for (const issue of empties) {
      assert.equal(issue.assumed, false)
      assert.equal(issue.near, false)
      assert.equal(issue.placeholder.geometrySource, 'master')
      assert.ok(issue.shapes.some((shape) => shape.name === 'Manual Title'))
      assert.ok(issue.shapes.some((shape) => shape.name === 'Note Box'))
      assert.ok(issue.overlap.ratio > 0.7)
    }

    const overlaps = report.issues.filter((item) => item.code === 'overlapping-text')
    assert.equal(overlaps.length, 2)
    for (const issue of overlaps) {
      assert.equal(issue.relation, 'title-note')
      assert.deepEqual(issue.roles, ['title', 'note'])
      assert.equal(issue.overlap.ratio, 1)
      assert.ok(issue.overlap.cx > 10_000_000)
    }
    assert.equal(report.issues.length, 4)
    assert.deepEqual(report.charts.map((chart) => [chart.slide, chart.type]), [[1, 'lineMarkers'], [2, 'columnClustered']])
  })

  it('fixed.pptx：空白版式、标题/注释/图表分区 -> ok=true 且无告警', () => {
    const report = preflightPptxFile(join(workDir, 'fixed.pptx'))
    assert.equal(report.ok, true, formatPptxPreflight(report))
    assert.deepEqual(report.issues, [])
    assert.deepEqual(report.warnings, [])
    assert.equal(report.slides, 2)
    assert.equal(report.aspect, '16:9')
    assert.equal(report.complete, true)
    assert.equal(report.stats.emptyTitlePlaceholders, 0)
    assert.deepEqual(report.charts.map((chart) => [chart.slide, chart.type]), [[1, 'lineMarkers'], [2, 'columnClustered']])
  })

  it('filled.pptx：填好标题占位符 + 图表带标题 -> ok=true 且不误报', () => {
    const report = preflightPptxFile(join(workDir, 'filled.pptx'))
    assert.equal(report.ok, true, formatPptxPreflight(report))
    assert.deepEqual(report.issues, [])
    assert.deepEqual(report.warnings, [])
    assert.equal(report.slides, 2)
    assert.equal(report.stats.emptyTitlePlaceholders, 0)
    assert.equal(report.charts.length, 2)
    assert.equal(report.charts[0].hasTitle, true)
    assert.equal(report.charts[0].title, '图表标题 1')
    assert.equal(report.charts[1].title, '图表标题 2')
  })
})

/* ------------------------------------------------------------ 真实故障件（存在时） */

const artifactExists = existsSync(ARTIFACT)

describe('pptx-preflight: 真实故障件（存在时）', artifactExists ? {} : { skip: '真实故障件不在本机' }, () => {
  it('服装出口与国内市场_两页版.pptx：两页空标题占位符 + 标题/注释重叠 + 2 张图表', () => {
    const report = preflightPptxFile(ARTIFACT)
    assert.equal(report.ok, false)
    assert.equal(report.file, '服装出口与国内市场_两页版.pptx')
    assert.equal(report.slides, 2)
    assert.equal(report.widthEmu, 12188952)
    assert.equal(report.heightEmu, 6858000)
    assert.equal(report.aspect, '16:9')
    assert.equal(report.widescreen, true)
    assert.equal(report.sizeMatchesExpected, true)
    assert.equal(report.complete, true)
    assert.deepEqual(report.warnings, [])

    const empties = report.issues.filter((item) => item.code === 'empty-title-placeholder')
    assert.equal(empties.length, 2)
    for (const issue of empties) {
      assert.equal(issue.placeholder.name, 'Title 1')
      assert.equal(issue.placeholder.geometrySource, 'master')
      assert.deepEqual(issue.placeholder.geometry, { x: 457200, y: 274638, cx: 8229600, cy: 1143000 })
      assert.equal(issue.assumed, false)
      assert.equal(issue.near, false)
      assert.deepEqual(issue.shapes.map((shape) => shape.name), ['TextBox 2', 'TextBox 4'])
      assert.deepEqual(issue.shapes.map((shape) => shape.role), ['title', 'note'])
      assert.ok(issue.overlap.ratio > 0.7)
      assert.match(issue.message, /Click to add Title/)
    }

    const overlaps = report.issues.filter((item) => item.code === 'overlapping-text')
    assert.equal(overlaps.length, 2)
    for (const issue of overlaps) {
      assert.equal(issue.relation, 'title-note')
      assert.deepEqual(issue.roles, ['title', 'note'])
      assert.equal(issue.overlap.ratio, 1)
      assert.equal(issue.overlap.cy, 274320)
    }
    assert.equal(report.issues.length, 4)

    assert.deepEqual(report.charts.map((chart) => [chart.slide, chart.type]), [[1, 'lineMarkers'], [2, 'columnClustered']])
    assert.deepEqual(report.charts[0].axisTitles, ['年份', '亿美元'])
    assert.deepEqual(report.charts[1].axisTitles, ['年份', '亿元'])
    assert.equal(report.charts[0].seriesCount, 1)
    assert.equal(report.charts[0].title, null)

    const summary = formatPptxPreflight(report)
    assert.match(summary, /页数：2/)
    assert.match(summary, /lineMarkers×1、columnClustered×1/)
    assert.match(summary, /empty-title-placeholder/)
  })
})
