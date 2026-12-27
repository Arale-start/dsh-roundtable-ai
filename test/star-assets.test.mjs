// 星图厅纯 UI 资源回归：24 个图标字形/独立 SVG、table.svg 空会话插画，
// 以及这些资源位于 app/public 并能由 /roundtable-ai 路由服务。
// 路由部分只做静态映射与存在性断言，不启动服务器。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import STAR_ICONS, { STAR_ICON_GLYPHS, STAR_ICON_NAMES } from '../app/public/icons.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PUBLIC_DIR = join(ROOT, 'app', 'public')
const ICON_DIR = join(PUBLIC_DIR, 'assets', 'icons')
const TABLE_SVG = join(PUBLIC_DIR, 'assets', 'table.svg')
const ICONS_MODULE = join(PUBLIC_DIR, 'icons.js')

// 样机 outputs/星图厅/icons.js 的字形快照。路径数据严格取此，防止资源漂移。
const EXPECTED_NAMES = [
  'logo', 'add', 'back', 'next', 'close', 'search', 'cards', 'team',
  'talk', 'gear', 'side', 'paper', 'attach', 'up', 'stop', 'folder',
  'flow', 'moon', 'tick', 'lock', 'chart', 'time', 'dots', 'trash',
]
const EXPECTED_GLYPHS = {
  logo: 'M12 2 22 8v8l-10 6-10-6V8zM2 8l10 6 10-6M12 14v8M7 5l10 6v8',
  add: 'M12 4v16M4 12h16',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  close: 'M5 5l14 14M19 5 5 19',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
  cards: 'M9 4h11v16H9ZM5 7 2 19l4 1M12 12l2.5-4 2.5 4-2.5 4Z',
  team: 'M8 7a4 4 0 1 1 8 0 4 4 0 1 1-8 0M4 21v-2a8 6 0 0 1 16 0v2M2 12l3-2M22 12l-3-2',
  talk: 'M20 16H9l-6 5V4h17ZM8 9h7M8 12h4',
  gear: 'M3 7h11m4 0h3M3 17h3m4 0h11M14 5h4v4h-4ZM6 15h4v4H6Z',
  side: 'M3 4h18v16H3ZM9 4v16',
  paper: 'M6 2h8l5 5v15H6ZM14 2v6h5M9 13h6M9 17h4',
  attach: 'M7 12l7-7q5-4 7 1 1 2-2 5l-8 8q-5 5-9-1-2-3 2-7l8-8M8 15l8-8',
  up: 'M5 11l7-7 7 7M12 4v16',
  stop: 'M6 6h12v12H6z',
  folder: 'M2 5h7l2 3h11v12H2zM2 11h20',
  flow: 'M10 2h4v4h-4ZM3 16h5v5H3ZM16 16h5v5h-5ZM12 6v5H5.5v5M12 11h6.5v5',
  moon: 'M20 15A9 9 0 1 1 9 3q-2 14 11 12Z',
  tick: 'M4 12l5 5L20 6',
  lock: 'M4 10h16v11H4ZM7 10V7a5 5 0 0 1 10 0v3M12 14v3',
  chart: 'M4 20V9m5 11V4m6 16v-8m5 8V7',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 6v6l4 2',
  dots: 'M5 12h.1M12 12h.1M19 12h.1',
  trash: 'M4 6h16M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7M14 10v7',
}

