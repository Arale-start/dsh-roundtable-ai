import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import {
  PROJECT_MEMORY_LIMITS,
  buildPhaseMemory,
  buildSharedProjectMemory,
  extractProjectFiles,
  synthesisMemoryBlock,
  verifierMemoryBlock,
  workerMemoryBlock,
} from '../src/project-memory.js'
import { historyText, planWithLead, runProjectStream } from '../src/project.js'

const HISTORY_MARKER = 'HISTORY_MARKER_7F3A'
const SUMMARY_MARKER = 'SUMMARY_MARKER_9C2D'
const SERIES = '3, 7, 12, 18, 25'

const seat = (id, extra = {}) => ({ id, label: id.toUpperCase(), model: `mock-${id}`, key: 'sk-test', endpoint: 'http://127.0.0.1:9/v1/chat/completions', ...extra })

function sseText(text, usage) {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`))
      if (usage) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [], usage })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function jsonResponse(content) {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** 递归冻结：任何对入参的写操作都会在 ESM 严格模式下抛错。 */
function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key], seen)
  return Object.freeze(value)
}

/** 取两个标题之间的文本（含起点标题，不含终点标题）。 */
function between(text, from, to) {
  const start = text.indexOf(from)
  if (start < 0) return ''
  const end = text.indexOf(to, start + from.length)
  return end < 0 ? text.slice(start) : text.slice(start, end)
}

function fileLineOf(text) {
  return text.split('\n').find((line) => line.trim().startsWith('文件：')) || ''
}

/** 与 runProjectStream 相同口径：summary 在前、roundHistory 在后，拼成 history。 */
function historyFrom(summary, rounds) {
  return [
    summary ? `【更早对话的摘要】\n${summary}` : '',
    historyText(rounds),
  ].filter(Boolean).join('\n\n')
}

function makeFixture() {
  const tasks = [
    {
      id: 't1',
      title: '算数列',
      brief: '按前情约定算出 5 项数列，写入 output/series.csv 供 t2 使用。',
      acceptance: '给出完整数列且文件存在',
      deliverable: 'file',
      format: 'csv',
      workerLabel: 'B',
      workerModel: 'mock-b',
      dependsOn: [],
      status: 'done',
      attempts: 1,
      verifyRound: 1,
      reworks: 0,
      verdict: { pass: true, feedback: '' },
    },
    {
      id: 't2',
      title: '写报告',
      brief: '使用 t1 的数列写最终报告，保存到 output/report.md。',
      acceptance: '报告引用 t1 的每个数字',
      deliverable: 'file',
      format: 'md',
      workerLabel: 'B',
      workerModel: 'mock-b',
      dependsOn: ['t1'],
      status: 'pending',
    },
  ]
  const results = [
    { ok: true, text: `完成：数列为 ${SERIES}。已写入 output/series.csv。` },
  ]
  const history = historyFrom(
    `${SUMMARY_MARKER} 上一轮约定：数列方案与输出路径保持不变。`,
    [{ content: `${HISTORY_MARKER} 先算数列`, project: { final: { text: '上一轮已完成准备。' } } }],
  )
  return {
    question: '请按上一轮约定，把数列做成报告',
    history,
    tasks,
    results,
  }
}

describe('project-memory · 共享项目工作记忆', () => {
  it('在一份底稿里给出五节公开事实：需求、前情、分工、已验收产出、进度', () => {
    const fixture = makeFixture()
    const text = buildSharedProjectMemory(fixture)

    // 节顺序固定。
    const order = ['一、已确认的本轮需求', '二、前情（历史对话 / 摘要）', '三、任务分工与验收口径', '四、已验收产出与文件', '五、进度与验收记录', '六、范围与约束']
    const positions = order.map((heading) => text.indexOf(heading))
    assert.ok(positions.every((position) => position >= 0), 'all sections must be present')
    assert.deepEqual(positions, positions.slice().sort((a, b) => a - b), 'sections must be in fixed order')

    // (a) 已确认需求
    assert.ok(text.includes('请按上一轮约定，把数列做成报告'))
    // (b) 前情 marker（摘要 + 历史轮次）
    assert.ok(text.includes(SUMMARY_MARKER))
    assert.ok(text.includes(HISTORY_MARKER))
    assert.ok(text.includes('上一轮已完成准备'))
    // (c) 分工：成员、简报、验收、依赖、交付
    assert.ok(text.includes('- t1｜算数列｜执行：B（mock-b）｜交付：文件（csv）｜依赖：无'))
    assert.ok(text.includes('- t2｜写报告｜执行：B（mock-b）｜交付：文件（md）｜依赖：t1'))
    assert.ok(text.includes('简报：按前情约定算出 5 项数列'))
    assert.ok(text.includes('验收：给出完整数列且文件存在'))
    assert.ok(text.includes('验收：报告引用 t1 的每个数字'))
    // (d) 已验收产出 + 文件位置
    const section4 = between(text, '四、已验收产出与文件', '五、进度与验收记录')
    assert.ok(section4.includes('- [t1] 算数列（B；验收通过）'))
    assert.ok(section4.includes(SERIES))
    assert.ok(fileLineOf(section4).includes('output/series.csv'))
    // (e) 进度与裁决
    assert.ok(text.includes('- t1：已验收通过'))
    assert.ok(text.includes('- t2：尚未开始'))
    // 不出现占位垃圾
    for (const junk of ['undefined', 'null', '[object Object]']) assert.equal(text.includes(junk), false, `must not leak ${junk}`)
  })

  it('前情/摘要 marker 进入真实 planWithLead 请求，并进入 worker / verifier / synthesis 三个阶段块', async () => {
    const fixture = makeFixture()
    const input = {
      question: fixture.question,
      history: fixture.history,
      tasks: fixture.tasks,
      results: fixture.results,
    }
    const shared = buildSharedProjectMemory(input)
    assert.ok(shared.includes(SUMMARY_MARKER) && shared.includes(HISTORY_MARKER))

    // 1) 规划阶段：project.js 原本就把 history 传给 planWithLead；这里用真实函数验证 marker 在请求里。
    const lead = seat('a')
    let planUser = ''
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      planUser = String(body.messages?.[1]?.content || '')
      return sseText(JSON.stringify({ tasks: [{ title: '算数列', brief: 'b' }] }))
    }
    const plan = await planWithLead(lead, null, {
      question: fixture.question,
      history: fixture.history,
      seats: [lead],
      fetchImpl,
      timeoutMs: 2_000,
    })
    assert.equal(plan.ok, true)
    assert.equal(plan.mode, 'tasks')
    assert.ok(planUser.includes(SUMMARY_MARKER), 'summary marker must reach the plan prompt')
    assert.ok(planUser.includes(HISTORY_MARKER), 'history marker must reach the plan prompt')

    // 2) 执行 / 验收 / 汇总：三个阶段块都内嵌同一份共享底稿（marker 随之到达）。
    const worker = workerMemoryBlock(input, 't2')
    const verifier = verifierMemoryBlock(input, 't2')
    const synthesis = synthesisMemoryBlock(input)
    for (const [name, block] of [['worker', worker], ['verifier', verifier], ['synthesis', synthesis]]) {
      assert.ok(block.includes(SUMMARY_MARKER), `${name} block must carry the summary marker`)
      assert.ok(block.includes(HISTORY_MARKER), `${name} block must carry the history marker`)
      assert.ok(block.includes(shared), `${name} block must embed the identical shared core`)
      assert.ok(block.includes('请按上一轮约定，把数列做成报告'), `${name} block must carry the confirmed request`)
    }

    // 3) 只传 summary/rounds（与 runProjectStream 拼 history 同口径）也能让 marker 到达三个阶段块。
    const rounds = [{ content: '问：上一轮', project: { final: { text: '答：上一轮答案' } } }]
    const summaryOnly = buildSharedProjectMemory({
      question: '继续',
      history: historyFrom(`${SUMMARY_MARKER} 摘要里的约定`, rounds),
      tasks: fixture.tasks,
      results: fixture.results,
    })
    for (const block of [summaryOnly, workerMemoryBlock({ question: '继续', history: historyFrom(SUMMARY_MARKER, rounds) }, 't1')]) {
      assert.ok(block.includes(SUMMARY_MARKER))
    }
    // 单独传 summary 入参也生效，不要求调用方先拼好 history。
    const fromSummaryField = buildSharedProjectMemory({ question: '继续', summary: `${SUMMARY_MARKER} 未拼接摘要`, history: '【上一轮】\n问：旧问题\n答：旧答案' })
    assert.ok(fromSummaryField.includes('【更早对话的摘要】'))
    assert.ok(fromSummaryField.includes(`${SUMMARY_MARKER} 未拼接摘要`))
  })

  it('t1 的数值序列和文件位置对 t2 的执行、验收与汇总都可见', () => {
    const fixture = makeFixture()
    const input = { question: fixture.question, history: fixture.history, tasks: fixture.tasks, results: fixture.results }

    const t2Worker = workerMemoryBlock(input, 't2')
    assert.ok(t2Worker.includes('当前子任务：t2｜写报告'), 'worker focus must point at its own task')
    assert.ok(!t2Worker.includes('当前子任务：t1'), 'worker focus must not point at another task')
    assert.ok(t2Worker.includes(SERIES), 't2 worker must see t1 numeric series')
    assert.ok(t2Worker.includes('output/series.csv'), 't2 worker must see t1 file location')

    const t2Verifier = verifierMemoryBlock(input, 't2')
    assert.ok(t2Verifier.includes('本次只验收：t2｜写报告'))
    assert.ok(t2Verifier.includes(SERIES), 't2 verifier must see t1 numeric series')
    assert.ok(t2Verifier.includes('output/series.csv'))

    const synthesis = synthesisMemoryBlock(input)
    assert.ok(synthesis.includes(SERIES))
    assert.ok(synthesis.includes('output/series.csv'))

    // 验收 t1 自己时，t1 尚未被验收，不应把它当成已验收产出；但它自己的正文仍在主提示里。
    const t1Verifier = verifierMemoryBlock({ ...input, tasks: [{ ...fixture.tasks[0], verdict: null }, fixture.tasks[1]] }, 't1')
    assert.ok(t1Verifier.includes('首次验收（无上次反馈）'))
    assert.equal(t1Verifier.includes('- [t1] 算数列（B；验收通过）'), false)
  })

  it('只有 verdict.pass===true 且执行成功的产出进入已验收节；返工/未通过/待验收/失败只进进度节', () => {
    const tasks = [
      { id: 't1', title: '甲', brief: 'a', workerLabel: 'B', status: 'done', reworks: 1, verifyRound: 2, verdict: { pass: true, feedback: '' } },
      { id: 't2', title: '乙', brief: 'b', workerLabel: 'B', status: 'running', reworking: true, reworks: 1, feedback: '补齐验收点' },
      { id: 't3', title: '丙', brief: 'c', workerLabel: 'C', status: 'done', reworks: 1, verdict: { pass: false, feedback: '数据表不合格' } },
      { id: 't4', title: '丁', brief: 'd', workerLabel: 'C', status: 'done' },
      { id: 't5', title: '戊', brief: 'e', workerLabel: 'C', status: 'error' },
    ]
    const results = [
      { ok: true, text: 'T1_ACCEPTED_TEXT' },
      { ok: true, text: 'T2_DRAFT_TEXT' },
      { ok: true, text: 'T3_REJECTED_TEXT' },
      { ok: true, text: 'T4_PENDING_TEXT' },
      { ok: false, error: '上游 API 超时' },
    ]
    const text = buildSharedProjectMemory({ question: '做五件事', tasks, results })
    const accepted = between(text, '四、已验收产出与文件', '五、进度与验收记录')
    assert.ok(accepted.includes('T1_ACCEPTED_TEXT'))
    for (const draft of ['T2_DRAFT_TEXT', 'T3_REJECTED_TEXT', 'T4_PENDING_TEXT']) {
      assert.equal(accepted.includes(draft), false, `${draft} is not accepted and must stay out of section 4`)
      assert.equal(text.includes(draft), false, `${draft} must not be presented as a confirmed result`)
    }
    assert.ok(accepted.includes('- [t1] 甲（B；验收通过）'))
    assert.equal(accepted.includes('- [t2]'), false)
    assert.equal(accepted.includes('- [t3]'), false)

    const progress = between(text, '五、进度与验收记录', '六、范围与约束')
    assert.ok(progress.includes('- t1：已验收通过（返工 1 次后）'))
    assert.ok(progress.includes('- t2：返工中（上次验收未通过：补齐验收点）'))
    assert.ok(progress.includes('- t3：验收未通过；反馈：数据表不合格；已返工 1 次'))
    assert.ok(progress.includes('- t4：已产出，待验收'))
    assert.ok(progress.includes('- t5：执行失败：上游 API 超时'))
  })

  it('不泄露思考过程：reasoning 字段不读取，正文/历史里的 <think> 块被剥掉', () => {
    const tasks = [
      {
        id: 't1',
        title: '公开任务',
        brief: '公开简报',
        workerLabel: 'B',
        status: 'done',
        reasoning: 'SECRET_TASK_COT',
        reasoning_content: 'SECRET_TASK_COT_2',
        thought: 'SECRET_TASK_COT_3',
        verdict: { pass: true, feedback: '' },
      },
    ]
    const results = [{
      ok: true,
      reasoning: 'SECRET_RESULT_COT',
      reasoning_content: 'SECRET_RESULT_COT_2',
      rawPlan: 'SECRET_RAW_PLAN',
      streamedDirect: 'SECRET_STREAMED_DIRECT',
      text: '<think>SECRET_RESULT_THINK</think>公开结论 END_VISIBLE',
    }]
    const text = buildSharedProjectMemory({
      question: '公开问题',
      history: `前情<think>SECRET_HISTORY_THINK</think>VISIBLE_HISTORY_MARKER ${HISTORY_MARKER}`,
      tasks,
      results,
    })
    for (const secret of [
      'SECRET_TASK_COT', 'SECRET_TASK_COT_2', 'SECRET_TASK_COT_3',
      'SECRET_RESULT_COT', 'SECRET_RESULT_COT_2', 'SECRET_RAW_PLAN', 'SECRET_STREAMED_DIRECT',
      'SECRET_RESULT_THINK', 'SECRET_HISTORY_THINK',
    ]) {
      assert.equal(text.includes(secret), false, `${secret} must never appear in shared memory`)
    }
    assert.ok(text.includes('公开结论 END_VISIBLE'))
    assert.ok(text.includes('VISIBLE_HISTORY_MARKER'))
    assert.ok(text.includes('公开问题'))
    assert.ok(text.includes('公开简报'))
  })

  it('有界：超长简报/结果/反馈会裁剪，总长不超过上限，任务数最多 5 个', () => {
    const big = 'Z'.repeat(30_000)
    const tasks = Array.from({ length: 8 }, (_, index) => ({
      id: `t${index + 1}`,
      title: '标题'.repeat(100),
      brief: big,
      acceptance: big,
      deliverable: 'file',
      format: 'pptx',
      workerLabel: '成员'.repeat(60),
      workerModel: '模型'.repeat(60),
      dependsOn: ['t1', 't2', 't3', 't4', 't5'],
      scope: big,
      forbidden: big,
      status: 'done',
      reworks: 5,
      verdict: { pass: true, feedback: big },
    }))
    const results = tasks.map((_, index) => ({
      ok: true,
      text: `${'结果'.repeat(10_000)} output/f${index}.csv`,
      files: [`output/f${index}.csv`],
    }))
    const text = buildSharedProjectMemory({
      question: big,
      history: big,
      summary: `独立的摘要${big}`,
      tasks,
      results,
      round: 9,
      verified: true,
      workspace: big,
      version: big,
      constraints: big,
      forbidden: big,
    })
    assert.ok(text.length <= PROJECT_MEMORY_LIMITS.maxChars, `worst case ${text.length} must stay ≤ ${PROJECT_MEMORY_LIMITS.maxChars}`)
    assert.ok(text.length <= 8_000, 'default budget must stay within the ~6–8k target')
    assert.ok(text.includes('…（已截断）'))
    assert.ok(text.includes('另有 3 个任务超出上限'))
    assert.equal(text.includes('Z'.repeat(2_000)), false)
    assert.equal(text.includes('标题'.repeat(80)), false)
    // 5 个已验收任务每个都还有标题和文件位置，不会只剩第一个。
    for (let index = 0; index < 5; index += 1) {
      assert.ok(text.includes(`- [t${index + 1}]`), `accepted task t${index + 1} header must be present`)
      assert.ok(text.includes(`output/f${index}.csv`), `accepted task t${index + 1} file must be present`)
    }

    // 单条结果裁剪：保留开头、去掉尾部，长度远小于原始正文。
    const long = buildSharedProjectMemory({
      question: 'q',
      tasks: [{ id: 't1', title: '长结果', brief: 'b', workerLabel: 'B', verdict: { pass: true, feedback: '' } }],
      results: [{ ok: true, text: `RESULT_HEAD ${'数'.repeat(5_000)} RESULT_TAIL` }],
    })
    const acceptedLong = between(long, '四、已验收产出与文件', '五、进度与验收记录')
    assert.ok(acceptedLong.includes('RESULT_HEAD'))
    assert.equal(acceptedLong.includes('RESULT_TAIL'), false)
    assert.ok(acceptedLong.length < 700, 'a single accepted result must be clipped')

    // 长 history 保留开头 marker，裁掉尾部。
    const historyLong = buildSharedProjectMemory({
      question: 'q',
      history: `HISTORY_HEAD_OK ${'h'.repeat(5_000)} HISTORY_TAIL_GONE`,
    })
    assert.ok(historyLong.includes('HISTORY_HEAD_OK'))
    assert.equal(historyLong.includes('HISTORY_TAIL_GONE'), false)

    // maxChars 可覆盖，且仍保证不超。
    const tiny = buildSharedProjectMemory({ ...makeFixture(), maxChars: 1_200 })
    assert.ok(tiny.length > 0 && tiny.length <= 1_200, `override budget must hold: ${tiny.length}`)
    const tinyHard = buildSharedProjectMemory({ question: big, history: big, tasks, results, maxChars: 900 })
    assert.ok(tinyHard.length > 0 && tinyHard.length <= 900)
  })

  it('不修改入参，幂等、顺序确定，数组 / Map / 对象三种 results 写法等价', () => {
    const fixture = makeFixture()
    const input = {
      question: fixture.question,
      history: fixture.history,
      tasks: fixture.tasks,
      results: fixture.results,
    }
    const snapshot = JSON.stringify({ tasks: input.tasks, results: input.results })
    deepFreeze(input)
    const first = buildSharedProjectMemory(input)
    const second = buildSharedProjectMemory(input)
    assert.equal(first, second, 'same input must render the same memory (idempotent)')
    assert.equal(JSON.stringify({ tasks: input.tasks, results: input.results }), snapshot, 'input must not be mutated')

    // 同一份结果用对齐数组 / Map / 记录对象传入，输出一致。
    const base = { question: fixture.question, history: fixture.history, tasks: fixture.tasks }
    const viaArray = buildSharedProjectMemory({ ...base, results: fixture.results })
    const viaMap = buildSharedProjectMemory({ ...base, results: new Map([['t1', fixture.results[0]]]) })
    const viaRecord = buildSharedProjectMemory({ ...base, results: { t1: fixture.results[0] } })
    assert.equal(viaMap, viaArray)
    assert.equal(viaRecord, viaArray)

    // 任务顺序按入参顺序稳定输出（不排序、不随机）。
    const reversed = { ...base, tasks: [fixture.tasks[1], fixture.tasks[0]], results: new Map([['t1', fixture.results[0]]]) }
    const reversedText = buildSharedProjectMemory(reversed)
    assert.ok(reversedText.indexOf('- t2｜写报告') >= 0)
    assert.ok(reversedText.indexOf('- t2｜写报告') < reversedText.indexOf('- t1｜算数列'))

    // 冻结的 Map 入参也不会被写。
    const frozenMap = new Map([['t1', fixture.results[0]]])
    Object.freeze(frozenMap)
    assert.doesNotThrow(() => buildSharedProjectMemory({ ...base, results: frozenMap }))
  })

  it('verified / verdicts 兜底裁决与 round / 验收后标注', () => {
    const base = {
      question: 'q',
      history: 'h',
      tasks: [{ id: 't1', title: '甲', brief: 'a', workerLabel: 'B', status: 'done' }],
      results: new Map([['t1', { ok: true, text: 'VERIFIED_TOKEN_ABC' }]]),
    }
    // 没有任何裁决：不能凭空当作已验收。
    const none = buildSharedProjectMemory(base)
    assert.equal(between(none, '四、已验收产出与文件', '五、进度与验收记录').includes('VERIFIED_TOKEN_ABC'), false)
    assert.ok(between(none, '四、已验收产出与文件', '五、进度与验收记录').includes('暂无已验收产出'))
    assert.ok(none.includes('- t1：已产出，待验收'))

    // 各种 verified / verdicts 写法都能识别。
    const variants = [
      { verified: ['t1'] },
      { verified: new Set(['t1']) },
      { verified: new Map([['t1', true]]) },
      { verified: [{ taskId: 't1', pass: true, feedback: '' }] },
      { verified: { t1: { pass: true, feedback: '' } } },
      { verdicts: { t1: { pass: true, feedback: '' } } },
      { verdicts: [{ id: 't1', pass: true }] },
    ]
    for (const extra of variants) {
      const text = buildSharedProjectMemory({ ...base, ...extra })
      assert.ok(text.includes('VERIFIED_TOKEN_ABC'), `verdict source must be recognized: ${JSON.stringify(extra)}`)
      assert.ok(text.includes('- t1：已验收通过'))
    }
    // pass:false 的兜底裁决不算已验收，且反馈进入进度。
    const rejected = buildSharedProjectMemory({ ...base, verdicts: { t1: { pass: false, feedback: '缺少数据' } } })
    assert.equal(between(rejected, '四、已验收产出与文件', '五、进度与验收记录').includes('VERIFIED_TOKEN_ABC'), false)
    assert.ok(rejected.includes('验收未通过；反馈：缺少数据'))

    // round / verified:true 只做标注，不凭空制造已验收结论。
    const annotated = buildSharedProjectMemory({ ...base, round: 2, verified: true })
    assert.ok(annotated.includes('第 2 轮'))
    assert.ok(annotated.includes('验收后快照'))
    assert.equal(between(annotated, '四、已验收产出与文件', '五、进度与验收记录').includes('VERIFIED_TOKEN_ABC'), false)
  })

  it('结果数组按任务顺序对齐：result.id（座位 id）不干扰，显式 taskId 可纠偏', () => {
    const tasks = [
      { id: 't1', title: '甲', brief: 'a', workerLabel: 'B', verdict: { pass: true, feedback: '' } },
      { id: 't2', title: '乙', brief: 'b', workerLabel: 'B', verdict: { pass: true, feedback: '' } },
    ]
    // streamProvider 的 result.id 是座位 id，可能恰好长得像另一个任务的 id。
    const aligned = buildSharedProjectMemory({
      question: 'q',
      tasks,
      results: [
        { id: 't2', ok: true, text: 'FIRST_RESULT_FOR_T1' },
        { id: 't1', ok: true, text: 'SECOND_RESULT_FOR_T2' },
      ],
    })
    const accepted = between(aligned, '四、已验收产出与文件', '五、进度与验收记录')
    assert.ok(accepted.includes('- [t1] 甲（B；验收通过）\nFIRST_RESULT_FOR_T1'))
    assert.ok(accepted.includes('- [t2] 乙（B；验收通过）\nSECOND_RESULT_FOR_T2'))

    // 数组顺序打乱时，显式 taskId 也能对齐。
    const shuffled = buildSharedProjectMemory({
      question: 'q',
      tasks,
      results: [
        { taskId: 't2', ok: true, text: 'EXPLICIT_T2' },
        { taskId: 't1', ok: true, text: 'EXPLICIT_T1' },
      ],
    })
    const shuffledAccepted = between(shuffled, '四、已验收产出与文件', '五、进度与验收记录')
    assert.ok(shuffledAccepted.includes('- [t1] 甲（B；验收通过）\nEXPLICIT_T1'))
    assert.ok(shuffledAccepted.includes('- [t2] 乙（B；验收通过）\nEXPLICIT_T2'))
  })

  it('提取文件位置：正文相对路径、反引号、Markdown 链接、显式 files；过滤 URL / 绝对路径 / node_modules', () => {
    assert.deepEqual(
      extractProjectFiles('已生成 output/series.csv、`data/raw.xlsx`、[报告](output/报告.docx)；另 https://example.com/a.pdf、C:\\abs\\x.pdf、node_modules/pkg/index.js；版本 1.2.3'),
      ['output/series.csv', 'data/raw.xlsx', 'output/报告.docx'],
    )
    assert.deepEqual(extractProjectFiles('output/a.csv 与 output/a.csv 和 ./output/a.csv'), ['output/a.csv'])
    assert.deepEqual(extractProjectFiles('没有文件'), [])

    const text = buildSharedProjectMemory({
      question: '交付',
      tasks: [{ id: 't1', title: '交付文件', brief: 'b', workerLabel: 'B', verdict: { pass: true, feedback: '' } }],
      results: [{
        ok: true,
        text: '结果见 output/inferred.md 与 https://example.com/a.pdf；也提到 C:\\abs\\x.pdf。',
        files: ['output/explicit.pptx', 'output/inferred.md'],
      }],
    })
    const fileLine = fileLineOf(text)
    assert.ok(fileLine.includes('output/explicit.pptx'))
    assert.ok(fileLine.includes('output/inferred.md'))
    assert.equal(fileLine.includes('https://'), false)
    assert.equal(fileLine.includes('C:\\abs'), false)
    // 显式与推断的文件去重：inferred.md 只出现一次。
    assert.equal(fileLine.split('output/inferred.md').length - 1, 1)

    // 任务对象上的 files / changedFiles 也认。
    const fromTask = buildSharedProjectMemory({
      question: '交付',
      tasks: [{ id: 't1', title: '交付', brief: 'b', workerLabel: 'B', files: ['output/from-task.docx'], changedFiles: ['src/change.js'], verdict: { pass: true, feedback: '' } }],
      results: [{ ok: true, text: '已完成。' }],
    })
    const taskFiles = fileLineOf(fromTask)
    assert.ok(taskFiles.includes('output/from-task.docx'))
    assert.ok(taskFiles.includes('src/change.js'))

    // 台账式 files（{path,...}，如 rework 模块的工作台账）也认。
    const fromLedger = buildSharedProjectMemory({
      question: '交付',
      tasks: [{ id: 't1', title: '交付', brief: 'b', workerLabel: 'B', files: [{ path: 'output/ledger.xlsx', status: 'changed' }], verdict: { pass: true, feedback: '' } }],
      results: [{ ok: true, text: '已完成。' }],
    })
    assert.ok(fileLineOf(fromLedger).includes('output/ledger.xlsx'))
  })

  it('空入参 / 缺失字段安全：返回空串或明确占位，不抛错、不输出 undefined', () => {
    assert.equal(buildSharedProjectMemory(), '')
    assert.equal(buildSharedProjectMemory(null), '')
    assert.equal(buildSharedProjectMemory({}), '')
    assert.equal(buildSharedProjectMemory('not-an-object'), '')
    assert.doesNotThrow(() => buildSharedProjectMemory({ question: 123, tasks: 'bad', results: 5 }))

    const onlyQuestion = buildSharedProjectMemory({ question: '只有需求' })
    assert.ok(onlyQuestion.includes('只有需求'))
    assert.ok(onlyQuestion.includes('（无更早对话记录；仅以本轮需求为准。）'))
    assert.ok(onlyQuestion.includes('（尚无任务分工；规划或直答阶段只依据已确认需求与前情。）'))
    assert.ok(onlyQuestion.includes('（暂无已验收产出；未通过验收或尚未验收的产出不得当作可靠输入。）'))
    assert.ok(onlyQuestion.includes('（尚无执行与验收记录。）'))
    assert.equal(onlyQuestion.includes('undefined'), false)

    const onlyHistory = buildSharedProjectMemory({ history: `ONLY_HISTORY_MARK ${HISTORY_MARKER}` })
    assert.ok(onlyHistory.includes(HISTORY_MARKER))
    assert.ok(onlyHistory.includes('（未单独提供需求文本；以主提示中的用户需求为准。）'))

    // 未知字段 / 异常字段类型不会污染输出。
    const weird = buildSharedProjectMemory({
      question: '正常需求',
      tasks: [{ id: 't1', title: null, brief: 42, acceptance: {}, workerLabel: 'B', verdict: { pass: true, feedback: null }, dependsOn: 'bad' }],
      results: [{ ok: true, text: '正常产出' }],
    })
    for (const junk of ['undefined', '[object Object]', 'NaN']) assert.equal(weird.includes(junk), false, `must not leak ${junk}`)
    assert.ok(weird.includes('正常产出'))
  })

  it('兼容 project.js 旧断言：不生成 ### tN 行，模板不使用「」引号', () => {
    const fixture = makeFixture()
    const input = { question: fixture.question, history: fixture.history, tasks: fixture.tasks, results: fixture.results }
    const blocks = [
      buildSharedProjectMemory(input),
      workerMemoryBlock(input, 't2'),
      verifierMemoryBlock(input, 't2'),
      synthesisMemoryBlock(input),
    ]
    for (const block of blocks) {
      // 旧测试用 /^### (t\d+) /m 定位验收任务；底稿不能抢这个锚点。
      assert.equal((block.match(/### t\d+/gu) || []).length, 0)
      assert.equal(/^### /mu.test(block), false)
      // 旧测试 workerTaskTitle 取第一个「…」当子任务标题；底稿模板不能插在前面。
      assert.equal(/[「」]/u.test(block), false)
    }
    // 已有的验收锚点仍然只由 phase 块之外的旧提示负责；这里只验证底稿本身不冲突。
    assert.equal('### t2 写报告'.match(/### (t\d+)/u)[1], 't2')
  })

  it('阶段 helpers：共享底稿逐字一致，worker/verifier 带自己的任务与上次反馈，synthesis 带汇总焦点', () => {
    const input = {
      question: '请按上一轮约定完成',
      history: `${HISTORY_MARKER} 前情`,
      tasks: [
        { id: 't1', title: '算数列', brief: '算', acceptance: '给出完整数列', workerLabel: 'B', status: 'done', verdict: { pass: true, feedback: '' } },
        { id: 't2', title: '写报告', brief: '写', acceptance: '报告引用每个数字', workerLabel: 'B', dependsOn: ['t1'], status: 'pending', feedback: '补齐验收点' },
      ],
      results: new Map([['t1', { ok: true, text: `数列为 ${SERIES}` }]]),
    }
    const shared = buildSharedProjectMemory(input)
    const worker = workerMemoryBlock(input, 't2')
    const verifier = verifierMemoryBlock(input, 't2')
    const synthesis = synthesisMemoryBlock(input)

    assert.ok(worker.startsWith(shared))
    assert.ok(worker.includes('当前子任务：t2｜写报告'))
    assert.ok(worker.includes('依赖：t1'))
    assert.equal(worker.includes('当前子任务：t1'), false)
    assert.ok(worker.includes(SERIES))

    assert.ok(verifier.startsWith(shared))
    assert.ok(verifier.includes('本次只验收：t2｜写报告'))
    assert.ok(verifier.includes('验收标准：报告引用每个数字'))
    assert.ok(verifier.includes('上次验收未通过：补齐验收点'))
    assert.ok(verifier.includes(SERIES))

    const t1Verifier = verifierMemoryBlock(input, 't1')
    assert.ok(t1Verifier.includes('首次验收（无上次反馈）'))
    assert.ok(t1Verifier.includes('本次只验收：t1｜算数列'))

    assert.ok(synthesis.startsWith(shared))
    assert.ok(synthesis.includes('【本阶段焦点｜汇总】'))

    // 共享底稿在任何阶段都逐字一致；阶段块只多一段有界焦点。
    for (const block of [worker, verifier, synthesis]) {
      assert.equal(block.slice(0, shared.length), shared)
      assert.ok(block.length <= PROJECT_MEMORY_LIMITS.maxChars + PROJECT_MEMORY_LIMITS.focusChars)
    }
    // 相同调用幂等；task 对象与 id 两种 target 等价。
    assert.equal(workerMemoryBlock(input, input.tasks[1]), worker)
    assert.equal(workerMemoryBlock(input, 't2'), workerMemoryBlock(input, 't2'))
    // plan / 未知阶段不加焦点，原样返回共享底稿。
    assert.equal(buildPhaseMemory('plan', input), shared)
    assert.equal(buildPhaseMemory('unknown', input), shared)
    // 无 target / 未知 taskId 时降级为通用焦点，不抛错、不编造任务。
    assert.ok(buildPhaseMemory('worker', input).includes('只完成分给你的子任务'))
    assert.ok(workerMemoryBlock(input, 't9').includes('只完成分给你的子任务'))
    assert.equal(workerMemoryBlock({}, 't9'), '')
  })

  it('（自激活集成）project.js 接入 project-memory 后：summary/history marker 到达 plan/worker/verifier/synthesis，t1 数列到达 t2 验收', async (t) => {
    const source = readFileSync(new URL('../src/project.js', import.meta.url), 'utf8')
    const wired = /from\s+['"]\.\/project-memory\.js['"]/u.test(source)
    if (!wired) {
      t.skip('project.js 尚未接入 project-memory.js；lead 接线后本测试自动生效（不是失败）')
      return
    }

    const captured = { plan: '', workers: [], verifiers: [], synthesis: '' }
    const planJson = JSON.stringify({
      tasks: [
        { title: '算数列', brief: '算出 5 项数列并写入 output/series.csv', acceptance: '给出完整数列', deliverable: 'text' },
        { title: '写报告', brief: '用 t1 的数列写报告', acceptance: '引用 t1 的每个数字', deliverable: 'text', dependsOn: ['t1'] },
      ],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      const user = String(body.messages?.[body.messages.length - 1]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        captured.plan = user
        return sseText(planJson, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (!body.stream && system.includes('验收裁决')) {
        const taskId = (user.match(/^### (t\d+) /m) || [])[1] || ''
        captured.verifiers.push({ taskId, user })
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId, pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        captured.synthesis = user
        return sseText('最终汇总：已完成。', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      captured.workers.push(user)
      if (user.includes('主管分给你的子任务「算数列」')) return sseText(`数列为 ${SERIES}，已写入 output/series.csv。`)
      // t2 的结果故意不含数字：之后 t2 验收提示里的数字只能来自共享记忆里的 t1 已验收产出。
      return sseText('报告完成：已引用 t1 的数列。')
    }

    await runProjectStream({
      question: '请按上一轮约定，把数列做成报告',
      summary: `${SUMMARY_MARKER} 上一轮约定的方案保持不变，按旧口径执行。`,
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: () => {},
    })

    assert.match(captured.plan, new RegExp(SUMMARY_MARKER), 'plan prompt must carry the history marker')
    assert.ok(captured.workers.length >= 2, 'both worker phases must have run')
    for (const user of captured.workers) assert.match(user, new RegExp(SUMMARY_MARKER), 'every worker prompt must carry the history marker')
    assert.equal(captured.verifiers.length, 2, 'both verifier phases must have run')
    for (const call of captured.verifiers) assert.match(call.user, new RegExp(SUMMARY_MARKER), 'every verifier prompt must carry the history marker')
    assert.match(captured.synthesis, new RegExp(SUMMARY_MARKER), 'synthesis prompt must carry the history marker')

    // t1 的数值序列对 t2 执行可见。
    const t2Worker = captured.workers.find((user) => user.includes('主管分给你的子任务「写报告」')) || ''
    assert.ok(t2Worker.includes(SERIES), 't2 worker must see the t1 numeric series')
    // t2 的验收提示里没有 t1 正文、也没有 t2 数字；数字只能来自共享记忆 -> 证明 t1 已验收产出真的到达下游验收。
    const t2Verify = captured.verifiers.find((call) => call.taskId === 't2') || { user: '' }
    assert.ok(t2Verify.user.includes(SERIES), 't2 verifier must see the t1 numeric series through shared memory')
    assert.ok(t2Verify.user.includes('output/series.csv'))
    assert.ok(captured.synthesis.includes(SERIES))
  })
})
