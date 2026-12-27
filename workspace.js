// 圆桌ai — P0 会话产物工作区（Host helpers + route handlers）.
//
// Every roundtable conversation gets its own artifact directory inside the
// hidden side Agent's workspace:
//
//   <base>/roundtable/<sessionId>
//
// where <base> is the side Agent's cwd (`workingDirectory.defaultDirectory`,
// currently C:\Users\Administrator\.dsh\profiles\desktop). `scope=root` lists
// the base itself so pre-existing projects such as godot_bridge_demo stay
// reachable without moving anything.
//
// Security model (all operations):
//   * sessionId must match /^[A-Za-z0-9_-]{1,80}$/ — it is a single path segment.
//   * Request paths are relative only: absolute paths, drive letters, `..`,
//     NTFS alternate streams (`:`) and reserved device names are rejected.
//   * The lexical target must stay inside the scope root (path.resolve check),
//     and the realpath of every existing target must stay inside the realpath
//     of the scope root, so symlinks/junctions cannot escape the workspace.
//   * Raw bytes are served for images, downloads and the preview route. Preview
//     serves HTML only under a sandboxing CSP (opaque origin), PDF/images as-is,
//     and Office files as PDF after conversion through DSH's optional officeKit;
//     every other text-like file is still returned as JSON so the DSH origin
//     never renders untrusted HTML from the ordinary read route.
//
// This module is intentionally free of Cordis/DSH imports so node:test can
// exercise it without a running Harness.

import { spawn } from 'node:child_process'
import { mkdir, open as openFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative as relativePath, resolve, sep } from 'node:path'

export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/
export const WORKSPACE_DIR_NAME = 'roundtable'

export const DEFAULT_LIMITS = Object.freeze({
  listEntries: 500,
  textBytes: 512 * 1024,
  imageBytes: 20 * 1024 * 1024,
  downloadBytes: 64 * 1024 * 1024,
  previewBytes: 32 * 1024 * 1024,
  officeBytes: 64 * 1024 * 1024,
})

const IMAGE_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
})

const TEXT_EXTENSIONS = new Set([
  '.txt', '.text', '.log', '.md', '.markdown', '.mdx', '.rst', '.adoc',
  '.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte', '.astro',
  '.css', '.scss', '.sass', '.less', '.html', '.htm', '.xml', '.xsl', '.xslt',
  '.csv', '.tsv', '.sql', '.graphql', '.gql', '.proto',
  '.sh', '.bash', '.zsh', '.bat', '.cmd', '.ps1', '.psd1', '.psm1',
  '.py', '.pyw', '.rb', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh',
  '.cs', '.vb', '.fs', '.fsx', '.lua', '.php', '.r', '.dart', '.swift', '.m', '.mm', '.pl', '.pm', '.asm', '.s',
  '.v', '.sv', '.vhd', '.vhdl', '.cmake', '.gradle', '.gd', '.tscn', '.tres', '.godot', '.import',
  '.glsl', '.hlsl', '.wgsl', '.frag', '.vert', '.gdshader', '.diff', '.patch', '.lock',
  '.tex', '.nfo', '.srt', '.vtt', '.reg', '.inf',
])

const BINARY_EXTENSIONS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.obj', '.a', '.lib', '.class', '.jar', '.war', '.wasm',
  '.pyc', '.pyo', '.node', '.zip', '.rar', '.7z', '.gz', '.tgz', '.bz2', '.xz', '.tar', '.zst',
  '.iso', '.dmg', '.img', '.vmdk', '.vdi', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.odt', '.ods', '.odp', '.bmp', '.ico', '.tiff', '.tif', '.psd', '.ai', '.eps', '.heic', '.avif',
  '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac', '.mp4', '.mov', '.avi', '.mkv', '.webm', '.wmv',
  '.sqlite', '.sqlite3', '.db', '.mdb', '.ttf', '.otf', '.woff', '.woff2', '.eot',
])

const MIME_BY_EXT = Object.freeze({
  ...IMAGE_MIME_BY_EXT,
  '.txt': 'text/plain',
  '.text': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.json': 'application/json',
  '.jsonc': 'application/json',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.rar': 'application/vnd.rar',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
})

const RESERVED_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

/** Extensions rendered inline as HTML; only ever served under `HTML_PREVIEW_CSP`. */
const HTML_PREVIEW_EXTENSIONS = new Set(['.html', '.htm'])

/**
 * Office extensions mapped to the extension passed to officeKit.convert (no dot).
 * doc/docx/xls/xlsx/ppt/pptx are OfficeKitRequest's declared union; odt/ods/odp
 * go through the same runtime convert path (LibreOffice reads `source.<ext>`)
 * even though the published type union does not list them yet.
 */
export const OFFICE_PREVIEW_EXTENSIONS = Object.freeze({
  '.doc': 'doc',
  '.docx': 'docx',
  '.xls': 'xls',
  '.xlsx': 'xlsx',
  '.ppt': 'ppt',
  '.pptx': 'pptx',
  '.odt': 'odt',
  '.ods': 'ods',
  '.odp': 'odp',
})

/**
 * CSP for HTML previews served from the DSH origin. `sandbox` (without
 * allow-same-origin) gives the document an opaque origin: inline/remote scripts
 * and chart libraries still run, but the document can never read the DSH origin,
 * its cookies or its storage.
 */
