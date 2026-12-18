import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { filterNativePermissionCatalog } from '../index.js'

describe('native permission catalog', () => {
  it('keeps the three user presets and removes auto/custom', () => {
    const filtered = filterNativePermissionCatalog({
      options: [
        { value: 'read-only', name: 'read-only' },
        { value: 'workspace-write', name: 'workspace-write' },
        { value: 'danger-full-access', name: 'danger-full-access' },
        { value: 'auto', name: '自动审查' },
        { value: 'custom', name: '自定义' },
      ],
      defaultPreset: 'workspace-write',
    })
    assert.deepEqual(filtered.options.map((option) => option.value), [
      'read-only',
      'workspace-write',
      'danger-full-access',
    ])
    assert.equal(filtered.defaultPreset, 'workspace-write')
  })

  it('falls back when the configured default is not selectable', () => {
    const filtered = filterNativePermissionCatalog({
      options: [
        { value: 'read-only', name: 'read-only' },
        { value: 'auto', name: '自动审查' },
      ],
      defaultPreset: 'auto',
    })
    assert.equal(filtered.defaultPreset, 'read-only')
    assert.equal(filtered.options.length, 1)
  })
})