const PATH_COMMANDS = new Set('MmLlHhVvCcSsQqTtAaZz'.split(''))
const PATH_ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
const PATH_TOKEN = /[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g

/** 按命令参数个数校验 SVG path 语法（含隐式重复与 M 后续按 L 处理）。 */
function assertValidPathData(data, label = 'path') {
  assert.equal(typeof data, 'string', `${label}: path 数据必须是字符串`)
  assert.ok(data.length > 0, `${label}: path 数据不能为空`)
  assert.match(data, /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\-\s]+$/, `${label}: 含非法字符`)
  const tokens = data.match(PATH_TOKEN) || []
  const leftover = data.replace(PATH_TOKEN, '').replace(/[,\s]/g, '')
  assert.equal(leftover, '', `${label}: 存在无法解析的片段 ${JSON.stringify(leftover)}`)
  assert.ok(tokens.length > 0, `${label}: 缺少路径指令`)
  assert.match(tokens[0], /^[Mm]$/, `${label}: 路径必须从 M/m 开始`)

  let index = 0
  let command = null
  let drewSegment = false
  while (index < tokens.length) {
    const token = tokens[index]
    if (PATH_COMMANDS.has(token)) {
      command = token
      index += 1
    } else {
      assert.ok(command, `${label}: 数字 ${token} 前缺少路径指令`)
    }
    const upper = command.toUpperCase()
    const arity = PATH_ARITY[upper]
    assert.ok(arity !== undefined, `${label}: 未知指令 ${command}`)
    if (arity === 0) {
      // Z/z 不吃参数：后面只能跟指令或结束。
      assert.ok(tokens[index] === undefined || PATH_COMMANDS.has(tokens[index]),
        `${label}: 指令 ${command} 不接受参数，却遇到 ${tokens[index]}`)
      drewSegment = true
      continue
    }
    for (let arg = 0; arg < arity; arg += 1) {
      const value = tokens[index]
      assert.ok(value !== undefined && !PATH_COMMANDS.has(value),
        `${label}: 指令 ${command} 参数不足`)
      assert.ok(Number.isFinite(Number(value)), `${label}: 指令 ${command} 含非法数字 ${value}`)
      index += 1
    }
    if (upper !== 'M') drewSegment = true
    // SVG 规范：M/m 之后的额外坐标对分别按 L/l 处理。
    if (command === 'M') command = 'L'
    else if (command === 'm') command = 'l'
  }
  assert.ok(drewSegment, `${label}: 只有 move 指令，没有可绘制线段`)
}

