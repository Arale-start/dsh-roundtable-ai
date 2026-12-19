// Tests for the P0 artifact workspace Host API (workspace.js + its routes in
// index.js). No DSH profile is required: the pure helpers and handlers run
// against temporary directories, and the index.js integration test stubs the
// Cordis context and a `workingDirectory` service. Explorer is never launched.

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { after, before, describe, it } from 'node:test'

import {
  DEFAULT_LIMITS,
  WORKSPACE_DIR_NAME,
  createWorkspaceHost,
  ensureSessionRoot,
  isPathInside,
  listDirectory,
  normalizeRelativePath,
  openInExplorer,
  readWorkspacePreview,
  readWorkspaceFile,
  resolveBaseRoot,
  resolveScopeRoots,
  resolveSessionRoot,
  safeJoin,
  validateSessionId,
} from '../workspace.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const WEBP = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', 'latin1')
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'latin1')
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>\n'
const BINARY_BLOB = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x41])
const README = '# 产物说明\n\n第一版。\n'
const REPORT = '# 会话报告\n'
const CHART_HTML = '<!doctype html>\n<html><head><meta charset="utf-8"><title>图表预览</title></head><body><div id="chart"></div><script src="https://cdn.example/chart.js"></script><script>document.getElementById("chart").textContent = "ok"</script></body></html>\n'
const PAGE_HTM = '<!doctype html>\n<title>page</title>\n<p>htm preview</p>\n'
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n')
const OFFICE_EXTENSIONS = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp']
const OFFICE_FIXTURE = (ext) => Buffer.from(`fake-office-${ext}`)
const EXPECTED_HTML_CSP = "sandbox allow-scripts allow-popups allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; connect-src https:; media-src data: blob: https:"

let base
let baseReal
let outside
let alphaRoot
const extraDirs = []

async function makeTemp(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  extraDirs.push(dir)
  return dir
}

async function writeText(root, relative, text) {
  const target = join(root, ...relative.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, text)
  return target
}

async function writeBytes(root, relative, bytes) {
  const target = join(root, ...relative.split('/'))
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, bytes)
  return target
}

async function assertRejectsStatus(promise, status, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status)
    if (pattern) assert.match(error.message, pattern)
    return true
  })
}

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'roundtable-workspace-test-'))
  baseReal = await realpath(base)
  outside = await mkdtemp(join(tmpdir(), 'roundtable-workspace-outside-'))

  await writeText(outside, 'secret.txt', 'TOP SECRET\n')
  await writeText(base, 'docs/readme.md', README)
  await writeText(base, 'docs/guide.txt', 'guide\n')
  await writeText(base, 'notes.txt', 'hello 圆桌\n')
  await writeText(base, 'long.txt', '0123456789')
  await writeText(base, 'data.json', '{"ok":true,"count":2}\n')
  await writeText(base, 'config.yaml', 'name: roundtable\n')
  await writeText(base, 'code.js', 'export const answer = 42\n')
  await writeText(base, 'empty.txt', '')
  await writeText(base, 'LICENSE', 'MIT License\n\nPermission is hereby granted.\n')
  await writeText(base, 'noext-text', 'extensionless text\n')
  await writeText(base, 'big-unknown', 'x'.repeat(9000))
  await writeText(base, '中文/说明.md', '# 中文文件名\n')
  await writeBytes(base, 'blob.bin', BINARY_BLOB)
  await writeBytes(base, 'app.exe', Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]))
  await writeText(base, 'fake.pdf', 'not really a pdf\n')
  await writeBytes(base, 'mystery.dat', Buffer.from([0x00, 0x00, 0x01, 0x02, 0x03]))
  await writeBytes(base, 'noext-binary', Buffer.from([0x00, 0x41, 0x00, 0x42]))
  await writeBytes(base, 'media/img.png', PNG)
  await writeBytes(base, 'media/img.jpg', JPG)
  await writeBytes(base, 'media/img.jpeg', JPG)
  await writeBytes(base, 'media/img.webp', WEBP)
  await writeBytes(base, 'media/img.gif', GIF)
  await writeText(base, 'media/img.svg', SVG)
  await writeText(base, 'godot_bridge_demo/project.godot', 'config_version=5\n')
  await writeText(base, 'godot_bridge_demo/scripts/main.gd', 'extends Node\n')
  await writeText(base, 'not-a-dir.txt', 'file used as a base\n')
  await symlink(outside, join(base, 'escape-dir'), 'junction')
  await symlink(join(outside, 'secret.txt'), join(base, 'escape-file.txt'), 'file')

  alphaRoot = join(baseReal, WORKSPACE_DIR_NAME, 's_alpha')
  await mkdir(join(alphaRoot, 'docs'), { recursive: true })
  await writeText(alphaRoot, 'docs/report.md', REPORT)
  await writeText(alphaRoot, 'readme.md', 'session readme\n')
  await writeText(alphaRoot, 'sub/nested.txt', 'nested\n')
  await writeBytes(alphaRoot, 'chart.png', PNG)
  await symlink(outside, join(alphaRoot, 'escape-dir'), 'junction')
  await symlink(join(outside, 'secret.txt'), join(alphaRoot, 'escape-file.txt'), 'file')
  await symlink(join(alphaRoot, 'docs', 'report.md'), join(alphaRoot, 'alias.md'), 'file')

  // Preview fixtures: HTML, PDF, every Office extension, and files just over a
  // tight test limit.
  const previewRoot = join(baseReal, WORKSPACE_DIR_NAME, 's_preview')
  await mkdir(previewRoot, { recursive: true })
  await writeText(previewRoot, 'report.html', CHART_HTML)
  await writeBytes(previewRoot, 'deck.pptx', OFFICE_FIXTURE('pptx'))
  await symlink(outside, join(previewRoot, 'escape-dir'), 'junction')
  await symlink(join(outside, 'secret.txt'), join(previewRoot, 'escape-file.txt'), 'file')
  await writeText(base, 'reports/chart.html', CHART_HTML)
  await writeText(base, 'reports/page.htm', PAGE_HTM)
  await writeBytes(base, 'reports/doc.pdf', PDF_BYTES)
  for (const ext of OFFICE_EXTENSIONS) {
    await writeBytes(base, `reports/sample.${ext}`, OFFICE_FIXTURE(ext))
  }
  await writeText(base, 'reports/limit.html', 'x'.repeat(120))
  await writeBytes(base, 'reports/limit.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(120, 0x20)]))
  await writeBytes(base, 'reports/limit.docx', Buffer.alloc(120, 0x41))
})

after(async () => {
  for (const dir of [base, outside, ...extraDirs]) {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

/* ------------------------------------------------------------ test helpers */

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = { ...(headers || {}) }
    },
    end(chunk) {
      if (chunk !== undefined) this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      this.writableEnded = true
    },
  }
}

function readJson(res) {
  return JSON.parse(res.body.toString('utf8'))
}

async function testReadJsonRequest(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    throw Object.assign(new Error('invalid json'), { status: 400 })
  }
}

function makeHost({ base: hostBase = baseReal, limits, openTarget, getBase, convertOffice } = {}) {
  const opens = []
  const host = createWorkspaceHost({
    getBase: getBase || (async () => hostBase),
    readJsonRequest: testReadJsonRequest,
    sendJson: (res, status, payload) => {
      res.statusCode = status
      res.headers = { 'content-type': 'application/json; charset=utf-8' }
      res.body = Buffer.from(JSON.stringify(payload))
      res.writableEnded = true
    },
    openTarget: openTarget || (async (target, opts) => {
      opens.push({ target, opts })
    }),
    ...(limits ? { limits } : {}),
    ...(convertOffice ? { convertOffice } : {}),
  })
  return { host, opens }
}

function workspaceUrl(params = {}) {
  const search = new URLSearchParams()
  for (const key of ['sessionId', 'scope', 'path']) {
    if (params[key] !== undefined) search.set(key, String(params[key]))
  }
  const query = search.toString()
  return `/roundtable-ai/workspace${query ? `?${query}` : ''}`
}

function fileUrl(params = {}) {
  const search = new URLSearchParams()
  for (const key of ['sessionId', 'scope', 'path', 'download']) {
    if (params[key] !== undefined) search.set(key, String(params[key]))
  }
  const query = search.toString()
  return `/roundtable-ai/workspace/file${query ? `?${query}` : ''}`
}

function previewUrl(params = {}) {
  const search = new URLSearchParams()
  for (const key of ['sessionId', 'scope', 'path']) {
    if (params[key] !== undefined) search.set(key, String(params[key]))
  }
  const query = search.toString()
  return `/roundtable-ai/workspace/preview${query ? `?${query}` : ''}`
}

async function callRoute(host, method, url, body) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  const res = makeRes()
  if (url.startsWith('/roundtable-ai/workspace/preview')) await host.handlePreview(req, res)
  else if (url.startsWith('/roundtable-ai/workspace/file')) await host.handleFile(req, res)
  else if (url.startsWith('/roundtable-ai/workspace/open')) await host.handleOpen(req, res)
  else await host.handleList(req, res)
  return res
}

/* ---------------------------------------------------------- session & paths */

