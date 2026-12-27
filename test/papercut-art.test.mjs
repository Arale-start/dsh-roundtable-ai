// 0.2.17 asset regression: the six original 2:3 papercut SVGs stay untouched;
// card UI now loads 1024×1536 WebP renditions (plus tiny pre-blurred
// backdrops) derived from the same art, while old jpg/png / SVG originals remain
// available as fallbacks. No 9:16 drafts and no regenerated characters.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PRESET_ROLES, STAR_COVERS, STAR_COVER_IDS } from '../app/public/roles.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const CARDS_DIR = join(ROOT, 'app', 'public', 'assets', 'cards')

// Exact bytes of outputs/圆桌六人-剪纸审样/SVG/*.svg (VTracer originals, 2048×3072).
const PAPERCUT_HASHES = {
  'host.svg': '4735cedb04d69e637e428cb6ed8d2f009fdd5611661c5f046d19775393e5789c',
  'accountant.svg': '4c768dbee836f821f17b561963299e0ba63392f3233abff184b87ef96f28b9c4',
  'challenger.svg': '6e50ca20ff57f74e538e555db5e31f60be41e1c2d465451d3fa2c42d14f09419',
  'engineer.svg': 'be168bdbd503ff49bd6f468c270dee14dc051c83d5aa6f546d2ee24bdc29c893',
  'manager.svg': '58b8ff19f5346d5f031cb88febee807d906a58cbc943922d8cf403cdb2b2d971',
  'court-clerk.svg': '76d28645ffc157f84edc49d1d7f3f2ff326e39bea1dfbaf91204a86e6cd7ee2a',
}

// 1024×1536 WebP (Pillow quality 95, method 6) rendered from the same 2:3 PNGs.
const WEBP_SHA = {
  'host.webp': '3208429b97d3d0b5c914048da58b211db8f045b46d423498578d298f16b7c18a',
  'accountant.webp': 'c8603bdf9b8bd15e038f88192547b5c0c96643f0a9506c7022c3cf0c26040ae0',
  'challenger.webp': '164cbe3d2a1818d9b48c28247cade2cb3319625e361a0a03bb6623a5ed4fa95a',
  'engineer.webp': 'c8a875d5d7d60de02a337d1bf1c3f316635c5be4cdb336b47bc0602f31c9661e',
  'manager.webp': 'fe1918cf441f1b79f06015de255102355a78150c9fd67f5b4e5a9af540d1c00b',
  'court-clerk.webp': '560f81c66c92d0a10f08275452ad03540df7ca83be9ed1dab615ff9a8d336d6c',
}

// 480×720 pre-blurred, darkened backdrops (WebP quality 80) for the editor.
const BLUR_SHA = {
  'host-blur.webp': 'ab01b27afb33c27bd86b466b3e83a854baf67fa8cf21f32243b8c668b55affc2',
  'accountant-blur.webp': '9fa2f369c19a65ccb8b7bda705aee778080584e3c0d720a13298f2fa56970745',
  'challenger-blur.webp': 'bc63a2a9dff9dbcd5b464814831e8ea772036db5aa5bf8cf4b0d515fda0c187a',
  'engineer-blur.webp': '6ff7a42b7100891d69b927d4f687a77739f298c58a66a46cdadd95ac1cf3cefe',
  'manager-blur.webp': '76008906e8c88f5c838f6c04a718039e92b3c813db7a37eab24d915c71f8f972',
  'court-clerk-blur.webp': '085264e519bbea75d00c060ac2d136c9c38613c7173a349af2cc6316a3a84ef0',
}

// Old files are not deleted or modified; they are the fallback layer.
const OLD_ART_HASHES = {
  'host.jpg': 'bbe51a99193cc2c142e9492c5a79a6fdff5754f14ed947e8fc66ea89bac29b92',
  'accountant.png': 'd5877d36e32e6016913657df2661bac7d3d1b794bc7f52d620befb2573555c18',
  'challenger.jpg': '16d360a822588e2f13e945485622edb88018d5b4e779018ad1d9259a11277fa5',
  'engineer.jpg': '09ddb33300ad6be9534aab9187d1f40dc437ef3bb58e92fa596e6e0c2ac7a932',
  'manager.jpg': '58eb2435262ac81ac55a39392070675f8857f7d4fe74140f1505679e5d7589a4',
  'court-clerk.png': '583f81a21179955ff6ee9fd5ee1929d04264141f3168791c12f9f899a053a543',
}
const MEMBER_BACK_HASH = 'aaa6c814396667be9bda3968bd41eac34451e6438dcbadecf1c4410b5a6f138d'
const PRESET_ROLES_HASH = '903d43ec94dd86e0bafb03d7b98e5911299fae689ab45461f2a301a166dddcf6'

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

