window.__ModuleLoader__.load({
  id: 'dsh-roundtable-ai',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NATIVE_PANEL_ID = 'roundtable-ai'
    // Keep the large panel module cache-busted when the client bundle changes.
    // Existing tests pin this token; the shared route already sends
    // `cache-control: no-store`, so the panel module is never served stale.
    const NATIVE_APP_URL = '/roundtable-ai/shared/native-app.js?v=20261228-firstrun'

    function RoundtableIcon({ size = 18 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        style: { display: 'block' },
      },
        h('circle', { cx: 12, cy: 13.2, r: 6.4 }),
        h('circle', { cx: 12, cy: 13.2, r: 2.5 }),
        h('path', { d: 'M12 4.6v2.2M5.2 17.8l1.8-1M18.8 17.8l-1.8-1' }),
        h('circle', { cx: 12, cy: 3.8, r: 1.65, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 4.1, cy: 18.8, r: 1.65, fill: 'currentColor', stroke: 'none' }),
        h('circle', { cx: 19.9, cy: 18.8, r: 1.65, fill: 'currentColor', stroke: 'none' }),
      )
    }

    const safeRead = (read) => {
      try {
        return read()
      } catch {
        return undefined
      }
    }

    /**
     * Client-side bridge for Harness-native previews (0.2.21).
     *
     * The roundtable panel occupies the `main` slot, so Harness's right sidebar
     * (`ctx.sidebarRight`) cannot show while it is active: `sidebarRight` treats a
     * global main panel as "no session surface mounted" and its sidebar session
     * subtrees are hidden. Every native open therefore first returns to the
     * Conversation (`ctx.layout.selectPanel(null)`) and then calls the public
     * `sidebarRight.openTab` / `sidebarRight.openResource` API. Once the main
     * slot swaps back, the selected Session is still retained by
     * `ui-workspace` (`retainedBy.mainView`), so the sidebar's Session store is
     * adopted for the new tab; the API call is retried for a short window to
     * bridge that React commit. Failures are reported, never thrown at the UI.
     *
     * Exposed as a plain object so `native-app.js` stays unit-testable without a
     * DSH host: `getSessionId()`, `openBrowser(url)`, `openResource(address)`.
     */
    function createNativeBridge(ctx, options = {}) {
      const attempts = Number.isFinite(options.attempts) ? Math.max(1, Math.floor(options.attempts)) : 30
      const delayMs = Number.isFinite(options.delayMs) ? Math.max(0, Math.floor(options.delayMs)) : 40

      const getService = (name) => {
        const value = safeRead(() => (typeof ctx.get === 'function' ? ctx.get(name) : undefined))
        if (value) return value
        return safeRead(() => ctx[name])
      }

      // The selected Session id. While a global main panel replaces the
      // Conversation, `sidebarRight.mounted` is intentionally empty, but
      // `ui-workspace` still holds the selection as a `mainView` reference.
      const currentSessionId = () => {
        const sessions = getService('sessions')
        const list = sessions && sessions.list && typeof sessions.list.getSnapshot === 'function'
          ? safeRead(() => sessions.list.getSnapshot())
          : null
        const byId = list && list.byId && typeof list.byId === 'object' ? list.byId : {}
        const rows = Object.keys(byId).map((key) => byId[key])
        const mainRow = rows.find((row) => row && row.retainedBy && Number(row.retainedBy.mainView || 0) > 0)
        if (mainRow && typeof mainRow.id === 'string' && mainRow.id) return mainRow.id

        const ui = getService('uiSession')
        const binding = ui && ui.adapter && ui.adapter.current && typeof ui.adapter.current.getSnapshot === 'function'
          ? safeRead(() => ui.adapter.current.getSnapshot())
          : null
        if (binding && typeof binding.key === 'string' && binding.key) return binding.key

        // Only available while the Conversation is the active main panel.
        const right = safeRead(() => ctx.sidebarRight)
        const mounted = right && right.mounted && typeof right.mounted.getSnapshot === 'function'
          ? safeRead(() => right.mounted.getSnapshot())
          : ''
        return typeof mounted === 'string' ? mounted : ''
      }

      const tabRegistry = () => getService('sidebarRightTabs')

      const hasTabKind = (kind) => {
        const tabs = tabRegistry()
        if (!tabs || typeof tabs.get !== 'function') return true // cannot pre-check; let openTab decide
        return Boolean(safeRead(() => tabs.get(kind)))
      }

      const hasResourceViewer = (address) => {
        const tabs = tabRegistry()
        if (!tabs || typeof tabs.candidates !== 'function') return true
        const candidates = safeRead(() => tabs.candidates(address))
        return Array.isArray(candidates) ? candidates.length > 0 : true
      }

      // Only leave the roundtable when a native preview can actually be opened;
      // otherwise the panel stays put and the caller can show the error in place.
      const revealConversation = () => {
        try {
          const layout = ctx.layout
          if (!layout || typeof layout.selectPanel !== 'function') return
          const info = layout.panelInfo && typeof layout.panelInfo.getSnapshot === 'function'
            ? layout.panelInfo.getSnapshot()
            : null
          if (info && info.activePanelId === NATIVE_PANEL_ID) layout.selectPanel(null)
        } catch (error) {
          safeRead(() => console.warn('[roundtable-ai] could not reveal the conversation for a native preview', error))
        }
      }

      const openWithRetry = (operation) => new Promise((resolve) => {
        let tried = 0
        let lastError = null
        const attempt = () => {
          tried += 1
          try {
            operation()
            resolve({ ok: true, attempts: tried })
            return
          } catch (error) {
            lastError = error
          }
          if (tried >= attempts) {
            resolve({
              ok: false,
              attempts: tried,
              error: String((lastError && lastError.message) || lastError || 'Harness 原生侧栏不可用'),
            })
            return
          }
          setTimeout(attempt, delayMs)
        }
        attempt()
      })

      const openBrowser = async (url) => {
        const value = String(url || '').trim()
        if (!/^https?:\/\//iu.test(value)) return { ok: false, error: 'Harness 浏览器只支持 http/https 链接' }
        const right = safeRead(() => ctx.sidebarRight)
        if (!right || typeof right.openTab !== 'function') return { ok: false, error: 'Harness 浏览器不可用' }
        if (!currentSessionId()) return { ok: false, error: '无法确定当前 Harness 会话' }
        if (!hasTabKind('browser')) return { ok: false, error: 'Harness 浏览器未启用' }
        revealConversation()
        return openWithRetry(() => right.openTab('browser', { params: { url: value } }))
      }

      const openResource = async (address) => {
        const value = String(address || '').trim()
        if (!value.startsWith('dsh-resource://')) return { ok: false, error: '无效的 Harness 资源地址' }
        const right = safeRead(() => ctx.sidebarRight)
        if (!right || typeof right.openResource !== 'function') return { ok: false, error: 'Harness 原生预览不可用' }
        if (!currentSessionId()) return { ok: false, error: '无法确定当前 Harness 会话' }
        if (!hasResourceViewer(value)) return { ok: false, error: 'Harness 原生预览没有可打开这个文件的查看器' }
        revealConversation()
        return openWithRetry(() => right.openResource(value))
      }

      return {
        getSessionId: currentSessionId,
        openBrowser,
        openResource,
      }
    }

    function apply(ctx) {
      const nativeBridge = createNativeBridge(ctx)

      function NativeRoundtablePanel() {
        const [App, setApp] = React.useState(null)
        const [error, setError] = React.useState('')

        React.useEffect(() => {
          let alive = true
          import(NATIVE_APP_URL)
            .then((module) => {
              if (!alive) return
              const next = module.createNativeApp(React, {
                apiBase: '/roundtable-ai',
                storage: window.localStorage,
                // 0.2.21: file cards, message links and the artifact list use
                // Harness's native browser / document preview.
                nativeBridge,
              })
              setApp(() => next)
            })
            .catch((reason) => {
              if (!alive) return
              setError(String((reason && reason.message) || reason || '面板加载失败'))
            })
          return () => { alive = false }
        }, [])

        if (error) {
          return h('div', {
            style: {
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: '100%', height: '100%', padding: '24px', boxSizing: 'border-box',
              color: 'var(--dsw-alias-label-secondary, #9aa1ad)', fontSize: '13px',
            },
          }, `圆桌ai 面板加载失败：${error}`)
        }
        if (!App) {
          return h('div', {
            style: {
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: '100%', height: '100%', color: 'var(--dsw-alias-label-secondary, #9aa1ad)',
              fontSize: '13px',
            },
          }, '正在打开圆桌ai…')
        }
        return h('div', {
          style: {
            display: 'flex', flex: '1 1 auto', width: '100%', height: '100%',
            minWidth: 0, minHeight: 0,
          },
        }, h(App))
      }

      try {
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: NATIVE_PANEL_ID,
          label: '圆桌ai',
        }, NativeRoundtablePanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: NATIVE_PANEL_ID,
          order: 10,
          label: '圆桌ai',
        }, RoundtableIcon))
      } catch (error) {
        try {
          console.warn('[roundtable-ai] sidebar panel registration failed', error)
        } catch {
          /* ignore */
        }
      }

      // The Harness sidebar is wide; when this panel is selected from it,
      // collapse the native navigation so the roundtable gets the room. Users
      // can still reopen it manually; the rail then keeps a reserved gutter.
      try {
        ctx.effect(() => {
          const collapseNativeSidebar = () => {
            try {
              if (!ctx.layout || ctx.layout.panelInfo.getSnapshot().activePanelId !== NATIVE_PANEL_ID) return
              // Below the drawer breakpoint selecting the panel already closes
              // the drawer; toggling there would flip narrowExpanded back open.
              if (typeof window !== 'undefined' && window.innerWidth < 768) return
              if (typeof document === 'undefined' || !document.querySelector('[data-sidebar-scrollport]')) return
              ctx.layout.toggleSidebar()
            } catch {
              /* layout service unavailable; leave navigation untouched */
            }
          }
          const offPanelInfo = ctx.layout && typeof ctx.layout.panelInfo?.subscribe === 'function'
            ? ctx.layout.panelInfo.subscribe(collapseNativeSidebar)
            : null
          const onResize = () => {
            if (typeof window !== 'undefined' && window.innerWidth < 1024) collapseNativeSidebar()
          }
          if (typeof window !== 'undefined') window.addEventListener('resize', onResize)
          collapseNativeSidebar()
          const initialRetry = setTimeout(collapseNativeSidebar, 250)
          return () => {
            clearTimeout(initialRetry)
            if (typeof offPanelInfo === 'function') offPanelInfo()
            if (typeof window !== 'undefined') window.removeEventListener('resize', onResize)
          }
        }, 'roundtable-ai: collapse native sidebar on panel open')
      } catch (error) {
        try {
          console.warn('[roundtable-ai] native sidebar collapse hook failed', error)
        } catch {
          /* ignore */
        }
      }
    }

    return { inject: ['slots', 'layout', 'sidebarRight'], apply, createNativeBridge }
  },
})