describe('session id and path safety', () => {
  it('validateSessionId accepts single safe segments and rejects anything else', () => {
    assert.equal(validateSessionId('s_abc-123'), 's_abc-123')
    assert.equal(validateSessionId('a'.repeat(80)), 'a'.repeat(80))
    assert.equal(validateSessionId(undefined, { required: false }), '')
    assert.equal(validateSessionId('', { required: false }), '')
    for (const bad of ['', 'a'.repeat(81), 'a b', 'a/b', 'a\\b', 'a.b', '../x', '中文', 'a:b', 'a\nb', 123, null]) {
      assert.throws(() => validateSessionId(bad), (error) => error.status === 400 && /sessionId/.test(error.message), `rejects ${String(bad)}`)
    }
    assert.throws(() => validateSessionId(undefined), (error) => error.status === 400 && /缺少 sessionId/.test(error.message))
  })

  it('resolveSessionRoot joins base/roundtable/<sessionId> and validates both inputs', () => {
    assert.equal(resolveSessionRoot(baseReal, 's_abc-1'), join(baseReal, WORKSPACE_DIR_NAME, 's_abc-1'))
    assert.equal(resolveSessionRoot(base, 's_abc'), join(base, WORKSPACE_DIR_NAME, 's_abc'))
    assert.throws(() => resolveSessionRoot(baseReal, '../evil'), (error) => error.status === 400)
    assert.throws(() => resolveSessionRoot(baseReal, 'a/b'), (error) => error.status === 400)
    assert.throws(() => resolveSessionRoot('', 's_abc'), (error) => error.status === 503 && error.available === false)
  })

  it('normalizeRelativePath produces POSIX relative paths and rejects escapes', () => {
    assert.equal(normalizeRelativePath(undefined), '')
    assert.equal(normalizeRelativePath(null), '')
    assert.equal(normalizeRelativePath(''), '')
    assert.equal(normalizeRelativePath('.'), '')
    assert.equal(normalizeRelativePath('./docs/./readme.md'), 'docs/readme.md')
    assert.equal(normalizeRelativePath('docs//readme.md'), 'docs/readme.md')
    assert.equal(normalizeRelativePath('docs\\readme.md'), 'docs/readme.md')
    assert.equal(normalizeRelativePath('docs/'), 'docs')
    for (const bad of [
      '../outside', 'a/../../x', '..', '/etc/passwd', '\\Windows\\System32', 'C:\\Windows', 'c:/x',
      'a\\..\\..\\x', 'foo:bar', 'a/b:c', 'NUL', 'nul.txt', 'CON', 'com1', 'a/b.', 'a/b ', 'a/...',
      'a/\0b', '//server/share', '\\\\server\\share', 123,
    ]) {
      assert.throws(() => normalizeRelativePath(bad), (error) => error.status === 400, `rejects ${JSON.stringify(bad)}`)
    }
  })

  it('safeJoin stays inside root and rejects traversal or sibling prefixes', () => {
    assert.equal(safeJoin(baseReal, ''), baseReal)
    assert.equal(safeJoin(baseReal, '.'), baseReal)
    assert.equal(safeJoin(baseReal, 'docs/readme.md'), join(baseReal, 'docs', 'readme.md'))
    assert.equal(safeJoin(baseReal, 'docs\\readme.md'), join(baseReal, 'docs', 'readme.md'))
    for (const bad of ['../outside', 'docs/../../outside', '/abs', 'C:\\Windows', '..']) {
      assert.throws(() => safeJoin(baseReal, bad), (error) => error.status === 400 || error.status === 403, `rejects ${bad}`)
    }
    assert.equal(isPathInside(baseReal, baseReal), true)
    assert.equal(isPathInside(baseReal, join(baseReal, 'docs')), true)
    assert.equal(isPathInside(baseReal, join(baseReal, '..', `${basename(baseReal)}-evil`)), false)
    assert.equal(isPathInside(baseReal, join(baseReal, '..')), false)
    assert.equal(isPathInside(join(baseReal, 'docs'), join(baseReal, 'docs-evil')), false)
  })
})

/* -------------------------------------------------------- scopes & listing */

describe('root scope and directory listing', () => {
  it('resolveBaseRoot reports a clear 503 for a missing/empty/non-directory base', async () => {
    const info = await resolveBaseRoot(baseReal)
    assert.equal(info.root, baseReal)
    assert.equal(info.real, baseReal)
    await assertRejectsStatus(resolveBaseRoot(join(baseReal, 'missing-base')), 503, /工作区不存在/)
    await assertRejectsStatus(resolveBaseRoot(join(baseReal, 'not-a-dir.txt')), 503, /不是目录/)
    await assertRejectsStatus(resolveBaseRoot(''), 503, /无法确定圆桌工具工作区/)
    await assert.rejects(resolveBaseRoot(''), (error) => error.available === false)
  })

  it('listDirectory lists directories first with the documented entry shape', async () => {
    const listed = await listDirectory(baseReal, '')
    assert.equal(listed.root, baseReal)
    assert.equal(listed.relative, '')
    assert.equal(listed.truncated, false)
    const entries = listed.entries
    const firstFile = entries.findIndex((entry) => entry.type === 'file')
    assert.ok(firstFile > 0, 'directories come before files')
    assert.ok(entries.slice(0, firstFile).every((entry) => entry.type === 'dir'))
    assert.ok(entries.slice(firstFile).every((entry) => entry.type === 'file'))

    const names = entries.map((entry) => entry.name)
    assert.ok(names.includes('docs'))
    assert.ok(names.includes('godot_bridge_demo'))
    assert.ok(names.includes('media'))
    assert.ok(names.includes('notes.txt'))
    assert.ok(!names.includes('escape-dir'), 'escaping directory symlink is skipped')
    assert.ok(!names.includes('escape-file.txt'), 'escaping file symlink is skipped')

    for (const entry of entries) {
      assert.deepEqual(Object.keys(entry).sort(), ['mtime', 'name', 'path', 'size', 'type'])
      assert.equal(entry.path, entry.name)
      assert.ok(!Number.isNaN(Date.parse(entry.mtime)), `mtime is ISO: ${entry.mtime}`)
      assert.equal(typeof entry.size, 'number')
    }
    const docs = entries.find((entry) => entry.name === 'docs')
    assert.equal(docs.type, 'dir')
    assert.equal(docs.size, 0)
    const notes = entries.find((entry) => entry.name === 'notes.txt')
    assert.equal(notes.type, 'file')
    assert.equal(notes.size, Buffer.byteLength('hello 圆桌\n'))
    assert.equal(notes.path, 'notes.txt')
  })

  it('listDirectory navigates subdirectories and returns root-relative paths', async () => {
    const listed = await listDirectory(baseReal, 'godot_bridge_demo')
    assert.equal(listed.relative, 'godot_bridge_demo')
    assert.deepEqual(listed.entries.map((entry) => [entry.name, entry.path, entry.type]), [
      ['scripts', 'godot_bridge_demo/scripts', 'dir'],
      ['project.godot', 'godot_bridge_demo/project.godot', 'file'],
    ])
    const docs = await listDirectory(baseReal, './docs/')
    assert.equal(docs.relative, 'docs')
    assert.deepEqual(docs.entries.map((entry) => entry.name), ['guide.txt', 'readme.md'])
    assert.deepEqual(docs.entries.map((entry) => entry.path), ['docs/guide.txt', 'docs/readme.md'])
  })

  it('listDirectory honours the entry limit and reports truncation', async () => {
    const limited = await listDirectory(baseReal, '', { limit: 2 })
    assert.equal(limited.entries.length, 2)
    assert.equal(limited.truncated, true)
    assert.ok(limited.entries.every((entry) => entry.type === 'dir'))
    const wide = await listDirectory(baseReal, '', { limit: 5000 })
    assert.equal(wide.truncated, false)
  })

  it('listDirectory rejects files, missing paths, and escaping symlinks', async () => {
    await assertRejectsStatus(listDirectory(baseReal, 'notes.txt'), 400, /不是目录/)
    await assertRejectsStatus(listDirectory(baseReal, 'nope'), 404, /路径不存在/)
    await assertRejectsStatus(listDirectory(baseReal, 'escape-dir'), 403, /工作区外/)
    await assertRejectsStatus(listDirectory(baseReal, 'escape-dir/secret.txt'), 403, /工作区外/)
  })

  it('resolveScopeRoots supports root (sessionId optional) and session scopes', async () => {
    const rootScope = await resolveScopeRoots({ base: baseReal, scope: 'root' })
    assert.equal(rootScope.scope, 'root')
    assert.equal(rootScope.root, baseReal)
    assert.equal(rootScope.sessionRoot, null)

    const rootWithSession = await resolveScopeRoots({ base: baseReal, scope: 'root', sessionId: 's_alpha' })
    assert.equal(rootWithSession.sessionRoot, join(baseReal, WORKSPACE_DIR_NAME, 's_alpha'))

    const sessionScope = await resolveScopeRoots({ base: baseReal, scope: 'session', sessionId: 's_alpha' })
    assert.equal(sessionScope.scope, 'session')
    assert.equal(sessionScope.root, alphaRoot)
    assert.equal(sessionScope.sessionRoot, alphaRoot)

    await assertRejectsStatus(resolveScopeRoots({ base: baseReal, scope: 'session', sessionId: 's_ghost' }), 404, /会话工作区不存在/)
    await assertRejectsStatus(resolveScopeRoots({ base: baseReal, scope: 'root', sessionId: '../x' }), 400)
    await assertRejectsStatus(resolveScopeRoots({ base: baseReal, scope: 'all', sessionId: 's_alpha' }), 400, /scope/)
  })

  it('ensureSessionRoot creates only the session artifact directory', async () => {
    const ensured = await ensureSessionRoot(baseReal, 's_ensure')
    const expected = join(baseReal, WORKSPACE_DIR_NAME, 's_ensure')
    assert.equal(ensured.sessionRoot, expected)
    assert.ok((await stat(expected)).isDirectory())
    await assertRejectsStatus(ensureSessionRoot(baseReal, '../evil'), 400)
    await assertRejectsStatus(ensureSessionRoot(join(baseReal, 'missing-base'), 's_x'), 503)
  })
})