function rootTag(svg, label = 'svg') {
  const match = svg.match(/<svg\b[^>]*>/)
  assert.ok(match, `${label}: 缺少 <svg> 根标签`)
  return match[0]
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`))
  return match ? match[1] : null
}

test('icons.js 导出 24 个图标字形与名称，与样机字形一致', () => {
  assert.equal(EXPECTED_NAMES.length, 24)
  assert.equal(Object.keys(EXPECTED_GLYPHS).length, 24)
  assert.equal(new Set(EXPECTED_NAMES).size, 24)
  assert.deepEqual([...STAR_ICON_NAMES], EXPECTED_NAMES, 'STAR_ICON_NAMES 内容或顺序不符')
  assert.deepEqual(Object.keys(STAR_ICON_GLYPHS), EXPECTED_NAMES, 'STAR_ICON_GLYPHS 键或顺序不符')
  assert.deepEqual(STAR_ICON_GLYPHS, EXPECTED_GLYPHS, '字形路径数据必须严格等于样机快照')
  assert.deepEqual(STAR_ICONS, STAR_ICON_GLYPHS, '默认导出应与 STAR_ICON_GLYPHS 一致')
  assert.ok(Object.isFrozen(STAR_ICON_GLYPHS), 'STAR_ICON_GLYPHS 应冻结，避免运行时被改')
  assert.ok(Object.isFrozen(STAR_ICON_NAMES), 'STAR_ICON_NAMES 应冻结')
})

test('app/public/assets/icons 下 24 个独立 SVG 文件齐全且无多余图标', async () => {
  const entries = await readdir(ICON_DIR, { withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort()
  const expected = EXPECTED_NAMES.map((name) => `icon-${name}.svg`).sort()
  assert.deepEqual(files, expected, 'icons 目录应恰好包含 24 个 icon-<name>.svg')
  assert.equal(entries.length, 24, 'icons 目录不应有子目录或多余文件')
  for (const name of EXPECTED_NAMES) {
    const info = await stat(join(ICON_DIR, `icon-${name}.svg`))
    assert.ok(info.isFile(), `icon-${name}.svg 应是文件`)
    assert.ok(info.size > 100, `icon-${name}.svg 内容过少（${info.size} 字节）`)
  }
})

for (const name of EXPECTED_NAMES) {
  test(`icon-${name}.svg：路径与 icons.js 一致，currentColor 与 24 网格属性正确`, async () => {
    const svg = await readFile(join(ICON_DIR, `icon-${name}.svg`), 'utf8')
    const trimmed = svg.trim()
    assert.ok(trimmed.startsWith('<svg '), `${name}: 应以 <svg 开头，可独立加载`)
    assert.ok(trimmed.endsWith('</svg>'), `${name}: 应以 </svg> 结束`)
    assert.equal((trimmed.match(/<svg\b/g) || []).length, 1, `${name}: 应只有一个 <svg>`)

    const root = rootTag(trimmed, name)
    assert.equal(attr(root, 'xmlns'), 'http://www.w3.org/2000/svg', `${name}: xmlns`)
    assert.equal(attr(root, 'viewBox'), '0 0 24 24', `${name}: viewBox`)
    assert.equal(attr(root, 'fill'), 'none', `${name}: fill 应为 none`)
    assert.equal(attr(root, 'stroke'), 'currentColor', `${name}: stroke 应为 currentColor`)
    assert.equal(attr(root, 'stroke-width'), name === 'dots' ? '3' : '1.7', `${name}: stroke-width`)
    assert.equal(attr(root, 'stroke-linecap'), 'round', `${name}: stroke-linecap`)
    assert.equal(attr(root, 'stroke-linejoin'), 'round', `${name}: stroke-linejoin`)

    // 只含 svg/path；不写死颜色、不内联样式、不引外链、不嵌脚本。
    const tags = [...trimmed.matchAll(/<\/?([a-zA-Z][\w:-]*)/g)].map((match) => match[1].toLowerCase())
    assert.deepEqual([...new Set(tags)].sort(), ['path', 'svg'], `${name}: 只能由 svg/path 组成`)
    assert.doesNotMatch(trimmed, /#[0-9a-fA-F]{3,8}\b/, `${name}: 不应写死颜色，应使用 currentColor`)
    assert.doesNotMatch(trimmed, /\b(?:style|class|href|xlink:href)="/, `${name}: 不应内联样式或外链`)
    assert.doesNotMatch(trimmed, /\son[a-z]+\s*=/i, `${name}: 不应带事件处理器`)

    const paths = [...trimmed.matchAll(/<path\b[^>]*\bd="([^"]*)"/g)]
    assert.equal(paths.length, 1, `${name}: 应只含一个 <path>`)
    assert.equal(paths[0][1], STAR_ICON_GLYPHS[name], `${name}: 文件路径必须等于 icons.js 字形`)
    assertValidPathData(paths[0][1], `icon-${name}.svg`)
  })
}

test('assets/table.svg 是可独立加载的 640×270 空会话插画', async () => {
  const info = await stat(TABLE_SVG)
  assert.ok(info.isFile(), 'table.svg 应是文件')
  assert.ok(info.size >= 1500, `table.svg 内容过少（${info.size} 字节）`)

  const svg = await readFile(TABLE_SVG, 'utf8')
  const trimmed = svg.trim()
  assert.ok(trimmed.startsWith('<svg '), 'table.svg 应以 <svg 开头')
  assert.ok(trimmed.endsWith('</svg>'), 'table.svg 应以 </svg> 结束')
  assert.equal((trimmed.match(/<svg\b/g) || []).length, 1, 'table.svg 应只有一个 <svg>')

  const root = rootTag(trimmed, 'table.svg')
  assert.equal(attr(root, 'xmlns'), 'http://www.w3.org/2000/svg', 'table.svg xmlns')
  assert.equal(attr(root, 'viewBox'), '0 0 640 270', 'table.svg viewBox 应为 0 0 640 270')

  // 插画内容：星轨 ellipse、星点 circle、星形 path、渐变 defs 与主色。
  assert.ok((trimmed.match(/<ellipse\b/g) || []).length >= 10, 'table.svg 应有星轨 ellipse')
  assert.ok((trimmed.match(/<circle\b/g) || []).length >= 10, 'table.svg 应有星点 circle')
  assert.ok((trimmed.match(/<path\b/g) || []).length >= 1, 'table.svg 应有星形 path')
  assert.ok((trimmed.match(/<defs\b/g) || []).length >= 1, 'table.svg 应有 defs')
  assert.ok((trimmed.match(/<linearGradient\b/g) || []).length >= 1, 'table.svg 应有渐变')
  for (const color of ['#719eff', '#3e5deb', '#fff4cc', '#e3b374', '#9eb2fa']) {
    assert.ok(trimmed.includes(color), `table.svg 应保留插画主色 ${color}`)
  }

  // 纯静态插画：不嵌脚本/外链，不依赖 currentColor，也不是 24 网格图标。
  assert.doesNotMatch(trimmed, /<script\b|<foreignObject\b|<image\b/i, 'table.svg 应是纯静态 SVG')
  assert.doesNotMatch(trimmed, /\son[a-z]+\s*=/i, 'table.svg 不应带事件处理器')
  assert.doesNotMatch(trimmed, /\b(?:href|xlink:href)="/, 'table.svg 不应引外链')
  assert.ok(!trimmed.includes('currentColor'), 'table.svg 是固定配色插画，不依赖 currentColor')
  assert.notEqual(attr(root, 'viewBox'), '0 0 24 24', 'table.svg 不应是 24 网格图标')
})

test('资源位于 app/public，可由 /roundtable-ai 路由服务（静态映射，不启动服务器）', async () => {
  const indexSource = await readFile(join(ROOT, 'index.js'), 'utf8')
  const serverSource = await readFile(join(ROOT, 'app', 'src', 'server.js'), 'utf8')

  // 1) 路由注册：/roundtable-ai/assets → loopback /assets；/roundtable-ai/shared → app/public 模块。
  assert.ok(
    indexSource.includes("const APP_PUBLIC_DIR = join(PLUGIN_ROOT, 'app', 'public')"),
    'APP_PUBLIC_DIR 应指向 app/public',
  )
  assert.ok(indexSource.includes("path: '/roundtable-ai/shared'"), '应注册 /roundtable-ai/shared 模块路由')
  assert.ok(indexSource.includes("['/roundtable-ai/api', '/api'],"), '应注册 /roundtable-ai/api 代理')
  assert.ok(indexSource.includes("['/roundtable-ai/assets', '/assets'],"), '应注册 /roundtable-ai/assets 代理')

  // shared 路由的真实路径守卫应放行 icons.js；从 index.js 源码里取出该正则验证。
  const guardMatch = indexSource.match(
    /!(\/\^\(\?:\[a-z0-9_\.-\]\+\\\.js\|assets\\\/\[a-z0-9_\.\/-\]\+\)\$\/i)\.test\(relative\)/,
  )
  assert.ok(guardMatch, '找不到 /roundtable-ai/shared 的相对路径校验')
  const literal = guardMatch[1]
  const slash = literal.lastIndexOf('/')
  const sharedGuard = new RegExp(literal.slice(1, slash), literal.slice(slash + 1))
  assert.equal(sharedGuard.test('icons.js'), true, 'shared 路由应能取到 icons.js')
  assert.equal(sharedGuard.test('assets/icons/icon-logo.svg'), true, 'shared 路由也允许 assets/* 路径')
  assert.equal(sharedGuard.test('../index.js'), false, 'shared 路由应拒绝越界路径')

  // 2) loopback 静态目录默认是 app/public，SVG 以 image/svg+xml 返回。
  assert.ok(
    serverSource.includes("new URL('../public/', import.meta.url)"),
    'loopback 静态目录默认应为 app/public',
  )
  assert.ok(serverSource.includes("'.svg': 'image/svg+xml'"), 'SVG 应返回 image/svg+xml')

  // 3) 按真实路由映射回 app/public 做存在性断言。
  const publicFileForUrl = (urlPath) => {
    let relativePath
    if (urlPath.startsWith('/roundtable-ai/assets/')) {
      // /roundtable-ai/assets → loopback /assets → app/public/assets
      relativePath = join('assets', urlPath.slice('/roundtable-ai/assets/'.length))
    } else if (urlPath.startsWith('/roundtable-ai/shared/')) {
      // /roundtable-ai/shared → app/public 根
      relativePath = urlPath.slice('/roundtable-ai/shared/'.length)
    } else {
      throw new Error(`未覆盖的路由前缀: ${urlPath}`)
    }
    const target = resolve(PUBLIC_DIR, relativePath)
    assert.ok(target.startsWith(PUBLIC_DIR + sep), `${urlPath} 映射后不应越出 app/public`)
    return target
  }
  const mustExist = async (urlPath) => {
    const target = publicFileForUrl(urlPath)
    const info = await stat(target)
    assert.ok(info.isFile(), `${urlPath} → ${relative(ROOT, target)} 应存在`)
    return target
  }

  for (const name of EXPECTED_NAMES) {
    const target = await mustExist(`/roundtable-ai/assets/icons/icon-${name}.svg`)
    assert.equal(target, join(ICON_DIR, `icon-${name}.svg`), `icon-${name}.svg 路由映射`)
  }
  assert.equal(await mustExist('/roundtable-ai/assets/table.svg'), TABLE_SVG, 'table.svg 路由映射')
  assert.equal(await mustExist('/roundtable-ai/shared/icons.js'), ICONS_MODULE, 'icons.js 模块路由映射')
})