export const HTML_PREVIEW_CSP = [
  'sandbox allow-scripts allow-popups allow-forms allow-modals',
  "default-src 'none'",
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  'img-src data: blob: https:',
  'font-src data: https:',
  'connect-src https:',
  'media-src data: blob: https:',
].join('; ')

/** Sandbox used for direct image responses (keeps inline SVG from running on the DSH origin). */
const IMAGE_PREVIEW_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"

/* ------------------------------------------------------------------ errors */

export function workspaceError(message, status = 400) {
  const error = new Error(message)
  error.status = status
  return error
}

function baseUnavailable(message) {
  const error = workspaceError(message, 503)
  error.available = false
  return error
}

function errorText(error) {
  return String((error && error.message) || error || 'unknown error')
}

function fsErrorStatus(error, fallback = 500) {
  const code = error && error.code
  if (code === 'EACCES' || code === 'EPERM') return 403
  if (code === 'ENOENT' || code === 'ENOTDIR') return 404
  if (code === 'EISDIR' || code === 'ELOOP' || code === 'ENAMETOOLONG' || code === 'EINVAL') return 400
  if (code === 'EMFILE' || code === 'ENFILE' || code === 'EBUSY') return 503
  return fallback
}

/* --------------------------------------------------------------- path utils */

/** True when `target` is `root` itself or lives underneath it (no sibling prefix tricks). */
export function isPathInside(root, target) {
  try {
    const rootResolved = resolve(String(root))
    const targetResolved = resolve(String(target))
    const rel = relativePath(rootResolved, targetResolved)
    if (rel === '') return true
    if (isAbsolute(rel)) return false
    return rel !== '..' && !rel.startsWith(`..${sep}`)
  } catch {
    return false
  }
}

export function validateSessionId(sessionId, { required = true } = {}) {
  if (sessionId === undefined || sessionId === null || sessionId === '') {
    if (!required) return ''
    throw workspaceError('缺少 sessionId', 400)
  }
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId) || RESERVED_DEVICE_NAME.test(sessionId)) {
    throw workspaceError('sessionId 无效：只允许字母、数字、下划线和连字符，长度 1–80', 400)
  }
  return sessionId
}

export function normalizeScope(scope) {
  if (scope === undefined || scope === null || scope === '') return 'session'
  if (scope === 'session' || scope === 'root') return scope
  throw workspaceError('scope 只能是 session 或 root', 400)
}

/**
 * Validate and normalize a workspace-relative path. Returns '' for the scope
 * root itself, otherwise a POSIX-style path (`a/b/c`) with no leading slash.
 */
export function normalizeRelativePath(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw workspaceError('path 必须是字符串', 400)
  if (!value) return ''
  if (value.includes('\0') || /[\u0000-\u001f]/.test(value)) throw workspaceError('路径包含非法字符', 400)
  if (value.startsWith('/') || value.startsWith('\\')) throw workspaceError('只允许工作区内的相对路径，不能是绝对路径', 400)
  if (/^[A-Za-z]:/.test(value)) throw workspaceError('不允许盘符路径', 400)
  const segments = value.split(/[\\/]+/)
  const cleaned = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') throw workspaceError('路径不能包含 ..', 400)
    if (/[<>:"|?*]/.test(segment)) throw workspaceError('路径包含非法字符', 400)
    if (/[. ]$/.test(segment) || /^[. ]+$/.test(segment)) throw workspaceError('路径包含非法字符', 400)
    if (RESERVED_DEVICE_NAME.test(segment)) throw workspaceError('路径包含保留设备名', 400)
    cleaned.push(segment)
  }
  return cleaned.join('/')
}

/**
 * Resolve a relative path inside `root`. Rejects absolute paths, drive letters,
 * `..`, alternate data streams and anything that path.resolve places outside
 * `root` (including sibling prefixes such as `root-evil`).
 */
export function safeJoin(root, relative = '') {
  if (typeof root !== 'string' || !root.trim()) throw workspaceError('工作区路径无效', 503)
  const rootResolved = resolve(root)
  const rel = normalizeRelativePath(relative)
  const target = rel ? resolve(rootResolved, ...rel.split('/')) : rootResolved
  if (!isPathInside(rootResolved, target)) throw workspaceError('拒绝访问工作区外的路径', 403)
  return target
}

/** `<base>/roundtable/<sessionId>` — pure path computation after validation. */
export function resolveSessionRoot(base, sessionId) {
  if (typeof base !== 'string' || !base.trim()) {
    throw baseUnavailable('无法确定圆桌工具工作区：当前 DSH profile 未提供工作区目录')
  }
  const id = validateSessionId(sessionId)
  return join(resolve(base.trim()), WORKSPACE_DIR_NAME, id)
}

/* ------------------------------------------------------------- filesystem */

/** Validate the configured base directory exists and return `{ root, real }`. */
export async function resolveBaseRoot(base) {
  if (typeof base !== 'string' || !base.trim()) {
    throw baseUnavailable('无法确定圆桌工具工作区：当前 DSH profile 未提供工作区目录')
  }
  const root = resolve(base.trim())
  let info
  try {
    info = await stat(root)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw baseUnavailable(`圆桌工具工作区不存在：${root}`)
    }
    throw error
  }
  if (!info.isDirectory()) throw baseUnavailable(`圆桌工具工作区不是目录：${root}`)
  const real = await realpath(root)
  return { root, real }
}

