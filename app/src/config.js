// The roster on disk: one JSON file holding every seat, including its key.
//
// Shape:  { "version": 2, "providers": [ { id, label, endpoint, model, key, color } ] }
//
// Older files (v1: separate `keys` / `models` / `endpoints` maps for the three
// built-in seats) are migrated on read and upgraded on the next write, so an
// existing install keeps its keys.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { COLORS, DEFAULT_PROVIDERS, defaultRoster, normalizeRoster } from './roster.js'

export const CONFIG_VERSION = 2

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/** v1 file → roster, keeping saved keys, model overrides and endpoint overrides. */
function migrateLegacy(parsed) {
  const keys = asRecord(parsed.keys)
  const models = asRecord(parsed.models)
  const endpoints = asRecord(parsed.endpoints)
  return DEFAULT_PROVIDERS.map((provider, index) => ({
    id: provider.id,
    label: provider.label,
    endpoint: typeof endpoints[provider.id] === 'string' && endpoints[provider.id].trim()
      ? endpoints[provider.id].trim()
      : provider.endpoint,
    model: typeof models[provider.id] === 'string' && models[provider.id].trim()
      ? models[provider.id].trim()
      : provider.model,
    key: typeof keys[provider.id] === 'string' ? keys[provider.id].trim() : '',
    color: COLORS[index % COLORS.length],
  }))
}

/**
 * @param {string} file absolute path of config.json
 */
export function createConfigStore(file) {
  function ensureDir() {
    mkdirSync(dirname(file), { recursive: true })
  }

  /** @returns {import('./roster.js').Provider[]} */
  function read() {
    try {
      if (!existsSync(file)) return defaultRoster()
      const parsed = JSON.parse(readFileSync(file, 'utf8') || '{}')
      if (Array.isArray(parsed.providers)) return normalizeRoster(parsed.providers)
      if (parsed.keys || parsed.models || parsed.endpoints) return normalizeRoster(migrateLegacy(parsed))
      return defaultRoster()
    } catch {
      // A corrupt file must not take the table down: start from the starters.
      return defaultRoster()
    }
  }

  /** @param {import('./roster.js').Provider[]} roster */
  function write(roster) {
    // Keep a damaged file recoverable even when read() returned starter seats.
    if (existsSync(file)) {
      let valid = false
      try {
        const old = JSON.parse(readFileSync(file, 'utf8'))
        valid = Array.isArray(old.providers)
          ? old.providers.every(item => item?.model && item.endpoint)
          : Boolean(old.keys || old.models || old.endpoints)
      } catch { /* refuse to replace unreadable content */ }
      if (!valid) throw new Error('配置文件无法读取或结构异常，已保留原文件。请备份并修复 config.json 后重试。')
    }
    ensureDir()
    const payload = { version: CONFIG_VERSION, providers: roster }
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, file)
  }

  return { file, read, write }
}