/* --------------------------------------------------------- listing handler */

describe('workspace list handler', () => {
  it('creates a session directory on demand and lists it', async () => {
    const { host } = makeHost()
    const freshRoot = join(baseReal, WORKSPACE_DIR_NAME, 's_fresh')
    const created = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_fresh', scope: 'session' }))
    assert.equal(created.statusCode, 200)
    const createdData = readJson(created)
    assert.deepEqual(createdData, {
      ok: true,
      scope: 'session',
      root: freshRoot,
      sessionRoot: freshRoot,
      relative: '',
      entries: [],
      truncated: false,
    })
    assert.ok((await stat(freshRoot)).isDirectory())

    await writeText(freshRoot, 'report.md', '# fresh\n')
    const listed = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_fresh' }))
    assert.equal(listed.statusCode, 200)
    const data = readJson(listed)
    assert.equal(data.scope, 'session')
    assert.equal(data.root, freshRoot)
    assert.deepEqual(data.entries.map((entry) => [entry.name, entry.path, entry.type]), [
      ['report.md', 'report.md', 'file'],
    ])
  })

  it('lists a session subdirectory and skips escaping symlinks', async () => {
    const { host } = makeHost()
    const root = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_alpha' }))
    assert.equal(root.statusCode, 200)
    const data = readJson(root)
    assert.deepEqual(data.entries.map((entry) => [entry.name, entry.path, entry.type]), [
      ['docs', 'docs', 'dir'],
      ['sub', 'sub', 'dir'],
      ['alias.md', 'alias.md', 'file'],
      ['chart.png', 'chart.png', 'file'],
      ['readme.md', 'readme.md', 'file'],
    ])
    const docs = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_alpha', path: 'docs' }))
    assert.equal(docs.statusCode, 200)
    const docsData = readJson(docs)
    assert.equal(docsData.relative, 'docs')
    assert.deepEqual(docsData.entries.map((entry) => [entry.name, entry.path]), [
      ['report.md', 'docs/report.md'],
    ])
    await assertRejectsStatus(host.list({ sessionId: 's_alpha', path: 'escape-dir' }), 403, /工作区外/)
  })

  it('lists the base root so existing projects stay reachable', async () => {
    const { host } = makeHost()
    const res = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_alpha', scope: 'root' }))
    assert.equal(res.statusCode, 200)
    const data = readJson(res)
    assert.equal(data.scope, 'root')
    assert.equal(data.root, baseReal)
    assert.equal(data.sessionRoot, join(baseReal, WORKSPACE_DIR_NAME, 's_alpha'))
    assert.equal(data.relative, '')
    assert.ok(data.entries.some((entry) => entry.name === 'godot_bridge_demo' && entry.type === 'dir'))
    assert.ok(!data.entries.some((entry) => entry.name === 'escape-dir'))

    const project = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_alpha', scope: 'root', path: 'godot_bridge_demo' }))
    assert.equal(project.statusCode, 200)
    const projectData = readJson(project)
    assert.equal(projectData.relative, 'godot_bridge_demo')
    assert.deepEqual(projectData.entries.map((entry) => entry.path), [
      'godot_bridge_demo/scripts',
      'godot_bridge_demo/project.godot',
    ])

    const withoutSession = await callRoute(host, 'GET', workspaceUrl({ scope: 'root' }))
    assert.equal(withoutSession.statusCode, 200)
    assert.equal(readJson(withoutSession).sessionRoot, null)
  })

  it('applies the configured entry limit', async () => {
    const { host } = makeHost({ limits: { ...DEFAULT_LIMITS, listEntries: 2 } })
    const res = await callRoute(host, 'GET', workspaceUrl({ scope: 'root' }))
    assert.equal(res.statusCode, 200)
    const data = readJson(res)
    assert.equal(data.entries.length, 2)
    assert.equal(data.truncated, true)
  })

  it('root scope listing is read-only and never creates the session directory', async () => {
    const { host } = makeHost()
    const res = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_root_only', scope: 'root' }))
    assert.equal(res.statusCode, 200)
    const data = readJson(res)
    assert.equal(data.scope, 'root')
    assert.equal(data.root, baseReal)
    assert.equal(data.sessionRoot, join(baseReal, WORKSPACE_DIR_NAME, 's_root_only'))
    await assert.rejects(stat(join(baseReal, WORKSPACE_DIR_NAME, 's_root_only')), { code: 'ENOENT' })
  })

  it('rejects invalid session ids, scopes, paths and methods', async () => {
    const { host } = makeHost()
    for (const [url, pattern] of [
      [workspaceUrl({}), /缺少 sessionId/],
      [workspaceUrl({ sessionId: 's_alpha', scope: 'all' }), /scope/],
      [workspaceUrl({ sessionId: '../evil' }), /sessionId/],
      [workspaceUrl({ sessionId: 'a b' }), /sessionId/],
      [workspaceUrl({ sessionId: 'a'.repeat(81) }), /sessionId/],
      [workspaceUrl({ sessionId: 's_alpha', path: '../outside' }), /\.\./],
      [workspaceUrl({ sessionId: 's_alpha', path: 'C:\\Windows' }), /盘符/],
      [workspaceUrl({ sessionId: 's_alpha', path: 'docs/report.md' }), /不是目录/],
      [workspaceUrl({ sessionId: 's_alpha', path: 'escape-dir' }), /工作区外/],
      [workspaceUrl({ sessionId: 's_alpha', path: 'nope' }), /路径不存在/],
    ]) {
      const res = await callRoute(host, 'GET', url)
      const expected = /工作区外/.test(pattern.source) ? 403 : /路径不存在/.test(pattern.source) ? 404 : /不是目录/.test(pattern.source) ? 400 : 400
      assert.equal(res.statusCode, expected, url)
      const data = readJson(res)
      assert.equal(data.ok, false)
      assert.match(data.error, pattern)
    }
    const post = await callRoute(host, 'POST', workspaceUrl({ sessionId: 's_alpha' }), {})
    assert.equal(post.statusCode, 405)
    assert.equal(readJson(post).error, 'method not allowed')
  })

  it('refuses to follow a symlinked roundtable container outside the base', async () => {
    const linkedBase = await makeTemp('roundtable-workspace-linked-')
    await symlink(outside, join(linkedBase, 'roundtable'), 'junction')
    const { host } = makeHost({ base: linkedBase })
    const res = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_probe' }))
    assert.equal(res.statusCode, 403)
    assert.match(readJson(res).error, /越出允许的工作区/)
    await assert.rejects(stat(join(outside, 's_probe')), { code: 'ENOENT' })
  })
})

/* ------------------------------------------------------------ file reading */

