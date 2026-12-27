// 0.2.20 · PPTX 版式预检（确定性、只读 OOXML，不渲染）
//
// 背景：模型用 python-pptx 的 Title Only 版式生成 PPT 时，留下一个空的
// Title 1 占位符，又在同一坐标叠了一个手工标题文本框；LibreOffice/预览会
// 把 “Click to add Title” 提示文字画在标题上。同一页的注释框 y=0.8 又被放
// 进标题框（y=0.3, h=1.25）里。这类问题不需要真的渲染就能从 OOXML 坐标
// 确定地查出来，因此做成一个独立模块，供项目组在成员交付后、主管验收前调用。
//
// 设计原则：
//   * 只用 Node 内置模块；ZIP 复用 extract.js 的 readZipEntries（自带 64 MB
//     累计解压上限）。
//   * 任何坏输入（非 ZIP、缺 presentation、缺 rels/layout/master、坏 slide
//     XML、坏 chart XML）都不抛异常：能查的继续查，查不了的进 warnings 或
//     issues，调用方拿到的永远是一份结构化报告。
//   * 只有“确定的结构性问题”进 issues（ok=false）；“目前无法核实/仅提醒”进
//     warnings（不影响 ok）。阈值全部可在 options 里调整。
//   * 超过页数/形状/XML 等保护上限时不算“文件有问题”：不完整覆盖记在
//     `complete:false` + warning `preflight-incomplete`，ok 仍只由 issues 决定。
//     调用方若要求“完全通过”，请同时检查 ok === true && complete !== false。
//   * 不把警告当失败：warnings 不改变 ok；图表标题/数据标签这类渲染期
//     问题只做提示，不冒充渲染结果。
//   * 文本框几何相交 ≠ 字形必然相压：生成的 KPI 卡片、热力图标签、标题/副标题
//     常有两框留白相交 0.1–0.2in 但字并未叠。因此 `overlapping-text` 只对
//     “标题框 × 注释框”（语义明确）或近乎完全重叠（ratio ≥ hardOverlapRatio）
//     硬判；其余显著几何相交降为 warning `overlapping-text-risk`，交主管/渲染
//     核对，避免误伤正常版式。
//
// 主要 API：
//   preflightPptxFile(filePath, options?)  → report（读取文件，带大小上限）
//   preflightPptxBuffer(buffer, options?)  → report（Buffer/Uint8Array/ArrayBuffer）
//   preflightPptx(input, options?)         → 字符串路径走文件，其余走 Buffer
//   preflightPptxDeliverables(workspace, candidates, options?)
//                                          → 解析工作区内候选 pptx（裸文件名→output/ 等
//                                            有界搜索、跳过不存在/临时/越界），返回 reports
//   formatPptxPreflight(report, options?)  → 一段可直接塞进验收/返工提示的中文摘要
//
// 报告结构（顶层）：
//   {
//     ok,                     // 仅当 issues 为空时为 true；warnings 不影响
//     file,                   // 调用方给的标签/文件名（不含绝对路径时更利于提示词）
//     slides,                 // 实际计入的页数（presentation.xml 的 sldIdLst 顺序）
//     widthEmu, heightEmu,    // ppt/presentation.xml <p:sldSz cx cy>，未知为 null
//     widthInches, heightInches, aspect, aspectRatio, widescreen,
//     expectedAspect, expectedSlides, sizeMatchesExpected,
//     issues: [{ code, slide, message, severity:'error', ... }],
//     warnings: [{ code, slide, message, ... }],
//     charts: [{ slide, type, name, chartPath, title, hasTitle, axisTitles,
//                seriesCount, geometry }],
//     complete,              // false = 有幻灯片/形状/XML 因保护上限未检查
//     issuesTruncated, warningsTruncated,
//     stats: { shapes, textShapes, placeholders, emptyTitlePlaceholders },
//   }
//
// issues 的 code：
//   empty-title-placeholder  空标题占位符与独立文本框重叠/过近（或坐标缺失但疑似同区）
//   overlapping-text         高置信文本重叠：relation === 'title-note'（标题框×注释框）
//                            或 overlap.ratio ≥ hardOverlapRatio（默认 0.85，近乎完全重叠）
//   aspect-not-16-9          宽高比不符合 16:9（默认要求，可用 expectedAspect 关掉）
//   aspect-mismatch          expectedAspect 设为非 16:9 时的尺寸不符
//   slide-count-mismatch     传了 expectedSlides 且页数不符
//   invalid-pptx / pptx-too-large / pptx-unreadable
//   missing-presentation / malformed-presentation / invalid-slide-size / no-slides
//   malformed-slide-xml / slide-analysis-failed
//
// 主要 warning code（不影响 ok，但会进 formatPptxPreflight 的“提醒”段）：
//   preflight-incomplete      页数/形状/XML 等超过保护上限，未完整覆盖（complete=false）
//   overlapping-text-risk     几何相交的普通文本框对，需渲染确认是否真压字
//   chart-title-overlap-risk  文本框压进“带标题图表”的外框，可能遮挡图表标题/绘图区
//   unused-title-placeholder  空标题占位符附近没有独立文本框
//   missing-slide-rels / missing-layout / missing-master / placeholder-geometry-unresolved
//   chart-rel-unresolved / missing-chart-part / chart-parse-failed
//   slide-order-fallback / orphan-slide-parts / missing-slide-part / ...
//
// 范围边界：不渲染；不按字体度量估算换行/溢出；不解析表格、SmartArt、图片
// 内文字；只查空“标题”占位符（不查空正文占位符）；旋转/翻转按未旋转外框
// 近似；图表标题只做“文本框压进带标题图表外框”的提醒，不计算其精确坐标。
//
// 注意：占位符位置遵循 OOXML 继承链 —— 先看 slide 的 spPr/xfrm，没有就看
// 对应 layout 占位符，再没有就看 layout 所属 master 的占位符。空标题占位符
// 必须走这条链才能知道它在哪，从而和手工文本框比较。slide 的 sldSz type
// 属性不可信（真实故障文件写着 screen4x3，实际尺寸是 16:9），只看 cx/cy。

import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import {
  isAbsolute as pathIsAbsolute,
  join as pathJoin,
  posix as posixPath,
  relative as pathRelative,
  resolve as pathResolve,
  sep as pathSep,
} from 'node:path'
import { readZipEntries } from './extract.js'

export const PPTX_PREFLIGHT_VERSION = '0.2.20'

export const PPTX_PREFLIGHT_DEFAULTS = Object.freeze({
  /** 输入文件/缓冲区的最大字节数。extract.js 另有限制：累计解压 ≤ 64 MB。 */
  maxFileBytes: 64 * 1024 * 1024,
  /** 最多检查多少页；多出的页不分析，记 warning preflight-incomplete + complete=false（可调高）。 */
  maxSlides: 300,
  /** 单页 slide XML 最大字节数。 */
  maxSlideXmlBytes: 4 * 1024 * 1024,
  /** layout / master XML 单项最大字节数。 */
  maxLayoutXmlBytes: 2 * 1024 * 1024,
  /** chart XML 单项最大字节数。 */
  maxChartXmlBytes: 2 * 1024 * 1024,
  /** 一次预检解析的所有 XML 原始字节总量。 */
  maxTotalXmlBytes: 32 * 1024 * 1024,
  /** 单份 XML 的 DOM 节点/嵌套深度上限。 */
  maxXmlNodes: 400_000,
  maxXmlDepth: 100,
  /** 组合形状嵌套深度。 */
  maxGroupDepth: 12,
  /** 单页最多考察的形状（sp + graphicFrame）数。 */
  maxShapesPerSlide: 1500,
  /** 单页参与两两重叠扫描的文本形状上限（防 O(n²) 爆炸）。 */
  maxTextShapesForOverlap: 300,
  maxIssues: 200,
  maxWarnings: 200,
  /** 期望页数；null = 不检查（只报告 slides）。 */
  expectedSlides: null,
  /** 期望宽高比；默认 16:9。传 null 关闭尺寸检查。 */
  expectedAspect: 16 / 9,
  /** 相对容差：|ratio-expected|/expected ≤ aspectTolerance。 */
  aspectTolerance: 0.03,
  /** 空标题占位符“过近”的容差（EMU）；默认 0.05 in。 */
  nearSlackEmu: 45_720,
  /** 重叠判定的低档：交集占较小框 ≥ 12% 且宽高交集均 ≥ 0.1 in。 */
  minOverlapRatio: 0.12,
  minOverlapExtentEmu: 91_440,
  /** 重叠判定的强档：交集占较小框 ≥ 25%（不看绝对宽高）。 */
  strongOverlapRatio: 0.25,
  /**
   * 普通文本形状对（非 title-note）硬判为 overlapping-text 的重叠比例门槛。
   * 默认 0.85：几乎完全叠在一起才算确定问题；其余显著相交只进 warning
   * `overlapping-text-risk`（避免 KPI 卡片/热力图标签等留白相交被强制返工）。
   */
  hardOverlapRatio: 0.85,
})

/** 预检可能产出的硬问题 code（全部会让 ok=false；warnings 不在此列）。 */
export const PPTX_PREFLIGHT_ISSUE_CODES = Object.freeze([
  'invalid-pptx',
  'pptx-too-large',
  'pptx-unreadable',
  'missing-presentation',
  'malformed-presentation',
  'invalid-slide-size',
  'no-slides',
  'malformed-slide-xml',
  'slide-analysis-failed',
  'aspect-not-16-9',
  'aspect-mismatch',
  'slide-count-mismatch',
  'empty-title-placeholder',
  'overlapping-text',
])

/* ------------------------------------------------------------ 小工具 */

const REL_TYPE = Object.freeze({
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  chart: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
})

const SLIDE_PART_RE = /^ppt\/slides\/slide(\d+)\.xml$/
const EMU_PER_INCH = 914_400
const IDENTITY_TRANSFORM = Object.freeze({ a: 1, d: 1, tx: 0, ty: 0 })

const ROLE_LABELS = Object.freeze({
  title: '标题',
  subtitle: '副标题',
  body: '正文',
  note: '注释',
  footer: '页脚',
  'page-number': '页码',
  date: '日期',
  header: '页眉',
  text: '文本',
})
const ROLE_ORDER = ['title', 'subtitle', 'note', 'body', 'footer', 'page-number', 'date', 'header', 'text']

const KNOWN_ASPECTS = Object.freeze([
  [16 / 9, '16:9'],
  [16 / 10, '16:10'],
  [4 / 3, '4:3'],
  [3 / 2, '3:2'],
  [21 / 9, '21:9'],
  [5 / 4, '5:4'],
  [1, '1:1'],
])

const CHART_GROUPS = Object.freeze({
  areaChart: 'area',
  area3DChart: 'area3D',
  barChart: 'bar',
  bar3DChart: 'bar3D',
  bubbleChart: 'bubble',
  doughnutChart: 'doughnut',
  lineChart: 'line',
  line3DChart: 'line3D',
  pieChart: 'pie',
  pie3DChart: 'pie3D',
  ofPieChart: 'ofPie',
  radarChart: 'radar',
  scatterChart: 'scatter',
  stockChart: 'stock',
  surfaceChart: 'surface',
  surface3DChart: 'surface3D',
})