/**
 * Locate (and optionally create) a directory that must stay inside `baseReal`.
 * Returns the directory's realpath, which callers use as their security root.
 */
async function secureDir(baseReal, dirPath, { create = false, label = '目录', missingStatus = 404 } = {}) {
  const resolved = resolve(dirPath)
  if (!isPathInside(baseReal, resolved)) throw workspaceError(`${label}越出允许的工作区`, 403)
  let info = null
  try {
    info = await stat(resolved)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  if (info) {
    if (!info.isDirectory()) throw workspaceError(`${label}不是目录：${resolved}`, 409)
    const real = await realpath(resolved)
    if (!isPathInside(baseReal, real) || relativePath(resolved, real) !== '') throw workspaceError(`${label}越出允许的工作区`, 403)
    return real
  }
  if (!create) throw workspaceError(`${label}不存在：${resolved}`, missingStatus)
  const parent = dirname(resolved)
  let parentReal
  try {
    parentReal = await realpath(parent)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`${label}的上级目录不存在：${parent}`, missingStatus)
    }
    throw error
  }
  if (!isPathInside(baseReal, parentReal)) throw workspaceError(`${label}越出允许的工作区`, 403)
  try {
    await mkdir(resolved, { recursive: false })
  } catch (error) {
    if (!error || error.code !== 'EEXIST') throw error
  }
  const real = await realpath(resolved)
  if (!isPathInside(baseReal, real) || relativePath(resolved, real) !== '') throw workspaceError(`${label}越出允许的工作区`, 403)
  return real
}

/** Create/verify the per-session artifact directory; returns `{ baseRoot, baseReal, sessionRoot }`. */
export async function ensureSessionRoot(base, sessionId) {
  const id = validateSessionId(sessionId)
  const baseInfo = await resolveBaseRoot(base)
  const containerReal = await secureDir(baseInfo.real, join(baseInfo.real, WORKSPACE_DIR_NAME), {
    create: true,
    label: '会话工作区目录',
  })
  const sessionRoot = await secureDir(baseInfo.real, join(containerReal, id), {
    create: true,
    label: '会话工作区',
  })
  return { baseRoot: baseInfo.root, baseReal: baseInfo.real, sessionRoot }
}

/**
 * Resolve the allowed root for a request.
 *   session scope -> `<base>/roundtable/<sessionId>` (created when ensureSession)
 *   root scope    -> `<base>` itself
 * Returns realpaths for `root`; `sessionRoot` is informational for root scope.
 */
export async function resolveScopeRoots({ base, sessionId, scope, ensureSession = false } = {}) {
  const normalizedScope = normalizeScope(scope)
  const id = validateSessionId(sessionId, { required: normalizedScope === 'session' })
  const baseInfo = await resolveBaseRoot(base)
  if (normalizedScope === 'root') {
    return {
      scope: 'root',
      root: baseInfo.real,
      sessionRoot: id ? join(baseInfo.real, WORKSPACE_DIR_NAME, id) : null,
      baseRoot: baseInfo.root,
      baseReal: baseInfo.real,
    }
  }
  const containerReal = await secureDir(baseInfo.real, join(baseInfo.real, WORKSPACE_DIR_NAME), {
    create: ensureSession,
    label: '会话工作区目录',
  })
  const sessionReal = await secureDir(baseInfo.real, join(containerReal, id), {
    create: ensureSession,
    label: '会话工作区',
  })
  return {
    scope: 'session',
    root: sessionReal,
    sessionRoot: sessionReal,
    baseRoot: baseInfo.root,
    baseReal: baseInfo.real,
  }
}

function positiveInteger(value, fallback) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : fallback
}

const candidateOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

