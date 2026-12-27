// 0.2.21 / 0.2.22 regression tests.
//
// 0.2.21 retires the plugin's custom "产物与预览" drawer (本会话/工作区 tabs,
// 对话中的链接, PDF iframe). Message links and deliverable cards open Harness's
// native document preview / browser through ctx.sidebarRight, and the top-bar
// artifact button now lists the current roundtable session's files in a small
// popover whose rows use the same native preview. 0.2.22 drops the sidebar
// footer caption.
//
// `client.js` is a __ModuleLoader__ script rather than an ES module; the loader
// is stubbed so its factory (and the native bridge) can be exercised here without
// a DSH host. Pure helpers exported by native-app.js cover the file-addressing
// grammar that document preview claims.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL, fileURLToPath } from 'node:url'

import {
  absoluteLinkPath,
  dshFileAddressFor,
  nativeFileTargetOf,
} from '../app/public/native-app.js'
import nativeStyles from '../app/public/native-app.styles.js'
import starStyles from '../app/public/star-hall.styles.js'

const nativeSource = readFileSync(new URL('../app/public/native-app.js', import.meta.url), 'utf8')
const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const nativeCss = String(nativeStyles)
const starCss = String(starStyles)

let clientLoads = 0

/** Evaluate client.js against a stubbed module loader and return its exports. */
async function loadClient() {
  let handoff = null
  globalThis.window = {
    __ModuleLoader__: { load(value) { handoff = value } },
    localStorage: {},
    innerWidth: 1440,
    addEventListener() {},
    removeEventListener() {},
    open() { return null },
  }
  clientLoads += 1
  const location = pathToFileURL(fileURLToPath(new URL('../client.js', import.meta.url))).href
  await import(`${location}?native-preview=${clientLoads}`)
  assert.ok(handoff, 'client.js must register with window.__ModuleLoader__')
  assert.equal(handoff.id, 'dsh-roundtable-ai')
  return handoff.factory((name) => {
    assert.equal(name, 'react')
    return { createElement() { return null } }
  })
}

/**
 * A mock client ctx mirroring the two sources the bridge reads:
 *  - sessions.list (`retainedBy.mainView` identifies the selected Session while
 *    the roundtable main panel is active);
 *  - ctx.sidebarRight, which throws "no session surface is mounted" until the
 *    Conversation is on screen again.
 */
function createHost(options = {}) {
  const calls = []
  const state = { activePanelId: options.initialPanel ?? 'roundtable-ai' }
  const sessionId = 'dsh-6a3f'
  const listState = {
    ids: [sessionId],
    byId: { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 } } },
    projectionsBySession: {},
  }
  const sessions = options.sessions !== undefined
    ? options.sessions
    : { list: { getSnapshot: () => listState } }
  const registry = options.registry !== undefined
    ? options.registry
    : {
        get: (kind) => (kind === 'browser' ? { kind } : undefined),
        candidates: (address) => (String(address).startsWith('dsh-resource://file/') ? [{ kind: 'text' }] : []),
      }
  const sidebarRight = 'sidebarRight' in options
    ? options.sidebarRight
    : {
        mounted: { getSnapshot: () => (state.activePanelId === null ? sessionId : undefined) },
        openTab(kind, tabOptions) {
          if (state.activePanelId !== null) throw new Error('sidebarRight: no session surface is mounted')
          calls.push({ type: 'openTab', kind, options: tabOptions })
        },
        openResource(address) {
          if (state.activePanelId !== null) throw new Error('sidebarRight: no session surface is mounted')
          calls.push({ type: 'openResource', address })
        },
      }
  const ctx = {
    get(name) {
      if (name === 'sessions') return sessions
      if (name === 'sidebarRightTabs') return registry
      if (name === 'uiSession') return options.uiSession
      return undefined
    },
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: state.activePanelId }), subscribe: () => () => {} },
      selectPanel(next) {
        calls.push({ type: 'selectPanel', panelId: next })
        state.activePanelId = next
      },
    },
    sidebarRight,
  }
  return { ctx, calls, state, sessionId }
}

/* ------------------------------------------------------------------ 0.2.21 */