function numberOr(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

function positiveInt(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 1 ? Math.floor(number) : fallback
}

function createLimits(options = {}) {
  const source = options && typeof options === 'object' ? options : {}
  const defaults = PPTX_PREFLIGHT_DEFAULTS

  let expectedAspect = defaults.expectedAspect
  if (source.expectedAspect === null || source.expectedAspect === false) expectedAspect = null
  else if (typeof source.expectedAspect === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)\s*$/.exec(source.expectedAspect)
    const parsed = match ? Number(match[1]) / Number(match[2]) : Number(source.expectedAspect)
    if (Number.isFinite(parsed) && parsed > 0) expectedAspect = parsed
  } else if (source.expectedAspect !== undefined) {
    const parsed = Number(source.expectedAspect)
    if (Number.isFinite(parsed) && parsed > 0) expectedAspect = parsed
  }

  let expectedSlides = null
  const rawExpectedSlides = source.expectedSlides ?? source.expectedPages
  if (rawExpectedSlides !== undefined && rawExpectedSlides !== null && rawExpectedSlides !== '') {
    const parsed = Number(rawExpectedSlides)
    if (Number.isFinite(parsed) && parsed >= 0) expectedSlides = Math.floor(parsed)
  }

  return {
    maxFileBytes: positiveInt(source.maxFileBytes, defaults.maxFileBytes),
    maxSlides: positiveInt(source.maxSlides, defaults.maxSlides),
    maxSlideXmlBytes: positiveInt(source.maxSlideXmlBytes, defaults.maxSlideXmlBytes),
    maxLayoutXmlBytes: positiveInt(source.maxLayoutXmlBytes, defaults.maxLayoutXmlBytes),
    maxChartXmlBytes: positiveInt(source.maxChartXmlBytes, defaults.maxChartXmlBytes),
    maxTotalXmlBytes: positiveInt(source.maxTotalXmlBytes, defaults.maxTotalXmlBytes),
    maxXmlNodes: positiveInt(source.maxXmlNodes, defaults.maxXmlNodes),
    maxXmlDepth: positiveInt(source.maxXmlDepth, defaults.maxXmlDepth),
    maxGroupDepth: positiveInt(source.maxGroupDepth, defaults.maxGroupDepth),
    maxShapesPerSlide: positiveInt(source.maxShapesPerSlide, defaults.maxShapesPerSlide),
    maxTextShapesForOverlap: positiveInt(source.maxTextShapesForOverlap, defaults.maxTextShapesForOverlap),
    maxIssues: positiveInt(source.maxIssues, defaults.maxIssues),
    maxWarnings: positiveInt(source.maxWarnings, defaults.maxWarnings),
    expectedSlides,
    expectedAspect,
    aspectTolerance: clampNumber(source.aspectTolerance, defaults.aspectTolerance, 0, 0.5),
    nearSlackEmu: clampNumber(source.nearSlackEmu, defaults.nearSlackEmu, 0, 100 * EMU_PER_INCH),
    minOverlapRatio: clampNumber(source.minOverlapRatio, defaults.minOverlapRatio, 0, 1),
    minOverlapExtentEmu: clampNumber(source.minOverlapExtentEmu, defaults.minOverlapExtentEmu, 0, 100 * EMU_PER_INCH),
    strongOverlapRatio: clampNumber(source.strongOverlapRatio, defaults.strongOverlapRatio, 0, 1),
    hardOverlapRatio: clampNumber(source.hardOverlapRatio, defaults.hardOverlapRatio, 0, 1),
  }
}

function ratioLabel(ratio, tolerance = 0.02) {
  if (!Number.isFinite(ratio) || ratio <= 0) return null
  for (const [value, label] of KNOWN_ASPECTS) {
    if (Math.abs(ratio - value) / value <= tolerance) return label
  }
  return `${ratio.toFixed(2)}:1`
}

function withinAspect(ratio, expected, tolerance) {
  if (!Number.isFinite(ratio) || !Number.isFinite(expected) || expected <= 0) return false
  return Math.abs(ratio - expected) / expected <= tolerance
}

function formatInches(emu) {
  const value = Number(emu) / EMU_PER_INCH
  if (!Number.isFinite(value)) return '?'
  if (Math.abs(value) < 0.005) return '0'
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function snippet(text, limit = 40) {
  const clean = String(text || '').replace(/\s+/gu, ' ').trim()
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean
}

function errorMessage(error) {
  const text = String((error && error.message) || error || '未知错误').replace(/\s+/g, ' ').trim()
  return text.length > 160 ? `${text.slice(0, 160)}…` : text
}

/* ------------------------------------------------------------ 报告/收集 */

function createReport(limits, options = {}) {
  const source = options && typeof options === 'object' ? options : {}
  const label = typeof source.file === 'string' && source.file.trim() ? source.file.trim().slice(0, 300) : null
  return {
    ok: false,
    file: label,
    slides: 0,
    widthEmu: null,
    heightEmu: null,
    widthInches: null,
    heightInches: null,
    aspect: null,
    aspectRatio: null,
    widescreen: null,
    expectedAspect: limits.expectedAspect === null ? null : ratioLabel(limits.expectedAspect, 0.02),
    expectedSlides: limits.expectedSlides,
    sizeMatchesExpected: null,
    issues: [],
    warnings: [],
    charts: [],
    complete: true,
    issuesTruncated: false,
    warningsTruncated: false,
    stats: { shapes: 0, textShapes: 0, placeholders: 0, emptyTitlePlaceholders: 0 },
  }
}

function normalizeEntry(entry, severity) {
  const raw = entry && typeof entry === 'object' ? entry : {}
  const { code, slide, message, ...rest } = raw
  const normalized = {
    code: String(code || (severity ? 'issue' : 'warning')),
    slide: Number.isInteger(slide) ? slide : null,
    message: String(message || ''),
  }
  if (severity) normalized.severity = severity
  return { ...normalized, ...rest, code: normalized.code, slide: normalized.slide, message: normalized.message }
}

function createReporter(limits) {
  const issues = []
  const warnings = []
  let issuesTruncated = false
  let warningsTruncated = false
  return {
    issues,
    warnings,
    get issuesTruncated() {
      return issuesTruncated
    },
    get warningsTruncated() {
      return warningsTruncated
    },
    issue(entry) {
      if (issues.length >= limits.maxIssues) {
        issuesTruncated = true
        return
      }
      issues.push(normalizeEntry(entry, 'error'))
    },
    warn(entry) {
      if (warnings.length >= limits.maxWarnings) {
        warningsTruncated = true
        return
      }
      warnings.push(normalizeEntry(entry))
    },
  }
}

function finishReport(report, reporter, state) {
  report.issues = reporter.issues
  report.warnings = reporter.warnings
  report.issuesTruncated = reporter.issuesTruncated
  report.warningsTruncated = reporter.warningsTruncated
  report.complete = state.incomplete.size === 0
  report.ok = report.issues.length === 0
  return report
}

/* ------------------------------------------------------------ XML 解析 */

class XmlLimitError extends Error {
  constructor(code) {
    super(code)
    this.name = 'XmlLimitError'
    this.code = code
  }
}

function decodeXml(value) {
  const text = String(value ?? '')
  if (!text.includes('&')) return text
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(lt|gt|amp|quot|apos));/g, (match, hex, decimal, named) => {
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    if (decimal) {
      const code = Number.parseInt(decimal, 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    if (named === 'lt') return '<'
    if (named === 'gt') return '>'
    if (named === 'amp') return '&'
    if (named === 'quot') return '"'
    return "'"
  })
}

function localName(name) {
  const at = String(name).lastIndexOf(':')
  return at >= 0 ? String(name).slice(at + 1) : String(name)
}

function parseAttributes(text) {
  const attrs = {}
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match
  while ((match = re.exec(text))) attrs[match[1]] = decodeXml(match[2] ?? match[3] ?? '')
  return attrs
}

/**
 * 极简 OOXML DOM（按 local name 匹配，不依赖前缀 p:/a:/c:）。
 * 真正的 XML 解析器不该手写；这里只需要形状/坐标/文本这个很小的子集，
 * 手写能保持零依赖，并且对不完整/畸形输入保持宽容（不抛错）。
 */
function parseXmlDocument(source, { maxNodes = 400_000, maxDepth = 100 } = {}) {
  const root = { name: '#root', local: '#root', attrs: {}, children: [], text: '' }
  const stack = [root]
  const length = source.length
  let nodes = 0
  let index = 0
  const appendText = (text) => {
    if (text) stack[stack.length - 1].text += text
  }

  while (index < length) {
    const lt = source.indexOf('<', index)
    if (lt < 0) {
      appendText(decodeXml(source.slice(index)))
      break
    }
    if (lt > index) appendText(decodeXml(source.slice(index, lt)))

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4)
      index = end < 0 ? length : end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9)
      appendText(end < 0 ? source.slice(lt + 9) : source.slice(lt + 9, end))
      index = end < 0 ? length : end + 3
      continue
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2)
      index = end < 0 ? length : end + 2
      continue
    }
    if (source.startsWith('<!', lt)) {
      const end = source.indexOf('>', lt + 2)
      index = end < 0 ? length : end + 1
      continue
    }
    if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt + 2)
      if (end < 0) {
        index = length
        continue
      }
      const name = source.slice(lt + 2, end).trim()
      let open = stack.length - 1
      while (open > 0 && stack[open].name !== name) open -= 1
      if (open > 0) stack.length = open
      index = end + 1
      continue
    }

    // 找到标签结束的 '>'，但跳过引号里的 '>'。
    let end = lt + 1
    let quote = ''
    while (end < length) {
      const char = source[end]
      if (quote) {
        if (char === quote) quote = ''
      } else if (char === '"' || char === "'") quote = char
      else if (char === '>') break
      end += 1
    }
    if (end >= length) {
      appendText(decodeXml(source.slice(lt)))
      break
    }
    const rawTag = source.slice(lt + 1, end).trim()
    const nameMatch = /^([A-Za-z_][\w:.-]*)/.exec(rawTag)
    if (!nameMatch) {
      // 文本里裸的 '<'（例如 "a < b"），当普通文本继续。
      appendText('<')
      index = lt + 1
      continue
    }
    index = end + 1
    const name = nameMatch[1]
    const selfClosing = /\/\s*$/.test(rawTag)
    const body = selfClosing ? rawTag.replace(/\/\s*$/, '') : rawTag
    const attrs = parseAttributes(body.slice(name.length))
    nodes += 1
    if (nodes > maxNodes) throw new XmlLimitError('xml-node-limit')
    if (stack.length > maxDepth) throw new XmlLimitError('xml-depth-limit')
    const node = { name, local: localName(name), attrs, children: [], text: '' }
    stack[stack.length - 1].children.push(node)
    if (!selfClosing) stack.push(node)
  }

  return root.children[0] || null
}