function compareCandidates(a, b) {
  if (a.type !== b.type) return a.type === 'dir' ? -1 : 1
  const byName = candidateOrder.compare(a.name, b.name)
  if (byName !== 0) return byName
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/**
 * List one directory level under `root`. Entries are directories first, then
 * files, each sorted; entries that are symlinks escaping `root` (or broken
 * links) are skipped. `mtime` is an ISO 8601 string.
 */
export async function listDirectory(root, relative = '', options = {}) {
  if (typeof root !== 'string' || !root.trim()) throw workspaceError('工作区路径无效', 503)
  const limit = positiveInteger(options.limit ?? options.listEntries, DEFAULT_LIMITS.listEntries)
  const rel = normalizeRelativePath(relative)
  const rootResolved = resolve(root)
  let rootReal
  try {
    rootReal = await realpath(rootResolved)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`工作区目录不存在：${rootResolved}`, 404)
    }
    throw error
  }
  const target = safeJoin(rootReal, rel)
  let targetReal
  try {
    targetReal = await realpath(target)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`路径不存在：${rel || '.'}`, 404)
    }
    throw error
  }
  if (!isPathInside(rootReal, targetReal)) throw workspaceError('拒绝访问工作区外的路径', 403)
  let targetInfo
  try {
    targetInfo = await stat(targetReal)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`路径不存在：${rel || '.'}`, 404)
    }
    throw error
  }
  if (!targetInfo.isDirectory()) throw workspaceError(`路径不是目录：${rel || '.'}`, 400)

  let dirents
  try {
    dirents = await readdir(targetReal, { withFileTypes: true })
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`路径不存在：${rel || '.'}`, 404)
    }
    throw error
  }

  const candidates = []
  for (const dirent of dirents) {
    const name = dirent.name
    const childPath = join(targetReal, name)
    if (dirent.isSymbolicLink()) {
      let info
      try {
        info = await stat(childPath)
        if (!info.isDirectory() && !info.isFile()) continue
        const realChild = await realpath(childPath)
        if (!isPathInside(rootReal, realChild)) continue
      } catch {
        continue // broken symlink / loop / permission denied on the link target
      }
      candidates.push({ name, type: info.isDirectory() ? 'dir' : 'file', info, childPath })
    } else if (dirent.isDirectory()) {
      candidates.push({ name, type: 'dir', info: null, childPath })
    } else if (dirent.isFile()) {
      candidates.push({ name, type: 'file', info: null, childPath })
    }
  }
  candidates.sort(compareCandidates)
  const truncated = candidates.length > limit
  // Only stat the displayed page. Retain sorted positions across asynchronous
  // completions; bound the batch even when passed a very large custom limit.
  const page = candidates.slice(0, limit)
  const inspect = async (candidate) => {
    let info = candidate.info
    if (!info) {
      try {
        info = await stat(candidate.childPath)
      } catch {
        return null // entry vanished between readdir and stat
      }
    }
    return {
      name: candidate.name,
      path: rel ? `${rel}/${candidate.name}` : candidate.name,
      type: candidate.type,
      size: candidate.type === 'file' ? info.size : 0,
      mtime: (info.mtime instanceof Date ? info.mtime : new Date(info.mtime)).toISOString(),
    }
  }
  const entries = []
  for (let i = 0; i < page.length; i += 8) {
    const batch = await Promise.all(page.slice(i, i + 8).map(inspect))
    entries.push(...batch.filter(Boolean))
  }
  return { root: rootReal, relative: rel, entries, truncated }
}

/* ------------------------------------------------------------- file reading */

function extnameOf(name) {
  const index = name.lastIndexOf('.')
  if (index <= 0 || index === name.length - 1) return ''
  return name.slice(index).toLowerCase()
}

export function mimeTypeForName(name) {
  return MIME_BY_EXT[extnameOf(String(name || ''))] || 'application/octet-stream'
}

function looksLikeText(buffer) {
  if (!buffer || !buffer.length) return true
  let suspicious = 0
  for (let index = 0; index < buffer.length; index += 1) {
    const byte = buffer[index]
    if (byte === 0) return false
    if (byte < 0x09 || (byte > 0x0d && byte < 0x20) || byte === 0x7f) suspicious += 1
  }
  if (suspicious / buffer.length > 0.02) return false
  const decoded = buffer.toString('utf8')
  let replacement = 0
  for (const char of decoded) {
    if (char === '\uFFFD') replacement += 1
  }
  return replacement / Math.max(1, decoded.length) < 0.05
}

function decodeText(buffer) {
  if (!buffer || !buffer.length) return ''
  let text = buffer.toString('utf8')
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
  return text
}

async function readBytes(target, length) {
  if (!(length > 0)) return { buffer: Buffer.alloc(0), bytesRead: 0 }
  const handle = await openFile(target, 'r')
  try {
    // Allocate for the actual file, not the download/Office ceiling (64 MiB).
    // A successful fs.read() may return fewer bytes than requested.
    const size = (await handle.stat()).size
    const capacity = Math.min(size, length)
    const buffer = Buffer.alloc(capacity)
    let bytesRead = 0
    while (bytesRead < capacity) {
      const part = await handle.read(buffer, bytesRead, capacity - bytesRead, bytesRead)
      if (!part.bytesRead) break
      bytesRead += part.bytesRead
    }
    if (bytesRead !== capacity || (await handle.stat()).size !== size) {
      throw workspaceError('读取期间文件大小发生变化，请刷新后重试', 409)
    }
    return { buffer, bytesRead }
  } finally {
    await handle.close().catch(() => {})
  }
}

async function readTextLimited(target, limit) {
  const { buffer, bytesRead } = await readBytes(target, limit + 1)
  const truncated = bytesRead > limit
  // Leave an incomplete trailing UTF-8 sequence out of the preview.
  const text = truncated
    ? new TextDecoder().decode(buffer.subarray(0, limit), { stream: true })
    : decodeText(buffer)
  return { text, truncated }
}

async function readWholeFile(target, limit) {
  const { buffer, bytesRead } = await readBytes(target, limit + 1)
  if (bytesRead > limit) {
    throw workspaceError(`文件过大，超过读取上限（${limit} 字节）`, 413)
  }
  return buffer
}

/**
 * Inspect a workspace file and return a transport-agnostic descriptor:
 *   image    -> { kind:'image', name, path, size, mime, body }
 *   text     -> { kind:'text', name, path, size, text, truncated }
 *   binary   -> { kind:'binary', name, path, size, mime }
 *   download -> { kind:'download', name, path, size, mime, body }   (download=true)
 * `root` is the allowed scope root; symlinks are followed only if they resolve
 * back inside it.
 */