test('client.js injects sidebarRight and hands createNativeApp a native bridge', async () => {
  const client = await loadClient()
  assert.deepEqual(client.inject, ['slots', 'layout', 'sidebarRight'])
  assert.equal(typeof client.apply, 'function')
  assert.equal(typeof client.createNativeBridge, 'function')
  // The panel passes the bridge into createNativeApp.
  assert.match(clientSource, /nativeBridge,/)
  assert.match(clientSource, /createNativeBridge\(ctx\)/)
  // Keep the established cache token; the shared route is no-store.
  assert.match(clientSource, /NATIVE_APP_URL = '\/roundtable-ai\/shared\/native-app\.js\?v=20261228-firstrun'/)
})

test('apply() still registers the roundtable main panel and sidebar icon', async () => {
  const client = await loadClient()
  const { ctx } = createHost()
  const registered = []
  ctx.slots = {
    inject(name, factory) {
      registered.push({ name, value: factory() })
      return () => {}
    },
    register(options, component) { return { options, component } },
  }
  ctx.effect = () => () => {}
  client.apply(ctx)
  assert.deepEqual(registered.map((entry) => entry.name), ['main', 'sidebar.panellist'])
  assert.equal(registered[0].value.options.key, 'roundtable-ai')
  assert.equal(typeof registered[0].value.component, 'function')
  assert.equal(registered[1].value.options.id, 'roundtable-ai')
})

test('current DSH session id comes from mainView retention while the roundtable panel is active', async () => {
  const client = await loadClient()
  const { ctx } = createHost()
  const bridge = client.createNativeBridge(ctx, { attempts: 3, delayMs: 1 })
  assert.equal(bridge.getSessionId(), 'dsh-6a3f')
})

test('session id falls back to uiSession.adapter.current, then sidebarRight.mounted', async () => {
  const client = await loadClient()
  const emptySessions = { list: { getSnapshot: () => ({ byId: {}, projectionsBySession: {} }) } }
  const uiHost = createHost({
    sessions: emptySessions,
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'ui-only-session' }) } } },
  })
  assert.equal(
    client.createNativeBridge(uiHost.ctx, { attempts: 2, delayMs: 1 }).getSessionId(),
    'ui-only-session',
  )

  const mountedHost = createHost({
    initialPanel: null,
    sessions: emptySessions,
    sidebarRight: {
      mounted: { getSnapshot: () => 'mounted-session' },
      openTab() {},
      openResource() {},
    },
  })
  assert.equal(
    client.createNativeBridge(mountedHost.ctx, { attempts: 2, delayMs: 1 }).getSessionId(),
    'mounted-session',
  )
})

test('session id is empty (no throw) when no source is available', async () => {
  const client = await loadClient()
  const emptySessions = { list: { getSnapshot: () => ({ byId: {}, projectionsBySession: {} }) } }
  const host = createHost({
    sessions: emptySessions,
    sidebarRight: { mounted: { getSnapshot: () => undefined }, openTab() {}, openResource() {} },
  })
  assert.equal(client.createNativeBridge(host.ctx, { attempts: 2, delayMs: 1 }).getSessionId(), '')
})

test('openBrowser returns to the Conversation, then opens a native browser tab with params.url', async () => {
  const client = await loadClient()
  const host = createHost()
  const bridge = client.createNativeBridge(host.ctx, { attempts: 3, delayMs: 1 })
  const result = await bridge.openBrowser('https://example.com/report?x=1')
  assert.equal(result.ok, true)
  assert.deepEqual(host.calls, [
    { type: 'selectPanel', panelId: null },
    { type: 'openTab', kind: 'browser', options: { params: { url: 'https://example.com/report?x=1' } } },
  ])
  assert.equal(host.state.activePanelId, null)
})

test('openBrowser rejects non-http(s) URLs without leaving the panel', async () => {
  const client = await loadClient()
  for (const url of ['javascript:alert(1)', 'file:///C:/secret.txt', 'data:text/html,hi', 'not a url', '']) {
    const host = createHost()
    const bridge = client.createNativeBridge(host.ctx, { attempts: 2, delayMs: 1 })
    const result = await bridge.openBrowser(url)
    assert.equal(result.ok, false, `${url} must be rejected`)
    assert.deepEqual(host.calls, [], `${url} must not touch layout or sidebarRight`)
  }
})