function attr(node, local) {
  if (!node || !node.attrs) return undefined
  if (Object.prototype.hasOwnProperty.call(node.attrs, local)) return node.attrs[local]
  for (const key of Object.keys(node.attrs)) {
    if (key.endsWith(`:${local}`)) return node.attrs[key]
  }
  return undefined
}

/** r:id / relationship id：只取带命名空间前缀的 id，避免拿到元素自己的 id 属性。 */
function relIdAttr(node) {
  if (!node || !node.attrs) return undefined
  for (const key of Object.keys(node.attrs)) {
    if (key.endsWith(':id')) return node.attrs[key]
  }
  return undefined
}

function directChildren(node, local) {
  if (!node || !Array.isArray(node.children)) return []
  const out = []
  for (const child of node.children) if (child.local === local) out.push(child)
  return out
}

function firstChild(node, local) {
  if (!node || !Array.isArray(node.children)) return null
  for (const child of node.children) if (child.local === local) return child
  return null
}

function descendants(node, local) {
  const out = []
  if (!node || !Array.isArray(node.children)) return out
  const stack = []
  for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i])
  while (stack.length) {
    const current = stack.pop()
    if (current.local === local) out.push(current)
    for (let i = current.children.length - 1; i >= 0; i -= 1) stack.push(current.children[i])
  }
  return out
}

function firstDescendant(node, local) {
  if (!node || !Array.isArray(node.children)) return null
  const stack = []
  for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i])
  while (stack.length) {
    const current = stack.pop()
    if (current.local === local) return current
    for (let i = current.children.length - 1; i >= 0; i -= 1) stack.push(current.children[i])
  }
  return null
}

function collectInlineText(container) {
  let out = ''
  if (!container) return out
  const stack = []
  for (let i = container.children.length - 1; i >= 0; i -= 1) stack.push(container.children[i])
  while (stack.length) {
    const node = stack.pop()
    if (node.local === 't') {
      out += node.text
      continue
    }
    if (node.local === 'br') {
      out += '\n'
      continue
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i])
  }
  return out
}

/** 一个 txBody / chart title / axis title 的文本。段落换行。 */
function shapeText(container) {
  if (!container) return ''
  const paragraphs = descendants(container, 'p')
  let text = ''
  if (paragraphs.length) text = paragraphs.map((paragraph) => collectInlineText(paragraph)).join('\n')
  else text = collectInlineText(container)
  return text.replace(/\u000b/g, '\n').replace(/\r\n?/g, '\n').trim()
}

/** 形状里出现的最大字号（pt）；忽略 lstStyle 里的默认样式定义。 */
function maxFontSizePt(container) {
  if (!container) return null
  let max = 0
  const stack = [{ node: container, inListStyle: false }]
  while (stack.length) {
    const { node, inListStyle } = stack.pop()
    for (const child of node.children) {
      const childInList = inListStyle || child.local === 'lstStyle'
      if (!childInList && (child.local === 'rPr' || child.local === 'defRPr' || child.local === 'endParaRPr')) {
        const size = Number(attr(child, 'sz'))
        if (Number.isFinite(size) && size > max) max = size
      }
      stack.push({ node: child, inListStyle: childInList })
    }
  }
  return max > 0 ? max / 100 : null
}

/* ------------------------------------------------------------ 几何/占位符 */

function readGeometry(xfrm) {
  if (!xfrm) return null
  const off = firstChild(xfrm, 'off')
  const ext = firstChild(xfrm, 'ext')
  if (!off || !ext) return null
  const x = Number(attr(off, 'x'))
  const y = Number(attr(off, 'y'))
  const cx = Number(attr(ext, 'cx'))
  const cy = Number(attr(ext, 'cy'))
  if (![x, y, cx, cy].every(Number.isFinite) || cx <= 0 || cy <= 0) return null
  return { x, y, cx, cy }
}

function groupMapping(xfrm) {
  if (!xfrm) return null
  const off = firstChild(xfrm, 'off')
  const ext = firstChild(xfrm, 'ext')
  if (!off || !ext) return null
  const gx = numberOr(attr(off, 'x'), 0)
  const gy = numberOr(attr(off, 'y'), 0)
  const gcx = numberOr(attr(ext, 'cx'), 0)
  const gcy = numberOr(attr(ext, 'cy'), 0)
  const chOff = firstChild(xfrm, 'chOff')
  const chExt = firstChild(xfrm, 'chExt')
  const chx = numberOr(attr(chOff, 'x'), 0)
  const chy = numberOr(attr(chOff, 'y'), 0)
  const chcx = numberOr(attr(chExt, 'cx'), 0)
  const chcy = numberOr(attr(chExt, 'cy'), 0)
  const sx = gcx > 0 && chcx > 0 ? gcx / chcx : 1
  const sy = gcy > 0 && chcy > 0 ? gcy / chcy : 1
  return { sx, sy, tx: gx - chx * sx, ty: gy - chy * sy }
}

function composeTransform(outer, mapping) {
  if (!mapping) return outer
  return {
    a: outer.a * mapping.sx,
    d: outer.d * mapping.sy,
    tx: outer.a * mapping.tx + outer.tx,
    ty: outer.d * mapping.ty + outer.ty,
  }
}

function applyTransform(transform, geometry) {
  if (!geometry) return null
  if (!transform || (transform.a === 1 && transform.d === 1 && transform.tx === 0 && transform.ty === 0)) return { ...geometry }
  return {
    x: Math.round(transform.a * geometry.x + transform.tx),
    y: Math.round(transform.d * geometry.y + transform.ty),
    cx: Math.round(transform.a * geometry.cx),
    cy: Math.round(transform.d * geometry.cy),
  }
}

function intersectRects(a, b) {
  if (!a || !b) return null
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.cx, b.x + b.cx)
  const bottom = Math.min(a.y + a.cy, b.y + b.cy)
  if (right <= x || bottom <= y) return null
  return { x, y, cx: right - x, cy: bottom - y }
}

/** 两矩形间的最短距离（EMU）；重叠时为 0。 */
function rectGap(a, b) {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.cx, b.x + b.cx))
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.cy, b.y + b.cy))
  return Math.round(Math.hypot(dx, dy))
}

function overlapInfo(intersection, a, b) {
  const area = intersection.cx * intersection.cy
  const minArea = Math.min(a.cx * a.cy, b.cx * b.cy)
  return {
    x: intersection.x,
    y: intersection.y,
    cx: intersection.cx,
    cy: intersection.cy,
    areaEmu2: area,
    ratio: minArea > 0 ? Math.round((area / minArea) * 10_000) / 10_000 : 0,
  }
}

function isSignificantOverlap(info, limits) {
  if (info.ratio >= limits.strongOverlapRatio) return true
  return (
    info.ratio >= limits.minOverlapRatio
    && info.cx >= limits.minOverlapExtentEmu
    && info.cy >= limits.minOverlapExtentEmu
  )
}

function readPlaceholder(sp) {
  const nvSpPr = firstChild(sp, 'nvSpPr')
  const nvPr = nvSpPr ? firstChild(nvSpPr, 'nvPr') : null
  const phNode = nvPr ? firstChild(nvPr, 'ph') : null
  if (!phNode) return null
  const rawType = attr(phNode, 'type')
  const type = rawType === undefined || rawType === null || rawType === '' ? null : String(rawType)
  const rawIdx = attr(phNode, 'idx')
  const idx = rawIdx !== undefined && /^-?\d+$/.test(String(rawIdx)) ? Number(rawIdx) : null
  // 任务口径：p:ph type=title/ctrTitle 或 idx=0 都按“标题占位符”对待。
  const title = type === 'title' || type === 'ctrTitle' || idx === 0
  return { type, idx, title }
}

function placeholderMatches(target, candidate) {
  if (!target || !candidate) return false
  if (target.idx !== null && candidate.idx !== null && target.idx === candidate.idx) return true
  if (target.title && candidate.title) return true
  if (target.type && candidate.type && target.type === candidate.type) return true
  if (target.idx !== null && candidate.idx === target.idx) return true
  return false
}

/** layout / master 里的占位符定义：ph + 自己声明的 xfrm（没有就 null，靠下一层继承）。 */
function collectPlaceholderDefs(doc) {
  const spTree = firstDescendant(doc, 'spTree')
  const out = []
  if (!spTree) return out
  const visit = (parent, depth) => {
    for (const node of parent.children) {
      if (node.local === 'grpSp') {
        if (depth < 8) visit(node, depth + 1)
        continue
      }
      if (node.local !== 'sp') continue
      const ph = readPlaceholder(node)
      if (!ph) continue
      const spPr = firstChild(node, 'spPr')
      const xfrm = spPr ? firstDescendant(spPr, 'xfrm') : null
      out.push({ ph, geometry: readGeometry(xfrm) })
    }
  }
  visit(spTree, 0)
  return out
}

function relsPathFor(partPath) {
  const at = partPath.lastIndexOf('/')
  if (at < 0) return `_rels/${partPath}.rels`
  return `${partPath.slice(0, at)}/_rels/${partPath.slice(at + 1)}.rels`
}

/* ------------------------------------------------------------ 包读取（带预算） */

function createPackageReader(entries, limits) {
  const cache = new Map()
  const relsCache = new Map()
  let xmlBudget = limits.maxTotalXmlBytes
  const flags = { budgetHit: false }

  function parseNamed(name, maxBytes) {
    const entry = entries.get(name)
    if (!entry) return { doc: null, error: 'missing', name }
    const buffer = Buffer.isBuffer(entry) ? entry : Buffer.from(entry)
    if (buffer.length > maxBytes) return { doc: null, error: 'too-large', name, bytes: buffer.length }
    if (buffer.length > xmlBudget) {
      flags.budgetHit = true
      return { doc: null, error: 'budget', name }
    }
    xmlBudget -= buffer.length
    let doc = null
    try {
      doc = parseXmlDocument(buffer.toString('utf8'), {
        maxNodes: limits.maxXmlNodes,
        maxDepth: limits.maxXmlDepth,
      })
    } catch (error) {
      if (error instanceof XmlLimitError || (error && String(error.code || '').startsWith('xml-'))) {
        return { doc: null, error: 'limit', name, limit: error.code }
      }
      return { doc: null, error: 'parse', name, detail: errorMessage(error) }
    }
    if (!doc) return { doc: null, error: 'parse', name }
    return { doc, error: null, name }
  }

  function loadCached(name, maxBytes) {
    if (cache.has(name)) return cache.get(name)
    const result = parseNamed(name, maxBytes)
    cache.set(name, result)
    return result
  }

  function readRels(relsPath, baseDir) {
    if (relsCache.has(relsPath)) return relsCache.get(relsPath)
    const loaded = loadCached(relsPath, 1024 * 1024)
    let result
    if (!loaded.doc) {
      result = { map: null, error: loaded.error || 'parse' }
    } else {
      const map = new Map()
      for (const node of descendants(loaded.doc, 'Relationship')) {
        const id = attr(node, 'Id')
        const type = attr(node, 'Type')
        let target = attr(node, 'Target')
        const mode = attr(node, 'TargetMode')
        if (!id || !type || !target) continue
        if (String(mode || '').toLowerCase() === 'external') continue
        target = String(target).replace(/\\/g, '/')
        if (target.length > 1024) continue
        const resolved = target.startsWith('/')
          ? target.replace(/^\/+/, '')
          : posixPath.normalize(posixPath.join(baseDir, target))
        map.set(String(id), { id: String(id), type: String(type), target: resolved })
      }
      result = { map, error: null }
    }
    relsCache.set(relsPath, result)
    return result
  }

  return {
    loadCached,
    readRels,
    parseSlide: (name, maxBytes) => parseNamed(name, maxBytes),
    flags,
  }
}