export async function readWorkspaceFile(root, relative = '', options = {}) {
  if (typeof root !== 'string' || !root.trim()) throw workspaceError('工作区路径无效', 503)
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) }
  const download = options.download === true
  const rootResolved = resolve(root)
  let rootReal
  try {
    rootReal = await realpath(rootResolved)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`工作区目录不存在：${rootResolved}`, 404)
    }
    throw error
  }
  const rel = normalizeRelativePath(relative)
  if (!rel) throw workspaceError('缺少要读取的文件路径', 400)
  const target = safeJoin(rootReal, rel)
  let targetReal
  try {
    targetReal = await realpath(target)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`文件不存在：${rel}`, 404)
    }
    throw error
  }
  if (!isPathInside(rootReal, targetReal)) throw workspaceError('拒绝访问工作区外的路径', 403)
  let info
  try {
    info = await stat(targetReal)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`文件不存在：${rel}`, 404)
    }
    throw error
  }
  if (info.isDirectory()) throw workspaceError(`这个路径是目录：${rel}`, 400)
  if (!info.isFile()) throw workspaceError(`不支持读取这种路径：${rel}`, 400)

  const name = basename(target)
  const ext = extnameOf(name)
  const size = info.size

  if (download) {
    if (size > limits.downloadBytes) {
      throw workspaceError(`文件过大（${size} 字节），无法下载；上限 ${limits.downloadBytes} 字节`, 413)
    }
    const body = await readWholeFile(targetReal, limits.downloadBytes)
    return { kind: 'download', name, path: rel, size: body.length, mime: mimeTypeForName(name), body }
  }

  const imageMime = IMAGE_MIME_BY_EXT[ext]
  if (imageMime) {
    if (size > limits.imageBytes) {
      throw workspaceError(`图片过大（${size} 字节），无法预览；请下载（预览上限 ${limits.imageBytes} 字节）`, 413)
    }
    const body = await readWholeFile(targetReal, limits.imageBytes)
    return { kind: 'image', name, path: rel, size: body.length, mime: imageMime, body }
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    const { text, truncated } = await readTextLimited(targetReal, limits.textBytes)
    return { kind: 'text', name, path: rel, size, text, truncated }
  }

  if (BINARY_EXTENSIONS.has(ext)) {
    return { kind: 'binary', name, path: rel, size, mime: mimeTypeForName(name) }
  }

  // Unknown extension: sniff the first block. Text-like files (README, LICENSE,
  // Makefile, .env, ...) are returned as text; everything else is binary.
  let prefix
  try {
    prefix = (await readBytes(targetReal, 8192)).buffer
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`文件不存在：${rel}`, 404)
    }
    throw error
  }
  if (!looksLikeText(prefix)) {
    return { kind: 'binary', name, path: rel, size, mime: mimeTypeForName(name) }
  }
  const { text, truncated } = await readTextLimited(targetReal, limits.textBytes)
  return { kind: 'text', name, path: rel, size, text, truncated }
}

/**
 * Resolve one workspace file for inline preview and return a transport-agnostic
 * descriptor:
 *   html   -> { kind:'html', name, path, size, mime:'text/html', body }
 *   pdf    -> { kind:'pdf', name, path, size, mime:'application/pdf', body }
 *   image  -> { kind:'image', name, path, size, mime, body }
 *   office -> { kind:'office', name, path, size, extension, source }
 * Anything else is rejected with a 415 before any bytes are read. HTML and PDF
 * are read up to `previewBytes` without being classified/truncated as text; the
 * caller must serve HTML only with `HTML_PREVIEW_CSP` attached. The same
 * session/path/realpath safety checks as `readWorkspaceFile` apply.
 */
