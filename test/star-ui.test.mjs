import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import starStyles from '../app/public/star-hall.styles.js'
import { STAR_ICON_NAMES } from '../app/public/icons.js'

const nativeApp = readFileSync(new URL('../app/public/native-app.js', import.meta.url), 'utf8')
const css = String(starStyles).replace(/\/\*[\s\S]*?\*\//g, '')

test('collapsed sidebar reserves rail clearance for the top bar', () => {
  assert.match(nativeApp, /rtn-sidebar-closed/)
  assert.match(css, /\.rtn-app\.rtn-sidebar-closed \.rtn-top\s*\{[^}]*padding-left:\s*var\(--star-rail-clearance\)/)
  assert.match(css, /--star-rail-clearance:\s*104px/)
  assert.match(css, /@media \(max-width: 720px\)[\s\S]*--star-rail-clearance:\s*88px/)
  assert.doesNotMatch(css, /max-width:\s*calc\(100% - 140px\)/)
})

test('narrow screens use an overlay drawer that closes on selection and backdrop', () => {
  assert.match(css, /\.rtn-app \.rtn-side-backdrop\s*\{[^}]*display:\s*none/)
  assert.match(css, /@media \(max-width: 720px\)[\s\S]*\.rtn-app \.rtn-side-backdrop\s*\{[^}]*display:\s*block/)
  assert.match(css, /@media \(max-width: 720px\)[\s\S]*\.rtn-app \.rtn-side\s*\{[^}]*position:\s*absolute/)
  assert.match(nativeApp, /className: 'rtn-side-backdrop'/)
  assert.match(nativeApp, /window\.innerWidth <= 720\) setSidebarOpen\(false\)/)
  assert.match(nativeApp, /onClick: \(\) => setSidebarOpen\(false\)/)
})

test('dark primary actions use a deep blue background', () => {
  assert.match(css, /\.rtn-app\.rtn-star-dark\s*\{[\s\S]*--star-action:\s*#3158e8/)
  assert.match(css, /\.rtn-app \.rtn-new\s*\{[^}]*background:\s*var\(--star-action\)/)
  assert.match(css, /\.rtn-app \.rtn-legacy-ui \.send-btn\.active\s*\{[^}]*background:\s*var\(--star-action\)/)
  // Light-blue text/accent stays a token for links; the filled button uses the
  // deeper action token so white labels remain readable in dark mode.
  assert.match(css, /--star-blue:\s*#9db8ff/)
  // Destructive buttons also use a solid fill so white labels stay readable.
  assert.match(css, /--star-danger-solid:\s*#c43c3c/)
  assert.match(css, /\.rtn-app \.rtn-delete-session-danger\s*\{[^}]*background:\s*var\(--star-danger-solid\)/)
})

test('the footer gear opens the settings menu (no onboarding entry) and is still labelled 设置', () => {
  assert.match(nativeApp, /id: 'rtn-settings-gear'[\s\S]{0,900}h\('span', null, '设置'\)/)
  assert.match(nativeApp, /setGearMenuOpen\(\(open\) => !open\)/)
  assert.doesNotMatch(nativeApp, /\bopenOnboarding\b/)
  assert.match(nativeApp, /openSettings\(\)/)
})

test('all 24 star icons are wired into the native panel', () => {
  for (const name of STAR_ICON_NAMES) {
    assert.match(
      nativeApp,
      new RegExp(`name: '${name}'`),
      `icon ${name} must be rendered by a real action or status`,
    )
  }
})

test('the star theme does not restyle the original card / seat-map / onboarding UI', () => {
  // `:not(:has(...))` exclusions are how the generic modal chrome avoids the
  // card picker and the seat-map dialogs; strip those guards before checking
  // that no card/seat selector is targeted directly.
  const scoped = css
    .replace(/:not\(:has\(\.card-pick-list\)\)/g, '')
    .replace(/:not\(:has\(\.debate-cinema\)\)/g, '')
  for (const forbidden of [
    '.cards-',
    '.card-editor',
    '.deck-card',
    '.debate-cinema',
    '.debate-seat',
    '.card-pick',
    '.rtn-guide',
  ]) {
    assert.ok(!scoped.includes(forbidden), `star-hall.styles.js must not target ${forbidden}`)
  }
})
