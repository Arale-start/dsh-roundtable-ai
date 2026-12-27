// Pure link helpers for the native panel.
//
// Everything in this module is framework-free and side-effect friendly: the
// Markdown renderer uses `tokenizeInline` to turn URLs and file paths into
// clickable anchors, the preview sidebar uses `resolveLinkTarget` to map a
// clicked path into a `{ scope, path }` pair, and the "对话中的链接" section
// uses `collectSessionLinks` to extract links from a session's rounds.
//
// No DOM, no React, no Node APIs: safe to import from the browser bundle and
// from node:test.

const WINDOWS_ABS = /^[A-Za-z]:[\\/]/u
const UNC_ABS = /^\\\\/u
const POSIX_ABS = /^\/(?!\/)/u
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u

// Keep these lists aligned with the host's /workspace/preview families:
// HTML (.html/.htm), PDF, Office (doc/docx/xls/xlsx/ppt/pptx/odt/ods/odp) and
// the image MIME map. Everything else goes through /workspace/file (text JSON
// or binary metadata) exactly like the old artifact drawer did.
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'])
const PDF_EXTENSIONS = new Set(['pdf'])
const OFFICE_EXTENSIONS = new Set([
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
])
const HTML_EXTENSIONS = new Set(['html', 'htm'])
const BARE_FILE_EXTENSIONS = new Set([
  'html', 'htm', 'xhtml', 'xlsx', 'xls', 'docx', 'doc', 'pptx', 'ppt', 'pdf',
  'csv', 'tsv', 'md', 'markdown', 'txt', 'log', 'json', 'jsonc', 'xml', 'yaml', 'yml',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif',
  'zip', 'gz', 'tar', '7z', 'rar', 'mp3', 'wav', 'mp4', 'mov', 'webm',
  'py', 'sh', 'ps1', 'bat', 'cmd', 'sql', 'tex', 'ttf', 'otf', 'woff', 'woff2',
])
const KNOWN_EXTENSIONS = new Set([
  ...BARE_FILE_EXTENSIONS,
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'css', 'scss', 'sass', 'less',
  'go', 'rs', 'java', 'kt', 'kts', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'cs', 'rb', 'php',
  'lua', 'swift', 'dart', 'r', 'pl', 'diff', 'patch', 'lock', 'bin', 'exe', 'dll', 'wasm',
])