/* ------------------------------------------------------------ 关系/占位符继承 */

function createLayoutResolver({ entries, pkg, slidePath, slideNumber, limits, reporter, markIncomplete }) {
  let snapshot = null
  const warned = new Set()
  const warnOnce = (code, warning) => {
    if (warned.has(code)) return
    warned.add(code)
    reporter.warn({ code, slide: slideNumber, ...warning })
  }

  function load() {
    if (snapshot) return snapshot
    const rels = pkg.readRels(relsPathFor(slidePath), posixPath.dirname(slidePath))
    if (!rels.map) {
      snapshot = {
        error: rels.error === 'missing' ? 'missing-slide-rels' : 'slide-rels-unreadable',
        layoutPlaceholders: [],
        masterPlaceholders: [],
        masterError: null,
      }
      return snapshot
    }
    const layoutRel = [...rels.map.values()].find((rel) => rel.type.endsWith('/slideLayout'))
    if (!layoutRel) {
      snapshot = { error: 'missing-layout', layoutPlaceholders: [], masterPlaceholders: [], masterError: null }
      return snapshot
    }
    const layoutRes = pkg.loadCached(layoutRel.target, limits.maxLayoutXmlBytes)
    if (!layoutRes.doc) {
      if (layoutRes.error === 'too-large' || layoutRes.error === 'limit' || layoutRes.error === 'budget') {
        markIncomplete('layout-xml-limit', '版式 XML 超出解析上限')
      }
      snapshot = {
        error: 'missing-layout',
        layoutPlaceholders: [],
        masterPlaceholders: [],
        masterError: null,
        layoutPath: layoutRel.target,
      }
      return snapshot
    }
    const layoutPlaceholders = collectPlaceholderDefs(layoutRes.doc)
    let masterPlaceholders = []
    let masterError = null
    let masterPath = null
    const layoutRels = pkg.readRels(relsPathFor(layoutRel.target), posixPath.dirname(layoutRel.target))
    if (layoutRels.map) {
      const masterRel = [...layoutRels.map.values()].find((rel) => rel.type.endsWith('/slideMaster'))
      if (masterRel) masterPath = masterRel.target
      else masterError = 'missing-master'
    } else {
      // 宽容兜底：只有一个 master 部件时直接用它。
      const masters = [...entries.keys()].filter((name) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(name)).sort()
      if (masters.length === 1) masterPath = masters[0]
      else masterError = 'missing-master'
    }
    if (masterPath) {
      const masterRes = pkg.loadCached(masterPath, limits.maxLayoutXmlBytes)
      if (masterRes.doc) masterPlaceholders = collectPlaceholderDefs(masterRes.doc)
      else {
        if (masterRes.error === 'too-large' || masterRes.error === 'limit' || masterRes.error === 'budget') {
          markIncomplete('layout-xml-limit', '版式 XML 超出解析上限')
        }
        masterError = 'missing-master'
      }
    }
    snapshot = {
      error: null,
      layoutPlaceholders,
      masterPlaceholders,
      masterError,
      layoutPath: layoutRel.target,
      masterPath,
    }
    return snapshot
  }

  return {
    resolve(ph, shapeName) {
      const state = load()
      if (state.error) {
        if (state.error === 'missing-slide-rels' || state.error === 'slide-rels-unreadable') {
          warnOnce(state.error, {
            message: `第 ${slideNumber} 页缺少/无法读取幻灯片关系文件，无法定位版式；占位符「${shapeName}」的几何位置无法确定。`,
            shape: shapeName,
          })
        } else {
          warnOnce(state.error, {
            message: `第 ${slideNumber} 页无法读取版式定义（${state.layoutPath || 'layout 缺失'}）；占位符「${shapeName}」的几何位置无法确定。`,
            shape: shapeName,
            layoutPath: state.layoutPath || null,
          })
        }
        return { geometry: null, source: null }
      }
      const layoutMatch = state.layoutPlaceholders.find((item) => placeholderMatches(ph, item.ph))
      if (layoutMatch && layoutMatch.geometry) return { geometry: { ...layoutMatch.geometry }, source: 'layout' }
      if (state.masterError) {
        warnOnce('missing-master', {
          message: `第 ${slideNumber} 页无法从 layout 关联到 master（或 master 缺失），占位符「${shapeName}」可能无法定位。`,
          shape: shapeName,
        })
      }
      const masterTarget = layoutMatch ? layoutMatch.ph : ph
      const masterMatch = state.masterPlaceholders.find((item) => placeholderMatches(masterTarget, item.ph))
        || state.masterPlaceholders.find((item) => placeholderMatches(ph, item.ph))
      if (masterMatch && masterMatch.geometry) return { geometry: { ...masterMatch.geometry }, source: 'master' }
      reporter.warn({
        code: 'placeholder-geometry-unresolved',
        slide: slideNumber,
        message: `第 ${slideNumber} 页：占位符「${shapeName}」的位置无法从版式/母版解析，无法判断它是否与文本框重叠；请渲染核对。`,
        shape: shapeName,
      })
      return { geometry: null, source: null }
    },
  }
}

/* ------------------------------------------------------------ 形状分类/摘要 */

function classifyRole({ placeholder, name, text, fontSizePt, geometry, slideHeight, isMaxFont }) {
  if (placeholder) {
    if (placeholder.title) return 'title'
    const type = placeholder.type
    if (type === 'subTitle') return 'subtitle'
    if (type === 'dt') return 'date'
    if (type === 'ftr') return 'footer'
    if (type === 'sldNum') return 'page-number'
    if (type === 'hdr') return 'header'
    return 'body'
  }
  const clean = String(text || '').replace(/\s+/gu, ' ').trim()
  const cleanName = String(name || '')
  const bottom = Boolean(geometry && slideHeight > 0 && geometry.y + geometry.cy >= slideHeight * 0.86)
  const top = Boolean(geometry && slideHeight > 0 && geometry.y <= slideHeight * 0.25)
  if (/(?:备注|注释|註釋|備註|note|notes|footnote)/i.test(cleanName)) return 'note'
  if (/^(?:注|註|备注|備註|注释|註釋|note|notes|source|资料来源|資料來源|数据来源|數據來源|数据口径|數據口徑)\s*[：:]/i.test(clean)) return 'note'
  if (/(?:footer|页脚|頁腳)/i.test(cleanName)) return 'footer'
  if (/^(?:数据口径|數據口徑|资料来源|資料來源|数据来源|數據來源|来源|來源|source)\s*[：:]/i.test(clean)) return 'footer'
  if (/^\d{1,3}$/.test(clean) && bottom && (fontSizePt === null || fontSizePt <= 14)) return 'page-number'
  if (bottom && fontSizePt !== null && fontSizePt <= 14) return 'footer'
  if (/标题|標題|title/i.test(cleanName)) return 'title'
  if (top && isMaxFont && fontSizePt !== null && fontSizePt >= 18) return 'title'
  return 'text'
}

function roleLabel(role) {
  return ROLE_LABELS[role] || '文本'
}

function sortRoles(roles) {
  return [...roles].sort((a, b) => {
    const left = ROLE_ORDER.indexOf(a)
    const right = ROLE_ORDER.indexOf(b)
    return (left < 0 ? 99 : left) - (right < 0 ? 99 : right)
  })
}

function relationOf(first, second) {
  return sortRoles([first, second]).join('-')
}

function shapeBrief(shape) {
  return {
    name: shape.name,
    role: shape.role,
    placeholder: Boolean(shape.ph),
    text: snippet(shape.text, 60),
    geometry: shape.geometry,
    geometrySource: shape.geometrySource || null,
  }
}

/* ------------------------------------------------------------ 图表 */

function friendlyChartType(group) {
  const kind = CHART_GROUPS[group.local]
  if (!kind) return null
  const value = (local) => attr(firstChild(group, local), 'val')
  if (kind === 'bar' || kind === 'bar3D') {
    const dir = value('barDir') === 'bar' ? 'bar' : 'column'
    const grouping = value('grouping') || 'clustered'
    const suffix = grouping === 'stacked' ? 'Stacked'
      : grouping === 'percentStacked' ? 'PercentStacked'
        : grouping === 'standard' ? '' : 'Clustered'
    return `${dir}${kind === 'bar3D' ? '3D' : ''}${suffix}`
  }
  if (kind === 'line' || kind === 'line3D') {
    const grouping = value('grouping') || 'standard'
    const stacked = grouping === 'stacked' ? 'Stacked' : grouping === 'percentStacked' ? 'PercentStacked' : ''
    if (kind === 'line3D') return `line3D${stacked}`
    let markers = value('marker') === '1' || attr(firstChild(group, 'marker'), 'val') === '1'
    if (!markers) {
      for (const series of directChildren(group, 'ser')) {
        const marker = firstChild(series, 'marker')
        if (!marker) continue
        if (attr(marker, 'val') === '1') {
          markers = true
          break
        }
        const symbol = attr(firstChild(marker, 'symbol'), 'val')
        if (symbol && symbol !== 'none') {
          markers = true
          break
        }
      }
    }
    return `line${markers ? 'Markers' : ''}${stacked}`
  }
  if (kind === 'area') {
    const grouping = value('grouping') || 'standard'
    return `area${grouping === 'stacked' ? 'Stacked' : grouping === 'percentStacked' ? 'PercentStacked' : ''}`
  }
  if (kind === 'scatter') {
    const style = value('scatterStyle') || 'marker'
    if (style === 'lineMarker') return 'scatterLines'
    if (style === 'smoothMarker') return 'scatterSmooth'
    if (style === 'line') return 'scatterLinesNoMarkers'
    if (style === 'smooth') return 'scatterSmoothNoMarkers'
    return 'scatter'
  }
  if (kind === 'ofPie') return value('ofPieType') === 'bar' ? 'barOfPie' : 'pieOfPie'
  return kind
}

