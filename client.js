window.__ModuleLoader__.load({
  id: 'dsh-roundtable-ai',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NATIVE_PANEL_ID = 'roundtable-ai'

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

    function NativeRoundtablePanel() {
      const [App, setApp] = React.useState(null)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        let alive = true
        import('/roundtable-ai/shared/native-app.js')
          .then((module) => {
            if (!alive) return
            const next = module.createNativeApp(React, {
              apiBase: '/roundtable-ai',
              storage: window.localStorage,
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

    function apply(ctx) {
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

    return { inject: ['slots', 'layout'], apply }
  },
})
