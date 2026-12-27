import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createApp } from '../src/server.js'

test('project polls see coalesced progress and delayed writes cannot replace a completed run', {timeout: 5000}, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'roundtable-progress-'))
  let resume
  const waiting = new Promise(resolve => { resume = resolve })
  const app = createApp({ dataDir, async runProjectStream({ onCheckpoint }) {
    for (let n = 1; n <= 5; n++) onCheckpoint({ phase: 'executing', results: { n } })
    await waiting
    onCheckpoint({ phase: 'executing', results: { n: 6 } })
    onCheckpoint({ phase: 'done', final: { ok: true, text: 'final' } })
  } })
  try {
    app.store.write([{ id:'mock', label:'Mock', model:'mock', color:'#4d6bfe',
      endpoint:'https://provider.test/v1/chat/completions', key:'mock' }])
    const { url } = await app.start(0)
    const response = await fetch(url + '/api/ask/stream', { method:'POST',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({ question:'test', leadId:'mock', targets:['mock'], architecture:'project', rounds:[] }) })
    assert.equal(response.status, 200)
    const dir = join(dataDir, 'runs')
    const name = readdirSync(dir).find(file => file.endsWith('.json'))
    const read = () => JSON.parse(readFileSync(join(dir, name), 'utf8'))
    const poll = async () => (await fetch(url + '/api/runs/status?runId=' + read().runId)).json()
    assert.equal((await poll()).checkpoint.results.n, 5)
    await delay(115)
    assert.equal(read().results.n, 5)
    resume()
    await response.text()
    assert.equal(read().status, 'done')
    await delay(115)
    assert.equal(read().final.text, 'final')
    assert.equal((await poll()).checkpoint.status, 'done')
  } finally {
    resume()
    await app.close()
    rmSync(dataDir, { recursive:true, force:true })
  }
})