/** Minimal WebP dimension reader: VP8X, VP8 lossy, or VP8L lossless. */
function webpSize(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF', 'WebP RIFF header')
  assert.equal(buffer.toString('ascii', 8, 12), 'WEBP', 'WebP signature')
  let offset = 12
  while (offset + 8 <= buffer.length) {
    const fourcc = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    if (fourcc === 'VP8X') {
      return { width: 1 + buffer.readUIntLE(offset + 12, 3), height: 1 + buffer.readUIntLE(offset + 15, 3) }
    }
    if (fourcc === 'VP8 ') {
      return {
        width: buffer.readUInt16LE(offset + 14) & 0x3fff,
        height: buffer.readUInt16LE(offset + 16) & 0x3fff,
      }
    }
    if (fourcc === 'VP8L') {
      const bits = buffer.readUInt32LE(offset + 8)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    offset += 8 + size + (size & 1)
  }
  throw new Error('unknown WebP chunk layout')
}

test('six original 2:3 papercut SVGs stay installed byte-for-byte', async () => {
  for (const [file, hash] of Object.entries(PAPERCUT_HASHES)) {
    const buffer = await readFile(join(CARDS_DIR, file))
    assert.equal(sha256(buffer), hash, `${file}: exact 剪纸审样 SVG original`)
    assert.ok(buffer.length > 7_000_000, `${file}: full vector original retained`)
    const svg = buffer.toString('utf8')
    assert.match(svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<!-- Generator: visioncortex VTracer 1\.0\.0 -->/u)
    assert.match(svg, /<svg viewBox="0 0 2048 3072"[^>]*width="2048" height="3072">/u)
    assert.doesNotMatch(svg, /<text\b|<title\b|<desc\b|<script\b|<image\b|\son[a-z]+\s*=|(?:href|xlink:href)=/i)
    assert.doesNotMatch(svg, /[\u4e00-\u9fff]/u)
  }
})

test('WebP display art preserves 2:3 at 1024×1536 and is dramatically lighter than the SVGs', async () => {
  let totalWebp = 0
  for (const [file, hash] of Object.entries(WEBP_SHA)) {
    const svgFile = file.replace(/\.webp$/u, '.svg')
    const buffer = await readFile(join(CARDS_DIR, file))
    const svgSize = (await stat(join(CARDS_DIR, svgFile))).size
    assert.equal(sha256(buffer), hash, `${file}: deterministic WebP rendition`)
    const { width, height } = webpSize(buffer)
    assert.deepEqual([width, height], [1024, 1536], `${file}: 2:3 at 1024×1536`)
    assert.equal(width * 3, height * 2)
    assert.notEqual(width * 16, height * 9, `${file}: never 9:16`)
    assert.ok(buffer.length < 700_000, `${file}: lightweight display image`)
    assert.ok(buffer.length * 10 < svgSize, `${file}: >10× smaller than its SVG original`)
    totalWebp += buffer.length
  }
  assert.ok(totalWebp < 4_000_000, `six WebP images total ${totalWebp} bytes (<4MB)`)
})

test('pre-blurred editor backdrops stay tiny 2:3 rasters', async () => {
  let total = 0
  for (const [file, hash] of Object.entries(BLUR_SHA)) {
    const buffer = await readFile(join(CARDS_DIR, file))
    assert.equal(sha256(buffer), hash, `${file}: deterministic pre-blur backdrop`)
    const { width, height } = webpSize(buffer)
    assert.deepEqual([width, height], [480, 720], `${file}: 2:3 small backdrop`)
    assert.ok(buffer.length < 10_000, `${file}: tiny blur layer`)
    total += buffer.length
  }
  assert.ok(total < 50_000, `all six backdrops total ${total} bytes`)
})

test('old fallback art, member-back, star covers, preset IDs and prompts stay untouched', async () => {
  for (const [file, hash] of Object.entries(OLD_ART_HASHES)) {
    assert.equal(sha256(await readFile(join(CARDS_DIR, file))), hash, `${file}: old fallback art byte-identical`)
  }
  assert.equal(sha256(await readFile(join(CARDS_DIR, 'member-back.svg'))), MEMBER_BACK_HASH, 'original back cover')
  assert.deepEqual(STAR_COVER_IDS, ['star-host', 'star-analyst', 'star-critic', 'star-engineer', 'star-researcher'])
  assert.equal(STAR_COVERS.length, 5)
  assert.deepEqual(PRESET_ROLES.map((preset) => preset.id), [
    'preset-host',
    'preset-analyst',
    'preset-critic',
    'preset-engineer',
    'preset-researcher',
    'preset-scribe',
  ])
  assert.equal(
    createHash('sha256').update(JSON.stringify(PRESET_ROLES)).digest('hex'),
    PRESET_ROLES_HASH,
    'IDs, names, prompts, outputs and skills of the built-in cards must not change',
  )
})

test('assets/cards contains the complete performance + fallback set and no 9:16 drafts', async () => {
  const files = await readdir(CARDS_DIR)
  for (const file of [...Object.keys(PAPERCUT_HASHES), ...Object.keys(WEBP_SHA), ...Object.keys(BLUR_SHA), ...Object.keys(OLD_ART_HASHES)]) {
    assert.ok(files.includes(file), `${file} installed under assets/cards`)
  }
  assert.equal(files.filter((name) => /\.(?:png|jpg)$/u.test(name)).length, 6, 'exactly the six old fallback images remain')
  assert.equal(files.filter((name) => /^(?:host|accountant|challenger|engineer|manager|court-clerk)(?:-blur)?\.webp$/u.test(name)).length, 12, 'six WebP + six backdrop WebP')
  assert.ok(files.includes('member-back.svg'))
  assert.ok(!files.some((name) => /9x16|9-16|vertical|draft|试稿/iu.test(name)), 'no 9:16/draft assets')
})
