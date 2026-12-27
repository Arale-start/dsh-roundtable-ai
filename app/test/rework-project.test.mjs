import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runProjectStream } from '../src/project.js'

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

test('rework sends the actual previous attempt and verifier gets an incremental re-check hint', async () => {
  const workerRequests = []
  const verifyRequests = []
  const events = []
  let verifyCount = 0
  const plan = JSON.stringify({
    mode: 'tasks',
    tasks: [{
      title: '修改第三页标题',
      brief: '把第三页标题改成「新标题」，其他内容和版式不变。',
      acceptance: '第三页标题改成「新标题」；其他内容和版式不变；共 2 页。',
      deliverable: 'file',
      format: 'pptx',
    }],
  })
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    const userRaw = body.messages?.[1]?.content
    const user = Array.isArray(userRaw) ? userRaw.map((part) => part.text || '').join('\n') : String(userRaw || '')
    if (system.includes('主管（supervisor）')) return sseText(plan)
    if (system.includes('验收裁决')) {
      verifyRequests.push({ user })
      verifyCount += 1
      const id = user.match(/^### (t\d+) /m)?.[1] || 't1'
      if (verifyCount === 1) {
        return jsonText(JSON.stringify({
          verdicts: [{ taskId: id, pass: false, feedback: '第三页标题仍是旧标题，请改为「新标题」并复核页数。' }],
        }))
      }
      return jsonText(JSON.stringify({ verdicts: [{ taskId: id, pass: true, feedback: '' }] }))
    }
    if (system.includes('汇总裁决')) return sseText('已完成第三页标题修改。')
    workerRequests.push({ user })
    if (user.includes('返工｜基于上次产出做增量修改')) {
      return sseText('已在原文件上把第三页标题改为「新标题」，其他页未改动；文件共 2 页。')
    }
    return sseText('交付物：output/deck.pptx\n初稿：第三页标题仍是旧标题；文件共 2 页。')
  }
  await runProjectStream({
    question: '把第三页标题改成新标题，其他不要动',
    roster: [seat('lead'), seat('worker')],
    targets: ['lead', 'worker'],
    leadId: 'lead',
    fetchImpl,
    emit: (event) => events.push(event),
  })
  assert.equal(workerRequests.length, 2, 'initial attempt + one rework')
  const reworkUser = workerRequests[1].user
  assert.match(reworkUser, /返工｜基于上次产出做增量修改/)
  assert.match(reworkUser, /初稿：第三页标题仍是旧标题/)
  assert.match(reworkUser, /output\/deck\.pptx/)
  assert.match(reworkUser, /第三页标题仍是旧标题，请改为「新标题」/)
  assert.match(reworkUser, /不要重写全文或整套重做/)
  assert.match(reworkUser, /上次交付文件记录/)

  assert.equal(verifyRequests.length, 2)
  assert.match(verifyRequests[1].user, /增量复验｜只复核上次失败点与本次变化证据/)
  assert.match(verifyRequests[1].user, /上次失败点/)
  assert.match(verifyRequests[1].user, /第三页标题改成「新标题」/)
  assert.match(verifyRequests[1].user, /上次未指出问题/)
  assert.match(verifyRequests[1].user, /其他内容和版式不变/)
  assert.ok(events.some((event) => event.type === 'task-rework'))
  assert.equal(events[events.length - 1].type, 'all-done')
  assert.equal(events.some((event) => event.type === 'project-aborted'), false)
})