describe('file reading (pure helpers)', () => {
  it('classifies text, JSON/YAML/JS, Markdown and extensionless text', async () => {
    for (const [relative, expected] of [
      ['docs/readme.md', README],
      ['notes.txt', 'hello 圆桌\n'],
      ['data.json', '{"ok":true,"count":2}\n'],
      ['config.yaml', 'name: roundtable\n'],
      ['code.js', 'export const answer = 42\n'],
      ['LICENSE', 'MIT License\n\nPermission is hereby granted.\n'],
      ['noext-text', 'extensionless text\n'],
    ]) {
      const result = await readWorkspaceFile(baseReal, relative)
      assert.equal(result.kind, 'text', relative)
      assert.equal(result.text, expected, relative)
      assert.equal(result.truncated, false, relative)
      assert.equal(result.size, Buffer.byteLength(expected), relative)
      assert.equal(result.name, basename(relative), relative)
      assert.equal(result.path, relative, relative)
    }
    const readme = await readWorkspaceFile(baseReal, 'docs\\readme.md')
    assert.equal(readme.path, 'docs/readme.md')
    const empty = await readWorkspaceFile(baseReal, 'empty.txt')
    assert.equal(empty.kind, 'text')
    assert.equal(empty.text, '')
    assert.equal(empty.size, 0)
    // Unknown extensions are sniffed, then read with the normal text limit —
    // the sniff buffer must not silently cap the returned text.
    const bigUnknown = await readWorkspaceFile(baseReal, 'big-unknown')
    assert.equal(bigUnknown.kind, 'text')
    assert.equal(bigUnknown.text.length, 9000)
    assert.equal(bigUnknown.size, 9000)
    assert.equal(bigUnknown.truncated, false)
  })

  it('returns image descriptors for png/jpg/jpeg/webp/gif/svg', async () => {
    for (const [relative, mime, bytes] of [
      ['media/img.png', 'image/png', PNG],
      ['media/img.jpg', 'image/jpeg', JPG],
      ['media/img.jpeg', 'image/jpeg', JPG],
      ['media/img.webp', 'image/webp', WEBP],
      ['media/img.gif', 'image/gif', GIF],
      ['media/img.svg', 'image/svg+xml', Buffer.from(SVG)],
    ]) {
      const result = await readWorkspaceFile(baseReal, relative)
      assert.equal(result.kind, 'image', relative)
      assert.equal(result.mime, mime, relative)
      assert.ok(result.body.equals(bytes), relative)
      assert.equal(result.size, bytes.length, relative)
      assert.equal(result.name, basename(relative), relative)
    }
  })

  it('returns binary descriptors for known and sniffed binary files', async () => {
    for (const [relative, mime] of [
      ['blob.bin', 'application/octet-stream'],
      ['app.exe', 'application/octet-stream'],
      ['fake.pdf', 'application/pdf'],
      ['mystery.dat', 'application/octet-stream'],
      ['noext-binary', 'application/octet-stream'],
    ]) {
      const result = await readWorkspaceFile(baseReal, relative)
      assert.equal(result.kind, 'binary', relative)
      assert.equal(result.mime, mime, relative)
      assert.equal(result.name, basename(relative), relative)
    }
    const blob = await readWorkspaceFile(baseReal, 'blob.bin')
    assert.equal(blob.size, BINARY_BLOB.length)
  })

  it('download mode returns raw bytes for text, image and binary files', async () => {
    const png = await readWorkspaceFile(baseReal, 'media/img.png', { download: true })
    assert.equal(png.kind, 'download')
    assert.equal(png.mime, 'image/png')
    assert.ok(png.body.equals(PNG))

    const blob = await readWorkspaceFile(baseReal, 'blob.bin', { download: true })
    assert.equal(blob.kind, 'download')
    assert.equal(blob.mime, 'application/octet-stream')
    assert.ok(blob.body.equals(BINARY_BLOB))

    const markdown = await readWorkspaceFile(baseReal, 'docs/readme.md', { download: true })
    assert.equal(markdown.kind, 'download')
    assert.equal(markdown.mime, 'text/markdown')
    assert.equal(markdown.body.toString('utf8'), README)

    const pdf = await readWorkspaceFile(baseReal, 'fake.pdf', { download: true })
    assert.equal(pdf.mime, 'application/pdf')
    assert.equal(pdf.body.toString('utf8'), 'not really a pdf\n')
  })

  it('truncates long text at the configured byte limit', async () => {
    const limited = await readWorkspaceFile(baseReal, 'long.txt', { limits: { textBytes: 4 } })
    assert.equal(limited.kind, 'text')
    assert.equal(limited.text, '0123')
    assert.equal(limited.truncated, true)
    assert.equal(limited.size, 10)
    const full = await readWorkspaceFile(baseReal, 'long.txt')
    assert.equal(full.text, '0123456789')
    assert.equal(full.truncated, false)
  })

  it('enforces image and download size limits with 413', async () => {
    await assertRejectsStatus(
      readWorkspaceFile(baseReal, 'media/img.png', { limits: { imageBytes: 10 } }),
      413,
      /图片过大/,
    )
    await assertRejectsStatus(
      readWorkspaceFile(baseReal, 'docs/readme.md', { download: true, limits: { downloadBytes: 4 } }),
      413,
      /文件过大/,
    )
    // Binary previews carry no payload, so the image/download limits do not apply.
    const binary = await readWorkspaceFile(baseReal, 'blob.bin', { limits: { imageBytes: 1, downloadBytes: 1 } })
    assert.equal(binary.kind, 'binary')
  })

  it('rejects directories, missing files, traversal and escaping symlinks', async () => {
    await assertRejectsStatus(readWorkspaceFile(baseReal, ''), 400, /缺少/)
    await assertRejectsStatus(readWorkspaceFile(baseReal, 'media'), 400, /目录/)
    await assertRejectsStatus(readWorkspaceFile(baseReal, 'nope.md'), 404, /文件不存在/)
    await assertRejectsStatus(readWorkspaceFile(baseReal, '../outside/secret.txt'), 400)
    await assertRejectsStatus(readWorkspaceFile(baseReal, 'escape-file.txt'), 403, /工作区外/)
    await assertRejectsStatus(readWorkspaceFile(baseReal, 'escape-dir/secret.txt'), 403, /工作区外/)
    await assertRejectsStatus(readWorkspaceFile(baseReal, 'escape-dir'), 403, /工作区外/)
  })

  it('follows symlinks that stay inside the workspace', async () => {
    const alias = await readWorkspaceFile(alphaRoot, 'alias.md')
    assert.equal(alias.kind, 'text')
    assert.equal(alias.name, 'alias.md')
    assert.equal(alias.text, REPORT)
  })
})

/* ----------------------------------------------------------- file handler */