function describeChart(doc) {
  const chartNode = firstDescendant(doc, 'chart') || doc
  const plotArea = firstDescendant(chartNode, 'plotArea')
  const types = []
  let seriesCount = 0
  if (plotArea) {
    for (const group of plotArea.children) {
      const friendly = friendlyChartType(group)
      if (friendly) types.push(friendly)
      if (CHART_GROUPS[group.local]) seriesCount += directChildren(group, 'ser').length
    }
  }
  const titleNode = firstChild(chartNode, 'title')
  let title = titleNode ? shapeText(titleNode) : ''
  if (!title && titleNode) {
    const fallback = firstDescendant(titleNode, 'v')
    title = fallback ? String(fallback.text || '').trim() : ''
  }
  const axisTitles = []
  if (plotArea) {
    for (const axis of plotArea.children) {
      if (!['catAx', 'valAx', 'dateAx', 'serAx'].includes(axis.local)) continue
      const axisTitle = firstChild(axis, 'title')
      if (!axisTitle) continue
      let text = shapeText(axisTitle)
      if (!text) {
        const fallback = firstDescendant(axisTitle, 'v')
        text = fallback ? String(fallback.text || '').trim() : ''
      }
      if (text) axisTitles.push(text)
    }
  }
  const finalTypes = types.length ? types : ['unknown']
  return {
    type: finalTypes[0],
    types: finalTypes,
    title: title || null,
    hasTitle: Boolean(title),
    axisTitles,
    seriesCount,
  }
}

/* ------------------------------------------------------------ 单页分析 */

function analyzeSlide({ doc, slideNumber, slidePath, entries, pkg, limits, reporter, slideWidth, slideHeight, markIncomplete }) {
  const emptyStats = { shapes: 0, textShapes: 0, placeholders: 0, emptyTitlePlaceholders: 0 }
  const spTree = firstDescendant(doc, 'spTree')
  if (!spTree) {
    reporter.warn({ code: 'missing-shape-tree', slide: slideNumber, message: `第 ${slideNumber} 页缺少 spTree，未检查形状。` })
    return { charts: [], stats: emptyStats }
  }

  const rawShapes = []
  const rawFrames = []
  let shapeLimitHit = false
  const visit = (parent, transform, groupDepth, inGroup) => {
    for (const node of parent.children) {
      if (shapeLimitHit) return
      if (rawShapes.length + rawFrames.length >= limits.maxShapesPerSlide) {
        shapeLimitHit = true
        return
      }
      if (node.local === 'grpSp') {
        if (groupDepth >= limits.maxGroupDepth) {
          reporter.warn({ code: 'group-depth-limit', slide: slideNumber, message: `第 ${slideNumber} 页组合嵌套超过 ${limits.maxGroupDepth} 层，更深层形状未检查。` })
          continue
        }
        const grpSpPr = firstChild(node, 'grpSpPr')
        const xfrmNode = grpSpPr ? firstDescendant(grpSpPr, 'xfrm') : null
        visit(node, composeTransform(transform, groupMapping(xfrmNode)), groupDepth + 1, true)
      } else if (node.local === 'sp') {
        rawShapes.push({ node, transform, inGroup })
      } else if (node.local === 'graphicFrame') {
        rawFrames.push({ node, transform, inGroup })
      }
    }
  }
  visit(spTree, IDENTITY_TRANSFORM, 0, false)
  if (shapeLimitHit) {
    reporter.warn({ code: 'shape-limit', slide: slideNumber, message: `第 ${slideNumber} 页形状数超过上限 ${limits.maxShapesPerSlide}，其余形状未检查。` })
    markIncomplete('shape-limit', '单页形状过多')
  }

  const layout = createLayoutResolver({ entries, pkg, slidePath, slideNumber, limits, reporter, markIncomplete })

  // 1) slide 上的 <p:sp>：文本、占位符、几何（自己声明 → layout → master）。
  const shapes = []
  for (const item of rawShapes) {
    const sp = item.node
    const nvSpPr = firstChild(sp, 'nvSpPr')
    const cNvPr = nvSpPr ? firstDescendant(nvSpPr, 'cNvPr') : null
    const cNvSpPr = nvSpPr ? firstDescendant(nvSpPr, 'cNvSpPr') : null
    const name = String(attr(cNvPr, 'name') || '').trim() || '(未命名形状)'
    const ph = readPlaceholder(sp)
    const txBody = firstChild(sp, 'txBody')
    const rawText = shapeText(txBody)
    const hasText = rawText.replace(/\s+/gu, '').length > 0
    const fontSizePt = maxFontSizePt(txBody)
    const isTextBox = /^(?:1|true)$/i.test(String(attr(cNvSpPr, 'txBox') || ''))
    const spPr = firstChild(sp, 'spPr')
    const ownXfrm = spPr ? firstDescendant(spPr, 'xfrm') : null
    let geometry = readGeometry(ownXfrm)
    let geometrySource = geometry ? 'slide' : null
    if (geometry) geometry = applyTransform(item.transform, geometry)
    if (!geometry && ph && (hasText || ph.title)) {
      // 空标题占位符也要定位：预览里 “Click to add Title” 会画在继承来的位置上。
      const resolved = layout.resolve(ph, name)
      if (resolved.geometry) {
        geometry = resolved.geometry
        geometrySource = resolved.source
      }
    }
    shapes.push({
      name,
      ph,
      text: hasText ? rawText : '',
      fontSizePt,
      geometry,
      geometrySource,
      isTextBox,
      inGroup: item.inGroup,
      role: 'text',
    })
  }

  const fontSizes = shapes.filter((shape) => shape.text && shape.fontSizePt !== null).map((shape) => shape.fontSizePt)
  const maxFont = fontSizes.length ? Math.max(...fontSizes) : null
  for (const shape of shapes) {
    shape.role = classifyRole({
      placeholder: shape.ph,
      name: shape.name,
      text: shape.text,
      fontSizePt: shape.fontSizePt,
      geometry: shape.geometry,
      slideHeight,
      isMaxFont: shape.fontSizePt !== null && shape.fontSizePt === maxFont,
    })
  }

  // 2) 图表框：解析 rels → chart part → 类型/标题。
  const charts = []
  let slideRelsLoaded = false
  let slideRels = null
  const getSlideRels = () => {
    if (!slideRelsLoaded) {
      slideRelsLoaded = true
      slideRels = pkg.readRels(relsPathFor(slidePath), posixPath.dirname(slidePath))
    }
    return slideRels
  }
  for (const item of rawFrames) {
    const frame = item.node
    const chartEl = firstDescendant(frame, 'chart')
    if (!chartEl) continue // 非图表 graphicFrame（表格/SmartArt 等）不在此模块范围
    const nv = firstChild(frame, 'nvGraphicFramePr')
    const cNvPr = nv ? firstDescendant(nv, 'cNvPr') : null
    const name = String(attr(cNvPr, 'name') || '').trim() || '(未命名图表)'
    const ownGeometry = readGeometry(firstChild(frame, 'xfrm'))
    const geometry = ownGeometry ? applyTransform(item.transform, ownGeometry) : null
    const relId = relIdAttr(chartEl)
    let chartPath = null
    let relProblem = null
    if (!relId) relProblem = 'missing-rel-id'
    else {
      const rels = getSlideRels()
      if (!rels.map) relProblem = 'missing-slide-rels'
      else {
        const rel = rels.map.get(String(relId))
        if (!rel) relProblem = 'unknown-rel'
        else chartPath = rel.target
      }
    }
    if (!chartPath) {
      reporter.warn({
        code: 'chart-rel-unresolved',
        slide: slideNumber,
        message: `第 ${slideNumber} 页：图表「${name}」无法解析到图表部件（${relProblem}），图表类型未知。`,
        chart: name,
        relId: relId || null,
      })
      charts.push({ slide: slideNumber, name, type: 'unknown', types: ['unknown'], chartPath: null, title: null, hasTitle: false, axisTitles: [], seriesCount: 0, geometry })
      continue
    }
    const chartRes = pkg.loadCached(chartPath, limits.maxChartXmlBytes)
    if (!chartRes.doc) {
      const limited = chartRes.error === 'too-large' || chartRes.error === 'limit' || chartRes.error === 'budget'
      if (limited) markIncomplete('chart-xml-limit', '图表 XML 超出解析上限')
      reporter.warn({
        code: chartRes.error === 'missing' ? 'missing-chart-part' : 'chart-parse-failed',
        slide: slideNumber,
        message: `第 ${slideNumber} 页：图表「${name}」的图表 XML 缺失或无法读取（${chartPath}），图表类型未知。`,
        chart: name,
        chartPath,
      })
      charts.push({ slide: slideNumber, name, type: 'unknown', types: ['unknown'], chartPath, title: null, hasTitle: false, axisTitles: [], seriesCount: 0, geometry })
      continue
    }
    const info = describeChart(chartRes.doc)
    charts.push({
      slide: slideNumber,
      name,
      type: info.type,
      ...(info.types.length > 1 ? { types: info.types } : {}),
      chartPath,
      title: info.title,
      hasTitle: info.hasTitle,
      axisTitles: info.axisTitles,
      seriesCount: info.seriesCount,
      geometry,
    })
  }

  const textShapes = shapes.filter((shape) => shape.text)
  const nonPlaceholderText = textShapes.filter((shape) => !shape.ph)

  // 3) 空标题占位符：与独立文本形状重叠/过近（标题/注释框都算）。
  const emptyTitlePlaceholders = shapes.filter((shape) => shape.ph && shape.ph.title && !shape.text)
  for (const holder of emptyTitlePlaceholders) {
    let matches = []
    let assumed = false
    if (holder.geometry) {
      for (const candidate of nonPlaceholderText) {
        if (!candidate.geometry) continue
        const raw = intersectRects(holder.geometry, candidate.geometry)
        if (raw) matches.push({ shape: candidate, overlap: raw, gap: 0 })
        else {
          const gap = rectGap(holder.geometry, candidate.geometry)
          if (gap <= limits.nearSlackEmu) matches.push({ shape: candidate, overlap: null, gap })
        }
      }
    } else {
      // 版式坐标缺失时的保守兜底：同页有独立的“标题”（或靠近顶部的“注释”）文本框，
      // 仍提示空标题占位符疑似与它同区；没有就不升级为硬问题。
      const topLimit = slideHeight && slideHeight > 0 ? slideHeight * 0.35 : Infinity
      const likely = nonPlaceholderText.filter((shape) => shape.geometry && (
        shape.role === 'title'
        || (shape.role === 'note' && shape.geometry.y <= topLimit)
      ))
      if (likely.length) {
        assumed = true
        matches = likely.map((shape) => ({ shape, overlap: null, gap: null }))
      }
    }
    if (!matches.length) {
      reporter.warn({
        code: 'unused-title-placeholder',
        slide: slideNumber,
        message: `第 ${slideNumber} 页：标题占位符「${holder.name}」为空，但未发现与它重叠/相邻的独立文本框。若预览会显示 “Click to add Title” 提示，请删除该空占位符。`,
        placeholder: { name: holder.name, type: holder.ph.type, idx: holder.ph.idx, geometry: holder.geometry, geometrySource: holder.geometrySource },
      })
      continue
    }
    matches.sort((left, right) => {
      if (Boolean(left.overlap) !== Boolean(right.overlap)) return left.overlap ? -1 : 1
      if (left.overlap && right.overlap) {
        const diff = right.overlap.cx * right.overlap.cy - left.overlap.cx * left.overlap.cy
        if (diff !== 0) return diff
      }
      if (left.gap !== null && right.gap !== null && left.gap !== right.gap) return left.gap - right.gap
      return 0
    })
    const primary = matches[0]
    const raw = Boolean(primary.overlap)
    const overlap = raw ? overlapInfo(primary.overlap, holder.geometry, primary.shape.geometry) : null
    const how = raw ? '重叠' : assumed ? '疑似处于同一区域（占位符坐标缺失）' : '过近'
    reporter.issue({
      code: 'empty-title-placeholder',
      slide: slideNumber,
      message: `第 ${slideNumber} 页：标题占位符「${holder.name}」为空，且与独立文本框「${primary.shape.name}」${how}；预览可能把 “Click to add Title” 提示叠在“${snippet(primary.shape.text, 24)}”上。请改用空白版式并删除空占位符，或直接填写标题占位符，不要再另叠一个标题文本框。`,
      placeholder: {
        name: holder.name,
        type: holder.ph.type,
        idx: holder.ph.idx,
        geometry: holder.geometry,
        geometrySource: holder.geometrySource,
      },
      shapes: matches.map((match) => shapeBrief(match.shape)),
      overlap,
      near: !raw && !assumed,
      gapEmu: primary.gap,
      assumed,
    })
  }

  // 4) 文本形状两两重叠。标题 vs 注释 -> relation = 'title-note'（硬判）。
  //    其他文本对只有近乎完全重叠才硬判；普通几何相交降为 warning，交给渲染/
  //    主管核对（KPI 卡片、热力图标签等常有文本框留白相交但字形不相压）。
  const overlapShapes = textShapes.filter((shape) => shape.geometry)
  if (overlapShapes.length > limits.maxTextShapesForOverlap) {
    reporter.warn({
      code: 'overlap-scan-limit',
      slide: slideNumber,
      message: `第 ${slideNumber} 页文本框 ${overlapShapes.length} 个，超过重叠扫描上限 ${limits.maxTextShapesForOverlap}，已跳过两两重叠检查。`,
    })
    markIncomplete('overlap-scan-limit', '单页文本框过多')
  } else {
    for (let a = 0; a < overlapShapes.length; a += 1) {
      for (let b = a + 1; b < overlapShapes.length; b += 1) {
        const first = overlapShapes[a]
        const second = overlapShapes[b]
        const intersection = intersectRects(first.geometry, second.geometry)
        if (!intersection) continue
        const info = overlapInfo(intersection, first.geometry, second.geometry)
        if (!isSignificantOverlap(info, limits)) continue
        const roles = sortRoles([first.role, second.role])
        const relation = roles.join('-')
        const heading = relation === 'title-note'
          ? '标题与注释文本框重叠'
          : first.role === 'text' && second.role === 'text'
            ? '文本框重叠'
            : `${roleLabel(first.role)}与${roleLabel(second.role)}文本框重叠`
        const detail = `「${first.name}」（${roleLabel(first.role)}）与「${second.name}」（${roleLabel(second.role)}）重叠 ${formatInches(intersection.cx)}×${formatInches(intersection.cy)} in（占较小文本框 ${Math.round(info.ratio * 100)}%）`
        if (relation === 'title-note' || info.ratio >= limits.hardOverlapRatio) {
          reporter.issue({
            code: 'overlapping-text',
            slide: slideNumber,
            message: `第 ${slideNumber} 页：${heading}——${detail}。请调整位置/高度，使标题、注释、图表区互不重叠。`,
            relation,
            roles,
            shapes: [shapeBrief(first), shapeBrief(second)],
            overlap: info,
          })
        } else {
          reporter.warn({
            code: 'overlapping-text-risk',
            slide: slideNumber,
            message: `第 ${slideNumber} 页：疑似${heading}（几何相交，可能只是文本框留白/错位卡片，未必真压字）——${detail}。请实际渲染核对；确认字形相压再要求返工。`,
            relation,
            roles,
            shapes: [shapeBrief(first), shapeBrief(second)],
            overlap: info,
          })
        }
      }
    }
  }

  // 5) 可选的图表标题风险：图表标题在 chart XML 里，没有独立形状坐标；
  //    只有当图表明确带标题、且一个非占位符文本框压进图表外框时，才提醒人工核对。
  for (const chart of charts) {
    if (!chart.hasTitle || !chart.geometry) continue
    for (const shape of nonPlaceholderText) {
      if (!shape.geometry) continue
      const intersection = intersectRects(chart.geometry, shape.geometry)
      if (!intersection) continue
      const info = overlapInfo(intersection, chart.geometry, shape.geometry)
      if (!isSignificantOverlap(info, limits)) continue
      reporter.warn({
        code: 'chart-title-overlap-risk',
        slide: slideNumber,
        message: `第 ${slideNumber} 页：文本框「${shape.name}」与带标题的图表「${chart.name}」外框重叠（占较小框 ${Math.round(info.ratio * 100)}%），可能压住图表标题/绘图区，请渲染核对。`,
        chart: chart.name,
        shape: shape.name,
        overlap: info,
      })
    }
  }

  return {
    charts,
    stats: {
      shapes: shapes.length,
      textShapes: textShapes.length,
      placeholders: shapes.filter((shape) => shape.ph).length,
      emptyTitlePlaceholders: emptyTitlePlaceholders.length,
    },
  }
}

