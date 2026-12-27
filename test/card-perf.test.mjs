// 0.2.17 regression: card UI must load the lightweight WebP renditions, keep the
// SVG originals + old jpg/png as ordered fallbacks, use a pre-blurred editor
// backdrop, and avoid the full-screen backdrop blur that made card switching
// re-composite on every frame.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const nativeApp = await readFile(join(ROOT, 'app', 'public', 'native-app.js'), 'utf8')
const onboarding = await readFile(join(ROOT, 'app', 'public', 'onboarding.js'), 'utf8')
const client = await readFile(join(ROOT, 'client.js'), 'utf8')
const coverStyles = (await readFile(join(ROOT, 'app', 'public', 'card-covers.styles.js'), 'utf8'))
  .replace(/\/\*[\s\S]*?\*\//g, '')

const BLOCK = (name, source = nativeApp) => source.match(new RegExp(`const ${name} = [\\[{][\\s\\S]*?\\n  [\\]\\}]`, 'u'))?.[0] || ''

const WEBP_BY_PRESET = [
  ['preset-host', 'host.webp'],
  ['preset-analyst', 'accountant.webp'],
  ['preset-critic', 'challenger.webp'],
  ['preset-engineer', 'engineer.webp'],
  ['preset-researcher', 'manager.webp'],
  ['preset-scribe', 'court-clerk.webp'],
]

const FALLBACK_CHAIN = {
  'host.webp': ['host.svg', 'host.jpg'],
  'accountant.webp': ['accountant.svg', 'accountant.png'],
  'challenger.webp': ['challenger.svg', 'challenger.jpg'],
  'engineer.webp': ['engineer.svg', 'engineer.jpg'],
  'manager.webp': ['manager.svg', 'manager.jpg'],
  'court-clerk.webp': ['court-clerk.svg', 'court-clerk.png'],
}

test('card UI primary art is the lightweight WebP set, not the 8–12MB SVGs', () => {
  const preset = BLOCK('CARD_ART_BY_PRESET')
  assert.ok(preset, 'CARD_ART_BY_PRESET block')
  assert.deepEqual(
    [...preset.matchAll(/'([^']+)': '([^']+)'/g)].map((match) => [match[1], match[2]]),
    WEBP_BY_PRESET,
  )
  assert.doesNotMatch(preset, /\.(?:svg|jpg|png)'/u, 'preset primary must be WebP')

  const rules = BLOCK('CARD_ART_RULES')
  assert.ok(rules, 'CARD_ART_RULES block')
  const ruleFiles = [...rules.matchAll(/'([a-z-]+\.webp)'/g)].map((match) => match[1])
  assert.deepEqual([...new Set(ruleFiles)].sort(), [
    'accountant.webp',
    'challenger.webp',
    'court-clerk.webp',
    'engineer.webp',
    'host.webp',
    'manager.webp',
  ])
  assert.doesNotMatch(rules, /\.(?:svg|jpg|png)'/u, 'legacy name-matched primary must be WebP')

  assert.match(nativeApp, /function cardArtFile\(card\)[\s\S]*?CARD_ART_BY_PRESET\[card\.id\][\s\S]*?starCoverOf\(card\)[\s\S]*?CARD_ART_RULES/u)
  assert.match(nativeApp, /function cardArtUrl\(card\) \{\s*return `\$\{assetBase\}\/assets\/cards\/\$\{cardArtFile\(card\)\}`/u)
})

test('fallback chain walks WebP → SVG original → old jpg/png and all surfaces are wired', () => {
  const chain = BLOCK('CARD_ART_FALLBACK_CHAIN')
  assert.ok(chain, 'CARD_ART_FALLBACK_CHAIN block')
  const parsed = Object.fromEntries(
    [...chain.matchAll(/'([^']+\.webp)': \['([^']+)', '([^']+)'\]/g)]
      .map((match) => [match[1], [match[2], match[3]]]),
  )
  assert.deepEqual(parsed, FALLBACK_CHAIN)
  assert.match(nativeApp, /if \(file\.startsWith\('covers\/'\)\) return \[CARD_ART_FALLBACK\]/u)
  assert.match(nativeApp, /const chain = cardArtFallbackChain\(card\)[\s\S]*?Number\(node\.dataset\.artFallback\)[\s\S]*?chain\[step\]/u)
  assert.match(nativeApp, /node\.dataset\.artFallback = String\(step \+ 1\)/u)
  const handlers = nativeApp.match(/onError: \(event\) => fallbackCardArt\(event, (?:card|draft|\{ coverId: cover\.id \})\)/g) || []
  assert.ok(handlers.length >= 5, `expected fallback handlers on dead/live/editor/cover img, got ${handlers.length}`)
  assert.ok((nativeApp.match(/decoding: 'async'/g) || []).length >= 5, 'card images decode asynchronously')
})

test('editor uses the pre-blurred backdrop and removes the expensive backdrop filters', () => {
  const blurMap = BLOCK('CARD_ART_BLUR_BY_FILE')
  assert.ok(blurMap, 'CARD_ART_BLUR_BY_FILE block')
  assert.deepEqual(
    Object.fromEntries([...blurMap.matchAll(/'([^']+\.webp)': '([^']+-blur\.webp)'/g)].map((match) => [match[1], match[2]])),
    {
      'host.webp': 'host-blur.webp',
      'accountant.webp': 'accountant-blur.webp',
      'challenger.webp': 'challenger-blur.webp',
      'engineer.webp': 'engineer-blur.webp',
      'manager.webp': 'manager-blur.webp',
      'court-clerk.webp': 'court-clerk-blur.webp',
    },
  )
  assert.match(nativeApp, /const blurArt = cardArtBlurUrl\(draft\)/u)
  assert.match(nativeApp, /className: `card-editor\$\{blurArt \? ' has-prebblur' : ''\}`/u)
  assert.match(nativeApp, /--card-art': blurArt\s*\n\s*\? `url\("\$\{blurArt\}"\)`/u)
  assert.match(coverStyles, /\.rtn-legacy-ui \.card-editor\.has-prebblur::before\s*\{[^}]*filter:\s*none/u)
  assert.match(coverStyles, /\.rtn-legacy-ui \.cards-overlay\s*\{[^}]*backdrop-filter:\s*none/u)
  assert.match(coverStyles, /\.rtn-legacy-ui \.card-editor-panel\s*\{[^}]*backdrop-filter:\s*none/u)
})

test('onboarding fan and cache versions also use the WebP + fallback chain', () => {
  const fan = onboarding.match(/const FAN_CARDS = Object\.freeze\(\[[\s\S]*?\]\)/u)?.[0] || ''
  assert.ok(fan, 'FAN_CARDS block')
  assert.deepEqual(
    [...fan.matchAll(/\{ name: '([^']+)', file: '([^']+\.webp)', fallbacks: \['([^']+\.svg)', '([^']+)'\]/g)]
      .map((match) => [match[1], match[2], match[3], match[4]]),
    [
      ['主持人', 'host.webp', 'host.svg', 'host.jpg'],
      ['分析师', 'accountant.webp', 'accountant.svg', 'accountant.png'],
      ['挑战者', 'challenger.webp', 'challenger.svg', 'challenger.jpg'],
      ['工程师', 'engineer.webp', 'engineer.svg', 'engineer.jpg'],
      ['研究员', 'manager.webp', 'manager.svg', 'manager.jpg'],
      ['书记官', 'court-clerk.webp', 'court-clerk.svg', 'court-clerk.png'],
    ],
  )
  assert.match(onboarding, /decoding: 'async'/u)
  assert.match(onboarding, /const step = Math\.max\(0, Number\(img\.dataset\.artFallback\) \|\| 0\)[\s\S]*?card\.fallbacks\[step\]/u)
  assert.match(client, /NATIVE_APP_URL = '\/roundtable-ai\/shared\/native-app\.js\?v=20261228-firstrun'/u)
  assert.match(nativeApp, /import \{ createOnboardingGuide[^}]*\} from '\.\/onboarding\.js\?v=20261228-firstrun'/u)
  assert.doesNotMatch(client, /20261226-papercut/u)
})