describe('workspace file handler', () => {
  it('returns text files as JSON with the documented fields', async () => {
    const { host } = makeHost()
    const res = await callRoute(host, 'GET', fileUrl({ sessionId: 's_alpha', path: 'docs/report.md' }))
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'], /application\/json/)
    const data = readJson(res)
    assert.deepEqual(Object.keys(data).sort(), ['kind', 'name', 'ok', 'path', 'scope', 'size', 'text', 'truncated'])
    assert.equal(data.ok, true)
    assert.equal(data.scope, 'session')
    assert.equal(data.path, 'docs/report.md')
    assert.equal(data.name, 'report.md')
    assert.equal(data.size, Buffer.byteLength(REPORT))
    assert.equal(data.kind, 'text')
    assert.equal(data.text, REPORT)
    assert.equal(data.truncated, false)

    const rootFile = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'docs/readme.md' }))
    assert.equal(rootFile.statusCode, 200)
    const rootData = readJson(rootFile)
    assert.equal(rootData.scope, 'root')
    assert.equal(rootData.text, README)

    for (const relative of ['data.json', 'config.yaml', 'code.js', 'LICENSE', 'noext-text']) {
      const json = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: relative }))
      assert.equal(json.statusCode, 200, relative)
      assert.equal(readJson(json).kind, 'text', relative)
    }
  })

  it('returns raw image bytes inline, and as an attachment when download=1', async () => {
    const { host } = makeHost()
    for (const [relative, mime, bytes] of [
      ['media/img.png', 'image/png', PNG],
      ['media/img.jpg', 'image/jpeg', JPG],
      ['media/img.jpeg', 'image/jpeg', JPG],
      ['media/img.webp', 'image/webp', WEBP],
      ['media/img.gif', 'image/gif', GIF],
      ['media/img.svg', 'image/svg+xml', Buffer.from(SVG)],
    ]) {
      const res = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: relative }))
      assert.equal(res.statusCode, 200, relative)
      assert.equal(res.headers['content-type'], mime, relative)
      assert.equal(res.headers['content-length'], bytes.length, relative)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', relative)
      assert.match(res.headers['content-disposition'], /^inline; /, relative)
      assert.ok(res.body.equals(bytes), relative)
      if (relative.endsWith('.svg')) {
        assert.match(res.headers['content-security-policy'], /sandbox/, 'inline SVG is sandboxed')
      }
    }

    const download = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'media/img.png', download: '1' }))
    assert.equal(download.statusCode, 200)
    assert.equal(download.headers['content-type'], 'image/png')
    assert.match(download.headers['content-disposition'], /^attachment; /)
    assert.match(download.headers['content-disposition'], /filename="img\.png"/)
    assert.ok(download.body.equals(PNG))

    const zero = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'media/img.png', download: '0' }))
    assert.equal(zero.statusCode, 200)
    assert.match(zero.headers['content-disposition'], /^inline; /)
  })

  it('returns binary JSON previews and raw downloads', async () => {
    const { host } = makeHost()
    const preview = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'blob.bin' }))
    assert.equal(preview.statusCode, 200)
    const data = readJson(preview)
    assert.deepEqual(Object.keys(data).sort(), ['kind', 'mime', 'name', 'ok', 'path', 'scope', 'size'])
    assert.deepEqual(data, {
      ok: true,
      scope: 'root',
      path: 'blob.bin',
      name: 'blob.bin',
      size: BINARY_BLOB.length,
      kind: 'binary',
      mime: 'application/octet-stream',
    })

    const pdf = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'fake.pdf' }))
    assert.equal(readJson(pdf).kind, 'binary')
    assert.equal(readJson(pdf).mime, 'application/pdf')

    const blobDownload = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'blob.bin', download: '1' }))
    assert.equal(blobDownload.statusCode, 200)
    assert.equal(blobDownload.headers['content-type'], 'application/octet-stream')
    assert.match(blobDownload.headers['content-disposition'], /^attachment; /)
    assert.ok(blobDownload.body.equals(BINARY_BLOB))

    const pdfDownload = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'fake.pdf', download: '1' }))
    assert.equal(pdfDownload.headers['content-type'], 'application/pdf')
    assert.equal(pdfDownload.body.toString('utf8'), 'not really a pdf\n')
  })

  it('downloads text files as attachments', async () => {
    const { host } = makeHost()
    const res = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'docs/readme.md', download: '1' }))
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['content-type'], 'text/markdown; charset=utf-8')
    assert.match(res.headers['content-disposition'], /^attachment; /)
    assert.equal(res.body.toString('utf8'), README)

    const rootDownload = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'docs/readme.md', download: 'true' }))
    assert.match(rootDownload.headers['content-disposition'], /^attachment; /)
  })

  it('round-trips non-ASCII file names and encodes the download filename', async () => {
    const { host } = makeHost()
    const listed = await callRoute(host, 'GET', workspaceUrl({ scope: 'root', path: '中文' }))
    assert.equal(listed.statusCode, 200)
    const listData = readJson(listed)
    assert.equal(listData.relative, '中文')
    assert.deepEqual(listData.entries.map((entry) => [entry.name, entry.path, entry.type]), [
      ['说明.md', '中文/说明.md', 'file'],
    ])

    const text = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: '中文/说明.md' }))
    assert.equal(text.statusCode, 200)
    const textData = readJson(text)
    assert.equal(textData.kind, 'text')
    assert.equal(textData.path, '中文/说明.md')
    assert.equal(textData.name, '说明.md')
    assert.equal(textData.text, '# 中文文件名\n')

    const download = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: '中文/说明.md', download: '1' }))
    assert.equal(download.statusCode, 200)
    assert.equal(download.body.toString('utf8'), '# 中文文件名\n')
    const disposition = download.headers['content-disposition']
    assert.match(disposition, /^attachment; /)
    assert.ok(disposition.includes(`filename*=UTF-8''${encodeURIComponent('说明.md')}`), disposition)
  })

  it('reads session-scoped files and follows in-workspace symlinks', async () => {
    const { host } = makeHost()
    const text = await callRoute(host, 'GET', fileUrl({ sessionId: 's_alpha', path: 'docs/report.md' }))
    assert.equal(text.statusCode, 200)
    assert.equal(readJson(text).text, REPORT)

    const alias = await callRoute(host, 'GET', fileUrl({ sessionId: 's_alpha', path: 'alias.md' }))
    assert.equal(alias.statusCode, 200)
    assert.equal(readJson(alias).name, 'alias.md')
    assert.equal(readJson(alias).text, REPORT)

    const image = await callRoute(host, 'GET', fileUrl({ sessionId: 's_alpha', path: 'chart.png' }))
    assert.equal(image.statusCode, 200)
    assert.equal(image.headers['content-type'], 'image/png')
    assert.ok(image.body.equals(PNG))
  })

  it('rejects traversal, escaping symlinks, missing files and invalid sessions', async () => {
    const { host } = makeHost()
    const cases = [
      [fileUrl({ sessionId: 's_alpha', path: '../outside/secret.txt' }), 400, /\.\./],
      [fileUrl({ sessionId: 's_alpha', path: '/etc/passwd' }), 400, /绝对路径/],
      [fileUrl({ scope: 'root', path: 'C:\\Windows\\win.ini' }), 400, /盘符/],
      [fileUrl({ sessionId: 's_alpha', path: 'escape-file.txt' }), 403, /工作区外/],
      [fileUrl({ sessionId: 's_alpha', path: 'escape-dir/secret.txt' }), 403, /工作区外/],
      [fileUrl({ scope: 'root', path: 'escape-file.txt' }), 403, /工作区外/],
      [fileUrl({ sessionId: 's_alpha', path: 'nope.md' }), 404, /文件不存在/],
      [fileUrl({ sessionId: 's_alpha', path: '' }), 400, /缺少/],
      [fileUrl({ sessionId: 's_ghost', path: 'readme.md' }), 404, /会话工作区不存在/],
      [fileUrl({ sessionId: '../evil', path: 'readme.md' }), 400, /sessionId/],
      [fileUrl({ sessionId: 's_alpha', scope: 'all', path: 'readme.md' }), 400, /scope/],
    ]
    for (const [url, status, pattern] of cases) {
      const res = await callRoute(host, 'GET', url)
      assert.equal(res.statusCode, status, url)
      const data = readJson(res)
      assert.equal(data.ok, false, url)
      assert.match(data.error, pattern, url)
    }
    // Reading a file never creates the session directory.
    await assert.rejects(stat(join(baseReal, WORKSPACE_DIR_NAME, 's_ghost')), { code: 'ENOENT' })

    const post = await callRoute(host, 'POST', fileUrl({ sessionId: 's_alpha', path: 'readme.md' }), {})
    assert.equal(post.statusCode, 405)
    assert.equal(readJson(post).error, 'method not allowed')
  })

  it('enforces configured limits and reports 413', async () => {
    const { host } = makeHost({ limits: { ...DEFAULT_LIMITS, textBytes: 4, imageBytes: 10, downloadBytes: 10 } })
    const text = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'long.txt' }))
    assert.equal(text.statusCode, 200)
    const textData = readJson(text)
    assert.equal(textData.text, '0123')
    assert.equal(textData.truncated, true)
    assert.equal(textData.size, 10)

    const image = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'media/img.png' }))
    assert.equal(image.statusCode, 413)
    assert.match(readJson(image).error, /图片过大/)

    const download = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'docs/readme.md', download: '1' }))
    assert.equal(download.statusCode, 413)
    assert.match(readJson(download).error, /文件过大/)

    const binary = await callRoute(host, 'GET', fileUrl({ scope: 'root', path: 'blob.bin' }))
    assert.equal(binary.statusCode, 200)
    assert.equal(readJson(binary).kind, 'binary')
  })

  it('returns 503 with available:false when the base workspace cannot be resolved', async () => {
    for (const [label, options] of [
      ['missing directory', { base: join(baseReal, 'missing-base') }],
      ['empty base', { getBase: async () => '' }],
      ['throwing base', { getBase: async () => { throw new Error('no profile') } }],
      ['non-directory base', { base: join(baseReal, 'not-a-dir.txt') }],
    ]) {
      const { host } = makeHost(options)
      const res = await callRoute(host, 'GET', fileUrl({ sessionId: 's_alpha', path: 'readme.md' }))
      assert.equal(res.statusCode, 503, label)
      const data = readJson(res)
      assert.equal(data.ok, false, label)
      assert.equal(data.available, false, label)
      assert.match(data.error, /工作区/, label)
      const list = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_alpha' }))
      assert.equal(list.statusCode, 503, label)
      assert.equal(readJson(list).available, false, label)
    }
    const { host } = makeHost({ getBase: async () => '' })
    const res = await callRoute(host, 'GET', workspaceUrl({ sessionId: 's_alpha' }))
    assert.match(readJson(res).error, /workingDirectory\.defaultDirectory/)
  })
})

/* ----------------------------------------------------------- preview route */

