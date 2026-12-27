import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'

import { runProjectStream } from '../src/project.js'

const ARTIFACT = 'C:/Users/Administrator/.dsh/profiles/desktop/roundtable/s_mxx95op170rmvz/服装出口与国内市场_两页版.pptx'
const seat = (id) => ({ id, label: id.toUpperCase(), model: `mock-${id}`, key: 'sk-test', endpoint: 'http://127.0.0.1:9/v1' })

function sseText(text) {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function jsonText(text) {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

test('a real overlapping Title-Only PPTX fails deterministic preflight and goes to rework without a lenient model verdict', {
  skip: !existsSync(ARTIFACT) && 'real failing PPTX artifact is not available on this machine',
}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rtn-preflight-project-'))
  const fileName = basename(ARTIFACT)
  copyFileSync(ARTIFACT, join(dir, fileName))
  const requests = []
  const events = []
  const plan = JSON.stringify({
    mode: 'tasks',
    tasks: [{
      title: '制作两页 PPT',
      brief: '两页 PPT，折线图+条形图',
      acceptance: '两页、16:9、原生图表、无重叠',
      deliverable: 'file',
      format: 'pptx',
    }],
  })
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    const userRaw = body.messages?.[1]?.content
    const user = Array.isArray(userRaw) ? userRaw.map((part) => part.text || '').join('\n') : String(userRaw || '')
    requests.push({ system, user })
    if (system.includes('主管（supervisor）')) return sseText(plan)
    if (system.includes('验收裁决')) return jsonText(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
    if (system.includes('汇总裁决')) return sseText('PPT 预检未通过，未作为成品交付。')
    return sseText(`交付物：${fileName}`)
  }
  try {
    await runProjectStream({
      question: '做一个两页的 PPT，用折线图和条形图',
      workspace: dir,
      roster: [seat('lead'), seat('worker')],
      targets: ['lead', 'worker'],
      leadId: 'lead',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const verifierCalls = requests.filter(({ system }) => system.includes('验收裁决'))
    assert.equal(verifierCalls.length, 0, 'deterministic preflight failure skips the model verdict')
    const done = events.filter((event) => event.type === 'verify-done')
    assert.ok(done.length >= 1)
    assert.equal(done[0].verdicts[0].pass, false)
    assert.match(done[0].verdicts[0].feedback, /PPT 版式确定性预检未通过/)
    assert.match(done[0].verdicts[0].feedback, /空标题占位符|标题|重叠/)
    const reworks = events.filter((event) => event.type === 'task-rework')
    assert.equal(reworks.length, 1)
    assert.match(reworks[0].feedback, /空标题占位符|标题|重叠/)
    assert.ok(events.some((event) => event.type === 'all-done'))
    assert.equal(events.some((event) => event.type === 'project-aborted'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