export async function readWorkspacePreview(root, relative = '', options = {}) {
  if (typeof root !== 'string' || !root.trim()) throw workspaceError('工作区路径无效', 503)
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) }
  const rootResolved = resolve(root)
  let rootReal
  try {
    rootReal = await realpath(rootResolved)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`工作区目录不存在：${rootResolved}`, 404)
    }
    throw error
  }
  const rel = normalizeRelativePath(relative)
  if (!rel) throw workspaceError('缺少要预览的文件路径', 400)
  const target = safeJoin(rootReal, rel)
  let targetReal
  try {
    targetReal = await realpath(target)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`文件不存在：${rel}`, 404)
    }
    throw error
  }
  if (!isPathInside(rootReal, targetReal)) throw workspaceError('拒绝访问工作区外的路径', 403)
  let info
  try {
    info = await stat(targetReal)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw workspaceError(`文件不存在：${rel}`, 404)
    }
    throw error
  }
  if (info.isDirectory()) throw workspaceError(`这个路径是目录：${rel}`, 400)
  if (!info.isFile()) throw workspaceError(`不支持预览这种路径：${rel}`, 400)

  const name = basename(target)
  const ext = extnameOf(name)
  const size = info.size

  if (HTML_PREVIEW_EXTENSIONS.has(ext)) {
    if (size > limits.previewBytes) {
      throw workspaceError(`HTML 文件过大（${size} 字节），无法预览；上限 ${limits.previewBytes} 字节`, 413)
    }
    const body = await readWholeFile(targetReal, limits.previewBytes)
    return { kind: 'html', name, path: rel, size: body.length, mime: 'text/html', body }
  }

  if (ext === '.pdf') {
    if (size > limits.previewBytes) {
      throw workspaceError(`PDF 文件过大（${size} 字节），无法预览；上限 ${limits.previewBytes} 字节`, 413)
    }
    const body = await readWholeFile(targetReal, limits.previewBytes)
    return { kind: 'pdf', name, path: rel, size: body.length, mime: 'application/pdf', body }
  }

  const imageMime = IMAGE_MIME_BY_EXT[ext]
  if (imageMime) {
    if (size > limits.imageBytes) {
      throw workspaceError(`图片过大（${size} 字节），无法预览；请下载（预览上限 ${limits.imageBytes} 字节）`, 413)
    }
    const body = await readWholeFile(targetReal, limits.imageBytes)
    return { kind: 'image', name, path: rel, size: body.length, mime: imageMime, body }
  }

  const extension = OFFICE_PREVIEW_EXTENSIONS[ext]
  if (extension) {
    if (size > limits.officeBytes) {
      throw workspaceError(`Office 文件过大（${size} 字节），无法预览；上限 ${limits.officeBytes} 字节`, 413)
    }
    const version = `${info.mtimeMs}:${info.size}`
    return {
      kind: 'office',
      name,
      path: rel,
      size,
      extension,
      source: {
        // officeKit caches by [key, version, extension, operation]; the version
        // is the same mtime+size identity we authorize with below.
        key: JSON.stringify(['roundtable-workspace', rel, targetReal]),
        version,
        bytes: size,
        // Deferred bounded read for officeKit: refuse a source that changed
        // after the stat above and never read past our own Office limit.
        async read(signal, maxBytes) {
          signal?.throwIfAborted?.()
          const cap = Math.min(
            limits.officeBytes,
            Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : limits.officeBytes,
          )
          const unchanged = async () => {
            const current = await stat(targetReal)
            if (!current.isFile() || `${current.mtimeMs}:${current.size}` !== version) {
              throw new Error('Office 文件在转换期间发生了变化，请重试')
            }
          }
          await unchanged()
          const bytes = await readWholeFile(targetReal, cap)
          await unchanged()
          return { bytes, version }
        },
      },
    }
  }

  throw workspaceError(`不支持预览这种文件类型：${ext || '无扩展名'}`, 415)
}

/* -------------------------------------------------------------- open/reveal */

function asciiFilename(name) {
  const cleaned = String(name || 'file')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\\r\n]/g, '_')
    .slice(0, 120)
  return cleaned || 'file'
}

function rfc5987Encode(value) {
  return encodeURIComponent(String(value || 'file')).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function contentDisposition(name, type = 'attachment') {
  return `${type}; filename="${asciiFilename(name)}"; filename*=UTF-8''${rfc5987Encode(name)}`
}

function rawHeaders(result, { download }) {
  const mime = result.mime || 'application/octet-stream'
  const textual = mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml'
  const headers = {
    'content-type': textual ? `${mime}; charset=utf-8` : mime,
    'content-length': result.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-disposition': contentDisposition(result.name, download ? 'attachment' : 'inline'),
  }
  if (!download) {
    // The ordinary read route only serves images inline, and the preview route
    // reuses these headers for images. A CSP sandbox keeps a directly opened SVG
    // (or any future image format with active content) from running script on
    // the DSH origin.
    headers['content-security-policy'] = IMAGE_PREVIEW_CSP
  }
  return headers
}

/** `report.docx` -> `report.pdf` (used for the inline PDF generated by officeKit). */
function officePdfName(name) {
  const base = String(name || 'preview').replace(/\.[^.]+$/, '') || 'preview'
  return `${base}.pdf`
}

/** Normalize the PDF bytes returned by a converter to a Buffer. */
function previewPdfBuffer(value) {
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  return null
}

/** Response headers for the preview route's raw branches. */
function previewResponseHeaders(preview) {
  if (preview.kind === 'html') {
    return {
      'content-type': 'text/html; charset=utf-8',
      'content-length': preview.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': contentDisposition(preview.name, 'inline'),
      'content-security-policy': HTML_PREVIEW_CSP,
    }
  }
  if (preview.kind === 'pdf') {
    // PDFs are rendered by the browser's PDF viewer; a CSP sandbox here would
    // break embedding, and PDF JavaScript does not run in the DSH origin.
    return {
      'content-type': 'application/pdf',
      'content-length': preview.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': contentDisposition(preview.name, 'inline'),
    }
  }
  if (preview.kind === 'image') return rawHeaders(preview, { download: false })
  return {}
}

function explorerCommand(target, { kind = 'dir', platform = process.platform } = {}) {
  if (platform === 'win32') {
    // explorer.exe exits with code 1 even on success, so only a spawn error is
    // treated as failure. `/select,` reveals the file inside its folder.
    return {
      command: 'explorer.exe',
      args: kind === 'file' ? ['/select,', target] : [target],
    }
  }
  if (platform === 'darwin') {
    return { command: 'open', args: kind === 'file' ? ['-R', target] : [target] }
  }
  return { command: 'xdg-open', args: [kind === 'file' ? dirname(target) : target] }
}

/**
 * Open a directory/file in the OS file manager without a shell. Resolves once
 * the child spawned (or has been given a short window to emit `error`).
 * Tests inject `spawnImpl` so no real Explorer window is opened.
 */
export function openInExplorer(target, options = {}) {
  const platform = options.platform || process.platform
  const spawnImpl = options.spawnImpl || spawn
  const settleMs = Number.isFinite(options.settleMs) ? Math.max(0, options.settleMs) : 150
  const { command, args } = explorerCommand(target, { kind: options.kind, platform })
  return new Promise((resolveLaunch, rejectLaunch) => {
    let child
    try {
      child = spawnImpl(command, args, { detached: true, stdio: 'ignore', windowsHide: false })
    } catch (error) {
      rejectLaunch(workspaceError(`打开资源管理器失败：${errorText(error)}`, 503))
      return
    }
    let settled = false
    let timer = null
    const onError = (error) => finish(error)
    const finish = (error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) {
        rejectLaunch(workspaceError(`打开资源管理器失败：${errorText(error)}`, 503))
        return
      }
      try {
        child.unref?.()
      } catch {
        /* ignore */
      }
      resolveLaunch({ launched: true, command, args })
    }
    try {
      child.once('error', onError)
    } catch {
      /* a stub without event support still resolves on the timer */
    }
    timer = setTimeout(() => finish(), settleMs)
  })
}