describe('workspace preview handler', () => {
  it('serves HTML inline with the strict sandboxing CSP and exact bytes', async () => {
    const { host } = makeHost()
    for (const [relative, expected] of [['reports/chart.html', CHART_HTML], ['reports/page.htm', PAGE_HTM]]) {
      const res = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: relative }))
      assert.equal(res.statusCode, 200, relative)
      assert.equal(res.headers['content-type'], 'text/html; charset=utf-8', relative)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', relative)
      assert.equal(res.headers['cache-control'], 'no-store', relative)
      assert.match(res.headers['content-disposition'], /^inline; /, relative)
      assert.equal(res.headers['content-security-policy'], EXPECTED_HTML_CSP, relative)
      for (const directive of [
        'sandbox allow-scripts allow-popups allow-forms allow-modals',
        "default-src 'none'",
        "script-src 'unsafe-inline' https:",
        "style-src 'unsafe-inline' https:",
        'img-src data: blob: https:',
        'font-src data: https:',
        'connect-src https:',
        'media-src data: blob: https:',
      ]) {
        assert.ok(res.headers['content-security-policy'].includes(directive), `${relative} CSP includes ${directive}`)
      }
      assert.equal(res.headers['content-length'], Buffer.byteLength(expected), relative)
      assert.equal(res.body.toString('utf8'), expected, relative)
    }

    // Session scope uses the same route and CSP.
    const sessionHtml = await callRoute(host, 'GET', previewUrl({ sessionId: 's_preview', path: 'report.html' }))
    assert.equal(sessionHtml.statusCode, 200)
    assert.equal(sessionHtml.headers['content-security-policy'], EXPECTED_HTML_CSP)
    assert.equal(sessionHtml.body.toString('utf8'), CHART_HTML)
  })

  it('serves PDF bytes inline without a CSP sandbox that would break the PDF viewer', async () => {
    const { host } = makeHost()
    const res = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: 'reports/doc.pdf' }))
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['content-type'], 'application/pdf')
    assert.equal(res.headers['content-length'], PDF_BYTES.length)
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.match(res.headers['content-disposition'], /^inline; /)
    assert.equal(res.headers['content-security-policy'], undefined)
    assert.ok(res.body.equals(PDF_BYTES))
  })

  it('serves raster images raw and keeps the CSP sandbox on inline SVG', async () => {
    const { host } = makeHost()
    const png = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: 'media/img.png' }))
    assert.equal(png.statusCode, 200)
    assert.equal(png.headers['content-type'], 'image/png')
    assert.equal(png.headers['content-length'], PNG.length)
    assert.match(png.headers['content-disposition'], /^inline; /)
    assert.ok(png.body.equals(PNG))

    const jpg = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: 'media/img.jpg' }))
    assert.equal(jpg.statusCode, 200)
    assert.equal(jpg.headers['content-type'], 'image/jpeg')
    assert.ok(jpg.body.equals(JPG))

    const svg = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: 'media/img.svg' }))
    assert.equal(svg.statusCode, 200)
    assert.equal(svg.headers['content-type'], 'image/svg+xml')
    assert.match(svg.headers['content-security-policy'], /sandbox/)
    assert.equal(svg.body.toString('utf8'), SVG)
  })

  it('converts every Office extension through the injected converter and returns PDF', async () => {
    const calls = []
    const reads = []
    const fakePdf = Uint8Array.from(Buffer.from('%PDF-1.7\nfake office conversion\n'))
    const convertOffice = async (input) => {
      calls.push(input)
      const read = await input.source.read(AbortSignal.timeout(5_000), 1024 * 1024)
      reads.push({ extension: input.extension, bytes: read.bytes, version: read.version })
      return fakePdf
    }
    const { host } = makeHost({ convertOffice })

    for (const ext of OFFICE_EXTENSIONS) {
      const relative = `reports/sample.${ext}`
      const res = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: relative }))
      assert.equal(res.statusCode, 200, ext)
      assert.equal(res.headers['content-type'], 'application/pdf', ext)
      assert.equal(res.headers['x-content-type-options'], 'nosniff', ext)
      assert.equal(res.headers['cache-control'], 'no-store', ext)
      assert.match(res.headers['content-disposition'], /^inline; filename="sample\.pdf"/, ext)
      assert.equal(res.headers['content-length'], fakePdf.length, ext)
      assert.ok(res.body.equals(Buffer.from(fakePdf)), ext)

      const call = calls.at(-1)
      assert.equal(call.extension, ext, ext)
      assert.equal(call.name, `sample.${ext}`, ext)
      assert.equal(call.path, relative, ext)
      assert.equal(call.source.bytes, OFFICE_FIXTURE(ext).length, ext)
      assert.equal(typeof call.source.version, 'string', ext)
      assert.equal(typeof call.source.key, 'string', ext)
      assert.match(call.source.key, /roundtable-workspace/, ext)
      const read = reads.at(-1)
      assert.equal(read.extension, ext)
      assert.equal(read.version, call.source.version, ext)
      assert.ok(Buffer.from(read.bytes).equals(OFFICE_FIXTURE(ext)), ext)
    }
    assert.equal(calls.length, OFFICE_EXTENSIONS.length)

    // The deferred source read is bounded by maxBytes.
    const docxCall = calls.find((call) => call.extension === 'docx')
    await assertRejectsStatus(docxCall.source.read(AbortSignal.timeout(5_000), 4), 413, /文件过大/)

    // Session-scoped Office previews are supported too.
    const sessionCall = await callRoute(host, 'GET', previewUrl({ sessionId: 's_preview', path: 'deck.pptx' }))
    assert.equal(sessionCall.statusCode, 200)
    assert.equal(calls.at(-1).extension, 'pptx')
    assert.equal(calls.at(-1).name, 'deck.pptx')
    assert.match(sessionCall.headers['content-disposition'], /^inline; filename="deck\.pdf"/)
  })

  it('maps converter failures to 502, passes through an unavailable engine 503, and rejects empty output', async () => {
    const failing = makeHost({ convertOffice: async () => { throw new Error('libreoffice exploded') } })
    const failed = await callRoute(failing.host, 'GET', previewUrl({ scope: 'root', path: 'reports/sample.docx' }))
    assert.equal(failed.statusCode, 502)
    assert.match(failed.headers['content-type'], /application\/json/)
    assert.equal(readJson(failed).ok, false)
    assert.match(readJson(failed).error, /Office 预览转换失败：libreoffice exploded/)

    const empty = makeHost({ convertOffice: async () => new Uint8Array(0) })
    const emptyRes = await callRoute(empty.host, 'GET', previewUrl({ scope: 'root', path: 'reports/sample.docx' }))
    assert.equal(emptyRes.statusCode, 502)
    assert.match(readJson(emptyRes).error, /Office 预览转换失败/)

    const unavailable = makeHost({
      convertOffice: async () => {
        throw Object.assign(new Error('当前 DSH 缺少 Office 预览引擎'), { status: 503, available: false })
      },
    })
    const serviceRes = await callRoute(unavailable.host, 'GET', previewUrl({ scope: 'root', path: 'reports/sample.docx' }))
    assert.equal(serviceRes.statusCode, 503)
    assert.equal(readJson(serviceRes).ok, false)
    assert.equal(readJson(serviceRes).available, false)
    assert.match(readJson(serviceRes).error, /缺少 Office 预览引擎/)
  })

  it('returns 503 with available:false when no Office converter is configured', async () => {
    const { host } = makeHost()
    for (const ext of ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']) {
      const res = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: `reports/sample.${ext}` }))
      assert.equal(res.statusCode, 503, ext)
      assert.match(res.headers['content-type'], /application\/json/, ext)
      const data = readJson(res)
      assert.equal(data.ok, false, ext)
      assert.equal(data.available, false, ext)
      assert.match(data.error, /当前 DSH 缺少 Office 预览引擎/, ext)
    }
  })

  it('rejects unsupported types, traversal, escaping symlinks, missing files and invalid requests', async () => {
    const calls = []
    const { host } = makeHost({ convertOffice: async (input) => { calls.push(input); return Buffer.from('%PDF-1.4\n') } })
    const cases = [
      [previewUrl({ scope: 'root', path: 'notes.txt' }), 415, /不支持预览/],
      [previewUrl({ scope: 'root', path: 'blob.bin' }), 415, /不支持预览/],
      [previewUrl({ sessionId: 's_alpha', path: '../outside/secret.txt' }), 400, /\.\./],
      [previewUrl({ sessionId: 's_alpha', path: '/etc/passwd' }), 400, /绝对路径/],
      [previewUrl({ scope: 'root', path: 'C:\\Windows\\win.ini' }), 400, /盘符/],
      [previewUrl({ sessionId: 's_alpha', path: 'escape-file.txt' }), 403, /工作区外/],
      [previewUrl({ sessionId: 's_alpha', path: 'escape-dir/secret.txt' }), 403, /工作区外/],
      [previewUrl({ sessionId: 's_preview', path: 'escape-file.txt' }), 403, /工作区外/],
      [previewUrl({ sessionId: 's_preview', path: 'escape-dir/secret.txt' }), 403, /工作区外/],
      [previewUrl({ scope: 'root', path: 'escape-file.txt' }), 403, /工作区外/],
      [previewUrl({ sessionId: 's_alpha', path: 'nope.html' }), 404, /文件不存在/],
      [previewUrl({ sessionId: 's_alpha', path: '' }), 400, /缺少/],
      [previewUrl({ sessionId: 's_ghost', path: 'readme.md' }), 404, /会话工作区不存在/],
      [previewUrl({ sessionId: '../evil', path: 'readme.md' }), 400, /sessionId/],
      [previewUrl({ sessionId: 's_alpha', scope: 'all', path: 'readme.md' }), 400, /scope/],
      [previewUrl({ scope: 'root', path: 'docs' }), 400, /目录/],
      [previewUrl({ scope: 'root', path: 'escape-dir/secret.txt' }), 403, /工作区外/],
    ]
    for (const [url, status, pattern] of cases) {
      const res = await callRoute(host, 'GET', url)
      assert.equal(res.statusCode, status, url)
      const data = readJson(res)
      assert.equal(data.ok, false, url)
      assert.match(data.error, pattern, url)
    }
    assert.equal(calls.length, 0, 'the converter never runs for rejected paths')
    // Previewing never creates the session directory.
    await assert.rejects(stat(join(baseReal, WORKSPACE_DIR_NAME, 's_ghost')), { code: 'ENOENT' })

    const post = await callRoute(host, 'POST', previewUrl({ scope: 'root', path: 'reports/chart.html' }), {})
    assert.equal(post.statusCode, 405)
    assert.equal(readJson(post).error, 'method not allowed')
  })

  it('enforces HTML/PDF/Office/image preview size limits with 413', async () => {
    const calls = []
    const { host } = makeHost({
      limits: { ...DEFAULT_LIMITS, previewBytes: 50, officeBytes: 50, imageBytes: 10 },
      convertOffice: async (input) => { calls.push(input); return Buffer.from('%PDF-1.4\n') },
    })
    for (const [relative, pattern] of [
      ['reports/limit.html', /HTML 文件过大/],
      ['reports/limit.pdf', /PDF 文件过大/],
      ['reports/limit.docx', /Office 文件过大/],
      ['media/img.png', /图片过大/],
    ]) {
      const res = await callRoute(host, 'GET', previewUrl({ scope: 'root', path: relative }))
      assert.equal(res.statusCode, 413, relative)
      assert.equal(readJson(res).ok, false, relative)
      assert.match(readJson(res).error, pattern, relative)
    }
    assert.equal(calls.length, 0, 'oversized Office files are rejected before conversion')
  })

  it('readWorkspacePreview classifies previewable files before reading them', async () => {
    const html = await readWorkspacePreview(baseReal, 'reports/chart.html')
    assert.equal(html.kind, 'html')
    assert.equal(html.mime, 'text/html')
    assert.equal(html.body.toString('utf8'), CHART_HTML)
    const pdf = await readWorkspacePreview(baseReal, 'reports/doc.pdf')
    assert.equal(pdf.kind, 'pdf')
    assert.equal(pdf.mime, 'application/pdf')
    const image = await readWorkspacePreview(baseReal, 'media/img.png')
    assert.equal(image.kind, 'image')
    assert.equal(image.mime, 'image/png')
    const office = await readWorkspacePreview(baseReal, 'reports/sample.docx')
    assert.equal(office.kind, 'office')
    assert.equal(office.extension, 'docx')
    assert.equal(typeof office.source.read, 'function')
    await assertRejectsStatus(readWorkspacePreview(baseReal, 'notes.txt'), 415, /不支持预览/)
    await assertRejectsStatus(readWorkspacePreview(baseReal, 'reports/sample.xyz'), 404, /文件不存在/)
  })
})