/* ------------------------------------------------------------ 演示文稿入口 */

function bufferToBytes(input) {
  if (Buffer.isBuffer(input)) return input
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  if (input instanceof ArrayBuffer) return Buffer.from(input)
  throw new TypeError('preflightPptxBuffer 需要 Buffer、Uint8Array 或 ArrayBuffer')
}

function collectSlideOrder(entries, presDoc, pkg, reporter) {
  const slideParts = [...entries.keys()]
    .filter((name) => SLIDE_PART_RE.test(name))
    .sort((a, b) => Number(SLIDE_PART_RE.exec(a)[1]) - Number(SLIDE_PART_RE.exec(b)[1]))
  const slidePaths = []
  let ordered = false
  if (presDoc) {
    const sldIdLst = firstDescendant(presDoc, 'sldIdLst')
    if (sldIdLst) {
      const rels = pkg.readRels('ppt/_rels/presentation.xml.rels', 'ppt')
      if (rels.map) {
        ordered = true
        for (const sldId of directChildren(sldIdLst, 'sldId')) {
          const relId = relIdAttr(sldId)
          const rel = relId ? rels.map.get(String(relId)) : null
          if (!rel || !SLIDE_PART_RE.test(rel.target) || !entries.has(rel.target)) {
            reporter.warn({
              code: 'missing-slide-part',
              slide: null,
              message: `演示文稿引用了一张不存在的幻灯片（r:id=${relId || '?'}，目标=${rel ? rel.target : '无法解析'}），已跳过。`,
              relId: relId || null,
              target: rel ? rel.target : null,
            })
            continue
          }
          if (!slidePaths.includes(rel.target)) slidePaths.push(rel.target)
        }
      } else {
        reporter.warn({ code: 'slide-order-fallback', slide: null, message: '无法读取 ppt/_rels/presentation.xml.rels，幻灯片改用 slideN.xml 文件名顺序。' })
      }
    } else {
      reporter.warn({ code: 'slide-order-fallback', slide: null, message: 'ppt/presentation.xml 缺少 sldIdLst，幻灯片改用 slideN.xml 文件名顺序。' })
    }
  }
  if (!ordered) return slideParts
  const orphans = slideParts.filter((name) => !slidePaths.includes(name))
  if (orphans.length) {
    reporter.warn({
      code: 'orphan-slide-parts',
      slide: null,
      message: `存在 ${orphans.length} 个未列入 presentation 的幻灯片部件，未计入页数：${orphans.slice(0, 3).join('、')}${orphans.length > 3 ? ' 等' : ''}。`,
      parts: orphans.slice(0, 20),
    })
  }
  return slidePaths
}

/**
 * 预检一个 PPTX 缓冲区。永不因坏输入抛错（非法参数类型除外）。
 *
 * @param {Buffer|Uint8Array|ArrayBuffer} buffer
 * @param {object} [options] 见 PPTX_PREFLIGHT_DEFAULTS；另有 file（报告里的标签）
 * @returns {object} report，见文件头注释
 */
