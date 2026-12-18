// Smoke test for the 圆桌ai Host bundle. It imports the plugin outside DSH,
// gives it a stub Cordis context, and exercises the registered tools against
// a temporary copy of the bundled app. No network or API key is required.

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tempDir = await mkdtemp(join(tmpdir(), 'roundtable-ai-smoke-'))
process.env.ROUNDTABLE_AI_PORT = '0'
process.env.ROUNDTABLE_AI_DATA_DIR = tempDir

const tools = new Map()
const disposers = []

const ctx = {
  effect(factory) {
    const dispose = factory()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  },
  inject() {
    // The smoke test exercises the Host tools, not DSH's web carrier.
  },
  tools: {
    register(tool) {
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    },
  },
}

try {
  const mod = await import('../index.js')
  assert.equal(mod.name, 'roundtable-ai')
  mod.apply(ctx)

  const call = async (name, args) => {
    const tool = tools.get(name)
    assert.ok(tool, `tool ${name} was not registered`)
    return tool.execute(args, { signal: AbortSignal.timeout(20_000) })
  }

  const initial = await call('roundtable_list_seats', {})
  assert.ok(Array.isArray(initial.seats))
  const baseline = initial.seats.length
  assert.ok(baseline >= 1)

  const added = await call('roundtable_add_seat', {
    label: 'Smoke Test',
    endpoint: 'http://127.0.0.1:1/v1/chat/completions',
    model: 'smoke-model',
    apiKey: 'smoke-key',
  })
  assert.equal(added.seat.label, 'Smoke Test')
  assert.equal(added.seat.hasKey, true)
  assert.ok(added.seat.id)

  const withAdded = await call('roundtable_list_seats', {})
  assert.equal(withAdded.seats.length, baseline + 1)

  const updated = await call('roundtable_update_seat', {
    id: added.seat.id,
    label: 'Smoke Test Renamed',
  })
  assert.equal(updated.seat.label, 'Smoke Test Renamed')

  const failedAsk = await call('roundtable_ask', {
    question: 'smoke',
    seatIds: ['missing-seat'],
  })
  assert.equal(failedAsk.ok, false)
  assert.match(failedAsk.error, /找不到座位/)

  const removed = await call('roundtable_remove_seat', { id: added.seat.id })
  assert.equal(removed.removedId, added.seat.id)

  const final = await call('roundtable_list_seats', {})
  assert.equal(final.seats.length, baseline)

  console.log(`smoke ok: ${tools.size} tools registered, seat round-trip passed`)
} finally {
  for (const dispose of disposers) {
    await dispose()
  }
  await rm(tempDir, { recursive: true, force: true })
}