test('openBrowser returns a failure (not a throw) when the browser tab type is not registered', async () => {
  const client = await loadClient()
  const host = createHost({
    registry: { get: () => undefined, candidates: () => [] },
  })
  const bridge = client.createNativeBridge(host.ctx, { attempts: 2, delayMs: 1 })
  const result = await bridge.openBrowser('https://example.com')
  assert.equal(result.ok, false)
  assert.match(result.error, /浏览器未启用/)
  assert.deepEqual(host.calls, [])
})

test('openResource returns to the Conversation and opens the Session file address', async () => {
  const client = await loadClient()
  const host = createHost()
  const bridge = client.createNativeBridge(host.ctx, { attempts: 3, delayMs: 1 })
  const address = 'dsh-resource://file/session/dsh-6a3f/C:/work/project/roundtable/s_1/output/deck.pptx'
  const result = await bridge.openResource(address)
  assert.equal(result.ok, true)
  assert.deepEqual(host.calls, [
    { type: 'selectPanel', panelId: null },
    { type: 'openResource', address },
  ])
})

test('openResource pre-checks stay in place: no viewer, no session, bad address, no sidebarRight', async () => {
  const client = await loadClient()
  const address = 'dsh-resource://file/session/dsh-6a3f/C:/work/project/a.txt'

  const noViewer = createHost({ registry: { get: () => undefined, candidates: () => [] } })
  let result = await client.createNativeBridge(noViewer.ctx, { attempts: 2, delayMs: 1 }).openResource(address)
  assert.equal(result.ok, false)
  assert.match(result.error, /查看器/)
  assert.deepEqual(noViewer.calls, [])

  const noSession = createHost({
    sessions: { list: { getSnapshot: () => ({ byId: {}, projectionsBySession: {} }) } },
  })
  result = await client.createNativeBridge(noSession.ctx, { attempts: 2, delayMs: 1 }).openResource(address)
  assert.equal(result.ok, false)
  assert.match(result.error, /无法确定当前 Harness 会话/)
  assert.deepEqual(noSession.calls, [])

  const badAddress = createHost()
  result = await client.createNativeBridge(badAddress.ctx, { attempts: 2, delayMs: 1 }).openResource('https://example.com')
  assert.equal(result.ok, false)
  assert.deepEqual(badAddress.calls, [])

  const missingSidebar = createHost({ sidebarRight: null })
  result = await client.createNativeBridge(missingSidebar.ctx, { attempts: 2, delayMs: 1 }).openResource(address)
  assert.equal(result.ok, false)
  assert.match(result.error, /原生预览不可用/)
  assert.deepEqual(missingSidebar.calls, [])
})

test('native opens retry while Harness mounts the Session surface, then stop on success', async () => {
  const client = await loadClient()
  const host = createHost()
  let attempts = 0
  host.ctx.sidebarRight.openResource = (address) => {
    attempts += 1
    if (attempts < 3) throw new Error('sidebarRight: no session surface is mounted')
    host.calls.push({ type: 'openResource', address })
  }
  const bridge = client.createNativeBridge(host.ctx, { attempts: 10, delayMs: 1 })
  const address = 'dsh-resource://file/session/dsh-6a3f/C:/work/project/a.txt'
  const result = await bridge.openResource(address)
  assert.equal(result.ok, true)
  assert.equal(result.attempts, 3)
  assert.equal(attempts, 3)
  assert.deepEqual(host.calls, [
    { type: 'selectPanel', panelId: null },
    { type: 'openResource', address },
  ])
})

test('native opens give up with the surface error instead of looping forever', async () => {
  const client = await loadClient()
  const host = createHost()
  host.ctx.sidebarRight.openResource = () => {
    throw new Error('sidebarRight: no session surface is mounted')
  }
  const bridge = client.createNativeBridge(host.ctx, { attempts: 3, delayMs: 1 })
  const result = await bridge.openResource('dsh-resource://file/session/dsh-6a3f/C:/work/project/a.txt')
  assert.equal(result.ok, false)
  assert.equal(result.attempts, 3)
  assert.match(result.error, /no session surface is mounted/)
})

/* ----------------------------------------------------- address grammar */

