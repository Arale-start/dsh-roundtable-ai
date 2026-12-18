// One-time transfer of workspaces from the standalone (or old iframe) origin
// into the DSH page's localStorage. The helper iframe runs on the legacy origin
// because browser storage is origin-scoped; it posts the raw keys back to the
// exact DSH origin supplied by the caller.

export const LEGACY_MIGRATED_KEY = 'ai-roundtable:legacy-migrated'
export const LEGACY_STORAGE_KEYS = [
  'ai-roundtable:sessions:v1',
  'ai-roundtable:cards:v1',
  'ai-roundtable:rounds',
]

export function hasMigrationMarker(storage) {
  try {
    return storage.getItem(LEGACY_MIGRATED_KEY) === '1'
  } catch {
    return true
  }
}

export function hasLocalWorkspace(storage) {
  try {
    return LEGACY_STORAGE_KEYS.some((key) => Boolean(storage.getItem(key)))
  } catch {
    return true
  }
}

export function migrateLegacyWorkspace({
  legacyOrigin,
  storage,
  targetOrigin = window.location.origin,
  timeoutMs = 8000,
}) {
  return new Promise((resolve) => {
    if (!legacyOrigin || legacyOrigin === targetOrigin) {
      resolve()
      return
    }
    if (hasMigrationMarker(storage) || hasLocalWorkspace(storage)) {
      resolve()
      return
    }

    let done = false
    let iframe = null
    let timer = 0
    const cleanup = () => {
      window.removeEventListener('message', onMessage)
      window.clearTimeout(timer)
      try { iframe?.remove() } catch { /* ignore */ }
    }
    const finish = () => {
      if (done) return
      done = true
      cleanup()
      resolve()
    }
    const onMessage = (event) => {
      if (event.origin !== legacyOrigin) return
      if (!iframe || event.source !== iframe.contentWindow) return
      const data = event.data
      if (!data || data.type !== 'ai-roundtable:legacy-data') return
      try {
        if (typeof data.sessions === 'string' && data.sessions) {
          storage.setItem('ai-roundtable:sessions:v1', data.sessions)
        } else if (typeof data.rounds === 'string' && data.rounds) {
          storage.setItem('ai-roundtable:rounds', data.rounds)
        }
        if (typeof data.cards === 'string' && data.cards) {
          storage.setItem('ai-roundtable:cards:v1', data.cards)
        }
        if (typeof data.active === 'string' && data.active) {
          storage.setItem('ai-roundtable:active', data.active)
        }
        storage.setItem(LEGACY_MIGRATED_KEY, '1')
      } catch {
        /* quota or storage disabled: leave the marker absent for a retry */
      }
      finish()
    }

    timer = window.setTimeout(finish, timeoutMs)
    window.addEventListener('message', onMessage)
    iframe = document.createElement('iframe')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.tabIndex = -1
    iframe.src = `${legacyOrigin}/migrate.html?target=${encodeURIComponent(targetOrigin)}`
    iframe.style.cssText = 'position:fixed;left:-20px;top:-20px;width:1px;height:1px;border:0;opacity:0;pointer-events:none;'
    iframe.onerror = finish
    document.body.appendChild(iframe)
  })
}
