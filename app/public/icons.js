// 圆桌 ai · 星图厅图标字形（纯 UI 资源，无运行时依赖）。
//
// 24 个字形取自样机 outputs/星图厅/icons.js，路径数据逐字保留；与
// app/public/assets/icons/icon-<name>.svg 一一对应（SVG 由同一份路径生成）。
// 图标统一 viewBox="0 0 24 24"、fill="none"、stroke="currentColor"、
// stroke-linecap/stroke-linejoin="round"；stroke-width 除 dots 为 3 外均为 1.7。
//
// 原生面板模块通过 /roundtable-ai/shared/icons.js 引入本模块。
export const STAR_ICON_GLYPHS = Object.freeze({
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
})

/** 24 个图标名，顺序与 STAR_ICON_GLYPHS 的键顺序一致。 */
export const STAR_ICON_NAMES = Object.freeze([
  'logo', 'add', 'back', 'next', 'close', 'search', 'cards', 'team',
  'talk', 'gear', 'side', 'paper', 'attach', 'up', 'stop', 'folder',
  'flow', 'moon', 'tick', 'lock', 'chart', 'time', 'dots', 'trash',
])

// 默认导出即字形表：import STAR_ICONS from './icons.js' 后直接 STAR_ICONS.logo。
export default STAR_ICON_GLYPHS