test('dshFileAddressFor builds dsh-resource://file/session/<id>/<encoded path> like fileAddressFor', () => {
  assert.equal(
    dshFileAddressFor('dsh-6a3f', 'C:\\work\\project\\roundtable\\s_1\\报告 2026 #1.docx'),
    'dsh-resource://file/session/dsh-6a3f/C:/work/project/roundtable/s_1/%E6%8A%A5%E5%91%8A%202026%20%231.docx',
  )
  // Leading ./ is dropped; a colon stays literal; space, ?, & and % are encoded.
  assert.equal(
    dshFileAddressFor('dsh-6a3f', './output/a b?c&d%e.pdf'),
    'dsh-resource://file/session/dsh-6a3f/output/a%20b%3Fc%26d%25e.pdf',
  )
  // Relative paths are allowed (document preview resolves them against the Session workspace).
  assert.equal(dshFileAddressFor('dsh-6a3f', 'notes/a.md'), 'dsh-resource://file/session/dsh-6a3f/notes/a.md')
  // `sessionFileAddress` splits the path on `/` without special-casing UNC, so
  // `//server/share/x.txt` keeps both empty leading segments (three slashes
  // after the Session id). Match that helper byte for byte.
  assert.equal(
    dshFileAddressFor('dsh-6a3f', '\\\\server\\share\\x.txt'),
    'dsh-resource://file/session/dsh-6a3f///server/share/x.txt',
  )
  // Session ids are component-encoded, drive-letter colons are not.
  assert.equal(dshFileAddressFor('a b', 'C:/x/y.txt'), 'dsh-resource://file/session/a%20b/C:/x/y.txt')
  assert.equal(dshFileAddressFor('', 'C:/x/y.txt'), '')
  assert.equal(dshFileAddressFor('dsh-6a3f', ''), '')
})

test('nativeFileTargetOf uses the resolved absolute path for workspace files', () => {
  const resolved = {
    kind: 'file',
    ok: true,
    scope: 'session',
    path: 'output/deck.pptx',
    absolute: 'C:\\work\\project\\roundtable\\s_1\\output\\deck.pptx',
  }
  assert.deepEqual(nativeFileTargetOf('output/deck.pptx', resolved), {
    path: 'C:\\work\\project\\roundtable\\s_1\\output\\deck.pptx',
    name: 'deck.pptx',
    scope: 'session',
    relativePath: 'output/deck.pptx',
  })
  assert.equal(
    nativeFileTargetOf('C:/work/project/notes/a.md', {
      ...resolved, scope: 'root', path: 'notes/a.md', absolute: 'C:/work/project/notes/a.md',
    }).scope,
    'root',
  )
})

test('absolute links outside the roundtable roots still open natively; prose and relative escapes do not', () => {
  // Outside workspace: resolveLinkTarget returns ok:false, but an absolute path is still a valid preview target.
  const outside = nativeFileTargetOf('D:\\reports\\deck.xlsx', {
    kind: 'file', ok: false, raw: 'D:\\reports\\deck.xlsx', error: '路径不在当前会话或工作区内',
  })
  assert.deepEqual(outside, {
    path: 'D:\\reports\\deck.xlsx',
    name: 'deck.xlsx',
    scope: '',
    relativePath: '',
  })
  // file:// URLs become absolute local paths.
  assert.equal(absoluteLinkPath('file:///D:/reports/a%20b.pdf'), 'D:/reports/a b.pdf')
  assert.equal(
    nativeFileTargetOf('file:///D:/reports/a%20b.pdf', { kind: 'file', ok: false, raw: 'file:///D:/reports/a%20b.pdf' }).path,
    'D:/reports/a b.pdf',
  )
  // POSIX absolute files are accepted when they carry an extension or a directory slash.
  assert.equal(absoluteLinkPath('/home/user/notes/a.md'), '/home/user/notes/a.md')
  assert.equal(absoluteLinkPath('/home/user/folder/'), '/home/user/folder/')
  // Prose like /api/chat is not a local file; relative escapes are never resolved to absolute.
  assert.equal(absoluteLinkPath('/api/chat'), '')
  assert.equal(nativeFileTargetOf('/api/chat', { kind: 'file', ok: false, raw: '/api/chat' }), null)
  assert.equal(nativeFileTargetOf('../secret.txt', { kind: 'file', ok: false, raw: '../secret.txt' }), null)
  // URLs are handled by the browser path, not as files.
  assert.equal(nativeFileTargetOf('https://example.com/a.pdf', { kind: 'url', ok: true, url: 'https://example.com/a.pdf' }), null)
})

