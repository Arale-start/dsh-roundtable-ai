// 0.2.15 regression: first-version star-map covers, card-face names, cover swap UI.
// These are static/resource checks so they run without DSH or a browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { STAR_COVERS, STAR_COVER_IDS, PRESET_ROLES } from '../app/public/roles.js'
import coverStyles from '../app/public/card-covers.styles.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PUBLIC_DIR = join(ROOT, 'app', 'public')
const CARDS_DIR = join(PUBLIC_DIR, 'assets', 'cards')
const COVERS_DIR = join(CARDS_DIR, 'covers')
const NATIVE_APP = join(PUBLIC_DIR, 'native-app.js')
const COVER_CSS = join(PUBLIC_DIR, 'card-covers.styles.js')
const nativeApp = await readFile(NATIVE_APP, 'utf8')
const css = String(coverStyles).replace(/\/\*[\s\S]*?\*\//g, '')

// First-version star illustrations (outputs/星图厅/assets/{host,analyst,critic,
// engineer,researcher}.svg) with only the baked role text / Roman numeral and
// decorative aria-label removed. Lock the bytes so redrawn art cannot slip in.
const COVER_HASHES = {
  'star-host.svg': '5dcd2316e2817da0f0e59655abf805d85dbf6a948a36461ec0811c5650435f28',
  'star-analyst.svg': '30b3668fa8e120875d0af9548aa60e54ba9d3a0948c0387e2a7e0aee9f74434e',
  'star-critic.svg': '2a919268c901638c54bf4f3695e6b278121fc8c12cf6122d3f6a6edb6d3225ee',
  'star-engineer.svg': 'bbffbec208970de7b1f397e17662b8d8bd8df9b7dba0978e580ab6dc9a2e32d0',
  'star-researcher.svg': '6b14d8d826ab38e83cfef570f6845754e7a3db9a15e2db28398d3720229b0072',
}

// Original six card artworks. 0.2.16 switches primary art to the papercut SVGs;
// these old files stay untouched as runtime fallbacks.
const INITIAL_ART_HASHES = {
  'host.jpg': 'bbe51a99193cc2c142e9492c5a79a6fdff5754f14ed947e8fc66ea89bac29b92',
  'accountant.png': 'd5877d36e32e6016913657df2661bac7d3d1b794bc7f52d620befb2573555c18',
  'challenger.jpg': '16d360a822588e2f13e945485622edb88018d5b4e779018ad1d9259a11277fa5',
  'engineer.jpg': '09ddb33300ad6be9534aab9187d1f40dc437ef3bb58e92fa596e6e0c2ac7a932',
  'manager.jpg': '58eb2435262ac81ac55a39392070675f8857f7d4fe74140f1505679e5d7589a4',
  'court-clerk.png': '583f81a21179955ff6ee9fd5ee1929d04264141f3168791c12f9f899a053a543',
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

test('five first-version star covers exist with the illustration frame intact', async () => {
  const files = (await readdir(COVERS_DIR)).sort()
  assert.deepEqual(files, Object.keys(COVER_HASHES).sort())
  assert.deepEqual(Object.keys(COVER_HASHES).sort(), STAR_COVERS.map((cover) => cover.file).sort())

  for (const cover of STAR_COVERS) {
    const buffer = await readFile(join(COVERS_DIR, cover.file))
    assert.equal(sha256(buffer), COVER_HASHES[cover.file], `${cover.file}: first-version bytes must not change`)
    assert.ok(buffer.length > 150_000, `${cover.file}: expected the detailed illustration, not a redraw`)
    const svg = buffer.toString('utf8')
    assert.ok(svg.startsWith('<svg '), `${cover.file}: root`)
    assert.ok(svg.trimEnd().endsWith('</svg>'), `${cover.file}: closing tag`)
    assert.equal((svg.match(/<svg\b/g) || []).length, 1, `${cover.file}: one root svg`)
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 600 900">/u)
    assert.ok((svg.match(/<path\b/g) || []).length > 500, `${cover.file}: detailed border/illustration paths`)
    assert.ok((svg.match(/<circle\b/g) || []).length > 300, `${cover.file}: star-map detail`)
    assert.ok((svg.match(/#ffe0a1/g) || []).length > 200, `${cover.file}: gold illustration border`)
    assert.ok((svg.match(/<linearGradient\b/g) || []).length >= 1, `${cover.file}: gradient art`)
    assert.ok((svg.match(/<radialGradient\b/g) || []).length >= 1, `${cover.file}: halo art`)
  }
})

test('star covers have no baked Chinese/English names or Roman numerals', async () => {
  for (const cover of STAR_COVERS) {
    const svg = await readFile(join(COVERS_DIR, cover.file), 'utf8')
    assert.doesNotMatch(svg, /<text\b/i, `${cover.file}: no baked text`)
    assert.doesNotMatch(svg, /<title\b|<desc\b/i, `${cover.file}: no baked title/desc`)
    assert.doesNotMatch(svg, /aria-label=|role="img"/i, `${cover.file}: no fixed role label`)
    assert.doesNotMatch(svg, /[\u4e00-\u9fff]/u, `${cover.file}: no fixed Chinese text`)
    assert.doesNotMatch(svg, /THE (?:CONDUCTOR|ANALYST|SKEPTIC|ARCHITECT|EXPLORER)/u, `${cover.file}: no fixed English text`)
    assert.doesNotMatch(svg, />\s*(?:I|II|III|IV|V)\s*</u, `${cover.file}: no Roman numeral`)
    assert.doesNotMatch(svg, /<script\b|<foreignObject\b|<image\b|\son[a-z]+\s*=|(?:href|xlink:href)=/i, `${cover.file}: static only`)
  }
})

test('the six original artworks remain available as fallback and initial cards stay outside the star-cover pool', async () => {
  for (const [file, hash] of Object.entries(INITIAL_ART_HASHES)) {
    const info = await stat(join(CARDS_DIR, file))
    assert.ok(info.isFile(), `${file} must remain in assets/cards`)
    assert.equal(sha256(await readFile(join(CARDS_DIR, file))), hash, `${file} must remain byte-identical as fallback`)
  }
  assert.ok(STAR_COVER_IDS.every((id) => !id.startsWith('preset-')))
  assert.ok(PRESET_ROLES.every((preset) => !('coverId' in preset)))
})

test('card art resolves presets first, then star covers, then legacy custom art', () => {
  const start = nativeApp.indexOf('function cardArtFile(card)')
  assert.ok(start >= 0)
  const body = nativeApp.slice(start, nativeApp.indexOf('function cardArtUrl(card)', start))
  const presetAt = body.indexOf('CARD_ART_BY_PRESET')
  const coverAt = body.indexOf('starCoverOf(card)')
  const legacyAt = body.indexOf('CARD_ART_RULES')
  assert.ok(presetAt >= 0 && coverAt > presetAt, 'preset mapping must win over star covers')
  assert.ok(legacyAt > coverAt, 'legacy custom art mapping must remain the no-cover fallback')
  assert.match(body, /covers\/\$\{cover\.file\}/u)
})

test('new custom cards start with an empty name and one random cover; initial cards get no swap control', () => {
  const libraryStart = nativeApp.indexOf('function LegacyCardLibrary(')
  assert.ok(libraryStart >= 0, 'LegacyCardLibrary must exist')
  const openNewStart = nativeApp.indexOf('const openNew = () => {', libraryStart)
  assert.ok(openNewStart > libraryStart, 'live openNew must exist')
  const openNew = nativeApp.slice(openNewStart, nativeApp.indexOf('const patch = (value) =>', openNewStart))
  assert.match(openNew, /createCard\(\{ name: '新成员', prompt: '' \}\)/u)
  assert.match(openNew, /setDraft\(\{ \.\.\.fresh, name: '' \}\)/u)
  assert.match(nativeApp, /const canSwapCover = !isPresetCardId\(draft\.id\)/u)
  assert.match(nativeApp, /className: 'card-cover-swap'/u)
  assert.match(nativeApp, /'aria-label': '更换封面'/u)
  assert.match(nativeApp, /'aria-haspopup': 'dialog'/u)
  assert.match(nativeApp, /'aria-expanded': coverPickerOpen/u)
  assert.match(nativeApp, /card-cover-picker-close/u)
})

test('cover picker offers all five covers, marks the current one, and can cancel without changing it', () => {
  assert.match(nativeApp, /STAR_COVERS\.map\(\(cover\) =>/u)
  assert.match(nativeApp, /className: `card-cover-option\$\{current \? ' is-current' : ''\}`/u)
  assert.match(nativeApp, /className: 'card-cover-current' \}, '当前'\)/u)
  assert.match(nativeApp, /'aria-pressed': current/u)
  assert.match(nativeApp, /onClick: cancelCoverPicker/u)
  assert.match(nativeApp, /onClick: finishCoverPicker/u)
  const choose = nativeApp.slice(nativeApp.indexOf('const chooseCover = (coverId) => {'), nativeApp.indexOf('const cancelCoverPicker = () => {'))
  assert.match(choose, /setDraft\(\(current\) => \(current \? \{ \.\.\.current, coverId \} : current\)\)/u)
  assert.match(choose, /coverId !== coverPickerStart \? true : coverPickerDirtyStart/u)
  const cancel = nativeApp.slice(nativeApp.indexOf('const cancelCoverPicker = () => {'), nativeApp.indexOf('const finishCoverPicker = () => {'))
  assert.match(cancel, /coverId: coverPickerStart/u)
  assert.match(cancel, /setDirty\(coverPickerDirtyStart\)/u)
})

test('the typed name drives the bottom overlay in editor and deck; clearing hides it', () => {
  assert.match(nativeApp, /const faceName = cardNamePresentation\(draft\.name\)/u)
  assert.match(nativeApp, /const faceName = cardNamePresentation\(card\.name\)/u)
  assert.match(nativeApp, /onChange: \(event\) => patch\(\{ name: event\.target\.value \}\)/u)
  assert.match(nativeApp, /faceName\.text\s*\n\s*\? h\('span', \{/u)
  assert.match(nativeApp, /className: `card-cover-name is-\$\{faceName\.fit\}`/u)
  assert.match(nativeApp, /className: `deck-card\$\{starCover \? ' is-star-cover' : ''\}`|className: `\$\{metric\.className\}\$\{starCover \? ' is-star-cover' : ''\}`/u)
  assert.match(nativeApp, /starCover\s*\n\s*\? \(faceName\.text/u)
  assert.match(nativeApp, /: h\('span', \{ className: 'card-editor-name' \}, draft\.name\.trim\(\) \|\| '未命名成员'\)/u)
  assert.match(nativeApp, /: h\('span', \{ className: 'deck-card-chip' \}, card\.name\)/u)
})

test('cover/name styles support long mixed names and stay scoped to card views', () => {
  assert.match(css, /\.rtn-legacy-ui \.card-editor-card\.is-star-cover/u)
  assert.match(css, /\.rtn-legacy-ui \.deck-card\.is-star-cover/u)
  assert.match(css, /container-type:\s*inline-size/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-name\s*\{[^}]*bottom:\s*7\.2%/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-name\.is-compact/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-name\.is-tight[\s\S]*?-webkit-line-clamp:\s*2/u)
  assert.match(css, /\.rtn-legacy-ui \.card-editor-card \.card-cover-swap\s*\{[^}]*top:\s*10px[^}]*right:\s*10px/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-picker\s*\{[^}]*position:\s*fixed/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-current\s*\{/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-cancel\s*\{/u)
  assert.match(css, /\.rtn-legacy-ui \.card-cover-done\s*\{/u)
  for (const forbidden of ['.card-editor-close', '.debate-cinema', '.rtn-guide']) {
    assert.ok(!css.includes(forbidden), `card-covers.styles.js should not restyle ${forbidden}`)
  }
})

test('the new stylesheet is loaded after the star theme and only for the native panel', async () => {
  const source = await readFile(COVER_CSS, 'utf8')
  assert.match(source, /export default `/u)
  assert.match(nativeApp, /import cardCoverStyles from '\.\/card-covers\.styles\.js'/u)
  assert.match(nativeApp, /styles \+ legacyStyles \+ onboardingStyles \+ starStyles \+ cardCoverStyles/u)
  assert.match(nativeApp, /import \{[\s\S]*STAR_COVERS,[\s\S]*cardNamePresentation,[\s\S]*isPresetCardId,[\s\S]*isStarCoverId,[\s\S]*\} from '\.\/roles\.js'/u)
})
