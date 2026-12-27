import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runProjectStream } from '../src/project.js'
import { clearGuidance, steerGuidance } from '../src/steering.js'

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

test('mid-run guidance is drained at the next request and cumulatively reaches every later phase', async () => {
  const requests = []
  const events = []
  let boundary = 0
  const plan = JSON.stringify({ mode: 'tasks', tasks: [{ title: '改标题', brief: '改第三页标题', acceptance: '标题已改', deliverable: 'text' }] })
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    const userRaw = body.messages?.[1]?.content
    const user = Array.isArray(userRaw) ? userRaw.map((part) => part.text || '').join('\n') : String(userRaw || '')
    requests.push({ system, user, body })
    if (system.includes('主管（supervisor）')) return sseText(plan)
    if (system.includes('验收裁决')) {
      const id = user.match(/^### (t\d+) /m)?.[1] || 't1'
      return jsonText(JSON.stringify({ verdicts: [{ taskId: id, pass: true }] }))
    }
    if (system.includes('汇总裁决')) return sseText('已完成。')
    return sseText('已完成改标题。')
  }
  await runProjectStream({
    question: '把第三页标题改成新标题',
    roster: [seat('lead'), seat('worker')],
    targets: ['lead', 'worker'],
    leadId: 'lead',
    fetchImpl,
    // Boundary 1 = plan: queued before the run. Boundary 2 = worker: a new
    // instruction arrives. Verify/synthesis must still see both.
    takeGuidance: () => {
      boundary += 1
      if (boundary === 1) return ['先记住：只改标题，不要改其他页。']
      if (boundary === 2) return ['把目录页里的标题引用也同步更新。']
      return []
    },
    emit: (event) => events.push(event),
  })
  assert.equal(requests.length, 4, 'plan + worker + verify + synthesis')
  assert.match(requests[0].user, /只改标题，不要改其他页/)
  for (const { user } of requests.slice(1)) {
    assert.match(user, /只改标题，不要改其他页/)
    assert.match(user, /把目录页里的标题引用也同步更新/)
  }
  // The first instruction is not re-inserted twice within one prompt.
  assert.equal(requests[1].user.split('只改标题，不要改其他页').length - 1, 1)
  assert.equal(events[events.length - 1].type, 'all-done')
  assert.equal(events.some((event) => event.type === 'project-aborted'), false)
})

test('the module-level steering queue works with request.runId and does not leak after clear', async () => {
  const runId = 'run-guidance-test-1'
  clearGuidance(runId)
  steerGuidance(runId, '执行中追加：保留原页码。')
  const requests = []
  const plan = JSON.stringify({ mode: 'tasks', tasks: [{ title: '改标题', brief: '改第三页标题', acceptance: '标题已改', deliverable: 'text' }] })
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    const userRaw = body.messages?.[1]?.content
    const user = Array.isArray(userRaw) ? userRaw.map((part) => part.text || '').join('\n') : String(userRaw || '')
    requests.push({ system, user })
    if (system.includes('主管（supervisor）')) return sseText(plan)
    if (system.includes('验收裁决')) return jsonText(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true }] }))
    if (system.includes('汇总裁决')) return sseText('已完成。')
    return sseText('已完成。')
  }
  await runProjectStream({
    question: '改第三页标题',
    runId,
    roster: [seat('lead'), seat('worker')],
    targets: ['lead', 'worker'],
    leadId: 'lead',
    fetchImpl,
    emit: () => {},
  })
  assert.equal(requests.length, 4)
  for (const { user } of requests) assert.match(user, /保留原页码/)
  clearGuidance(runId)
  // A fresh run with the same id but no new guidance must not inherit the old one.
  const later = []
  await runProjectStream({
    question: '改第三页标题',
    runId,
    roster: [seat('lead'), seat('worker')],
    targets: ['lead', 'worker'],
    leadId: 'lead',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (system.includes('主管（supervisor）')) return sseText(plan)
      if (system.includes('验收裁决')) return jsonText(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true }] }))
      if (system.includes('汇总裁决')) return sseText('已完成。')
      return sseText('已完成。')
    },
    emit: (event) => later.push(event),
  })
  assert.equal(later.some((event) => event.type === 'project-aborted'), false)
})