// Characters that end an unquoted bare path/URL in prose. We deliberately stop
// at CJK punctuation and ASCII , ; : ! ? and at closing brackets so a sentence
// like "见 C:\out\报告.xlsx，谢谢" yields just the path.
const PATH_BODY = '[^\\s<>"\'`|?*,;:!？，。；：！、（）【】「」《》“”‘’)\\]\\u0000-\\u001f]'
const GENERIC_PATH_RE = new RegExp(`^(?:${PATH_BODY}|…)+`, 'u')
const WINDOWS_PATH_RE = new RegExp(`^(?:[A-Za-z]:[\\\\/]|\\\\\\\\)(?:${PATH_BODY}|…)+`, 'u')
const URL_RE = /^https?:\/\/[^\s<>"'`，。；：！？、（）【】「」《》“”‘’]+/iu
const FILE_URL_RE = /^file:\/\/[^\s<>"'`，。；：！？、（）【】「」《》“”‘’]+/iu

function isEllipsisSegment(part) {
  return part === '…' || /^\.{3,}$/u.test(part)
}

function hasEllipsis(value) {
  return /(?:^|[\\/])(?:\.{3,}|…)(?:[\\/]|$)/u.test(String(value || ''))
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Lowercase extension without the dot ('' when there is none). */
export function fileExtensionOf(name) {
  const base = basenameOf(name)
  const index = base.lastIndexOf('.')
  if (index <= 0 || index === base.length - 1) return ''
  return base.slice(index + 1).toLowerCase()
}

export function basenameOf(value) {
  const normalized = String(value || '').replace(/[\\/]+$/u, '')
  const parts = normalized.split(/[\\/]+/u)
  return parts[parts.length - 1] || ''
}

/** The containing directory of a forward/back-slash relative path. */
export function parentDirectoryOf(value) {
  const normalized = String(value || '').replace(/\\/gu, '/').replace(/\/+$/u, '')
  const index = normalized.lastIndexOf('/')
  return index < 0 ? '' : normalized.slice(0, index)
}

/** True when a target most likely names a directory rather than a file. */
export function looksLikeDirectoryPath(value) {
  const text = String(value || '').trim()
  if (!text) return true
  if (/[\\/]$/u.test(text)) return true
  return !fileExtensionOf(text)
}

/** Classify a filename into the preview family the sidebar renders. */
export function previewKindForName(name) {
  const ext = fileExtensionOf(name)
  if (HTML_EXTENSIONS.has(ext)) return 'html'
  if (PDF_EXTENSIONS.has(ext)) return 'pdf'
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (OFFICE_EXTENSIONS.has(ext)) return 'office'
  return 'other'
}

/** `file:///C:/Users/a%20b/x.html` -> `C:/Users/a b/x.html`; UNC stays UNC. */
export function fileUrlToPath(value) {
  const raw = String(value || '').trim()
  if (!/^file:\/\//iu.test(raw)) return raw
  let rest = raw.replace(/^file:\/\//iu, '')
  if (/^localhost\//iu.test(rest)) rest = rest.slice('localhost/'.length)
  if (/^[A-Za-z]:[\\/]/u.test(rest)) return safeDecode(rest)
  if (!rest.startsWith('/')) {
    return `\\\\${safeDecode(rest).replace(/\//gu, '\\')}`
  }
  let pathPart = rest.replace(/^\/+/u, '')
  pathPart = safeDecode(pathPart)
  if (/^[A-Za-z]:[\\/]/u.test(pathPart)) return pathPart
  if (/^[A-Za-z]:$/u.test(pathPart)) return `${pathPart}/`
  return `/${pathPart}`
}

function trimBarePunctuation(value) {
  let text = String(value || '')
  for (let pass = 0; pass < 8; pass += 1) {
    const before = text
    text = text.replace(/[.,;:!?]+$/u, '')
    text = text.replace(/[，。；：！？、]+$/u, '')
    const pairs = [['(', ')'], ['[', ']'], ['{', '}']]
    for (const [open, close] of pairs) {
      if (!text.endsWith(close)) continue
      const opens = text.split(open).length - 1
      const closes = text.split(close).length - 1
      if (closes > opens) {
        text = text.slice(0, -1)
        break
      }
    }
    if (text === before) break
  }
  return text
}

function knownExtension(lastSegment) {
  const last = String(lastSegment || '')
  const index = last.lastIndexOf('.')
  if (index <= 0 || index === last.length - 1) return false
  return KNOWN_EXTENSIONS.has(last.slice(index + 1).toLowerCase())
}

function isBareKnownFile(value) {
  const text = String(value || '').trim()
  if (!text || /[\\/]/u.test(text)) return false
  const index = text.lastIndexOf('.')
  if (index <= 0 || index === text.length - 1) return false
  return BARE_FILE_EXTENSIONS.has(text.slice(index + 1).toLowerCase())
}

/**
 * True for a syntax candidate that looks like a file path (bare or in
 * Markdown/code). It does not check whether the file exists or sits inside a
 * workspace root; `resolveLinkTarget` does that.
 */
export function looksLikePathToken(value) {
  const text = String(value || '').trim()
  if (!text || /\s/u.test(text)) return false
  if (WINDOWS_ABS.test(text) || UNC_ABS.test(text)) return true
  if (POSIX_ABS.test(text)) {
    const parts = text.split('/').filter(Boolean)
    // A prose slash like "无乱码/溢出/重叠" is not a file. Require either a
    // known extension on the last segment or an explicit directory slash.
    if (parts.length >= 2) return knownExtension(parts[parts.length - 1]) || /\/$/u.test(text)
    return Boolean(parts.length) && (knownExtension(parts[0]) || /\/$/u.test(text))
  }
  if (hasEllipsis(text)) {
    const clean = text.split(/[\\/]+/u).filter((part) => part && !isEllipsisSegment(part))
    if (!clean.length) return false
    const last = clean[clean.length - 1]
    return knownExtension(last) || /[\\/]$/u.test(text) || text.includes('/') || text.includes('\\')
  }
  const hasSlash = /[\\/]/u.test(text)
  if (hasSlash) {
    if (text.startsWith('//')) return false
    if (/^\.{1,2}[\\/]/u.test(text)) return true
    if (/^roundtable[\\/]/iu.test(text)) return true
    if (/[\\/]$/u.test(text)) return true
    const parts = text.split(/[\\/]+/u).filter(Boolean)
    return Boolean(parts.length) && knownExtension(parts[parts.length - 1])
  }
  return isBareKnownFile(text)
}

function looksLikePathTarget(value) {
  const text = String(value || '').trim()
  if (!text || /[\r\n]/u.test(text)) return false
  if (/^file:\/\//iu.test(text)) return true
  if (SCHEME.test(text) && !WINDOWS_ABS.test(text)) return false
  if (WINDOWS_ABS.test(text) || UNC_ABS.test(text)) return true
  if (POSIX_ABS.test(text)) return looksLikePathToken(text)
  if (hasEllipsis(text) && /[\\/]/u.test(text)) return true
  if (/\s/u.test(text)) return false
  return looksLikePathToken(text)
}

export function isHttpUrl(value) {
  return /^https?:\/\//iu.test(String(value || '').trim())
}

/**
 * Turn one raw target (from a Markdown link, inline code or a bare match) into
 * a simple `{ kind: 'url' | 'file' | 'unknown' }` classification.
 */
export function classifyLinkTarget(raw) {
  const value = String(raw || '').trim().replace(/^<|>$/gu, '')
  if (!value) return { kind: 'unknown', ok: false, raw: value }
  if (isHttpUrl(value)) return { kind: 'url', ok: true, raw: value, url: value }
  if (/^file:\/\//iu.test(value)) return { kind: 'file', ok: true, raw: value, fileUrl: true }
  if (SCHEME.test(value) && !WINDOWS_ABS.test(value)) return { kind: 'unknown', ok: false, raw: value }
  if (looksLikePathTarget(value)) return { kind: 'file', ok: true, raw: value }
  return { kind: 'unknown', ok: false, raw: value }
}

/* ------------------------------------------------------------------ paths */

function normalizeRoot(value) {
  let root = String(value || '').trim()
  if (!root) return ''
  root = root.replace(/\\/gu, '/').replace(/\/+$/u, '')
  if (/^[A-Za-z]:$/u.test(root)) root = `${root}/`
  return root
}

function rootPartsOf(root) {
  return normalizeRoot(root).split('/').filter(Boolean)
}

function partsOfPath(value) {
  return String(value || '').replace(/\\/gu, '/').split('/').filter(Boolean)
}

function isWindowsLike(value) {
  const text = String(value || '')
  return WINDOWS_ABS.test(text) || UNC_ABS.test(text)
}

function segmentEquals(left, right, insensitive) {
  if (insensitive) return left.toLowerCase() === right.toLowerCase()
  return left === right
}

function segmentsEqual(left, right, insensitive) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (!segmentEquals(left[index], right[index], insensitive)) return false
  }
  return true
}

function relativeUnderRoot(root, candidateParts, rootParts) {
  const insensitive = isWindowsLike(root) || isWindowsLike(candidateParts[0] || '')
  if (candidateParts.length < rootParts.length) return null
  for (let index = 0; index < rootParts.length; index += 1) {
    if (!segmentEquals(candidateParts[index], rootParts[index], insensitive)) return null
  }
  return candidateParts.slice(rootParts.length).join('/')
}

function relativeWithEllipsis(root, candidateParts, rootParts) {
  const clean = candidateParts.filter((part) => part && !isEllipsisSegment(part) && part !== '.')
  if (!clean.length) return null
  const insensitive = isWindowsLike(root) || isWindowsLike(clean[0] || '')
  // 1. The link repeats the tail of the root after the ellipsis; find the
  //    longest root suffix that occurs in the link, with the part before it
  //    matching the root's prefix (the ellipsis hides the middle).
  const maxK = Math.min(rootParts.length, clean.length)
  for (let k = maxK; k >= 1; k -= 1) {
    const suffix = rootParts.slice(rootParts.length - k)
    const rootBefore = rootParts.slice(0, rootParts.length - k)
    for (let index = 0; index + k <= clean.length; index += 1) {
      if (!segmentsEqual(clean.slice(index, index + k), suffix, insensitive)) continue
      const before = clean.slice(0, index)
      if (before.length > rootBefore.length) continue
      if (!segmentsEqual(before, rootBefore.slice(0, before.length), insensitive)) continue
      return clean.slice(index + k).join('/')
    }
  }
  // 2. The link spells out the whole root prefix and only the end is elided.
  if (clean.length >= rootParts.length && segmentsEqual(clean.slice(0, rootParts.length), rootParts, insensitive)) {
    return clean.slice(rootParts.length).join('/')
  }
  return null
}

function joinAbsolute(root, relative) {
  const rawRoot = String(root || '')
  const parts = String(relative || '').split('/').filter(Boolean)
  if (!rawRoot) return parts.join('/')
  if (!parts.length) return rawRoot
  if (rawRoot === '/' || rawRoot === '\\') return `/${parts.join('/')}`
  if (isWindowsLike(rawRoot)) {
    const base = rawRoot.replace(/[\\/]+$/u, '').replace(/\//gu, '\\')
    return `${base}\\${parts.join('\\')}`
  }
  const base = rawRoot.replace(/[\\/]+$/u, '')
  const sep = isWindowsLike(rawRoot) ? '\\' : '/'
  return `${base}${sep}${parts.join(sep)}`
}

function collectRoots(options, kind) {
  const list = []
  const push = (value) => {
    const root = normalizeRoot(value)
    if (root && !list.includes(root)) list.push(root)
  }
  if (kind === 'session') {
    push(options.sessionWorkspace)
    push(options.sessionRoot)
    for (const extra of (Array.isArray(options.extraSessionRoots) ? options.extraSessionRoots : [])) push(extra)
    if (!list.length) {
      const workspace = normalizeRoot(options.workspace)
      const sessionId = String(options.sessionId || '').trim()
      if (workspace && sessionId) push(`${workspace}/roundtable/${sessionId}`)
    }
  } else {
    push(options.workspace)
    push(options.workspaceRoot)
    for (const extra of (Array.isArray(options.extraWorkspaceRoots) ? options.extraWorkspaceRoots : [])) push(extra)
  }
  return list
}

function fileResult(raw, scope, root, relative, extra = {}) {
  return {
    kind: 'file',
    ok: true,
    raw,
    scope,
    root,
    path: relative,
    absolute: joinAbsolute(root, relative),
    ...extra,
  }
}

/**
 * Resolve a clicked file path into `{ scope, path }` for `/workspace/preview`.
 *
 * Rules (matching the task-7 contract):
 *   - absolute path inside the session workspace -> session scope, relative;
 *   - absolute path inside the Harness workspace -> root scope, relative;
 *   - relative path -> session scope by default;
 *   - `...` / `…` segments are matched against the known roots;
 *   - anything outside both roots (or a `..` escape) is an error, not a silent
 *     drop, so the preview pane can show why it did not open.
 *
 * @param {string} rawPath
 * @param {{ sessionWorkspace?: string, workspace?: string, sessionId?: string,
 *   sessionRoot?: string, workspaceRoot?: string,
 *   extraSessionRoots?: string[], extraWorkspaceRoots?: string[],
 *   fileHints?: Record<string, string> }} [options]
 */
export function resolveFileTarget(rawPath, options = {}) {
  const raw = String(rawPath || '').trim().replace(/^<|>$/gu, '')
  if (!raw) return { kind: 'file', ok: false, raw, error: '文件路径为空' }
  const sessionRoots = collectRoots(options, 'session')
  const workspaceRoots = collectRoots(options, 'workspace')
  const sessionWorkspace = sessionRoots[0] || ''
  const workspace = workspaceRoots[0] || ''
  const fromFileUrl = /^file:\/\//iu.test(raw)
  const pathText = fromFileUrl ? fileUrlToPath(raw) : raw
  if (!pathText.trim()) return { kind: 'file', ok: false, raw, error: '文件路径为空' }

  const parts = partsOfPath(pathText)
  if (!parts.length) return { kind: 'file', ok: false, raw, error: '文件路径无效' }
  const absoluteLike = WINDOWS_ABS.test(pathText) || UNC_ABS.test(pathText) || POSIX_ABS.test(pathText)
  const ellipsis = parts.some(isEllipsisSegment)

  if (ellipsis) {
    for (const root of sessionRoots) {
      const relative = relativeWithEllipsis(root, parts, rootPartsOf(root))
      if (relative !== null) return fileResult(raw, 'session', root, relative, { hadEllipsis: true, fromFileUrl })
    }
    for (const root of workspaceRoots) {
      const relative = relativeWithEllipsis(root, parts, rootPartsOf(root))
      if (relative !== null) return fileResult(raw, 'root', root, relative, { hadEllipsis: true, fromFileUrl })
    }
    // Leading ellipsis with an unknown directory prefix: treat the remainder
    // as session-relative, then as workspace-relative (`roundtable/...`).
    const clean = parts.filter((part) => part && !isEllipsisSegment(part) && part !== '.')
    const leading = isEllipsisSegment(parts[0])
    if (leading && clean.length) {
      const normalized = clean.join('/')
      if (sessionWorkspace && !/^[A-Za-z]:$/u.test(clean[0])) {
        return fileResult(raw, 'session', sessionWorkspace, normalized, { hadEllipsis: true, fromFileUrl })
      }
      if (workspace) {
        return fileResult(raw, 'root', workspace, normalized, { hadEllipsis: true, fromFileUrl })
      }
    }
    // `C:\...\file` keeps the drive but hides the rest of the root.
    if (/^[A-Za-z]:$/u.test(clean[0] || '')) {
      const drive = clean[0].toLowerCase()
      const rest = clean.slice(1).join('/')
      const sessionMatch = sessionRoots.find((root) => root.toLowerCase().startsWith(`${drive}/`))
      if (sessionMatch && rest) return fileResult(raw, 'session', sessionMatch, rest, { hadEllipsis: true, fromFileUrl })
      const workspaceMatch = workspaceRoots.find((root) => root.toLowerCase().startsWith(`${drive}/`))
      if (workspaceMatch && rest) return fileResult(raw, 'root', workspaceMatch, rest, { hadEllipsis: true, fromFileUrl })
    }
    return { kind: 'file', ok: false, raw, error: `无法解析带省略号的路径：${raw}` }
  }

  if (absoluteLike) {
    for (const root of sessionRoots) {
      const relative = relativeUnderRoot(root, parts, rootPartsOf(root))
      if (relative !== null) return fileResult(raw, 'session', root, relative, { fromFileUrl })
    }
    for (const root of workspaceRoots) {
      const relative = relativeUnderRoot(root, parts, rootPartsOf(root))
      if (relative !== null) return fileResult(raw, 'root', root, relative, { fromFileUrl })
    }
    return { kind: 'file', ok: false, raw, error: `路径不在当前会话或工作区内：${raw}` }
  }

  // Relative path: default to the session workspace.
  if (/^[A-Za-z]:/u.test(pathText) && !absoluteLike) {
    return { kind: 'file', ok: false, raw, error: `无法解析路径：${raw}` }
  }
  if (parts.some((part) => part === '..')) {
    return { kind: 'file', ok: false, raw, error: `相对路径不能越出当前会话工作区：${raw}` }
  }
  if (!sessionWorkspace) {
    return { kind: 'file', ok: false, raw, error: '当前会话工作区不可用，无法打开相对路径' }
  }
  const relative = parts.filter((part) => part !== '.').join('/')
  if (!relative) return { kind: 'file', ok: false, raw, error: '文件路径为空' }
  // A lead's short filename ("deck.pptx") frequently stands for a worker's
  // real relative path ("output/deck.pptx"). Use a unique basename hint from
  // the current round's accepted task outputs before falling back to the
  // session root, so inline links, the link drawer and cards agree.
  const hint = !parentDirectoryOf(relative) && options.fileHints && typeof options.fileHints === 'object'
    ? String(options.fileHints[basenameOf(relative).toLowerCase()] || '')
    : ''
  return fileResult(raw, 'session', sessionWorkspace, hint || relative, { fromFileUrl, hinted: Boolean(hint) })
}

/**
 * Resolve any raw target (URL, file URL, absolute/relative/ellipsis path).
 */
export function resolveLinkTarget(raw, options = {}) {
  const value = String(raw || '').trim().replace(/^<|>$/gu, '')
  if (!value) return { kind: 'unknown', ok: false, raw: value }
  if (isHttpUrl(value)) return { kind: 'url', ok: true, raw: value, url: value }
  if (/^file:\/\//iu.test(value)) {
    const resolved = resolveFileTarget(value, options)
    return { ...resolved, raw: value, fromFileUrl: true }
  }
  if (SCHEME.test(value) && !WINDOWS_ABS.test(value)) return { kind: 'unknown', ok: false, raw: value }
  return resolveFileTarget(value, options)
}

/** Parent directory + scope for a resolved file target (used to load the list). */
export function parentTargetOf(resolved) {
  if (!resolved || resolved.kind !== 'file' || !resolved.ok) return null
  const path = String(resolved.path || '')
  if (!path) return { scope: resolved.scope, path: '', directory: true }
  const parent = parentDirectoryOf(path)
  return { scope: resolved.scope, path: parent, directory: parent === path }
}

/* --------------------------------------------------------------- tokenizing */

function isBoundaryBefore(source, index) {
  if (index <= 0) return true
  const prev = source[index - 1]
  return !/[A-Za-z0-9_./\\-]/u.test(prev)
}

function linkToken(sourceKind, label, target, raw) {
  const value = String(target || '').trim()
  if (!value) return null
  if (isHttpUrl(value)) {
    return { type: 'link', source: sourceKind, kind: 'url', target: value, label: label || value, raw: raw || value }
  }
  if (/^file:\/\//iu.test(value)) {
    return { type: 'link', source: sourceKind, kind: 'file', target: value, label: label || value, raw: raw || value }
  }
  if (SCHEME.test(value) && !WINDOWS_ABS.test(value)) {
    return { type: 'link', source: sourceKind, kind: 'unknown', target: value, label: label || value, raw: raw || value }
  }
  if (sourceKind === 'markdown' || sourceKind === 'image') {
    // Markdown links are explicit: any non-scheme, non-anchor target is a file,
    // even with spaces or no extension (e.g. `[说明](docs/readme)`).
    if (!value.startsWith('#')) {
      return { type: 'link', source: sourceKind, kind: 'file', target: value, label: label || value, raw: raw || value }
    }
    return { type: 'link', source: sourceKind, kind: 'unknown', target: value, label: label || value, raw: raw || value }
  }
  if (looksLikePathTarget(value)) {
    return { type: 'link', source: sourceKind, kind: 'file', target: value, label: label || value, raw: raw || value }
  }
  return null
}

function matchMarkdownLink(source, start, image) {
  const bracket = image ? start + 1 : start
  if (source[bracket] !== '[') return null
  let close = -1
  for (let index = bracket + 1; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === ']') {
      close = index
      break
    }
    if (char === '\n') break
  }
  if (close < 0 || source[close + 1] !== '(') return null
  let depth = 0
  let end = -1
  for (let index = close + 2; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\n') break
    if (char === '(') depth += 1
    else if (char === ')') {
      if (depth === 0) {
        end = index
        break
      }
      depth -= 1
    }
  }
  if (end < 0) return null
  let target = source.slice(close + 2, end).trim()
  if (!target) return null
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim()
  } else {
    const titled = /^(\S+)\s+["'][^"']*["']$/u.exec(target)
    if (titled) target = titled[1]
  }
  if (!target) return null
  const rawLabel = source.slice(bracket + 1, close).trim()
  const label = rawLabel || target
  const raw = source.slice(start, end + 1)
  const token = linkToken(image ? 'image' : 'markdown', label, target, raw)
  if (!token || token.kind === 'unknown') {
    return { end: end + 1, token: { type: 'text', text: image ? label : (label || target) } }
  }
  return { end: end + 1, token }
}

function matchCodeLink(inner) {
  const value = String(inner || '').trim()
  if (!value || /[\r\n]/u.test(value)) return null
  if (isHttpUrl(value)) return linkToken('code', value, value, '`' + inner + '`')
  if (/^file:\/\//iu.test(value)) return linkToken('code', value, value, '`' + inner + '`')
  if (looksLikePathTarget(value)) return linkToken('code', value, value, '`' + inner + '`')
  return null
}

function matchBareLink(source, index) {
  const rest = source.slice(index)
  // 1. http(s) URL
  if (/^https?:\/\//iu.test(rest)) {
    const match = URL_RE.exec(rest)
    if (match) {
      const raw = trimBarePunctuation(match[0])
      if (/^https?:\/\/[^/?#]+/iu.test(raw)) {
        return { end: index + raw.length, token: linkToken('url', raw, raw, raw) }
      }
    }
  }
  // 2. file:/// URL
  if (/^file:\/\//iu.test(rest)) {
    const match = FILE_URL_RE.exec(rest)
    if (match) {
      const raw = trimBarePunctuation(match[0])
      if (/^file:\/\/./iu.test(raw)) {
        return { end: index + raw.length, token: linkToken('file', raw, raw, raw) }
      }
    }
  }
  // 3. Windows absolute path / UNC path
  if (WINDOWS_ABS.test(rest) || UNC_ABS.test(rest)) {
    const match = WINDOWS_PATH_RE.exec(rest)
    if (match) {
      const raw = trimBarePunctuation(match[0])
      if (raw.length > 2) {
        return { end: index + raw.length, token: linkToken('file', raw, raw, raw) }
      }
    }
  }
  // 4. generic relative / ellipsis / POSIX path
  const generic = GENERIC_PATH_RE.exec(rest)
  if (generic) {
    const raw = trimBarePunctuation(generic[0])
    if (raw && looksLikePathToken(raw)) {
      return { end: index + raw.length, token: linkToken('file', raw, raw, raw) }
    }
  }
  return null
}

function countTicks(source, index) {
  let ticks = 0
  while (source[index + ticks] === '`') ticks += 1
  return ticks
}

/**
 * Split one line of Markdown-ish inline text into plain/bold/code/link tokens.
 *
 *   - `**bold**` becomes `{ type: 'bold', children: [...] }` (links inside
 *     bold text stay clickable);
 *   - inline code that is a URL or file path becomes a `code` link token;
 *   - `[label](target)` and `![alt](target)` become link tokens;
 *   - bare http(s)/file:/// URLs and file paths become link tokens;
 *   - unsupported schemes (`javascript:`, `mailto:`, `#anchor`) stay text.
 *
 * @param {string} text
 * @returns {Array<object>}
 */
export function tokenizeInline(text) {
  const source = typeof text === 'string' ? text : String(text ?? '')
  const tokens = []
  let plain = ''
  const flush = () => {
    if (plain) {
      tokens.push({ type: 'text', text: plain })
      plain = ''
    }
  }
  let index = 0
  while (index < source.length) {
    const char = source[index]
    // Bold: **...**
    if (char === '*' && source[index + 1] === '*') {
      const end = source.indexOf('**', index + 2)
      if (end > index + 2 && source.slice(index + 2, end).trim()) {
        flush()
        const inner = source.slice(index + 2, end)
        tokens.push({ type: 'bold', raw: source.slice(index, end + 2), children: tokenizeInline(inner) })
        index = end + 2
        continue
      }
    }
    // Inline code: `...` or ``...``
    if (char === '`') {
      const ticks = countTicks(source, index)
      const fence = '`'.repeat(ticks)
      const end = source.indexOf(fence, index + ticks)
      if (end > index + ticks) {
        flush()
        const inner = source.slice(index + ticks, end)
        const codeLink = matchCodeLink(inner)
        if (codeLink) tokens.push(codeLink)
        else tokens.push({ type: 'code', text: inner, raw: source.slice(index, end + ticks) })
        index = end + ticks
        continue
      }
    }
    // Markdown image / link
    if (char === '!' && source[index + 1] === '[') {
      const matched = matchMarkdownLink(source, index, true)
      if (matched) {
        flush()
        tokens.push(matched.token)
        index = matched.end
        continue
      }
    }
    if (char === '[') {
      const matched = matchMarkdownLink(source, index, false)
      if (matched) {
        flush()
        tokens.push(matched.token)
        index = matched.end
        continue
      }
    }
    // Autolink: <https://...> / <file:///...>
    if (char === '<') {
      const close = source.indexOf('>', index + 1)
      if (close > index + 1) {
        const inner = source.slice(index + 1, close).trim()
        if (/^(?:https?:\/\/|file:\/\/)/iu.test(inner) && !/\s/u.test(inner)) {
          flush()
          const token = linkToken('url', inner, inner, source.slice(index, close + 1))
          if (token) {
            tokens.push(token)
            index = close + 1
            continue
          }
        }
      }
    }
    // Bare URL / file URL / path at a word boundary
    if (isBoundaryBefore(source, index)) {
      const matched = matchBareLink(source, index)
      if (matched) {
        flush()
        tokens.push(matched.token)
        index = matched.end
        continue
      }
    }
    plain += char
    index += 1
  }
  flush()
  return tokens
}

function flattenLinkTokens(tokens, target = []) {
  for (const token of Array.isArray(tokens) ? tokens : []) {
    if (!token) continue
    if (token.type === 'link') target.push(token)
    else if (token.type === 'bold') flattenLinkTokens(token.children, target)
  }
  return target
}

/** All link tokens in one text, including links nested in bold. */
export function extractLinks(text) {
  return flattenLinkTokens(tokenizeInline(text))
}

/**
 * Collect deduplicated links from every visible surface of a session's rounds
 * (question, member answers, host summary, task outputs, project final),
 * newest round first. Unresolvable files are kept with `ok: false` so the UI
 * can still explain why they did not open.
 *
 * @param {any[]} rounds
 * @param {object} [options] same root options as `resolveLinkTarget`
 */
export function collectSessionLinks(rounds, options = {}) {
  const list = Array.isArray(rounds) ? rounds : []
  const seen = new Set()
  const result = []
  const add = (value, meta) => {
    if (typeof value !== 'string' || !value.trim()) return
    for (const token of extractLinks(value)) {
      const resolved = resolveLinkTarget(token.target, options)
      if (resolved.kind === 'unknown') continue
      const key = resolved.kind === 'url'
        ? `url:${resolved.url}`
        : (resolved.ok ? `file:${resolved.scope}:${resolved.path}` : `file:raw:${resolved.raw}`)
      if (seen.has(key)) continue
      seen.add(key)
      result.push({
        key,
        raw: token.target,
        label: token.label || token.target,
        kind: resolved.kind,
        source: token.source,
        ok: resolved.ok !== false,
        resolved,
        roundIndex: meta.roundIndex,
        speaker: meta.speaker || '',
      })
    }
  }
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const round = list[index]
    if (!round || typeof round !== 'object') continue
    add(round.content, { roundIndex: index, speaker: '你' })
    for (const answer of (Array.isArray(round.answers) ? round.answers : [])) {
      if (answer && typeof answer.text === 'string') {
        add(answer.text, { roundIndex: index, speaker: answer.label || '成员' })
      }
    }
    if (round.host && typeof round.host.text === 'string') {
      add(round.host.text, { roundIndex: index, speaker: round.host.label || '主持人' })
    }
    const project = round.project && typeof round.project === 'object' ? round.project : null
    if (project) {
      for (const task of (Array.isArray(project.tasks) ? project.tasks : [])) {
        if (task && typeof task.text === 'string' && task.verdict?.pass !== false) {
          add(task.text, { roundIndex: index, speaker: task.workerLabel || '成员' })
        }
      }
      if (project.final && typeof project.final.text === 'string') {
        add(project.final.text, { roundIndex: index, speaker: project.leadLabel || '主管' })
      }
    }
  }
  return result
}

/**
 * Learn `basename -> relative path` hints from accepted task outputs.
 * Only unambiguous names are kept; ambiguous or directory targets are skipped.
 */
export function collectFileHints(texts, options = {}) {
  const hints = {}
  const ambiguous = new Set()
  for (const text of (Array.isArray(texts) ? texts : [])) {
    for (const token of extractLinks(text || '')) {
      if (!token || token.kind !== 'file') continue
      const resolved = resolveLinkTarget(token.target, options)
      if (!resolved || resolved.kind !== 'file' || !resolved.ok) continue
      const relative = String(resolved.path || '')
      if (!relative || !parentDirectoryOf(relative)) continue
      const name = basenameOf(relative).toLowerCase()
      if (!name) continue
      if (hints[name] && hints[name] !== relative) ambiguous.add(name)
      else hints[name] = relative
    }
  }
  for (const name of ambiguous) delete hints[name]
  return hints
}

function resolvedFileLinksFromText(text, options, seen) {
  const files = []
  for (const token of extractLinks(text || '')) {
    if (!token || token.kind !== 'file') continue
    const resolved = resolveLinkTarget(token.target, options)
    if (!resolved || resolved.kind !== 'file' || !resolved.ok) continue
    // Deliverable cards only show files. A task may mention "build/" or a
    // folder while explaining how it worked; those are not deliverables.
    // "build/" is a working directory, not a deliverable. Keep extension-less
    // files (e.g. README or a Makefile) usable by only dropping explicit
    // directory targets here.
    if (/[\\/]$/u.test(String(token.target || ''))) continue
    const key = `${resolved.scope}:${resolved.path}`
    if (seen.has(key)) continue
    seen.add(key)
    files.push({ key, raw: token.target, label: token.label || token.target, resolved })
  }
  return files
}

/**
 * Pick the file cards shown for a project round.
 *
 * The lead's final answer often writes a short bare filename ("报告.pptx")
 * while the actual worker wrote it one directory deeper ("output/报告.pptx").
 * Resolving the final answer alone therefore points at a nonexistent path.
 * Merge the passed task outputs in as the source of truth for real paths:
 * a bare final filename that matches a task file by basename is replaced by
 * that task file, and passed task files not mentioned in the final answer are
 * still offered as deliverables.
 *
 * Failed tasks are deliberately not passed here; their broken artifacts must
 * not be presented as ready deliverables. The final answer may still mention
 * one explicitly, in which case the final-answer link is kept as-is.
 *
 * @param {{ finalText?: string, taskTexts?: string[] }} source
 * @param {object} [options] same root options as `resolveLinkTarget`
 */
export function collectDeliverableFiles(source = {}, options = {}) {
  const finalFiles = resolvedFileLinksFromText(source.finalText || '', options, new Set())
  const taskFiles = resolvedFileLinksFromText(
    (Array.isArray(source.taskTexts) ? source.taskTexts : []).join('\n'),
    options,
    new Set(),
  )
  // 0.2.19: a failed/unaccepted task must not become a deliverable card just
  // because the final answer mentions its path. Accepted task files win if a
  // basename ever collides.
  const rejectedFiles = resolvedFileLinksFromText(
    (Array.isArray(source.rejectedTaskTexts) ? source.rejectedTaskTexts : []).join('\n'),
    options,
    new Set(),
  )
  const acceptedNames = new Set(taskFiles.map((file) => basenameOf(file.resolved.path).toLowerCase()).filter(Boolean))
  const rejectedNames = new Set(rejectedFiles.map((file) => basenameOf(file.resolved.path).toLowerCase()).filter(Boolean))
  const taskByBasename = new Map()
  for (const file of taskFiles) {
    const name = basenameOf(file.resolved.path).toLowerCase()
    if (!name) continue
    if (!taskByBasename.has(name)) taskByBasename.set(name, [])
    taskByBasename.get(name).push(file)
  }
  const chosen = []
  const seen = new Set()
  const add = (file) => {
    if (!file || seen.has(file.key)) return
    seen.add(file.key)
    chosen.push({
      ...file,
      name: basenameOf(file.resolved.path) || file.raw || '文件',
      extension: fileExtensionOf(file.resolved.path) || '',
    })
  }
  for (const file of finalFiles) {
    const name = basenameOf(file.resolved.path).toLowerCase()
    if (rejectedNames.has(name) && !acceptedNames.has(name)) continue
    const matches = taskByBasename.get(name) || []
    const bare = !parentDirectoryOf(file.resolved.path)
    // Only substitute when there is a single concrete candidate; an ambiguous
    // basename is better shown with the concrete task files alone. Keeping the
    // bare final link would add a dead card for a path that does not exist.
    if (bare && matches.length === 1) add(matches[0])
    else if (bare && matches.length > 1) {
      /* task files are appended below */
    } else add(file)
  }
  for (const file of taskFiles) add(file)
  return chosen
}
