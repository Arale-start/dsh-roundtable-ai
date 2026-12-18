// Pure state transitions for the API settings list.
//
// A settings save must only touch the row it saves. Rebuilding every row from
// the server response used to clear the unsaved draft (the "adding an API makes
// it disappear" bug) and any edits made to other rows. Keeping this logic pure
// makes that data-loss regression testable without a browser.

/** @param {any} provider */
export function toProviderDraft(provider) {
  return {
    id: provider.id,
    label: provider.label || '',
    endpoint: provider.endpoint || '',
    model: provider.model || '',
    color: provider.color || '',
    hasKey: provider.hasKey === true,
    keyHint: provider.keyHint || '',
    keyInput: '',
  }
}

/**
 * Whether closing the settings dialog would lose unsaved work.
 * @param {any[]} rows
 * @param {any|null} draft
 * @param {any[]} serverProviders
 */
export function providerHasPendingChanges(rows, draft, serverProviders) {
  if (draft) return true
  const saved = Array.isArray(serverProviders) ? serverProviders : []
  return (Array.isArray(rows) ? rows : []).some((row) => {
    const current = saved.find((provider) => provider.id === row.id)
    return !current
      || row.label.trim() !== current.label
      || row.endpoint.trim() !== current.endpoint
      || row.model.trim() !== current.model
      || Boolean(row.keyInput && row.keyInput.trim())
  })
}

/**
 * Apply a successful add/update response without touching other rows or a draft.
 * @param {any[]} rows
 * @param {any|null} draft
 * @param {any[]} serverProviders
 * @param {{ addedId?: string, updatedId?: string }} target
 */
export function applyProviderSave(rows, draft, serverProviders, target = {}) {
  const list = Array.isArray(rows) ? rows : []
  const saved = Array.isArray(serverProviders) ? serverProviders : []
  if (target.addedId) {
    const added = saved.find((provider) => provider.id === target.addedId)
    if (!added) return { rows: list, draft }
    return { rows: [...list, toProviderDraft(added)], draft: null }
  }
  if (target.updatedId) {
    const updated = saved.find((provider) => provider.id === target.updatedId)
    if (!updated) return { rows: list, draft }
    return {
      rows: list.map((row) => (row.id === target.updatedId ? { ...row, ...toProviderDraft(updated) } : row)),
      draft,
    }
  }
  return { rows: list, draft }
}

/**
 * Remove a saved provider while preserving the draft and edits in other rows.
 * @param {any[]} rows
 * @param {any|null} draft
 * @param {string} removedId
 */
export function applyProviderRemove(rows, draft, removedId) {
  return {
    rows: (Array.isArray(rows) ? rows : []).filter((row) => row.id !== removedId),
    draft,
  }
}