export function preflightPptxBuffer(buffer, options = {}) {
  const limits = createLimits(options)
  const reporter = createReporter(limits)
  const report = createReport(limits, options)
  const state = { incomplete: new Map() }
  const markIncomplete = (reason, label) => {
    if (!state.incomplete.has(reason)) state.incomplete.set(reason, label)
  }
  const bytes = bufferToBytes(buffer)

  if (bytes.length === 0) {
    reporter.issue({ code: 'invalid-pptx', slide: null, message: 'PPTX 文件为空，无法预检。' })
    return finishReport(report, reporter, state)
  }
  if (bytes.length > limits.maxFileBytes) {
    reporter.issue({
      code: 'pptx-too-large',
      slide: null,
      message: `PPTX 文件 ${(bytes.length / 1024 / 1024).toFixed(1)} MB，超过预检上限 ${(limits.maxFileBytes / 1024 / 1024).toFixed(0)} MB；请压缩/拆分文件后人工核对。`,
      bytes: bytes.length,
      limit: limits.maxFileBytes,
    })
    return finishReport(report, reporter, state)
  }

  let entries
  try {
    entries = readZipEntries(bytes)
  } catch (error) {
    const detail = errorMessage(error)
    if (/64\s*MB|解压后超过|BUFFER_TOO_LARGE|maxOutputLength/i.test(detail)) {
      // extract.js 的累计解压保护（64 MB）；这是体积问题，不是 ZIP 结构损坏。
      reporter.issue({
        code: 'pptx-too-large',
        slide: null,
        message: 'PPTX 解压后超过 64 MB 上限，无法预检；请压缩图片/拆分文件后人工核对。',
        detail,
      })
      return finishReport(report, reporter, state)
    }
    reporter.issue({
      code: 'invalid-pptx',
      slide: null,
      message: `无法解析 PPTX（ZIP）：${detail}。文件可能损坏或不是 pptx。`,
      detail,
    })
    return finishReport(report, reporter, state)
  }
  if (!entries || entries.size === 0) {
    reporter.issue({ code: 'invalid-pptx', slide: null, message: 'PPTX 里没有任何 ZIP 条目，文件可能损坏。' })
    return finishReport(report, reporter, state)
  }

  const pkg = createPackageReader(entries, limits)
  // presentation.xml 不算“单页 slide XML”，用 layout 档的单独上限，避免把
  // maxSlideXmlBytes 调小（测试/极端配置）时误伤演示文稿元数据解析。
  const presentation = pkg.loadCached('ppt/presentation.xml', limits.maxLayoutXmlBytes)
  const hasSlideParts = [...entries.keys()].some((name) => SLIDE_PART_RE.test(name))
  if (presentation.error === 'missing' && !hasSlideParts) {
    reporter.issue({
      code: 'invalid-pptx',
      slide: null,
      message: '文件不是有效的 PPTX：既没有 ppt/presentation.xml，也没有 ppt/slides/slideN.xml。',
    })
    return finishReport(report, reporter, state)
  }

  let presDoc = null
  if (presentation.doc) presDoc = presentation.doc
  else if (presentation.error === 'missing') {
    reporter.issue({ code: 'missing-presentation', slide: null, message: '缺少 ppt/presentation.xml，无法确认页数与幻灯片尺寸。', part: 'ppt/presentation.xml' })
  } else {
    reporter.issue({
      code: 'malformed-presentation',
      slide: null,
      message: `无法解析 ppt/presentation.xml（${presentation.error === 'parse' ? 'XML 畸形' : '超出解析上限'}），无法确认页数与尺寸。`,
      part: 'ppt/presentation.xml',
    })
  }

  const slidePaths = collectSlideOrder(entries, presDoc, pkg, reporter)
  report.slides = slidePaths.length
  if (report.slides === 0) {
    reporter.issue({ code: 'no-slides', slide: null, message: '演示文稿里没有可检查的幻灯片。' })
  }
  if (limits.expectedSlides !== null && report.slides !== limits.expectedSlides) {
    reporter.issue({
      code: 'slide-count-mismatch',
      slide: null,
      message: `幻灯片页数为 ${report.slides}，与期望的 ${limits.expectedSlides} 页不符。`,
      expected: limits.expectedSlides,
      actual: report.slides,
    })
  }

  // 尺寸/宽高比：只看 sldSz 的 cx/cy，不信 type 属性。
  if (presDoc) {
    const sldSz = firstDescendant(presDoc, 'sldSz')
    const width = sldSz ? Number(attr(sldSz, 'cx')) : NaN
    const height = sldSz ? Number(attr(sldSz, 'cy')) : NaN
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      const ratio = width / height
      report.widthEmu = width
      report.heightEmu = height
      report.widthInches = Math.round((width / EMU_PER_INCH) * 1000) / 1000
      report.heightInches = Math.round((height / EMU_PER_INCH) * 1000) / 1000
      report.aspectRatio = Math.round(ratio * 10_000) / 10_000
      report.aspect = ratioLabel(ratio, Math.max(0.01, limits.aspectTolerance))
      report.widescreen = withinAspect(ratio, 16 / 9, limits.aspectTolerance)
      if (limits.expectedAspect !== null) {
        const matches = withinAspect(ratio, limits.expectedAspect, limits.aspectTolerance)
        report.sizeMatchesExpected = matches
        if (!matches) {
          const expectedLabel = ratioLabel(limits.expectedAspect, 0.02)
          const expectsWidescreen = Math.abs(limits.expectedAspect - 16 / 9) < 1e-6
          reporter.issue({
            code: expectsWidescreen ? 'aspect-not-16-9' : 'aspect-mismatch',
            slide: null,
            message: `幻灯片尺寸为 ${formatInches(width)}×${formatInches(height)} in（宽高比 ${ratio.toFixed(3)}，约 ${report.aspect}），不符合要求的 ${expectedLabel}（容差 ${Math.round(limits.aspectTolerance * 100)}%）。`,
            widthEmu: width,
            heightEmu: height,
            aspectRatio: report.aspectRatio,
            expectedAspect: expectedLabel,
          })
        }
      }
    } else {
      reporter.issue({
        code: 'invalid-slide-size',
        slide: null,
        message: '无法从 ppt/presentation.xml 的 sldSz 读取有效的幻灯片尺寸（cx/cy 缺失或非正数），无法检查 16:9。',
      })
    }
  }

  // 逐页分析；总页数受 maxSlides 保护。
  const checkCount = Math.min(slidePaths.length, limits.maxSlides)
  if (slidePaths.length > limits.maxSlides) {
    reporter.warn({
      code: 'slide-limit',
      slide: null,
      message: `幻灯片共 ${slidePaths.length} 页，超过预检上限 ${limits.maxSlides} 页，只检查前 ${limits.maxSlides} 页。`,
      total: slidePaths.length,
      limit: limits.maxSlides,
    })
    markIncomplete('slide-limit', `页数超过 ${limits.maxSlides}`)
  }

  for (let index = 0; index < checkCount; index += 1) {
    const slidePath = slidePaths[index]
    const slideNumber = index + 1
    const slideRes = pkg.parseSlide(slidePath, limits.maxSlideXmlBytes)
    if (!slideRes.doc) {
      if (slideRes.error === 'too-large' || slideRes.error === 'limit' || slideRes.error === 'budget') {
        const reason = slideRes.error === 'too-large' ? 'slide-too-large' : slideRes.error === 'budget' ? 'xml-budget' : 'slide-too-complex'
        const label = slideRes.error === 'too-large' ? '单页 XML 过大' : slideRes.error === 'budget' ? 'XML 解析总量超限' : '单页 XML 节点过多'
        reporter.warn({
          code: 'slide-not-analyzed',
          slide: slideNumber,
          message: `第 ${slideNumber} 页因${label}未分析。`,
          part: slidePath,
          reason: slideRes.error,
        })
        markIncomplete(reason, label)
      } else {
        reporter.issue({
          code: 'malformed-slide-xml',
          slide: slideNumber,
          message: `第 ${slideNumber} 页 XML 无法解析（${slidePath}），文件可能损坏。`,
          part: slidePath,
        })
      }
      continue
    }
    try {
      const result = analyzeSlide({
        doc: slideRes.doc,
        slideNumber,
        slidePath,
        entries,
        pkg,
        limits,
        reporter,
        slideWidth: report.widthEmu,
        slideHeight: report.heightEmu,
        markIncomplete,
      })
      report.charts.push(...result.charts)
      report.stats.shapes += result.stats.shapes
      report.stats.textShapes += result.stats.textShapes
      report.stats.placeholders += result.stats.placeholders
      report.stats.emptyTitlePlaceholders += result.stats.emptyTitlePlaceholders
    } catch (error) {
      reporter.issue({
        code: 'slide-analysis-failed',
        slide: slideNumber,
        message: `第 ${slideNumber} 页分析时出现意外异常：${errorMessage(error)}；该页未能完整检查。`,
        part: slidePath,
      })
    }
  }

  if (state.incomplete.size > 0) {
    // 保护上限触发 = “没查完”，不是“查出问题”。ok 仍只由 issues 决定；
    // complete=false + 该 warning 告诉调用方/主管不能当完全通过。
    reporter.warn({
      code: 'preflight-incomplete',
      slide: null,
      message: `预检未完整覆盖全部内容：${[...state.incomplete.values()].join('、')}。请拆分/压缩文件或人工核对；不能把本次预检当作“已全部检查通过”。`,
      reasons: [...state.incomplete.keys()],
    })
  }

  return finishReport(report, reporter, state)
}

function fileLabelOf(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/')
  return normalized.split('/').filter(Boolean).pop() || normalized || '(pptx)'
}

function fileFailureReport(options, code, message, detail) {
  const limits = createLimits(options)
  const reporter = createReporter(limits)
  const report = createReport(limits, options)
  reporter.issue({ code, slide: null, message, ...(detail ? { detail } : {}) })
  return finishReport(report, reporter, { incomplete: new Map() })
}

/**
 * 预检一个 PPTX 文件。读文件前先看大小；文件不存在/不可读/过大都返回报告（ok=false）。
 *
 * @param {string} filePath
 * @param {object} [options] 同 preflightPptxBuffer；file 可覆盖报告里的标签
 * @returns {object} report
 */
export function preflightPptxFile(filePath, options = {}) {
  const source = options && typeof options === 'object' ? options : {}
  const label = typeof source.file === 'string' && source.file.trim() ? source.file.trim().slice(0, 300) : fileLabelOf(filePath)
  const limits = createLimits(source)
  let stats
  try {
    stats = statSync(filePath)
  } catch (error) {
    return fileFailureReport({ ...source, file: label }, 'pptx-unreadable', `无法读取 PPTX 文件「${label}」：${errorMessage(error)}`, errorMessage(error))
  }
  if (!stats.isFile()) {
    return fileFailureReport({ ...source, file: label }, 'pptx-unreadable', `路径「${label}」不是文件，无法预检。`)
  }
  if (stats.size > limits.maxFileBytes) {
    return fileFailureReport(
      { ...source, file: label },
      'pptx-too-large',
      `PPTX 文件「${label}」${(stats.size / 1024 / 1024).toFixed(1)} MB，超过预检上限 ${(limits.maxFileBytes / 1024 / 1024).toFixed(0)} MB；请压缩/拆分文件后人工核对。`,
      `size=${stats.size}`,
    )
  }
  let data
  try {
    data = readFileSync(filePath)
  } catch (error) {
    return fileFailureReport({ ...source, file: label }, 'pptx-unreadable', `无法读取 PPTX 文件「${label}」：${errorMessage(error)}`, errorMessage(error))
  }
  if (data.length > limits.maxFileBytes) {
    return fileFailureReport({ ...source, file: label }, 'pptx-too-large', `PPTX 文件「${label}」超过预检上限 ${(limits.maxFileBytes / 1024 / 1024).toFixed(0)} MB。`, `bytes=${data.length}`)
  }
  return preflightPptxBuffer(data, { ...source, file: label })
}

/**
 * 便捷入口：字符串按路径处理，Buffer/ArrayBuffer/视图按缓冲区处理。
 *
 * @param {string|Buffer|Uint8Array|ArrayBuffer} input
 * @param {object} [options]
 * @returns {object} report
 */
export function preflightPptx(input, options = {}) {
  if (typeof input === 'string') return preflightPptxFile(input, options)
  return preflightPptxBuffer(input, options)
}

/* ------------------------------------------------------------ 工作区交付解析 */

const SKIP_PATH_SEGMENTS = new Set(['node_modules', '_pending-review', '.git', '.svn', '.hg'])
/** 临时/备份类文件名：默认不作为交付物预检。 */
const PPTX_TEMP_NAME_RE = /(?:^|[._-])(?:tmp|temp|draft|backup|bak|old|copy)(?:[._-]|$)|^~\$/i