/* -------------------------------------------------------------- open route */

describe('workspace open handler', () => {
  it('opens files and directories inside the session workspace', async () => {
    const { host, opens } = makeHost()
    const file = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', {
      sessionId: 's_alpha',
      scope: 'session',
      path: 'docs/report.md',
    })
    assert.equal(file.statusCode, 200)
    assert.deepEqual(readJson(file), {
      ok: true,
      scope: 'session',
      path: 'docs/report.md',
      name: 'report.md',
      kind: 'file',
    })
    assert.deepEqual(opens[0], { target: join(alphaRoot, 'docs', 'report.md'), opts: { kind: 'file' } })

    const dir = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', {
      sessionId: 's_alpha',
      path: 'docs',
    })
    assert.equal(dir.statusCode, 200)
    assert.equal(readJson(dir).kind, 'dir')
    assert.deepEqual(opens[1], { target: join(alphaRoot, 'docs'), opts: { kind: 'dir' } })

    const root = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', {
      scope: 'root',
      path: 'godot_bridge_demo',
    })
    assert.equal(root.statusCode, 200)
    assert.equal(readJson(root).kind, 'dir')
    assert.deepEqual(opens[2], { target: join(baseReal, 'godot_bridge_demo'), opts: { kind: 'dir' } })
  })

  it('opens the session/root directory itself and creates a missing session dir on demand', async () => {
    const { host, opens } = makeHost()
    const sessionRoot = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', {
      sessionId: 's_open_new',
      scope: 'session',
    })
    assert.equal(sessionRoot.statusCode, 200)
    const sessionData = readJson(sessionRoot)
    assert.equal(sessionData.kind, 'dir')
    assert.equal(sessionData.path, '')
    assert.equal(sessionData.name, 's_open_new')
    const expected = join(baseReal, WORKSPACE_DIR_NAME, 's_open_new')
    assert.ok((await stat(expected)).isDirectory())
    assert.deepEqual(opens[0], { target: expected, opts: { kind: 'dir' } })

    const freshBase = await makeTemp('roundtable-workspace-open-base-')
    const freshReal = await realpath(freshBase)
    const fresh = makeHost({ base: freshBase })
    const freshList = await callRoute(fresh.host, 'GET', workspaceUrl({ sessionId: 's_fresh_root', scope: 'root' }))
    assert.equal(freshList.statusCode, 200)
    assert.equal(readJson(freshList).root, freshReal)
    await assert.rejects(stat(join(freshReal, WORKSPACE_DIR_NAME)), { code: 'ENOENT' })
    const rootDir = await callRoute(fresh.host, 'POST', '/roundtable-ai/workspace/open', { scope: 'root' })
    assert.equal(rootDir.statusCode, 200)
    assert.equal(readJson(rootDir).kind, 'dir')
    assert.equal(readJson(rootDir).name, basename(freshReal))
    assert.deepEqual(fresh.opens[0], { target: freshReal, opts: { kind: 'dir' } })
    await assert.rejects(stat(join(freshReal, WORKSPACE_DIR_NAME)), { code: 'ENOENT' })
  })

  it('validates paths and never launches Explorer for escapes or missing targets', async () => {
    const { host, opens } = makeHost()
    const cases = [
      [{ sessionId: 's_alpha', path: '../outside' }, 400, /\.\./],
      [{ sessionId: 's_alpha', path: '/etc/passwd' }, 400, /绝对路径/],
      [{ scope: 'root', path: 'C:\\Windows' }, 400, /盘符/],
      [{ sessionId: 's_alpha', path: 'escape-dir' }, 403, /工作区外/],
      [{ sessionId: 's_alpha', path: 'escape-file.txt' }, 403, /工作区外/],
      [{ scope: 'root', path: 'escape-file.txt' }, 403, /工作区外/],
      [{ sessionId: 's_alpha', path: 'nope' }, 404, /路径不存在/],
      [{ scope: 'root', path: 'nope' }, 404, /路径不存在/],
      [{ sessionId: '../evil', path: 'docs' }, 400, /sessionId/],
      [{ scope: 'session', path: 'docs' }, 400, /缺少 sessionId/],
      [{ sessionId: 's_alpha', path: 123 }, 400, /path 必须是字符串/],
      [{ sessionId: 's_alpha', scope: 'all' }, 400, /scope/],
    ]
    for (const [body, status, pattern] of cases) {
      const res = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', body)
      assert.equal(res.statusCode, status, JSON.stringify(body))
      const data = readJson(res)
      assert.equal(data.ok, false)
      assert.match(data.error, pattern)
    }
    assert.equal(opens.length, 0)
  })

  it('rejects wrong methods, invalid JSON and non-object bodies', async () => {
    const { host, opens } = makeHost()
    const get = await callRoute(host, 'GET', '/roundtable-ai/workspace/open')
    assert.equal(get.statusCode, 405)
    assert.equal(readJson(get).error, 'method not allowed')

    const invalid = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', '{bad')
    assert.equal(invalid.statusCode, 400)
    assert.match(readJson(invalid).error, /invalid json/)

    for (const body of [[1, 2], '"text"', 42]) {
      const res = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', body)
      assert.equal(res.statusCode, 400, JSON.stringify(body))
      assert.match(readJson(res).error, /JSON 对象/)
    }
    assert.equal(opens.length, 0)
  })

  it('surfaces Explorer launch failures as a clear 503', async () => {
    const { host } = makeHost({
      openTarget: async () => {
        throw new Error('boom')
      },
    })
    const res = await callRoute(host, 'POST', '/roundtable-ai/workspace/open', {
      sessionId: 's_alpha',
      path: 'docs',
    })
    assert.equal(res.statusCode, 503)
    const data = readJson(res)
    assert.equal(data.ok, false)
    assert.match(data.error, /打开资源管理器失败：boom/)
    assert.equal('available' in data, false)
  })
})

/* ---------------------------------------------------------- openInExplorer */

function fakeSpawn({ emitError = false } = {}) {
  const calls = []
  const impl = (command, args, options) => {
    calls.push({ command, args, options })
    const child = new EventEmitter()
    child.unref = () => {
      child.unrefCalled = true
    }
    if (emitError) {
      queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn explorer.exe ENOENT'), { code: 'ENOENT' })))
    }
    return child
  }
  impl.calls = calls
  return impl
}

describe('openInExplorer command construction', () => {
  it('uses explorer.exe for Windows, /select, for files, detached and without a shell', async () => {
    const dirImpl = fakeSpawn()
    const dirResult = await openInExplorer('C:\\work\\out', { platform: 'win32', spawnImpl: dirImpl, settleMs: 5, kind: 'dir' })
    assert.equal(dirResult.launched, true)
    assert.equal(dirResult.command, 'explorer.exe')
    assert.deepEqual(dirImpl.calls[0], {
      command: 'explorer.exe',
      args: ['C:\\work\\out'],
      options: { detached: true, stdio: 'ignore', windowsHide: false },
    })

    const fileImpl = fakeSpawn()
    const filePath = 'C:\\work\\out\\report.md'
    const fileResult = await openInExplorer(filePath, { platform: 'win32', spawnImpl: fileImpl, settleMs: 5, kind: 'file' })
    assert.equal(fileResult.command, 'explorer.exe')
    assert.deepEqual(fileImpl.calls[0].args, ['/select,', filePath])
    assert.equal(fileImpl.calls[0].options.detached, true)
  })

  it('uses open -R / xdg-open on other platforms', async () => {
    const mac = fakeSpawn()
    await openInExplorer('/tmp/out/report.md', { platform: 'darwin', spawnImpl: mac, settleMs: 5, kind: 'file' })
    assert.deepEqual(mac.calls[0].command, 'open')
    assert.deepEqual(mac.calls[0].args, ['-R', '/tmp/out/report.md'])

    const linux = fakeSpawn()
    await openInExplorer('/tmp/out', { platform: 'linux', spawnImpl: linux, settleMs: 5, kind: 'dir' })
    assert.equal(linux.calls[0].command, 'xdg-open')
    assert.deepEqual(linux.calls[0].args, ['/tmp/out'])
  })

  it('rejects with a 503 when spawn fails synchronously or emits error', async () => {
    const emitting = fakeSpawn({ emitError: true })
    await assert.rejects(
      openInExplorer('C:\\work', { platform: 'win32', spawnImpl: emitting, settleMs: 50 }),
      (error) => error.status === 503 && /打开资源管理器失败/.test(error.message) && /ENOENT/.test(error.message),
    )
    const throwing = () => {
      throw new Error('blocked by policy')
    }
    await assert.rejects(
      openInExplorer('C:\\work', { platform: 'win32', spawnImpl: throwing, settleMs: 5 }),
      (error) => error.status === 503 && /打开资源管理器失败：blocked by policy/.test(error.message),
    )
  })
})

/* ------------------------------------------------------- index integration */