/* ------------------------------------------------------------ route handlers */

function defaultGetBase() {
  return ''
}

/**
 * Wire the three workspace routes for index.js. `sendJson` and
 * `readJsonRequest` are injected from index.js so logging/limits stay in one
 * place; `getBase` resolves the hidden side Agent's workspace (it may throw a
 * 503 when the profile has no working directory).
 */
export function createWorkspaceHost(options = {}) {
  const sendJson = options.sendJson
  const readJsonRequest = options.readJsonRequest
  if (typeof sendJson !== 'function') throw new TypeError('createWorkspaceHost requires sendJson')
  if (typeof readJsonRequest !== 'function') throw new TypeError('createWorkspaceHost requires readJsonRequest')
  const launch = typeof options.openTarget === 'function' ? options.openTarget : openInExplorer
  // Optional Office -> PDF converter injected by index.js (backed by DSH's
  // `officeKit` service). Without it, Office previews fail with a clear 503.
  const convertOffice = typeof options.convertOffice === 'function' ? options.convertOffice : null
  const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) }

  const resolveBase = async () => {
    const getBase = typeof options.getBase === 'function' ? options.getBase : defaultGetBase
    let base
    try {
      base = await getBase()
    } catch (error) {
      if (error && Number.isInteger(error.status)) {
        if (error.status === 503 && error.available === undefined) error.available = false
        throw error
      }
      throw baseUnavailable(`无法确定圆桌工具工作区：${errorText(error)}`)
    }
    if (typeof base !== 'string' || !base.trim()) {
      throw baseUnavailable('无法确定圆桌工具工作区：当前 DSH profile 未提供 workingDirectory.defaultDirectory')
    }
    return base.trim()
  }

  const respondError = (res, error, fallback = 500) => {
    const known = error && Number.isInteger(error.status)
    const status = known ? error.status : fsErrorStatus(error, fallback)
    const payload = {
      ok: false,
      error: known ? errorText(error) : `工作区操作失败：${errorText(error)}`,
    }
    if (error && error.available === false) payload.available = false
    sendJson(res, status, payload)
  }

  const listWorkspace = async (params = {}) => {
    const scope = normalizeScope(params.scope)
    const base = await resolveBase()
    const roots = await resolveScopeRoots({
      base,
      sessionId: params.sessionId,
      scope,
      ensureSession: true,
    })
    const listed = await listDirectory(roots.root, params.path, { limit: limits.listEntries })
    return {
      ok: true,
      scope,
      root: roots.root,
      sessionRoot: roots.sessionRoot,
      relative: listed.relative,
      entries: listed.entries,
      truncated: listed.truncated,
    }
  }

  const readWorkspaceResource = async (params = {}) => {
    const scope = normalizeScope(params.scope)
    const base = await resolveBase()
    const roots = await resolveScopeRoots({
      base,
      sessionId: params.sessionId,
      scope,
      ensureSession: false,
    })
    const result = await readWorkspaceFile(roots.root, params.path, {
      download: params.download === true,
      limits,
    })
    if (result.kind === 'text') {
      return {
        kind: 'json',
        status: 200,
        body: {
          ok: true,
          scope,
          path: result.path,
          name: result.name,
          size: result.size,
          kind: 'text',
          text: result.text,
          truncated: result.truncated,
        },
      }
    }
    if (result.kind === 'binary') {
      return {
        kind: 'json',
        status: 200,
        body: {
          ok: true,
          scope,
          path: result.path,
          name: result.name,
          size: result.size,
          kind: 'binary',
          mime: result.mime,
        },
      }
    }
    if (result.kind === 'image') {
      return { kind: 'raw', status: 200, headers: rawHeaders(result, { download: false }), body: result.body }
    }
    if (result.kind === 'download') {
      return { kind: 'raw', status: 200, headers: rawHeaders(result, { download: true }), body: result.body }
    }
    throw workspaceError('不支持的文件类型', 415)
  }

  /**
   * Inline preview: HTML (sandboxing CSP), PDF, images, and Office files
   * converted to PDF through the injected converter. Everything else is 415.
   */
  const previewWorkspaceResource = async (params = {}) => {
    const scope = normalizeScope(params.scope)
    const base = await resolveBase()
    const roots = await resolveScopeRoots({
      base,
      sessionId: params.sessionId,
      scope,
      ensureSession: false,
    })
    const preview = await readWorkspacePreview(roots.root, params.path, { limits })
    if (preview.kind === 'html' || preview.kind === 'pdf' || preview.kind === 'image') {
      return { kind: 'raw', status: 200, headers: previewResponseHeaders(preview), body: preview.body }
    }
    if (preview.kind === 'office') {
      if (!convertOffice) {
        const error = workspaceError('当前 DSH 缺少 Office 预览引擎，无法预览 Office 文件', 503)
        error.available = false
        throw error
      }
      let pdf
      try {
        pdf = await convertOffice({
          extension: preview.extension,
          name: preview.name,
          path: preview.path,
          source: preview.source,
        })
      } catch (error) {
        if (error && Number.isInteger(error.status)) {
          if (error.status === 503 && error.available === undefined) error.available = false
          throw error
        }
        throw workspaceError(`Office 预览转换失败：${errorText(error)}`, 502)
      }
      const body = previewPdfBuffer(pdf)
      if (!body || !body.length) {
        throw workspaceError('Office 预览转换失败：转换器没有返回 PDF 内容', 502)
      }
      return {
        kind: 'raw',
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': body.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-disposition': contentDisposition(officePdfName(preview.name), 'inline'),
        },
        body,
      }
    }
    throw workspaceError('不支持预览这种文件类型', 415)
  }

  const openWorkspaceTarget = async (params = {}) => {
    const scope = normalizeScope(params.scope)
    const base = await resolveBase()
    const roots = await resolveScopeRoots({
      base,
      sessionId: params.sessionId,
      scope,
      ensureSession: true,
    })
    const rel = normalizeRelativePath(params.path)
    const target = safeJoin(roots.root, rel)
    let targetReal
    try {
      targetReal = await realpath(target)
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        throw workspaceError(`路径不存在：${rel || '.'}`, 404)
      }
      throw error
    }
    if (!isPathInside(roots.root, targetReal)) throw workspaceError('拒绝访问工作区外的路径', 403)
    let info
    try {
      info = await stat(targetReal)
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        throw workspaceError(`路径不存在：${rel || '.'}`, 404)
      }
      throw error
    }
    const kind = info.isDirectory() ? 'dir' : info.isFile() ? 'file' : ''
    if (!kind) throw workspaceError(`不支持打开这种路径：${rel || '.'}`, 400)
    const name = rel ? basename(target) : basename(roots.root)
    try {
      await launch(target, { kind })
    } catch (error) {
      if (error && Number.isInteger(error.status)) throw error
      throw workspaceError(`打开资源管理器失败：${errorText(error)}`, 503)
    }
    return { ok: true, scope, path: rel, name, kind }
  }

  const handleList = async (req, res) => {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const payload = await listWorkspace({
        sessionId: url.searchParams.get('sessionId') ?? undefined,
        scope: url.searchParams.get('scope') ?? undefined,
        path: url.searchParams.get('path') ?? undefined,
      })
      sendJson(res, 200, payload)
    } catch (error) {
      respondError(res, error)
    }
  }

  const handleFile = async (req, res) => {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const downloadFlag = (url.searchParams.get('download') || '').trim().toLowerCase()
      const resource = await readWorkspaceResource({
        sessionId: url.searchParams.get('sessionId') ?? undefined,
        scope: url.searchParams.get('scope') ?? undefined,
        path: url.searchParams.get('path') ?? undefined,
        download: downloadFlag === '1' || downloadFlag === 'true' || downloadFlag === 'yes',
      })
      if (resource.kind === 'json') {
        sendJson(res, resource.status, resource.body)
        return
      }
      res.writeHead(resource.status, resource.headers)
      res.end(resource.body)
    } catch (error) {
      respondError(res, error)
    }
  }

  const handleOpen = async (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonRequest(req)
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw workspaceError('请求体必须是 JSON 对象', 400)
      }
      sendJson(res, 200, await openWorkspaceTarget(body))
    } catch (error) {
      respondError(res, error)
    }
  }

  const handlePreview = async (req, res) => {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const resource = await previewWorkspaceResource({
        sessionId: url.searchParams.get('sessionId') ?? undefined,
        scope: url.searchParams.get('scope') ?? undefined,
        path: url.searchParams.get('path') ?? undefined,
      })
      res.writeHead(resource.status, resource.headers)
      res.end(resource.body)
    } catch (error) {
      respondError(res, error)
    }
  }

  return {
    list: listWorkspace,
    readFile: readWorkspaceResource,
    preview: previewWorkspaceResource,
    open: openWorkspaceTarget,
    handleList,
    handleFile,
    handlePreview,
    handleOpen,
  }
}