/* ------------------------------------------------- native-app wiring */

test('native-app opens files/URLs through the bridge and keeps fallbacks (Explorer, window.open)', () => {
  assert.match(nativeSource, /nativeBridge = options\.nativeBridge/)
  assert.match(nativeSource, /nativeBridge\.getSessionId/)
  assert.match(nativeSource, /nativeCall\('openResource', address\)/)
  assert.match(nativeSource, /nativeCall\('openBrowser', value\)/)
  assert.match(nativeSource, /dshFileAddressFor\(dshSessionId, target\.path\)/)
  // Fallbacks: Explorer via /workspace/open for files, window.open for URLs.
  assert.match(nativeSource, /requestJson\('\/workspace\/open'/)
  assert.match(nativeSource, /window\.open\(value, '_blank', 'noopener,noreferrer'\)/)
  // "打开文件所在地" is still the plugin's Explorer route.
  assert.match(nativeSource, /title: '打开文件所在地'/)
  assert.match(nativeSource, /revealResolvedFile\(file\.resolved\)/)
})

test('message links, deliverable cards and the top-bar artifact list use native behavior', () => {
  assert.match(nativeSource, /const fileTarget = nativeFileTargetOf\(raw, resolved\)/)
  assert.match(nativeSource, /await openNativeFile\(fileTarget\)/)
  assert.match(nativeSource, /await openWebLink\(resolved\.url\)/)
  assert.match(nativeSource, /title: `在 Harness 中预览 \$\{file\.name\}`/)
  assert.match(nativeSource, /'aria-label': artifactOpen \? '收起本会话产物' : '打开本会话产物'/)
  assert.match(nativeSource, /onClick: toggleArtifacts/)
  assert.match(nativeSource, /const toggleArtifacts = \(\) => \{/)
  assert.match(nativeSource, /const loadArtifactDir = async \(dir = ''\) => \{/)
  assert.match(nativeSource, /const openArtifactEntry = async \(entry\) => \{/)
  // Popover rows call the same native preview path as cards/links.
  assert.match(nativeSource, /await openNativeFile\(\{[\s\S]{0,220}scope: 'session'/)
  // The list is the current roundtable session only: /workspace with scope=session.
  assert.match(nativeSource, /new URLSearchParams\(\{ sessionId: session\.id, scope: 'session' \}\)/)
  // No tabs, conversation links block or iframe inside the popover.
  assert.match(nativeSource, /className: 'rtn-artifact-pop'/)
  assert.equal((nativeSource.match(/className: 'rtn-artifact-pop'/g) || []).length, 1)
})

test('the custom artifact drawer, scope tabs, conversation links and PDF iframe are retired', () => {
  for (const gone of [
    'artifactSidebarNode',
    'artifactScope',
    'artifactPreview',
    'artifactAddressDraft',
    'switchArtifactScope',
    'navigateArtifact',
    'selectArtifactEntry',
    'rtn-artifact-backdrop',
    'rtn-artifact-sidebar',
    'rtn-artifact-tabs',
    'rtn-artifact-links',
    'rtn-artifact-preview',
    'rtn-artifact-pdf-frame',
    'artifactDownloadUrl',
    '对话中的链接',
    '产物与预览',
  ]) {
    assert.ok(!nativeSource.includes(gone), `native-app.js still contains ${gone}`)
  }
  assert.ok(!nativeSource.includes('星图厅 · 原生圆桌'))
})

test('obsolete artifact drawer CSS is removed, its top-bar trigger and list popover remain styled', () => {
  for (const gone of [
    '.rtn-artifact-backdrop',
    '.rtn-artifact-sidebar',
    '.rtn-artifact-tabs',
    '.rtn-artifact-links',
    '.rtn-artifact-preview',
    '.rtn-artifact-pdf-frame',
    '.rtn-artifact-frame',
    '.rtn-artifact-code',
  ]) {
    assert.ok(!nativeCss.includes(gone), `native-app.styles.js still contains ${gone}`)
    assert.ok(!starCss.includes(gone), `star-hall.styles.js still contains ${gone}`)
  }
  // The top-bar artifact trigger and the file-card reveal icon stay styled.
  assert.match(nativeCss, /\.rtn-artifact-btn \{/)
  assert.match(nativeCss, /\.rtn-artifact-btn-icon \{/)
  assert.match(nativeCss, /\.rtn-artifact-glyph \{/)
  assert.match(starCss, /\.rtn-app \.rtn-artifact-btn-icon \{/)
  // The narrow-screen top-actions rule shared the old drawer's media block; it survives.
  assert.match(nativeCss, /@media \(max-width: 700px\) \{\s*\.rtn-top-actions \{\s*right: 10px;/)
  // 0.2.21: the replacement list popover is styled (and only the popover, not a drawer).
  for (const rule of [
    '.rtn-artifact-pop {',
    '.rtn-artifact-pop-head {',
    '.rtn-artifact-pop-list {',
    '.rtn-artifact-pop-row {',
    '.rtn-artifact-pop-empty {',
    '.rtn-artifact-pop-foot {',
  ]) {
    assert.ok(nativeCss.includes(rule), `native-app.styles.js must style ${rule}`)
  }
})

/* ------------------------------------------------------------------ 0.2.22 */

test('sidebar footer caption is removed while settings/theme controls remain', () => {
  assert.ok(!nativeSource.includes('星图厅 · 原生圆桌'))
  assert.ok(!nativeSource.includes('rtn-side-caption'))
  assert.ok(!starCss.includes('rtn-side-caption'))
  // Settings gear + theme toggle still live in the footer and keep their handlers.
  assert.match(nativeSource, /id: 'rtn-settings-gear'[\s\S]{0,900}h\('span', null, '设置'\)/)
  assert.match(nativeSource, /className: 'rtn-side-foot-btn rtn-theme-toggle'/)
  assert.match(nativeSource, /onClick: toggleTheme/)
  // 0.2.28: no manual onboarding entry anywhere; it is first-open only.
  assert.doesNotMatch(nativeSource, /\bopenOnboarding\b/)
  assert.match(nativeSource, /shouldShowOnboarding\(storage\)/)
  assert.match(nativeSource, /markOnboardingSeen\(storage\)/)
  assert.match(nativeSource, /openSettings\(\)/)
  // The footer wrapper still exists so the row can sit at the bottom.
  assert.match(nativeSource, /className: 'rtn-side-legacy-foot rtn-legacy-ui rtn-legacy-inline'/)
  assert.match(nativeSource, /className: 'rtn-side-foot'/)
})

test('footer spacing reclaims the caption area and sits at the bottom of the sidebar', () => {
  // margin-top:auto pins the footer to the bottom; the 2px bottom padding keeps
  // the row off the panel edge now that the caption no longer occupies that space.
  assert.match(starCss, /\.rtn-app \.rtn-side-legacy-foot \{[^}]*margin-top:\s*auto;[^}]*padding:\s*12px 0 2px;/)
  assert.match(starCss, /\.rtn-app \.rtn-side-foot \{[^}]*display:\s*flex;/)
  // The legacy native rule and the star theme wrapper still agree on the wrapper.
  assert.match(nativeCss, /\.rtn-side-legacy-foot \{\s*margin-top:\s*auto;/)
  assert.match(starCss, /\.rtn-app \.rtn-side-legacy-foot\.rtn-legacy-ui \{/)
  // The theme/settings row keeps its divider (border-top comes from .rtn-side-foot).
  assert.match(nativeCss, /\.rtn-side-foot \{[^}]*border-top:\s*1px solid/)
})

test('the retired drawer\'s back glyph is wired to real actions', () => {
  assert.match(nativeSource, /name: 'back'/)
  // Card editor 返回 button and the artifact list's 返回上级 button both use it.
  assert.match(nativeSource, /className: 'rtn-button rtn-card-back'/)
  assert.match(nativeSource, /className: 'rtn-artifact-pop-back'/)
  assert.match(nativeCss, /\.rtn-button\.rtn-card-back \{/)
})