describe('index.js route registration', () => {
  it('registers the workspace routes beside the existing native routes and wires the working directory base', async () => {
    const dataDir = await makeTemp('roundtable-workspace-data-')
    const previousPort = process.env.ROUNDTABLE_AI_PORT
    const previousDataDir = process.env.ROUNDTABLE_AI_DATA_DIR
    process.env.ROUNDTABLE_AI_PORT = '0'
    process.env.ROUNDTABLE_AI_DATA_DIR = dataDir

    const disposers = []
    const routes = new Map()
    const tools = new Map()
    const officeKitCalls = []
    let officeKit
    let injectCalls = 0
    const web = {
      webServer: {
        getOrigin: () => 'http://127.0.0.1:1',
        register(route) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
      effect(factory) {
        const dispose = factory()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
    }
    const ctx = {
      effect(factory) {
        const dispose = factory()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      },
      inject(_deps, callback) {
        injectCalls += 1
        callback(web)
      },
      get(name) {
        if (name === 'workingDirectory') {
          return { defaultDirectory: base, get: () => base }
        }
        if (name === 'officeKit') return officeKit
        return undefined
      },
      tools: {
        register(tool) {
          tools.set(tool.name, tool)
          return () => tools.delete(tool.name)
        },
      },
      agents: {},
    }

    try {
      const mod = await import('../index.js')
      assert.equal(mod.name, 'roundtable-ai')
      mod.apply(ctx)
      assert.equal(injectCalls, 1)

      for (const path of [
        '/roundtable-ai/workspace',
        '/roundtable-ai/workspace/file',
        '/roundtable-ai/workspace/preview',
        '/roundtable-ai/workspace/open',
      ]) {
        const route = routes.get(path)
        assert.ok(route, `${path} registered`)
        assert.equal(route.kind, 'exact', path)
        assert.equal(route.auth, 'anonymous', path)
        assert.equal(typeof route.handler, 'function', path)
      }
      for (const path of [
        '/roundtable-ai/skills',
        '/roundtable-ai/harness-info',
        '/roundtable-ai/harness/open',
        '/roundtable-ai/harness/close',
        '/roundtable-ai/harness-bridge',
        '/roundtable-ai/shared',
        '/roundtable-ai/api',
      ]) {
        assert.ok(routes.has(path), `existing route ${path} stays registered`)
      }
      assert.equal(routes.has('/roundtable-ai/boot'), false, 'classic boot route is removed')
      assert.equal(routes.has('/roundtable-ai'), false, 'web redirect route is removed')
      assert.ok(tools.size >= 7, 'roundtable tools still register')

      const listRoute = routes.get('/roundtable-ai/workspace')
      // The real handler only reads req.method/req.url, so drive it with a plain object.
      const listReq = { method: 'GET', url: workspaceUrl({ sessionId: 's_route', scope: 'root' }) }
      const listed = makeRes()
      await listRoute.handler(listReq, listed)
      assert.equal(listed.statusCode, 200)
      const listData = readJson(listed)
      assert.equal(listData.ok, true)
      assert.equal(listData.scope, 'root')
      assert.equal(listData.root, baseReal)
      assert.equal(listData.sessionRoot, join(baseReal, WORKSPACE_DIR_NAME, 's_route'))
      assert.ok(listData.entries.some((entry) => entry.name === 'godot_bridge_demo'))

      const sessionReq = { method: 'GET', url: workspaceUrl({ sessionId: 's_route', scope: 'session' }) }
      const sessionRes = makeRes()
      await listRoute.handler(sessionReq, sessionRes)
      assert.equal(sessionRes.statusCode, 200)
      const sessionData = readJson(sessionRes)
      assert.equal(sessionData.root, join(baseReal, WORKSPACE_DIR_NAME, 's_route'))
      assert.ok((await stat(join(baseReal, WORKSPACE_DIR_NAME, 's_route'))).isDirectory())

      const fileRoute = routes.get('/roundtable-ai/workspace/file')
      const missingReq = { method: 'GET', url: fileUrl({ sessionId: 's_route', path: 'nope.md' }) }
      const missingRes = makeRes()
      await fileRoute.handler(missingReq, missingRes)
      assert.equal(missingRes.statusCode, 404)
      assert.match(readJson(missingRes).error, /文件不存在/)

      const badSessionReq = { method: 'GET', url: workspaceUrl({ sessionId: '../evil' }) }
      const badSessionRes = makeRes()
      await listRoute.handler(badSessionReq, badSessionRes)
      assert.equal(badSessionRes.statusCode, 400)
      assert.match(readJson(badSessionRes).error, /sessionId/)

      const postListReq = { method: 'POST', url: workspaceUrl({ sessionId: 's_route' }) }
      const postListRes = makeRes()
      await listRoute.handler(postListReq, postListRes)
      assert.equal(postListRes.statusCode, 405)

      // Open is exercised through index.js only with invalid input, so the real
      // Explorer is never launched.
      const openRoute = routes.get('/roundtable-ai/workspace/open')
      const openReq = Readable.from([Buffer.from(JSON.stringify({ sessionId: 's_alpha', path: '../outside' }))])
      openReq.method = 'POST'
      openReq.url = '/roundtable-ai/workspace/open'
      const openRes = makeRes()
      await openRoute.handler(openReq, openRes)
      assert.equal(openRes.statusCode, 400)
      assert.match(readJson(openRes).error, /\.\./)

      const openGet = { method: 'GET', url: '/roundtable-ai/workspace/open' }
      const openGetRes = makeRes()
      await openRoute.handler(openGet, openGetRes)
      assert.equal(openGetRes.statusCode, 405)

      // Preview: HTML keeps its sandboxing CSP through the real index.js route.
      const previewRoute = routes.get('/roundtable-ai/workspace/preview')
      const htmlReq = { method: 'GET', url: previewUrl({ scope: 'root', path: 'reports/chart.html' }) }
      const htmlRes = makeRes()
      await previewRoute.handler(htmlReq, htmlRes)
      assert.equal(htmlRes.statusCode, 200)
      assert.equal(htmlRes.headers['content-type'], 'text/html; charset=utf-8')
      assert.equal(htmlRes.headers['content-security-policy'], EXPECTED_HTML_CSP)
      assert.equal(htmlRes.body.toString('utf8'), CHART_HTML)

      // Office without DSH's officeKit service: 503 with a clear message.
      const noEngineReq = { method: 'GET', url: previewUrl({ scope: 'root', path: 'reports/sample.docx' }) }
      const noEngineRes = makeRes()
      await previewRoute.handler(noEngineReq, noEngineRes)
      assert.equal(noEngineRes.statusCode, 503)
      assert.equal(readJson(noEngineRes).ok, false)
      assert.equal(readJson(noEngineRes).available, false)
      assert.match(readJson(noEngineRes).error, /当前 DSH 缺少 Office 预览引擎/)
      assert.equal(officeKitCalls.length, 0)

      // With an officeKit service: convert is called with the documented
      // request shape and foreground priority, and the returned PDF is served.
      const fakePdf = Buffer.from('%PDF-1.7\nconverted by fake officeKit\n')
      officeKit = {
        async convert(request, signal) {
          const read = await request.source.read(signal, 1024 * 1024)
          officeKitCalls.push({ request, signal, bytes: read.bytes, version: read.version })
          return { pdf: new Uint8Array(fakePdf), missingFonts: [], cacheKey: 'k', generation: 'g' }
        },
      }
      const officeReq = { method: 'GET', url: previewUrl({ scope: 'root', path: 'reports/sample.xlsx' }) }
      const officeRes = makeRes()
      await previewRoute.handler(officeReq, officeRes)
      assert.equal(officeRes.statusCode, 200)
      assert.equal(officeRes.headers['content-type'], 'application/pdf')
      assert.match(officeRes.headers['content-disposition'], /^inline; filename="sample\.pdf"/)
      assert.ok(officeRes.body.equals(fakePdf))
      assert.equal(officeKitCalls.length, 1)
      const officeCall = officeKitCalls[0]
      assert.equal(officeCall.request.extension, 'xlsx')
      assert.equal(officeCall.request.priority, 'foreground')
      assert.equal(typeof officeCall.request.source.key, 'string')
      assert.equal(typeof officeCall.request.source.version, 'string')
      assert.equal(officeCall.request.source.bytes, OFFICE_FIXTURE('xlsx').length)
      assert.equal(typeof officeCall.request.source.read, 'function')
      assert.ok(officeCall.signal instanceof AbortSignal, 'converter receives an AbortSignal timeout')
      assert.ok(Buffer.from(officeCall.bytes).equals(OFFICE_FIXTURE('xlsx')))
      assert.equal(officeCall.version, officeCall.request.source.version)

      const previewPost = { method: 'POST', url: previewUrl({ scope: 'root', path: 'reports/chart.html' }) }
      const previewPostRes = makeRes()
      await previewRoute.handler(previewPost, previewPostRes)
      assert.equal(previewPostRes.statusCode, 405)

      // Let the embedded app server reach a steady state before closing it.
      await new Promise((resolveWait) => setTimeout(resolveWait, 200))
    } finally {
      for (const dispose of disposers.reverse()) {
        try {
          await dispose()
        } catch {
          /* the embedded app server may already be closed */
        }
      }
      if (previousPort === undefined) delete process.env.ROUNDTABLE_AI_PORT
      else process.env.ROUNDTABLE_AI_PORT = previousPort
      if (previousDataDir === undefined) delete process.env.ROUNDTABLE_AI_DATA_DIR
      else process.env.ROUNDTABLE_AI_DATA_DIR = previousDataDir
    }
  })
})
