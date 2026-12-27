import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { filterUnsolicitedXlsxTasks, runProjectStream } from '../src/project.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const source = await readFile(join(ROOT, 'src', 'project.js'), 'utf8')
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

const task = (title, format = 'text', extra = {}) => ({ title, brief: `${title} brief`, acceptance: `${title} acceptance`, deliverable: 'file', format, dependsOnRaw: [], ...extra })

test('filterUnsolicitedXlsxTasks drops a planner-invented xlsx companion for a PPT-only request', () => {
  const question = '做一个两页的ppt，然后用折线统计图，和条形统计图来表达'
  const t1 = task('制作两页 PPT', 'pptx')
  const t2 = task('配套数据说明表（2015—2025 逐行 + 口径来源）', 'xlsx')
  const out = filterUnsolicitedXlsxTasks([t1, t2], question)
  assert.equal(out.length, 1)
  assert.equal(out[0].title, t1.title)
  assert.equal(out.some((item) => item.format === 'xlsx'), false)
  // Inputs are not mutated.
  assert.equal(t2.format, 'xlsx')
  assert.equal([t1, t2].length, 2)
})

test('filterUnsolicitedXlsxTasks keeps xlsx when the user explicitly requested it or a kept task depends on it', () => {
  const t1 = task('制作两页 PPT', 'pptx')
  const t2 = task('配套数据表', 'xlsx')
  assert.equal(filterUnsolicitedXlsxTasks([t1, t2], '做一个PPT，并附一份Excel数据表').length, 2)
  assert.equal(filterUnsolicitedXlsxTasks([t1, t2], '做一个PPT，另外给我 xlsx').length, 2)
  // A companion used as an upstream input must stay, and ids must remain valid.
  const withInput = filterUnsolicitedXlsxTasks([task('数据表', 'xlsx'), task('做PPT', 'pptx')], '做一个两页 PPT')
  assert.equal(withInput.length, 1, 'independent xlsx drops')
  const dependent = [
    task('数据表', 'xlsx'),
    task('做PPT', 'pptx', { dependsOnRaw: ['t1'] }),
  ]
  const kept = filterUnsolicitedXlsxTasks(dependent, '做一份带图表的 PPT')
  assert.equal(kept.length, 2, 'xlsx used as an input is kept')
  assert.deepEqual(kept[1].dependsOnRaw, ['t1'])
})

test('filterUnsolicitedXlsxTasks remaps ids after dropping an independent xlsx task', () => {
  const tasks = [
    task('数据表', 'xlsx'),
    task('做PPT', 'pptx'),
    task('校对PPT', 'text', { dependsOnRaw: ['t2'] }),
  ]
  const out = filterUnsolicitedXlsxTasks(tasks, '做一个两页的PPT')
  assert.deepEqual(out.map((item) => item.title), ['做PPT', '校对PPT'])
  assert.deepEqual(out[1].dependsOnRaw, ['t1'])
})

test('prompts carry deliverable-scope and PPT layout rules', () => {
  for (const token of [
    'DELIVERABLE_SCOPE_RULE',
    'WORKER_DELIVERABLE_RULE',
    'SYNTH_DELIVERABLE_RULE',
    'PPT_LAYOUT_GUIDE',
    'PPT_VERIFY_GUIDE',
    '只交付用户明确要求的文件与格式',
    '不擅自增加未要求的配套 xlsx',
    '用户只要求 PPT 时',
    'slide_layouts[6]',
    '空占位符',
    '标题框高度至少 0.7in',
    '标题框与注释框/图表标题重叠',
    '未验收通过或用户未要求的文件不要做成可点击链接',
  ]) {
    assert.ok(source.includes(token), `project.js prompt must include ${token}`)
  }
})

test('a PPT-only project plan never dispatches the invented xlsx task', async () => {
  const requests = []
  const events = []
  const plan = JSON.stringify({
    mode: 'tasks',
    tasks: [
      { title: '制作两页PPT', brief: '两页PPT', acceptance: '两页原生图表', deliverable: 'file', format: 'pptx' },
      { title: '配套数据说明表', brief: '导出xlsx', acceptance: '与PPT一致', deliverable: 'file', format: 'xlsx' },
    ],
  })
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    const user = String(body.messages?.[1]?.content || '')
    requests.push({ system, user })
    if (system.includes('主管（supervisor）')) return sseText(plan)
    if (system.includes('验收裁决')) {
      const id = user.match(/^### (t\d+) /m)?.[1] || 't1'
      return jsonText(JSON.stringify({ verdicts: [{ taskId: id, pass: true }] }))
    }
    if (system.includes('汇总裁决')) return sseText('完成了两页 PPT。')
    return sseText('已完成制作。')
  }
  await runProjectStream({
    question: '做一个两页的ppt，然后用折线统计图，和条形统计图来表达',
    roster: [seat('lead'), seat('worker')],
    targets: ['lead', 'worker'],
    leadId: 'lead',
    fetchImpl,
    emit: (event) => events.push(event),
  })
  const planEvent = events.find((event) => event.type === 'project-plan')
  assert.ok(planEvent)
  assert.deepEqual(planEvent.tasks.map((item) => item.title), ['制作两页PPT'])
  assert.equal(planEvent.tasks.some((item) => item.format === 'xlsx'), false)
  const workerRequests = requests.filter(({ system }) => system.includes('执行成员（worker）'))
  assert.equal(workerRequests.length, 1, 'only the PPT worker runs')
  assert.equal(workerRequests.some(({ user }) => user.includes('配套数据说明表')), false)
  const synth = requests.find(({ system }) => system.includes('汇总裁决'))
  assert.match(synth.user, /未验收通过或用户未要求的文件不要做成可点击链接/)
})
