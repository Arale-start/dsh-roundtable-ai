window.__ModuleLoader__.load({
  id: 'dsh-roundtable-ai',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NATIVE_PANEL_ID = 'roundtable-ai'
    const CLASSIC_PANEL_ID = 'roundtable-ai-classic'
    const HTTP_ORIGIN = window.location.protocol === 'http:' || window.location.protocol === 'https:'
      ? window.location.origin
      : ''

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

    function ClassicRoundtableIcon({ size = 18 }) {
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
        h('rect', { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2.2 }),
        h('path', { d: 'M3.5 9h17' }),
        h('circle', { cx: 12, cy: 14, r: 2.2 }),
      )
    }

    function RoundtablePanel() {
      const [url, setUrl] = React.useState('')
      const [note, setNote] = React.useState('')

      const open = React.useCallback(() => {
        setNote('')
        if (!HTTP_ORIGIN) {
          setUrl('http://127.0.0.1:4400/')
          return
        }
        fetch(`${HTTP_ORIGIN}/roundtable-ai/boot`, { cache: 'no-store' })
          .then((response) => response.json())
          .then((data) => {
            if (!data || data.ok !== true || typeof data.url !== 'string' || !data.url) {
              throw new Error((data && data.error) || '圆桌ai 服务还没有准备好')
            }
            setUrl(data.url.replace(/\/+$/, '') + '/')
          })
          .catch((error) => {
            // The standalone app may still be running on its usual port.
            setNote(String((error && error.message) || error || '连接失败'))
            setUrl('http://127.0.0.1:4400/')
          })
      }, [])

      React.useEffect(() => {
        open()
      }, [open])

      const rootStyle = {
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        flex: '1 1 auto',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
        paddingTop: 'var(--dsh-frame-top-clearance, 0px)',
        boxSizing: 'border-box',
        // `--dsw-alias-bg-l1` was an older token spelling; when it did not
        // resolve, the fallback (#12151c) showed through the top clearance as a
        // black band. Use the current host background token so the iframe
        // blends with the theme while the native panel is still in migration.
        background: 'var(--dsw-alias-bg-base, var(--dsw-alias-bg-l1, #12151c))',
      }

      if (!url) {
        return h('div', { style: { ...rootStyle, alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--dsw-alias-label-secondary, #9aa1ad)', fontSize: '13px' } },
          h('div', { style: { width: '28px', height: '28px', border: '2px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28))', borderTopColor: 'var(--dsw-alias-brand-primary, #4d6bfe)', borderRadius: '50%' } }),
          h('div', null, '正在打开圆桌ai…'),
          h('button', {
            type: 'button',
            onClick: open,
            style: {
              border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28))',
              borderRadius: '8px',
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary, inherit)',
              padding: '6px 12px',
              cursor: 'pointer',
            },
          }, '重试'),
        )
      }

      return h('div', { style: rootStyle },
        h('iframe', {
          title: '圆桌ai',
          src: url,
          allow: 'clipboard-read; clipboard-write',
          style: {
            display: 'block',
            flex: '1 1 auto',
            width: '100%',
            height: '100%',
            minHeight: 0,
            border: 0,
            background: '#fff',
          },
        }),
        note
          ? h('div', {
            role: 'status',
            style: {
              position: 'absolute',
              left: '50%',
              bottom: '14px',
              transform: 'translateX(-50%)',
              maxWidth: 'calc(100% - 32px)',
              padding: '6px 10px',
              borderRadius: '8px',
              background: 'rgba(12, 14, 20, .82)',
              color: '#e9edf5',
              fontSize: '12px',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              pointerEvents: 'none',
            },
          }, note)
          : null,
      )
    }

    function NativeRoundtablePanel() {
      const [App, setApp] = React.useState(null)
      const [error, setError] = React.useState('')
      const [status, setStatus] = React.useState('正在打开圆桌ai…')

      React.useEffect(() => {
        let alive = true
        async function start() {
          let legacyOrigin = ''
          try {
            const response = await fetch('/roundtable-ai/boot', { cache: 'no-store' })
            const boot = await response.json()
            if (boot && boot.ok === true && typeof boot.url === 'string' && boot.url) {
              legacyOrigin = new URL(boot.url).origin
            }
          } catch {
            /* migration is best-effort; the native panel still uses the proxy */
          }
          if (legacyOrigin) {
            try {
              const migration = await import('/roundtable-ai/shared/legacy-migrate.js')
              const storage = window.localStorage
              if (!migration.hasMigrationMarker(storage) && !migration.hasLocalWorkspace(storage)) {
                if (alive) setStatus('正在导入旧版对话与成员卡…')
                await migration.migrateLegacyWorkspace({ legacyOrigin, storage })
              }
            } catch {
              /* migration is best-effort; keep the native panel usable */
            }
          }
          const module = await import('/roundtable-ai/shared/native-app.js')
          if (!alive) return
          const next = module.createNativeApp(React, {
            apiBase: '/roundtable-ai',
            storage: window.localStorage,
          })
          setApp(() => next)
        }
        start().catch((reason) => {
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
        }, status)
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
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: CLASSIC_PANEL_ID,
          label: '圆桌ai（经典）',
        }, RoundtablePanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: CLASSIC_PANEL_ID,
          order: 12,
          label: '圆桌ai（经典）',
        }, ClassicRoundtableIcon))
      } catch (error) {
        try {
          console.warn('[roundtable-ai] sidebar panel registration failed', error)
        } catch {
          /* ignore */
        }
      }
    }

    return { inject: ['slots'], apply }
  },
})