function normalizePptxCandidate(value) {
  if (typeof value !== 'string') return null
  let rel = value.trim().replace(/^[`'"“”‘’]+|[`'"“”‘’]+$/gu, '')
  if (!rel) return null
  rel = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!/\.pptx$/i.test(rel)) return null
  if (rel.length > 400 || rel.includes('\0')) return null
  // 绝对路径、URL、盘符路径一律不走交付解析（extractProjectFiles 已经把
  // 它们过滤掉；这里再挡一次，避免任意文件读取）。
  if (rel.includes('://') || /^[A-Za-z]:\//.test(rel) || rel.startsWith('/')) return null
  const parts = rel.split('/').filter((part) => part && part !== '.')
  if (!parts.length || parts.some((part) => part === '..')) return null
  return parts.join('/')
}

function candidateIsIgnored(rel, ignore, includeTemp = false) {
  const parts = rel.split('/')
  if (parts.some((part) => SKIP_PATH_SEGMENTS.has(part) || (part.startsWith('.') && part !== '.' && part !== '..'))) return true
  const base = parts[parts.length - 1] || ''
  if (!includeTemp && PPTX_TEMP_NAME_RE.test(base)) return true
  if (ignore instanceof RegExp) {
    ignore.lastIndex = 0
    if (ignore.test(rel)) return true
  } else if (typeof ignore === 'function' && ignore(rel)) return true
  return false
}

/**
 * 在项目工作区里把“成员回答里提到的 pptx”解析成真实文件并预检。
 *
 * 专治“最终文案只写裸文件名，而文件实际在 output/ 子目录”的交付路径问题：
 *   * 候选先按相对路径直接解析（`output/x.pptx`、`x.pptx` 都支持）；
 *   * 裸文件名在 `output/x.pptx` 与根目录 `x.pptx` 都存在时取 mtime 较新的；
 *   * 直接路径不存在时，在工作区内按 basename 做有界搜索（优先 output/、
 *     路径后缀匹配、较新 mtime）；
 *   * 越界路径、不存在、隐藏/临时/备份文件、最多 maxFiles 个之外的候选跳过；
 *     不存在的候选**不会**生成 `pptx-unreadable` 硬报告（是否交付文件存在由
 *     文件卡片/成员结果链路另行校验）。
 *
 * 返回值只包含找到并已预检的真实文件的 report；`report.file` 是相对工作区
 * 的路径（用 `/` 分隔，如 `output/演示.pptx`），可直接喂给
 * `formatPptxPreflight(report, { file: report.file })`。
 *
 * @param {string} workspace 项目会话工作区（绝对路径）
 * @param {string|string[]} candidates 相对路径列表，通常来自 extractProjectFiles(result.text)
 * @param {{maxFiles?:number, maxDepth?:number, maxScanEntries?:number, ignore?:RegExp|((rel:string)=>boolean), includeTemp?:boolean}} [options]
 *   includeTemp=true 时不按临时/备份文件名跳过（默认 false，跳过 tmp/temp/draft/backup/bak/old/copy/~$）。
 * @returns {object[]} reports
 */
export function preflightPptxDeliverables(workspace, candidates, options = {}) {
  const source = options && typeof options === 'object' ? options : {}
  const maxFiles = positiveInt(source.maxFiles, 4)
  const maxDepth = positiveInt(source.maxDepth, 4)
  const maxScanEntries = positiveInt(source.maxScanEntries, 3000)
  const includeTemp = source.includeTemp === true
  const rawList = Array.isArray(candidates) ? candidates : [candidates]
  const list = []
  for (const raw of rawList) {
    const rel = normalizePptxCandidate(raw)
    if (rel && !list.includes(rel)) list.push(rel)
  }
  if (!list.length) return []
  const rootInput = typeof workspace === 'string' ? workspace.trim() : ''
  if (!rootInput) return []
  let root
  try {
    root = pathResolve(rootInput)
    if (!statSync(root).isDirectory()) return []
  } catch {
    return []
  }

  const toRelative = (fullPath) => pathRelative(root, fullPath).split(pathSep).join('/')
  const isInside = (fullPath) => {
    const rel = pathRelative(root, fullPath)
    return Boolean(rel) && !rel.startsWith('..') && !pathIsAbsolute(rel)
  }
  const isFile = (fullPath) => {
    try {
      return statSync(fullPath).isFile()
    } catch {
      return false
    }
  }
  const mtimeOf = (fullPath) => {
    try {
      return statSync(fullPath).mtimeMs || 0
    } catch {
      return 0
    }
  }

  let scanIndex = null
  /** 一次有界递归：找到工作区内所有普通 .pptx 文件。 */
  const getScanIndex = () => {
    if (scanIndex) return scanIndex
    const found = []
    let seen = 0
    const walk = (dir, depth) => {
      if (depth > maxDepth || seen >= maxScanEntries) return
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (seen >= maxScanEntries) break
        seen += 1
        const full = pathJoin(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') || SKIP_PATH_SEGMENTS.has(entry.name)) continue
          walk(full, depth + 1)
          continue
        }
        if (!entry.isFile() || !/\.pptx$/i.test(entry.name)) continue
        if (!includeTemp && PPTX_TEMP_NAME_RE.test(entry.name)) continue
        found.push({
          fullPath: full,
          rel: toRelative(full),
          base: entry.name.toLowerCase(),
          mtimeMs: mtimeOf(full),
        })
      }
    }
    walk(root, 0)
    scanIndex = found
    return found
  }

  const chosen = []
  const seenKeys = new Set()
  const add = (fullPath) => {
    if (chosen.length >= maxFiles || !fullPath || !isInside(fullPath) || !isFile(fullPath)) return false
    const rel = toRelative(fullPath)
    if (candidateIsIgnored(rel, source.ignore, includeTemp)) return false
    let key
    try {
      key = realpathSync(fullPath)
    } catch {
      key = fullPath
    }
    if (process.platform === 'win32') key = key.toLowerCase()
    if (seenKeys.has(key)) return false
    seenKeys.add(key)
    chosen.push({ fullPath, rel })
    return true
  }

  const fromScan = (rel) => {
    const base = rel.split('/').pop().toLowerCase()
    const matches = getScanIndex().filter((entry) => entry.base === base)
    if (!matches.length) return null
    const needle = rel.toLowerCase()
    const score = (entry) => {
      const candidate = entry.rel.toLowerCase()
      let value = 0
      if (candidate === needle) value -= 100
      if (candidate.endsWith(`/${needle}`)) value -= 50
      if (candidate.startsWith('output/')) value -= 10
      if (!candidate.includes('/')) value -= 5
      return value
    }
    return matches.slice().sort((left, right) => {
      const diff = score(left) - score(right)
      return diff !== 0 ? diff : right.mtimeMs - left.mtimeMs
    })[0]
  }

  for (const rel of list) {
    if (chosen.length >= maxFiles) break
    if (candidateIsIgnored(rel, source.ignore, includeTemp)) continue
    const hasDir = rel.includes('/')
    if (hasDir) {
      // 明确给了子目录：先信这个路径；不存在再按 basename 有界搜索。
      if (add(pathResolve(root, rel))) continue
      const match = fromScan(rel)
      if (match) add(match.fullPath)
      continue
    }
    // 裸文件名：根目录与 output/ 都在时选较新的（worker 有时同时留两份）。
    const rootPath = pathResolve(root, rel)
    const outputPath = pathJoin(root, 'output', rel)
    const rootExists = isFile(rootPath) && isInside(rootPath) && !candidateIsIgnored(toRelative(rootPath), source.ignore, includeTemp)
    const outputExists = isFile(outputPath) && isInside(outputPath) && !candidateIsIgnored(toRelative(outputPath), source.ignore, includeTemp)
    if (rootExists && outputExists) {
      add(mtimeOf(outputPath) >= mtimeOf(rootPath) ? outputPath : rootPath)
    } else if (outputExists) {
      add(outputPath)
    } else if (rootExists) {
      add(rootPath)
    } else {
      const match = fromScan(rel)
      if (match) add(match.fullPath)
    }
  }

  const reports = []
  for (const entry of chosen) {
    const report = preflightPptxFile(entry.fullPath, { ...source, file: entry.rel })
    // 文件在扫描后消失/被占用：不把它伪装成“版式不合格”。
    if (report.issues.some((item) => item.code === 'pptx-unreadable')) continue
    reports.push(report)
  }
  return reports
}

/* ------------------------------------------------------------ 提示词摘要 */

function summarizeChartTypes(charts) {
  const counts = new Map()
  for (const chart of Array.isArray(charts) ? charts : []) {
    const type = String((chart && chart.type) || 'unknown')
    counts.set(type, (counts.get(type) || 0) + 1)
  }
  return [...counts.entries()].map(([type, count]) => `${type}×${count}`).join('、')
}

/**
 * 把报告压成一段中文摘要，可直接拼进主管验收提示或返工 feedback。
 * 只摘要、不改变 verdict；是否把 issues 当硬阻塞由调用方决定（ok=false 即硬问题）。
 *
 * @param {object} report preflightPptx* 的返回值
 * @param {{maxIssues?:number, maxWarnings?:number, maxChars?:number, file?:string}} [options]
 * @returns {string}
 */
export function formatPptxPreflight(report, options = {}) {
  if (!report || typeof report !== 'object') return '【PPTX 版式预检】没有可用的预检结果。'
  const source = options && typeof options === 'object' ? options : {}
  const maxIssues = positiveInt(source.maxIssues, 8)
  const maxWarnings = positiveInt(source.maxWarnings, 4)
  const maxChars = positiveInt(source.maxChars, 2400)
  const issues = Array.isArray(report.issues) ? report.issues : []
  const warnings = Array.isArray(report.warnings) ? report.warnings : []
  const charts = Array.isArray(report.charts) ? report.charts : []
  const label = source.file || report.file
  const lines = []
  lines.push(`【PPTX 版式预检】确定性 XML 检查，不渲染${label ? `（${label}）` : ''}`)

  const hasSize = report.widthEmu && report.heightEmu
  const sizeText = hasSize
    ? `${report.widthInches ?? formatInches(report.widthEmu)}×${report.heightInches ?? formatInches(report.heightEmu)} in（${report.aspect || '宽高比未知'}）`
    : '尺寸未知'
  const types = summarizeChartTypes(charts)
  lines.push(`页数：${report.slides ?? 0}；尺寸：${sizeText}；原生图表：${charts.length} 个${types ? `（${types}）` : ''}。`)

  if (report.ok === true) {
    if (report.complete === false) {
      lines.push(`结果：未发现空标题占位符、文本框重叠、页数/尺寸等硬问题，但预检未完整覆盖（不能视为完全通过；见下提醒）。`)
    } else {
      lines.push(`结果：通过——未发现空标题占位符、文本框重叠、页数/尺寸等硬问题${warnings.length ? `（另有 ${warnings.length} 条提醒）` : ''}。`)
    }
  } else {
    lines.push(`结果：未通过——${issues.length} 项硬问题${report.complete === false || report.issuesTruncated ? '（预检未完整覆盖）' : ''}：`)
    issues.slice(0, maxIssues).forEach((item, index) => {
      lines.push(`${index + 1}. [${item.code || 'issue'}] ${item.message || ''}`)
    })
    if (issues.length > maxIssues) lines.push(`…另有 ${issues.length - maxIssues} 项未列出。`)
  }

  if (warnings.length) {
    lines.push('提醒（不单独判失败，需人工/渲染核对）：')
    warnings.slice(0, maxWarnings).forEach((item, index) => {
      lines.push(`${index + 1}. [${item.code || 'warning'}] ${item.message || ''}`)
    })
    if (warnings.length > maxWarnings) lines.push(`…另有 ${warnings.length - maxWarnings} 条提醒未列出。`)
  }

  if (report.complete === false) lines.push('注意：预检未完整覆盖全部幻灯片/形状（见上），不能当作“已全部检查通过”。')
  lines.push('边界：只检查 OOXML 形状坐标、占位符继承、页数与尺寸；数据标签/类别标签互压、字体缺字、文字溢出等仍须实际渲染核对。未实际渲染前不要声称“已预览无重叠”。')

  let text = lines.join('\n')
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n…（预检摘要过长，已截断）`
  return text
}
