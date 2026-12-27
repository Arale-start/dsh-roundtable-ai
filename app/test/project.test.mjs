import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  PROJECT_LIMITS,
  TASK_FORMATS,
  assignTasks,
  buildAbortReport,
  dependencyClosure,
  extractJsonStringField,
  historyText,
  normalizeCards,
  parsePlan,
  parseLeadOutput,
  parseVerdicts,
  resolveDependencies,
  mapLimit,
  normalizeClarifyQuestions,
  runProjectStream,
} from '../src/project.js'

const seat = (id, extra = {}) => ({ id, label: id.toUpperCase(), model: `mock-${id}`, key: 'sk-test', endpoint: 'http://127.0.0.1:9/v1/chat/completions', ...extra })

function sseResponse(text, usage) {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(text)}}}]}\n\n`))
      if (usage) controller.enqueue(encoder.encode(`data: {"choices":[],"usage":${JSON.stringify(usage)}}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** SSE response whose content is split across the given pieces. */
function sseChunks(pieces, usage) {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      for (const piece of pieces) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`))
      }
      if (usage) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [], usage })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function sseToolCall(name, args, usage, id = 'call_1') {
  return new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder()
      const call = { index: 0, id, type: 'function', function: { name, arguments: args } }
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}\n\n`))
      if (usage) controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [], usage })}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function approvedTask(body) {
  const taskId = body.messages[1].content.match(/^### (t\d+) /m)[1]
  return JSON.stringify({ verdicts: [{ taskId, pass: true }] })
}

const PLAN_JSON = '{"tasks":[{"title":"拆解","brief":"拆一下"},{"title":"补充","brief":"补一下"}]}'

const jsonResponse = (content, usage) => new Response(JSON.stringify({
  choices: [{ message: { content } }],
  usage: usage || { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
}), { status: 200, headers: { 'content-type': 'application/json' } })

/** The subtask title as it appears in a worker prompt ("主管分给你的子任务「…」"). */
function workerTaskTitle(body) {
  const user = String(body.messages?.[1]?.content || '')
  return (user.match(/「([^」]+)」/u) || [])[1] || ''
}

/** Wait until the given predicate becomes true (for gating mocks deterministically). */
async function waitUntil(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
}

/**
 * A fake upstream: the supervisor plans (and the direct fallback answers) over
 * the stream, workers/synthesis stream "你好", and verification is a JSON call.
 */
function projectFetch(planContent = PLAN_JSON) {
  return async (url, init) => {
    const body = JSON.parse(init.body)
    const system = String(body.messages?.[0]?.content || '')
    if (body.stream) {
      if (system.includes('supervisor')) {
        return sseResponse(planContent, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      // The direct fallback also streams (its own system prompt starts with DIRECT_PROTOCOL).
      if (system.includes('这次计划阶段没有产出一份可用的任务计划')) {
        return sseResponse(planContent, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    if (system.includes('验收裁决')) {
      return new Response(JSON.stringify({
        choices: [{ message: { content: approvedTask(body) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: planContent } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

describe('project mode', () => {
  it('parses a plan from fenced or noisy JSON and clamps task count', () => {
    assert.deepEqual(parsePlan('好的：\n```json\n{"tasks":[{"title":"A","brief":"a"}]}\n```'), [
      { title: 'A', brief: 'a', acceptance: '', deliverable: 'text', dependsOnRaw: [] },
    ])
    assert.deepEqual(parsePlan('{"tasks":[{"title":"A","brief":"a","acceptance":"通过即完成"}]}'), [
      { title: 'A', brief: 'a', acceptance: '通过即完成', deliverable: 'text', dependsOnRaw: [] },
    ])
    assert.deepEqual(parsePlan('{"tasks":[{"title":"A","brief":"a","deliverable":"file","dependsOn":["t1"]}]}'), [
      { title: 'A', brief: 'a', acceptance: '', deliverable: 'file', dependsOnRaw: ['t1'] },
    ])
    assert.equal(parsePlan('not json'), null)
    assert.equal(parsePlan('{"tasks":[]}'), null)
    const many = JSON.stringify({ tasks: Array.from({ length: 9 }, (_, index) => ({ title: `t${index}`, brief: 'x' })) })
    assert.equal(parsePlan(many).length, PROJECT_LIMITS.maxTasks)
    // A task with only a title still counts.
    assert.deepEqual(parsePlan('{"tasks":[{"title":"只有标题"}]}'), [{ title: '只有标题', brief: '只有标题', acceptance: '', deliverable: 'text', dependsOnRaw: [] }])
  })

  it('returns only explicit verdicts for recognized task IDs', () => {
    const tasks = [{ id: 't1' }, { id: 't2' }]
    assert.deepEqual(parseVerdicts('{"verdicts":[{"taskId":"t1","pass":false,"feedback":"重做"}]}', tasks), [
      { taskId: 't1', pass: false, feedback: '重做' },
    ])
    assert.deepEqual(parseVerdicts('not json', tasks), [])
    assert.equal(parseVerdicts(null, []).length, 0)
  })

  it('normalizes seat cards and assigns tasks round-robin', () => {
    const cards = normalizeCards({
      a: { name: '主管卡', prompt: '你是主管', outputs: '结论', emoji: '📊', tools: '旧字段', deliverable: 'file' },
      b: { name: '', prompt: '' },
      c: { name: '执行卡', prompt: '你执行' },
    })
    assert.equal(Object.keys(cards).length, 2)
    assert.equal(cards.a.name, '主管卡')
    assert.equal('emoji' in cards.a, false)
    assert.equal('tools' in cards.a, false)
    assert.equal('deliverable' in cards.a, false)

    const tasks = assignTasks([{ title: '1', brief: '' }, { title: '2', brief: '' }, { title: '3', brief: '' }], seat('lead'), [seat('w1'), seat('w2')])
    assert.deepEqual(tasks.map((task) => task.workerId), ['w1', 'w2', 'w1'])
    assert.equal(tasks[0].id, 't1')
  })

  it('turns project rounds into plain history text', () => {
    const text = historyText([{ content: '问一', project: { final: { text: '答一' }, leadLabel: '主管' } }])
    assert.match(text, /问一/)
    assert.match(text, /答一/)
  })

  it('caps the project history and notes the dropped rounds', () => {
    const rounds = Array.from({ length: 12 }, (_, index) => ({
      content: `问题${index}`,
      project: { final: { text: `答案${index}` }, leadLabel: '主管' },
    }))
    const text = historyText(rounds)
    assert.doesNotMatch(text, /问题0/)
    assert.match(text, /问题11/)
    assert.match(text, /更早的 \d+ 轮对话/)
  })

  it('hides raw DSML in project history so it is never fed back to the lead', () => {
    const raw = '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="pwsh"><｜｜DSML｜｜ parameter name="command" string="true">Get-ChildItem</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>'
    const text = historyText([
      { content: '上一轮问题', project: { final: { text: raw } } },
      { content: '再上一轮', answers: [{ ok: true, label: 'GPT', text: raw }] },
    ])
    assert.doesNotMatch(text, /<｜｜DSML/)
    assert.match(text, /未结构化的工具调用标记/)
    assert.match(text, /上一轮问题/)
  })

  it('runs plan → parallel tasks → synthesis and emits the phases', async () => {
    const events = []
    await runProjectStream({
      question: '怎么做？',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      cards: { a: { name: '主管卡', prompt: '你是主管' }, b: { name: '执行卡', prompt: '你执行' } },
      fetchImpl: projectFetch(),
      emit: (event) => events.push(event),
    })

    const types = events.map((event) => event.type)
    assert.equal(types[0], 'project-start')
    assert.ok(types.includes('project-plan'))
    assert.equal(types.filter((type) => type === 'task-start').length, 2)
    assert.equal(types.filter((type) => type === 'task-done').length, 2)
    assert.ok(types.includes('synthesis-start'))
    assert.ok(types.includes('synthesis-delta'))
    assert.ok(types.includes('synthesis-done'))
    assert.equal(types[types.length - 1], 'all-done')

    const plan = events.find((event) => event.type === 'project-plan')
    assert.equal(plan.tasks.length, 2)
    assert.deepEqual(plan.tasks.map((task) => task.workerId), ['b', 'b'])
    assert.deepEqual(plan.tasks.map((task) => task.format), ['', ''])
    assert.deepEqual(plan.usage, { input: 10, output: 5, total: 15, cacheRead: 0 })
    assert.equal(plan.tasks[0].workerModel, 'mock-b')
    // task-start carries the full worker identity + retry marker.
    const starts = events.filter((event) => event.type === 'task-start')
    assert.ok(starts.every((event) => event.workerId === 'b'
      && event.workerLabel === 'B'
      && event.workerModel === 'mock-b'
      && event.workerColor === ''
      && event.retry === false))
    assert.deepEqual(starts.map((event) => event.attempt), [1, 1])
    // 验收按任务发：两个任务各一次，verdicts 只含当前任务，round 从 1 起。
    const verifyDones = events.filter((event) => event.type === 'verify-done')
    assert.equal(verifyDones.length, 2)
    assert.deepEqual(verifyDones.map((event) => event.taskId).sort(), ['t1', 't2'])
    assert.ok(verifyDones.every((event) => event.round === 1))
    assert.ok(verifyDones.every((event) => Array.isArray(event.verdicts)
      && event.verdicts.length === 1
      && event.verdicts[0].taskId === event.taskId))
    const verifyStarts = events.filter((event) => event.type === 'verify-start')
    assert.equal(verifyStarts.length, 2)
    assert.deepEqual(verifyStarts.map((event) => event.taskId).sort(), ['t1', 't2'])
    assert.ok(verifyStarts.every((event) => event.round === 1))
    const verified = events.find((event) => event.type === 'verify-done')
    assert.deepEqual(verified.usage, { input: 10, output: 5, total: 15, cacheRead: 0 })
    const done = events.filter((event) => event.type === 'task-done')
    assert.deepEqual(done.map((event) => event.result.ok), [true, true])
    assert.equal(done[0].result.text, '你好')
  })

  it('auto-injects skills per role: lead planning, worker by task, no skills in synthesis', async () => {
    const requests = []
    const plan = '{"tasks":[{"title":"代码审查","brief":"看看这段代码"},{"title":"写总结","brief":"写一段总结"}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream) {
        if (system.includes('supervisor')) {
          return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
        }
        return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: approvedTask(body) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    await runProjectStream({
      question: '怎么改这个项目？',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      cards: { a: { name: '主管卡', prompt: '你是主管' }, b: { name: '执行卡', prompt: '你执行' } },
      fetchImpl,
      emit: () => {},
    })

    const systems = requests.map((body) => body.messages[0].content)
    assert.match(systems[0], /结构化拆解与规划/)
    assert.match(systems[1], /代码审查/)
    assert.match(systems[2], /写作润色/)
    assert.doesNotMatch(systems[3], /本座位启用的技能/)
  })

  it('merges card skills into planning and worker prompts instead of replacing auto skills', async () => {
    const requests = []
    const plan = '{"tasks":[{"title":"代码审查","brief":"看看这段代码"},{"title":"写总结","brief":"写一段总结"}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream) {
        if (system.includes('supervisor')) {
          return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
        }
        return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: approvedTask(body) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    await runProjectStream({
      question: '怎么改这个项目？',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      cards: {
        a: {
          name: '主管卡',
          prompt: '你是主管',
          skillIds: ['skill-in-your-own-words', 'skill-requirement-translation'],
        },
        b: { name: '执行卡', prompt: '你执行', skillIds: ['skill-writing'] },
      },
      fetchImpl,
      emit: () => {},
    })
    const systems = requests.map((body) => body.messages[0].content)
    assert.match(systems[0], /结构化拆解与规划/)
    assert.match(systems[0], /用自己的话复述/)
    assert.match(systems[0], /需求术语转译/)
    assert.match(systems[1], /代码审查/)
    assert.match(systems[1], /写作润色/)
  })

  it('verifies workers and reworks failed tasks up to the round limit', async () => {
    const events = []
    const plan = '{"tasks":[{"title":"拆解","brief":"拆","acceptance":"完整"},{"title":"补充","brief":"补","acceptance":"可执行"}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream) {
        if (system.includes('supervisor')) {
          return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
        }
        return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: false, feedback: '补齐验收点' }, { taskId: 't2', pass: true, feedback: '' }] }) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: plan } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    await runProjectStream({
      question: '校验失败测试：做个计划',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      cards: { a: { name: '主管卡', prompt: '你是主管' }, b: { name: '执行卡', prompt: '你执行' } },
      fetchImpl,
      emit: (event) => events.push(event),
    })

    const types = events.map((event) => event.type)
    assert.ok(types.includes('verify-start'))
    // t1 首次验收失败 → 返工 → 再验收；t2 验收一次；所以一共 3 次按任务验收。
    assert.equal(types.filter((type) => type === 'verify-done').length, 3)
    assert.equal(types.filter((type) => type === 'task-rework').length, 1)
    // t1: 初次执行 + 一次返工（验收仍失败，达到返工上限）；t2: 一次执行。
    assert.equal(types.filter((type) => type === 'task-start').length, 3)
    const rework = events.find((event) => event.type === 'task-rework')
    assert.equal(rework.taskId, 't1')
    assert.equal(rework.round, 1)
    assert.match(rework.feedback, /补齐验收点/)
    // 每个任务的验收事件只带自己的裁决，round 按任务从 1 递增。
    const t1Verdicts = events.filter((event) => event.type === 'verify-done' && event.taskId === 't1')
    const t2Verdicts = events.filter((event) => event.type === 'verify-done' && event.taskId === 't2')
    assert.deepEqual(t1Verdicts.map((event) => event.round), [1, 2])
    assert.ok(t1Verdicts.every((event) => event.verdicts.length === 1
      && event.verdicts[0].taskId === 't1'
      && event.verdicts[0].pass === false))
    assert.equal(t2Verdicts.length, 1)
    assert.equal(t2Verdicts[0].round, 1)
    assert.deepEqual(t2Verdicts[0].verdicts, [{ taskId: 't2', pass: true, feedback: '' }])
    // 返工后再次验收（round 2）发生在 task-rework 之后。
    assert.ok(events.indexOf(t1Verdicts[1]) > events.indexOf(rework))
    assert.ok(events.indexOf(t1Verdicts[0]) < events.indexOf(rework))
    assert.equal(types[types.length - 1], 'all-done')
  })

  it('parses a direct answer or a task plan from the lead output', () => {
    assert.deepEqual(parseLeadOutput('{"mode":"direct","answer":"你好"}'), { mode: 'direct', answer: '你好' })
    assert.equal(parseLeadOutput('{"mode":"tasks","tasks":[{"title":"A","brief":"a"}]}').mode, 'tasks')
    assert.equal(parseLeadOutput('not json'), null)
  })

  it('parses a clarification gate and only keeps major, blocking, multi-option questions', () => {
    const questions = normalizeClarifyQuestions([
      {
        id: 'direction',
        title: '优先做哪种形态？',
        why: '改变任务拆分',
        impact: 'direction',
        blocking: true,
        options: [
          { id: 'web', label: '网页应用', recommended: true },
          { id: 'native', label: '桌面应用' },
        ],
      },
      { id: 'style', title: '配色？', why: '低影响', impact: 'style', blocking: true, options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'lazy', title: '非阻塞问题', why: '可推断', impact: 'architecture', blocking: false, options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'single', title: '只有一个选项', why: 'x', impact: 'environment', blocking: true, options: [{ label: 'A' }] },
    ])
    assert.equal(questions.length, 1)
    assert.equal(questions[0].id, 'direction')
    assert.equal(questions[0].options[1].id, 'native')
    assert.equal(questions[0].options[0].recommended, true)

    const parsed = parseLeadOutput(JSON.stringify({
      mode: 'clarify',
      questions: [{
        id: 'env',
        title: '运行环境？',
        why: '验收命令不同',
        impact: 'environment',
        blocking: true,
        options: [{ id: 'docker', label: 'Docker' }, { id: 'local', label: '本地', recommended: true }],
      }],
    }))
    assert.equal(parsed.mode, 'clarify')
    assert.equal(parsed.questions[0].options.length, 2)
  })

  it('pauses at a major gate and resumes after the user answers', async () => {
    const events = []
    const checkpoints = []
    const requests = []
    let supervisorCalls = 0
    const clarifyPlan = {
      mode: 'clarify',
      questions: [{
        id: 'direction',
        title: '优先做哪种形态？',
        why: '它会改变任务拆分',
        impact: 'direction',
        blocking: true,
        required: true,
        options: [
          { id: 'web', label: '网页应用', recommended: true },
          { id: 'native', label: '桌面应用' },
        ],
      }],
    }
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (system.includes('supervisor')) {
        requests.push({ system, user: body.messages[body.messages.length - 1].content })
        supervisorCalls += 1
        return sseResponse(
          supervisorCalls === 1
            ? JSON.stringify(clarifyPlan)
            : JSON.stringify({ tasks: [{ title: '做页面', brief: '实现页面', acceptance: '可打开' }] }),
          { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        )
      }
      if (!body.stream) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }) } }],
          usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    const base = {
      question: '帮我做一个产品',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
      onCheckpoint: (snapshot) => checkpoints.push(snapshot),
    }
    const first = await runProjectStream(base)
    assert.equal(first.awaitingUser, true)
    assert.ok(events.some((event) => event.type === 'project-question'))
    assert.ok(!events.some((event) => event.type === 'project-plan'))
    const awaited = checkpoints.find((snapshot) => snapshot.phase === 'awaiting-user')
    assert.ok(awaited && awaited.gate && awaited.gate.questions.length === 1)
    assert.equal(awaited.planUsage.total, 15)

    const resumedEvents = []
    const resumed = await runProjectStream({
      ...base,
      resume: awaited,
      clarifyAnswers: { direction: { optionIds: ['web'], custom: '优先浏览器' } },
      emit: (event) => resumedEvents.push(event),
      onCheckpoint: () => {},
    })
    assert.ok(!resumed || resumed.awaitingUser !== true)
    const planEvent = resumedEvents.find((event) => event.type === 'project-plan')
    assert.ok(planEvent)
    assert.deepEqual(planEvent.usage, { input: 20, output: 10, total: 30, cacheRead: 0 })
    assert.ok(resumedEvents.some((event) => event.type === 'all-done'))
    const secondPlan = requests.filter((request) => request.system.includes('supervisor'))[1]
    assert.match(secondPlan.user, /网页应用/)
    assert.match(secondPlan.user, /不要再输出 clarify/)
  })

  it('lets the lead answer simple questions directly, skipping workers and verification', async () => {
    const events = []
    const fetchImpl = async (url, init) => {
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ mode: 'direct', answer: '你好，我是主管，直接回答。' }) } }],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    await runProjectStream({
      question: '你好',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const types = events.map((event) => event.type)
    assert.ok(types.includes('project-direct'))
    assert.equal(types.filter((type) => type === 'task-start').length, 0)
    assert.equal(types.filter((type) => type === 'verify-start').length, 0)
    assert.equal(types[types.length - 1], 'all-done')
    assert.match(events.find((event) => event.type === 'project-direct').text, /直接回答/)
    // A clean direct-answer delta is emitted even though the plan stream was JSON-wrapped.
    assert.deepEqual(
      events.filter((event) => event.type === 'project-direct-delta').map((event) => event.text),
      ['你好，我是主管，直接回答。'],
    )
  })

  it('streams a direct answer from the plan JSON as it arrives, without duplicates or waiting for closing braces', async () => {
    const answer = '第一行\n第二行 "引号" \\ 反斜杠 😀'
    const raw = JSON.stringify({ mode: 'direct', answer }).replace('😀', '\\uD83D\\uDE00')
    assert.match(raw, /\\n/) // newline escape
    assert.match(raw, /\\"/) // quote escape
    assert.match(raw, /\\uD83D/) // surrogate escape
    // Deliberately split inside escapes: `\n`, `\"`, `\\` and `\uD83D\uDE00`.
    const pieces = []
    for (let i = 0; i < raw.length; i += 5) pieces.push(raw.slice(i, i + 5))
    assert.ok(pieces.length > 5)
    const events = []
    await runProjectStream({
      question: '你好',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl: async () => sseChunks(pieces, { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }),
      emit: (event) => events.push(event),
    })
    const deltas = events.filter((event) => event.type === 'project-direct-delta')
    assert.ok(deltas.length > 1, 'answer must arrive in multiple increments')
    assert.equal(deltas.map((event) => event.text).join(''), answer)
    assert.equal(events.filter((event) => event.type === 'plan-delta').map((event) => event.text).join(''), raw)
    const direct = events.find((event) => event.type === 'project-direct')
    assert.equal(direct.text, answer)
    assert.equal(direct.ok, true)
    assert.ok(events.indexOf(deltas[deltas.length - 1]) < events.indexOf(direct))
    assert.equal(events.filter((event) => event.type === 'project-direct').length, 1)
    assert.equal(events.filter((event) => event.type === 'task-start').length, 0)
    assert.equal(events[events.length - 1].type, 'all-done')
  })

  it('extracts a partial JSON string field across incomplete escapes', () => {
    const raw = '{"mode":"direct","answer":"你好\\n「新标题」\\uD83D\\uDE00 \\"引号\\" \\\\"}'
    const full = extractJsonStringField(raw, 'answer')
    assert.deepEqual(full, { found: true, complete: true, text: '你好\n「新标题」😀 "引号" \\' })
    for (let cut = 1; cut <= raw.length; cut += 1) {
      const partial = extractJsonStringField(raw.slice(0, cut), 'answer')
      assert.ok(partial.text.length <= full.text.length + 1)
      // A partial decode may stop before an incomplete escape/character, but
      // never changes already-decoded characters or invents trailing garbage.
      assert.ok(full.text.startsWith(partial.text), `cut ${cut} must be a prefix`)
    }
    assert.deepEqual(extractJsonStringField('{"mode":"direct","answer":"abc', 'answer'), { found: true, complete: false, text: 'abc' })
    assert.equal(extractJsonStringField('{"mode":"tasks","tasks":[]}', 'answer').found, false)
  })

  it('falls back to a direct answer when the lead plan is unreadable', async () => {
    const events = []
    await runProjectStream({
      question: '怎么做？',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl: projectFetch('我觉得应该先这样。'),
      emit: (event) => events.push(event),
    })
    const types = events.map((event) => event.type)
    assert.equal(types.filter((type) => type === 'project-plan').length, 0)
    assert.ok(types.includes('project-direct'))
    const direct = events.find((event) => event.type === 'project-direct')
    assert.equal(direct.ok, true)
    assert.match(direct.text, /先这样/)
    assert.equal(types[types.length - 1], 'all-done')
  })

  it('aborts with a lead report when the plan API fails (no direct fallback, no rework)', async () => {
    const events = []
    const fetchImpl = async () => new Response('upstream down', { status: 502 })
    await runProjectStream({
      question: '你好',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.failure.phase, 'plan')
    assert.equal(aborted.failure.errorKind, 'http')
    assert.equal(aborted.failure.httpStatus, 502)
    assert.equal(aborted.failure.label, 'A')
    assert.equal(aborted.failure.model, 'mock-a')
    assert.match(aborted.report, /HTTP 502/)
    assert.match(aborted.report, /没有进入验收/)
    assert.equal(events.some((event) => event.type === 'project-direct'), false)
    assert.equal(events.some((event) => event.type === 'verify-start'), false)
    assert.equal(events.some((event) => event.type === 'synthesis-start'), false)
    assert.equal(events[events.length - 1].type, 'all-done')
    assert.equal(events[events.length - 1].aborted, true)
  })

  it('fails over immediately to an idle worker without retrying the failed worker', async () => {
    const events = []
    const workerCalls = []
    const plan = JSON.stringify({ tasks: [{ title: '写结论', brief: '写', acceptance: 'ok' }] })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        workerCalls.push({ model: body.model, title: workerTaskTitle(body), user: String(body.messages?.[1]?.content || '') })
        if (body.model === 'mock-b') return new Response('b down', { status: 503 })
        return sseResponse('c 结果', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    const startedAt = Date.now()
    await runProjectStream({
      question: '做一件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      // 旧选项仍可传入，但已不产生任何等待/重试。
      retryDelayMs: 5000,
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const elapsed = Date.now() - startedAt
    assert.ok(elapsed < 1500, `a failed worker must fail over immediately (elapsed ${elapsed}ms)`)
    assert.equal(events.filter((event) => event.type === 'task-retry').length, 0)

    const memberFailures = events.filter((event) => event.type === 'member-failed')
    assert.equal(memberFailures.length, 1)
    assert.deepEqual({
      workerId: memberFailures[0].workerId,
      label: memberFailures[0].label,
      taskId: memberFailures[0].taskId,
      taskTitle: memberFailures[0].taskTitle,
      attempt: memberFailures[0].attempt,
      phase: memberFailures[0].phase,
      errorKind: memberFailures[0].errorKind,
      failedMembers: memberFailures[0].failedMembers,
    }, {
      workerId: 'b', label: 'B', taskId: 't1', taskTitle: '写结论', attempt: 1, phase: 'task',
      errorKind: 'http', failedMembers: ['b'],
    })

    const reassigns = events.filter((event) => event.type === 'task-reassign')
    assert.equal(reassigns.length, 1)
    assert.equal(reassigns[0].toWorkerId, 'c')
    assert.equal(reassigns[0].actor, 'supervisor')
    assert.equal(reassigns[0].attempt, 2)
    assert.match(reassigns[0].reason, /上游失败/)
    assert.match(reassigns[0].reason, /改派给空闲成员 C/)

    const t1Starts = events.filter((event) => event.type === 'task-start' && event.taskId === 't1')
    assert.deepEqual(t1Starts.map((event) => ({ workerId: event.workerId, attempt: event.attempt, retry: event.retry })), [
      { workerId: 'b', attempt: 1, retry: false },
      { workerId: 'c', attempt: 2, retry: false },
    ])
    assert.ok(events.indexOf(memberFailures[0]) < events.indexOf(reassigns[0]))
    assert.ok(events.indexOf(reassigns[0]) < events.indexOf(t1Starts[1]))
    assert.equal(workerCalls.filter((call) => call.model === 'mock-b').length, 1, 'the failed worker is never retried')
    const cCall = workerCalls.find((call) => call.model === 'mock-c')
    assert.ok(cCall)
    assert.match(cCall.user, /改派说明/)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 1)
    assert.equal(events.filter((event) => event.type === 'project-aborted').length, 0)
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.stopped, false)
    assert.equal(last.aborted, undefined)
  })

  it('hands a failed task to the lead when every other worker is busy', async () => {
    const events = []
    const workerCalls = []
    const leadWorkerCalls = []
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: '做甲', acceptance: 'ok' },
        { title: '任务乙', brief: '做乙', acceptance: 'ok' },
      ],
    })
    let releaseSlow = () => {}
    const slowReady = new Promise((resolve) => { releaseSlow = resolve })
    const safety = setTimeout(() => releaseSlow(), 3000)
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        const user = String(body.messages?.[1]?.content || '')
        const title = workerTaskTitle(body)
        if (body.model === 'mock-b') {
          workerCalls.push({ model: body.model, title, system, user })
          return new Response('b down', { status: 503 })
        }
        if (body.model === 'mock-c') {
          workerCalls.push({ model: body.model, title, system, user })
          await slowReady
          return sseResponse('c 结果', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
        }
        if (body.model === 'mock-a') {
          leadWorkerCalls.push({ title, system, user })
          return sseResponse('主管接管结果', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
        }
      }
      if (system.includes('验收裁决')) {
        const userText = String(body.messages?.[1]?.content || '')
        const taskId = (userText.match(/### (t\d+)/u) || [])[1] || 't1'
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId, pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    try {
      await runProjectStream({
        question: '做两件事',
        roster: [seat('a'), seat('b'), seat('c')],
        targets: ['a', 'b', 'c'],
        leadId: 'a',
        retryDelayMs: 0,
        cards: {
          a: { name: '主管卡', prompt: '主管专属说明' },
          b: { name: '执行卡B', prompt: '执行乙的成员卡' },
        },
        fetchImpl,
        emit: (event) => {
          events.push(event)
          // b 的失败发生在 c 仍忙着执行任务乙时：主管接管任务甲后才放行 c。
          if (event.type === 'task-start' && event.workerId === 'a') releaseSlow()
        },
      })
    } finally {
      clearTimeout(safety)
      releaseSlow()
    }

    const memberFailures = events.filter((event) => event.type === 'member-failed')
    assert.equal(memberFailures.length, 1)
    assert.equal(memberFailures[0].workerId, 'b')
    assert.deepEqual(memberFailures[0].failedMembers, ['b'])

    const reassigns = events.filter((event) => event.type === 'task-reassign')
    assert.equal(reassigns.length, 1)
    const reassign = reassigns[0]
    assert.equal(reassign.taskId, 't1')
    assert.equal(reassign.fromWorkerId, 'b')
    assert.equal(reassign.fromWorkerLabel, 'B')
    assert.equal(reassign.actor, 'lead')
    assert.equal(reassign.toWorkerId, 'a')
    assert.equal(reassign.toWorkerLabel, 'A')
    assert.equal(reassign.toWorkerModel, 'mock-a')
    assert.equal(reassign.toWorkerColor, '')
    assert.equal(reassign.attempt, 2)
    assert.deepEqual(reassign.failedMembers, ['b'])
    assert.match(reassign.reason, /没有空闲成员，由主管接管/)

    // 接管执行走 lead 的 seat（model a）与 lead 的成员卡，并带上接管说明。
    assert.equal(leadWorkerCalls.length, 1)
    assert.equal(leadWorkerCalls[0].title, '任务甲')
    assert.match(leadWorkerCalls[0].system, /主管卡/)
    assert.match(leadWorkerCalls[0].system, /主管专属说明/)
    assert.match(leadWorkerCalls[0].user, /接管说明/)
    assert.match(leadWorkerCalls[0].user, /主管接管执行/)
    const bCall = workerCalls.find((call) => call.model === 'mock-b')
    assert.ok(bCall)
    assert.match(bCall.system, /执行卡B/)
    const cCall = workerCalls.find((call) => call.model === 'mock-c')
    assert.ok(cCall)
    assert.equal(cCall.title, '任务乙')

    const t1Starts = events.filter((event) => event.type === 'task-start' && event.taskId === 't1')
    assert.deepEqual(t1Starts.map((event) => ({ workerId: event.workerId, attempt: event.attempt, retry: event.retry })), [
      { workerId: 'b', attempt: 1, retry: false },
      { workerId: 'a', attempt: 2, retry: false },
    ])
    assert.equal(events.filter((event) => event.type === 'task-retry').length, 0)
    assert.equal(workerCalls.filter((call) => call.model === 'mock-b').length, 1)
    // 两个任务都完成后继续验收/汇总，未中止。
    const dones = events.filter((event) => event.type === 'task-done')
    assert.ok(dones.some((event) => event.taskId === 't1' && event.result.text === '主管接管结果'))
    assert.ok(dones.some((event) => event.taskId === 't2' && event.result.text === 'c 结果'))
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 2)
    assert.equal(events.filter((event) => event.type === 'project-aborted').length, 0)
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
    assert.equal(events[events.length - 1].type, 'all-done')
    assert.equal(events[events.length - 1].stopped, false)
  })

  it('reassigns the pending tasks of a failed member so it never gets another task', async () => {
    const events = []
    const workerCalls = []
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: 'a', acceptance: 'ok' },
        { title: '任务乙', brief: 'b', acceptance: 'ok', dependsOn: ['t1'] },
        { title: '任务丙', brief: 'c', acceptance: 'ok', dependsOn: ['t2'] },
      ],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        const title = workerTaskTitle(body)
        workerCalls.push({ model: body.model, title })
        if (body.model === 'mock-b') return new Response('b down', { status: 503 })
        return sseResponse(`结果-${title}`, { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        const userText = String(body.messages?.[1]?.content || '')
        const taskId = (userText.match(/### (t\d+)/u) || [])[1] || 't1'
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId, pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做三件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      retryDelayMs: 0,
      fetchImpl,
      emit: (event) => events.push(event),
    })

    const reassigns = events.filter((event) => event.type === 'task-reassign')
    assert.equal(reassigns.length, 2)
    // t1 是当前失败任务，t3 是 b 名下尚未开始的 pending 任务；c 空闲，两个都改派给 c。
    assert.deepEqual(reassigns.map((event) => ({
      taskId: event.taskId,
      fromWorkerId: event.fromWorkerId,
      toWorkerId: event.toWorkerId,
      actor: event.actor,
      attempt: event.attempt,
      failedMembers: event.failedMembers,
    })), [
      { taskId: 't1', fromWorkerId: 'b', toWorkerId: 'c', actor: 'supervisor', attempt: 2, failedMembers: ['b'] },
      { taskId: 't3', fromWorkerId: 'b', toWorkerId: 'c', actor: 'supervisor', attempt: 1, failedMembers: ['b'] },
    ])
    assert.match(reassigns[1].reason, /原执行成员 B 已失败/)
    // 失败成员 b 只在 t1 上被调用一次（不重试），t3 从头到尾没有分给 b。
    assert.deepEqual(workerCalls.filter((call) => call.model === 'mock-b').map((call) => call.title), ['任务甲'])
    assert.deepEqual(workerCalls.filter((call) => call.model === 'mock-c').map((call) => call.title).sort(), ['任务丙', '任务乙', '任务甲'].sort())
    // 依赖顺序保持：t3 的 task-start 在 t2 执行完成之后。
    const t2Done = events.find((event) => event.type === 'task-done' && event.taskId === 't2')
    const t3Start = events.find((event) => event.type === 'task-start' && event.taskId === 't3')
    assert.ok(t2Done && t3Start)
    assert.ok(events.indexOf(t2Done) < events.indexOf(t3Start))
    assert.equal(t3Start.workerId, 'c')
    assert.equal(t3Start.attempt, 1)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 3)
    assert.equal(events.filter((event) => event.type === 'project-aborted').length, 0)
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
  })

  it('keeps going after two workers fail: the lead takes over and finishes', async () => {
    const events = []
    const leadCalls = []
    let releaseC = () => {}
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: 'a', acceptance: 'ok' },
        { title: '任务乙', brief: 'b', acceptance: 'ok' },
      ],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        if (body.model === 'mock-b') return new Response('b down', { status: 503 })
        if (body.model === 'mock-c') {
          return new Promise((resolve) => { releaseC = () => resolve(new Response('c down', { status: 503 })) })
        }
        if (body.model === 'mock-a') {
          leadCalls.push(workerTaskTitle(body))
          return sseResponse(`主管接管-${workerTaskTitle(body)}`, { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
        }
      }
      if (system.includes('验收裁决')) {
        const userText = String(body.messages?.[1]?.content || '')
        const taskId = (userText.match(/### (t\d+)/u) || [])[1] || 't1'
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId, pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做两件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => {
        events.push(event)
        // b 失败时 c 仍在忙，主管先接管任务甲；随后放行 c 失败，两个 worker 都挂。
        if (event.type === 'task-start' && event.workerId === 'a' && event.taskId === 't1') releaseC()
      },
    })

    const memberFailures = events.filter((event) => event.type === 'member-failed')
    assert.deepEqual(memberFailures.map((event) => event.workerId).sort(), ['b', 'c'])
    const reassigns = events.filter((event) => event.type === 'task-reassign')
    assert.equal(reassigns.length, 2)
    assert.ok(reassigns.every((event) => event.actor === 'lead' && event.toWorkerId === 'a'))
    assert.deepEqual(reassigns.map((event) => event.taskId).sort(), ['t1', 't2'])
    assert.equal(events.filter((event) => event.type === 'task-retry').length, 0)
    assert.equal(events.filter((event) => event.type === 'project-aborted').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 2)
    assert.equal(events.filter((event) => event.type === 'task-rework').length, 0)
    assert.equal(leadCalls.length, 2)
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.aborted, undefined)
    assert.equal(last.stopped, false)
  })

  it('aborts only after every worker and the lead have failed, and reports the all-failed set', async () => {
    const events = []
    let releaseLead = () => {}
    const leadGate = new Promise((resolve) => { releaseLead = resolve })
    let workersFailed = 0
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: 'a', acceptance: 'ok' },
        { title: '任务乙', brief: 'b', acceptance: 'ok' },
      ],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        if (body.model === 'mock-b' || body.model === 'mock-c') return new Response('worker down', { status: 503 })
        if (body.model === 'mock-a') {
          await leadGate
          return new Response('lead down', { status: 503 })
        }
      }
      if (system.includes('验收裁决')) return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
      if (system.includes('汇总裁决阶段')) return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做两件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => {
        events.push(event)
        if (event.type === 'member-failed') {
          workersFailed += 1
          if (workersFailed >= 2) releaseLead()
        }
      },
    })

    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.stopped, false)
    assert.equal(aborted.failure.seatId, 'a')
    assert.equal(aborted.failure.phase, 'task')
    assert.deepEqual(aborted.failedMembers.slice().sort(), ['a', 'b', 'c'])
    assert.deepEqual(aborted.failures.map((failure) => failure.seatId).sort(), ['a', 'b', 'c'])
    assert.match(aborted.report, /所有成员（含主管）都已失败/)
    assert.match(aborted.report, /已失败成员：B、C、A/)
    assert.match(aborted.report, /改派\/接管情况：/)
    assert.doesNotMatch(aborted.report, /重试情况：/)
    assert.equal(events.filter((event) => event.type === 'task-retry').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-done').length, 0)
    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.aborted, true)
    assert.equal(last.stopped, false)
  })

  it('treats a lead takeover failure as fatal even after one member already failed', async () => {
    const events = []
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: 'a', acceptance: 'ok' },
        { title: '任务乙', brief: 'b', acceptance: 'ok' },
      ],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        if (body.model === 'mock-b') return new Response('b down', { status: 503 })
        if (body.model === 'mock-a') return new Response('lead down', { status: 503 })
        // 成员 C 的任务仍在途，等中止取消。
        return new Promise((resolve, reject) => {
          const abort = () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (init.signal.aborted) return abort()
          init.signal.addEventListener('abort', abort, { once: true })
        })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做两件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      retryDelayMs: 0,
      fetchImpl,
      emit: (event) => events.push(event),
    })

    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.stopped, false)
    // 主管接管执行失败是致命中止：不重试、不改派；此时 c 仍在忙，不是全员失败。
    assert.equal(aborted.failure.phase, 'task')
    assert.equal(aborted.failure.seatId, 'a')
    assert.equal(aborted.failure.label, 'A')
    assert.equal(aborted.failure.model, 'mock-a')
    assert.equal(aborted.failure.errorKind, 'http')
    assert.equal(aborted.failure.httpStatus, 503)
    assert.deepEqual(aborted.failedMembers, ['b', 'a'])
    assert.equal(aborted.failures.length, 2, 'failures = the failed member record + the fatal lead failure')
    assert.deepEqual(aborted.failures.map((failure) => failure.seatId), ['b', 'a'])
    assert.match(aborted.report, /主管在接管执行子任务时遇到上游 API\/协议失败/)
    assert.match(aborted.report, /已失败成员：B、A/)
    assert.doesNotMatch(aborted.report, /重试情况：/)
    assert.match(aborted.report, /改派\/接管情况：/)
    assert.match(aborted.report, /HTTP 503/)
    assert.equal(events.filter((event) => event.type === 'task-retry').length, 0, 'nothing is retried anymore')
    assert.equal(events.filter((event) => event.type === 'member-failed').length, 1)
    assert.equal(events.filter((event) => event.type === 'task-reassign').length, 1)
    assert.equal(events.filter((event) => event.type === 'verify-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-start').length, 0)
    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.aborted, true)
    assert.equal(last.stopped, false)
  })

  it('aborts when the verification API fails, without rework or synthesis', async () => {
    const events = []
    const plan = JSON.stringify({ tasks: [{ title: 'task1', brief: 'b1' }] })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream) {
        if (system.includes('supervisor')) {
          return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
        }
        return sseResponse('worker result', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) return new Response('gateway down', { status: 502 })
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做一件事',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const types = events.map((event) => event.type)
    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.failure.phase, 'verify')
    assert.equal(aborted.failure.errorKind, 'http')
    assert.equal(aborted.failure.httpStatus, 502)
    assert.match(aborted.report, /验收/)
    assert.match(aborted.report, /HTTP 502/)
    assert.equal(types.filter((type) => type === 'verify-done').length, 0)
    assert.equal(types.filter((type) => type === 'task-rework').length, 0)
    assert.equal(types.filter((type) => type === 'synthesis-start').length, 0)
    assert.equal(types[types.length - 1], 'all-done')
  })

  it('hides DSML from synthesis and aborts with a lead report instead of raw markup', async () => {
    const events = []
    const plan = JSON.stringify({ tasks: [{ title: 'task1', brief: 'b1' }] })
    const raw = '\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="pwsh">\n<｜｜DSML｜｜ parameter name="command" string="true">Get-ChildItem</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream) {
        if (system.includes('supervisor')) {
          return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
        }
        if (system.includes('汇总裁决阶段')) return sseResponse(raw, { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
        return sseResponse('worker result', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做一件事',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.failure.phase, 'synthesis')
    assert.equal(aborted.failure.errorKind, 'protocol')
    assert.match(aborted.report, /DSML/)
    assert.doesNotMatch(JSON.stringify(events), /<｜｜DSML/)
    assert.equal(events.some((event) => event.type === 'synthesis-delta'), false)
    assert.equal(events[events.length - 1].type, 'all-done')
  })

  it('keeps planning tool-less and retries verification without tools when DSML appears', async () => {
    const events = []
    const planBodies = []
    const verifyBodies = []
    const plan = JSON.stringify({ tasks: [{ title: 'task1', brief: 'b1' }] })
    const raw = '<｜｜DSML｜｜ calls><｜｜DSML｜｜ invoke name="pwsh"><｜｜DSML｜｜ parameter name="command">Get-ChildItem</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>'
    const harness = {
      tools: [{ type: 'function', function: { name: 'noop', description: 'noop', parameters: { type: 'object', properties: {} } } }],
      toolExecutor: async () => ({ ok: true, text: 'noop' }),
      maxToolRounds: 4,
    }
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream) {
        if (system.includes('supervisor')) {
          planBodies.push(body)
          return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
        }
        if (system.includes('汇总裁决阶段')) return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
        return sseResponse('worker result', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        verifyBodies.push(body)
        if (Array.isArray(body.tools) && body.tools.length) {
          return new Response(JSON.stringify({
            choices: [{ message: { content: raw } }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做一件事',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      harness,
      fetchImpl,
      emit: (event) => events.push(event),
    })
    assert.equal(planBodies.length, 1)
    assert.equal(planBodies[0].tools?.length || 0, 0, 'lead planning must not attach Harness tools')
    assert.equal(verifyBodies.length, 2, 'a DSML verify failure retries once without tools')
    assert.ok(Array.isArray(verifyBodies[0].tools) && verifyBodies[0].tools.length > 0, 'first verify keeps tools')
    assert.equal(verifyBodies[1].tools?.length || 0, 0, 'fallback verify is tool-less')
    assert.equal(events.filter((event) => event.type === 'verify-start').length, 1, 'the fallback does not emit a second verify-start')
    assert.equal(events.filter((event) => event.type === 'project-aborted').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 1)
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
    assert.equal(events[events.length - 1].type, 'all-done')
  })

  it('resumes from a checkpoint: skips completed tasks and does not re-plan', async () => {
    const events = []
    const requests = []
    const workerUsers = []
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push({ system: body.messages[0].content, stream: Boolean(body.stream) })
      if (!body.stream) {
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }, { taskId: 't2', pass: true, feedback: '' }] }) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (String(body.messages?.[0]?.content || '').includes('执行成员（worker）')) {
        workerUsers.push(String(body.messages?.[1]?.content || ''))
      }
      return sseResponse('续跑结果', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    const task = (id, extra = {}) => ({ id, title: id, brief: 'b', acceptance: 'ok', deliverable: 'text', format: '', dependsOn: [], workerId: 'b', workerLabel: 'B', attempts: 1, reworks: 0, verifyRound: 0, verdict: null, feedback: '', ...extra })
    const checkpoints = []
    await runProjectStream({
      question: '继续',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      resume: {
        tasks: [
          task('t1', {
            format: 'pptx',
            usage: { input: 456, output: 10, total: 466, cacheRead: 0 },
            context: { total: 500, system: 10, tools: 0, conversation: 490 },
          }),
          task('t2', { format: 'xlsx', deliverable: 'file' }),
        ],
        results: {
          t1: {
            ok: true,
            text: '上次已完成',
            ms: 7,
            usage: { input: 456, output: 10, total: 466, cacheRead: 0 },
            context: { total: 150, system: 10, tools: 0, conversation: 140 },
          },
        },
      },
      onCheckpoint: (snapshot) => checkpoints.push(snapshot),
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const planCalls = requests.filter((request) => String(request.system).includes('你是这个项目组的主管（supervisor）'))
    assert.equal(planCalls.length, 0, 'resume must not re-plan')
    const startIds = events.filter((event) => event.type === 'task-start').map((event) => event.taskId)
    assert.deepEqual(startIds, ['t2'], 'completed t1 must not re-run')
    const plan = events.find((event) => event.type === 'project-plan')
    assert.equal(plan.resumed, true)
    assert.equal(plan.tasks.find((item) => item.id === 't1').status, 'done')
    assert.equal(plan.tasks.find((item) => item.id === 't2').status, 'pending')
    // format 通过 checkpoint / resume / project-plan 一路保留。
    assert.equal(plan.tasks.find((item) => item.id === 't1').format, 'pptx')
    assert.equal(plan.tasks.find((item) => item.id === 't2').format, 'xlsx')
    // The task snapshot holds the peak (500); the saved result holds the last
    // hop (150). Resume must not overwrite the peak with the smaller last hop.
    assert.equal(plan.tasks.find((item) => item.id === 't1').context.total, 500)
    assert.equal(plan.tasks.find((item) => item.id === 't1').usage.input, 456)
    assert.equal(checkpoints[0].tasks.find((item) => item.id === 't1').format, 'pptx')
    assert.equal(checkpoints[0].tasks.find((item) => item.id === 't2').format, 'xlsx')
    assert.equal(checkpoints[0].tasks.find((item) => item.id === 't1').context.total, 500)
    assert.equal(checkpoints[0].results.t1.context.total, 150)
    assert.equal(checkpoints[checkpoints.length - 1].tasks.find((item) => item.id === 't2').context.total, 20)
    assert.equal(checkpoints[checkpoints.length - 1].tasks.find((item) => item.id === 't2').format, 'xlsx')
    // 续跑时待执行的文件任务仍然把格式写进 worker 提示。
    assert.equal(workerUsers.length, 1)
    assert.match(workerUsers[0], /产出类型：文件（交付格式：Excel（xlsx））/)
    // t1（已完成）与 t2（本次执行）都进入按任务验收。
    assert.deepEqual(events.filter((event) => event.type === 'verify-done').map((event) => event.taskId).sort(), ['t1', 't2'])
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
    assert.ok(checkpoints.length >= 2)
    assert.equal(checkpoints[0].phase, 'executing')
    assert.equal(checkpoints[checkpoints.length - 1].phase, 'done')
  })

  it('fails cleanly without a question or seats', async () => {
    const empty = []
    await runProjectStream({ question: '', roster: [seat('a')], emit: (event) => empty.push(event) })
    assert.equal(empty[0].type, 'failed')

    const noSeats = []
    await runProjectStream({ question: 'hi', roster: [], emit: (event) => noSeats.push(event) })
    assert.equal(noSeats[0].type, 'failed')
  })

  it('resolves dependencies and drops cycles', () => {
    const tasks = [
      { id: 't1', dependsOnRaw: [] },
      { id: 't2', dependsOnRaw: ['t1', 'nope', 't2'] },
      { id: 't3', dependsOnRaw: ['t2'] },
    ]
    resolveDependencies(tasks)
    assert.deepEqual(tasks[1].dependsOn, ['t1'])
    assert.deepEqual(tasks[2].dependsOn, ['t2'])

    const cycle = [
      { id: 't1', dependsOnRaw: ['t2'] },
      { id: 't2', dependsOnRaw: ['t1'] },
    ]
    resolveDependencies(cycle)
    assert.deepEqual(cycle[0].dependsOn, [])
    assert.deepEqual(cycle[1].dependsOn, [])
  })

  it('resolves transitive dependencies so downstream work sees ancestor failures', () => {
    const tasks = [
      { id: 't1', dependsOn: [] },
      { id: 't2', dependsOn: ['t1'] },
      { id: 't3', dependsOn: ['t2'] },
      { id: 't4', dependsOn: ['t3', 't2'] },
    ]
    assert.deepEqual(dependencyClosure(tasks, tasks[0]).map((task) => task.id), [])
    assert.deepEqual(dependencyClosure(tasks, tasks[1]).map((task) => task.id), ['t1'])
    assert.deepEqual(dependencyClosure(tasks, tasks[2]).map((task) => task.id), ['t1', 't2'])
    assert.deepEqual(dependencyClosure(tasks, tasks[3]).map((task) => task.id), ['t1', 't2', 't3'])
  })

  it('counts failed acceptance separately from completed tasks in stop reports', () => {
    const tasks = [
      { id: 't1', title: '数据', verdict: { pass: false, feedback: '数据表不合格' } },
      { id: 't2', title: '报告', verdict: null },
      { id: 't3', title: '图', verdict: null },
      { id: 't4', title: '返工', verdict: null, feedback: '上一轮验收未通过' },
    ]
    const results = new Map([
      ['t1', { ok: true, text: '不合格产出' }],
      ['t2', { ok: false, aborted: true }],
      ['t3', { ok: true, text: '已执行但尚未验收' }],
      ['t4', { ok: true, text: '返工后已执行，等待再验收' }],
    ])
    const report = buildAbortReport({
      failure: null,
      failures: [],
      failedMembers: [],
      tasks,
      resultsByTask: results,
      usage: 0,
      stopped: true,
    })
    assert.match(report, /0 项完成 \/ 2 项未通过验收 \/ 1 项待验收 \/ 0 项失败 \/ 1 项已中止 \/ 0 项未开始/)
    assert.match(report, /重新发送消息/)
    assert.doesNotMatch(report, /从断点续跑/)
  })

  it('caps concurrent execution with mapLimit', async () => {
    let running = 0
    let peak = 0
    const items = [1, 2, 3, 4, 5]
    await mapLimit(items, 2, async () => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return 1
    })
    assert.equal(peak, 2)
  })

  it('runs dependent tasks in order and tells a file task to deliver a file', async () => {
    const events = []
    const workerBodies = []
    const verifyUsers = []
    const plan = '{"tasks":[{"title":"写结论","brief":"写","acceptance":"ok","deliverable":"text"},{"title":"出报告","brief":"根据结论出报告","acceptance":"ok","deliverable":"file","format":"docx","dependsOn":["t1"]}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (!body.stream) {
        if (system.includes('验收裁决')) {
          verifyUsers.push(String(body.messages?.[1]?.content || ''))
          return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }, { taskId: 't2', pass: true, feedback: '' }] }) } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: plan } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      workerBodies.push({ system: body.messages[0].content, user: body.messages[1].content })
      return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    await runProjectStream({
      question: '做个报告',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      cards: { b: { name: '执行卡', prompt: '你执行' } },
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const startOrder = events.filter((event) => event.type === 'task-start').map((event) => event.taskId)
    assert.deepEqual(startOrder, ['t1', 't2'])
    // 依赖任务是「等执行完成」：t2 在 t1 的 task-done 之后才开始执行。
    const t1DoneIndex = events.findIndex((event) => event.type === 'task-done' && event.taskId === 't1')
    const t2StartIndex = events.findIndex((event) => event.type === 'task-start' && event.taskId === 't2')
    assert.ok(t1DoneIndex >= 0 && t2StartIndex > t1DoneIndex)
    const planEvent = events.find((event) => event.type === 'project-plan')
    const t2 = planEvent.tasks.find((task) => task.id === 't2')
    assert.deepEqual(t2.dependsOn, ['t1'])
    assert.equal(t2.deliverable, 'file')
    assert.equal(t2.format, 'docx')
    assert.ok(workerBodies.some((body) => body.user.includes('产出类型：文件')))
    assert.ok(workerBodies.some((body) => body.user.includes('产出类型：文件（交付格式：Word（docx））')))
    assert.ok(workerBodies.some((body) => body.user.includes('禁止用 HTML 替代 PPT/Excel')))
    // 验收提示也带格式要求。
    const t2Verify = verifyUsers.find((user) => user.includes('### t2 出报告'))
    assert.ok(t2Verify)
    assert.match(t2Verify, /交付要求：文件 · 格式 Word（docx）（必须按此格式交付）/)
    assert.match(t2Verify, /上游依赖状态/)
    assert.match(t2Verify, /t1「写结论」：已通过验收/)
    assert.doesNotMatch(t2Verify, /### t1/)
    assert.ok(workerBodies.filter((body) => body.system.includes('执行成员（worker）')).every((body) => body.system.includes('自检')))
  })

  it('tells a downstream verifier when an upstream dependency failed', async () => {
    const events = []
    const verifyUsers = []
    const plan = '{"tasks":[{"title":"数据","brief":"做数据","acceptance":"ok","deliverable":"text"},{"title":"报告","brief":"根据数据写","acceptance":"ok","deliverable":"text","dependsOn":["t1"]}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (!body.stream && system.includes('验收裁决')) {
        const user = String(body.messages?.[1]?.content || '')
        const taskId = (user.match(/^### (t\d+) /m) || [])[1] || ''
        verifyUsers.push({ taskId, user })
        if (taskId === 't1') {
          return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: false, feedback: '数据表不合格' }] }))
        }
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: taskId || 't2', pass: true, feedback: '' }] }))
      }
      return sseResponse('完成', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    await runProjectStream({
      question: '做个报告',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const t2Verify = verifyUsers.find((item) => item.taskId === 't2')
    assert.ok(t2Verify, 't2 should still be verified after t1 fails')
    assert.match(t2Verify.user, /上游依赖状态/)
    assert.match(t2Verify.user, /t1「数据」：未通过验收/)
    assert.match(t2Verify.user, /数据表不合格/)
    assert.ok(events.some((event) => event.type === 'verify-done'
      && event.verdicts?.some((verdict) => verdict.taskId === 't1' && verdict.pass === false)))
  })

  it('restores failedMembers on resume so a failed member is not assigned again', async () => {
    const events = []
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('汇总裁决阶段')) {
        return sseResponse('总结', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      if (!body.stream && system.includes('验收裁决')) {
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
      }
      return sseResponse('完成', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    await runProjectStream({
      question: '继续',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      resume: {
        tasks: [{
          id: 't1', title: '任务', brief: 'b', acceptance: 'ok', deliverable: 'text', format: '',
          dependsOn: [], workerId: 'b', workerLabel: 'B', attempts: 1, reworks: 0, verifyRound: 0,
          verdict: null, feedback: '',
        }],
        results: {},
        failedMembers: ['b'],
      },
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const start = events.find((event) => event.type === 'task-start')
    assert.equal(start.workerId, 'a', 'a failed resume member must not receive the task again')
    assert.ok(events.some((event) => event.type === 'task-reassign'
      && event.fromWorkerId === 'b' && event.actor === 'lead'))
    assert.ok(events.some((event) => event.type === 'all-done'))
  })

  it('keeps the peak context across tool hops when the finalize request is smaller', async () => {
    const events = []
    const checkpoints = []
    let workerCalls = 0
    const plan = '{"tasks":[{"title":"查资料","brief":"查资料","acceptance":"ok","deliverable":"text"}]}'
    const searchTool = {
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Search the web',
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
      },
    }
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (body.stream && system.includes('执行成员（worker）')) {
        const finalizing = body.messages.some((message) => typeof message.content === 'string'
          && message.content.includes('【工具调用轮次已用尽】'))
        if (finalizing) {
          return sseChunks(['最终回答'], { prompt_tokens: 150, completion_tokens: 10, total_tokens: 160 })
        }
        const index = workerCalls
        workerCalls += 1
        return sseToolCall('web_search', '{"query":"服装出口"}', {
          prompt_tokens: 100 + index * 25,
          completion_tokens: 5,
          total_tokens: 105 + index * 25,
        }, `call_${index}`)
      }
      if (body.stream && system.includes('汇总裁决阶段')) {
        return sseResponse('总结', { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 })
      }
      if (!body.stream && system.includes('验收裁决')) {
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
      }
      return jsonResponse(plan)
    }
    await runProjectStream({
      question: '查一下',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      harness: {
        tools: [searchTool],
        toolExecutor: async () => ({ text: '工具结果' }),
        maxToolRounds: 16,
      },
      onCheckpoint: (snapshot) => checkpoints.push(snapshot),
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const taskContextEvents = events.filter((event) => event.type === 'task-context')
    assert.equal(taskContextEvents.length, 17)
    assert.equal(Math.max(...taskContextEvents.map((event) => event.context.total)), 475)
    assert.equal(taskContextEvents.at(-1).context.total, 150)
    const taskDone = events.find((event) => event.type === 'task-done')
    assert.equal(taskDone.result.context.total, 150, 'the final hop is recorded on the result')
    // Peak wins for the live ring, compaction and the checkpoint.
    assert.equal(checkpoints.at(-1).tasks[0].context.total, 475)
    assert.equal(checkpoints.at(-1).results.t1.context.total, 150)
  })

  it('keeps the peak verify context in checkpoints across verify tool hops', async () => {
    const events = []
    const checkpoints = []
    const readTool = {
      type: 'function',
      function: {
        name: 'read',
        description: 'Read a file',
        parameters: { type: 'object', properties: { file_path: { type: 'string' } } },
      },
    }
    const plan = '{"tasks":[{"title":"核对","brief":"核对","acceptance":"ok","deliverable":"text"}]}'
    const toolCallResponse = () => new Response(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'verify-call', type: 'function', function: { name: 'read', arguments: '{"file_path":"x"}' } }],
        },
      }],
      usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (body.stream && system.includes('执行成员（worker）')) {
        return sseResponse('完成', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (body.stream && system.includes('汇总裁决阶段')) {
        return sseResponse('总结', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      if (!body.stream && system.includes('验收裁决')) {
        const hasTool = Array.isArray(body.messages) && body.messages.some((message) => message.role === 'tool')
        if (!hasTool) return toolCallResponse()
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }), {
          prompt_tokens: 20, completion_tokens: 5, total_tokens: 25,
        })
      }
      return jsonResponse(plan)
    }
    await runProjectStream({
      question: '核对一下',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      harness: {
        tools: [readTool],
        toolExecutor: async () => ({ text: '工具结果' }),
        maxToolRounds: 2,
      },
      onCheckpoint: (snapshot) => checkpoints.push(snapshot),
      fetchImpl,
      emit: (event) => events.push(event),
    })
    assert.deepEqual(
      events.filter((event) => event.type === 'verify-context').map((event) => event.context.total),
      [100, 20],
    )
    assert.equal(checkpoints.at(-1).verifyContext.total, 100)
  })

  it('streams the lead plan as plan-delta and still parses the final plan', async () => {
    const events = []
    const plan = '{"tasks":[{"title":"拆解","brief":"拆一下"}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseChunks([plan.slice(0, 10), plan.slice(10, 24), plan.slice(24)], {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
        })
      }
      if (!body.stream && system.includes('验收裁决')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: approvedTask(body) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    await runProjectStream({
      question: '怎么做？',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const deltas = events.filter((event) => event.type === 'plan-delta')
    assert.equal(deltas.length, 3)
    assert.equal(deltas.map((event) => event.text).join(''), plan)
    const planEvent = events.find((event) => event.type === 'project-plan')
    assert.ok(planEvent)
    assert.equal(planEvent.tasks.length, 1)
    assert.equal(planEvent.tasks[0].title, '拆解')
    // The plan event still carries usage + the last-request context breakdown.
    assert.equal(planEvent.usage.total, 15)
    assert.equal(planEvent.context.total, 10)
    assert.ok(events.indexOf(deltas[0]) < events.indexOf(planEvent), 'plan-delta must arrive before project-plan')
  })

  it('threads the session workspace into plan, worker, verify and synthesis prompts', async () => {
    const bodies = []
    const workspace = 'C:\\Users\\Administrator\\work\\session-1'
    const plan = '{"tasks":[{"title":"写结论","brief":"写","acceptance":"ok","deliverable":"text"},{"title":"出报告","brief":"根据结论出报告","acceptance":"ok","deliverable":"file"}]}'
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (!body.stream && system.includes('验收裁决')) {
        return new Response(JSON.stringify({
          choices: [{ message: { content: approvedTask(body) } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return sseResponse('你好', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
    }
    await runProjectStream({
      question: '做个报告',
      workspace,
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      cards: { a: { name: '主管卡', prompt: '你是主管' }, b: { name: '执行卡', prompt: '你执行' } },
      fetchImpl,
      emit: () => {},
    })
    const systemOf = (body) => String(body.messages?.[0]?.content || '')
    const userOf = (body) => body.messages.find((message) => message.role === 'user').content
    const planBody = bodies.find((body) => systemOf(body).includes('supervisor'))
    assert.match(userOf(planBody), /【本次会话工作区】C:\\Users\\Administrator\\work\\session-1/)
    const workerBodies = bodies.filter((body) => systemOf(body).includes('执行成员（worker）'))
    assert.equal(workerBodies.length, 2)
    assert.ok(workerBodies.every((body) => userOf(body).includes('【本次会话工作区】C:\\Users\\Administrator\\work\\session-1')))
    const fileWorker = workerBodies.find((body) => userOf(body).includes('产出类型：文件'))
    assert.ok(fileWorker, 'the file task must still be told it is a file deliverable')
    assert.match(userOf(fileWorker), /写入本次会话工作区（C:\\Users\\Administrator\\work\\session-1）/)
    const verifyBody = bodies.find((body) => systemOf(body).includes('验收裁决'))
    assert.match(userOf(verifyBody), /【本次会话工作区】C:\\Users\\Administrator\\work\\session-1/)
    const synthBody = bodies.find((body) => systemOf(body).includes('汇总裁决阶段'))
    assert.match(userOf(synthBody), /【本次会话工作区】C:\\Users\\Administrator\\work\\session-1/)
  })

  it('omits the workspace line when no workspace is given', async () => {
    const bodies = []
    const base = projectFetch()
    const fetchImpl = async (url, init) => {
      bodies.push(JSON.parse(init.body))
      return base(url, init)
    }
    await runProjectStream({
      question: '做个报告',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: () => {},
    })
    assert.ok(bodies.length > 0)
    assert.ok(bodies.every((body) => !JSON.stringify(body.messages).includes('本次会话工作区')))
  })

  it('streams the fallback direct answer with project-direct-delta', async () => {
    const events = []
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (system.includes('supervisor')) {
        return sseChunks(['不是计划'], { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('这次计划阶段没有产出一份可用的任务计划')) {
        return sseChunks(['先给', '结论'], { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 20)}`)
    }
    await runProjectStream({
      question: '你好',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const deltas = events.filter((event) => event.type === 'project-direct-delta')
    assert.deepEqual(deltas.map((event) => event.text), ['先给', '结论'])
    assert.ok(events.some((event) => event.type === 'project-direct-context' && event.context.total === 12))
    const direct = events.find((event) => event.type === 'project-direct')
    assert.equal(direct.text, '先给结论')
    assert.equal(direct.ok, true)
    assert.equal(direct.context.total, 12)
    assert.ok(events.indexOf(direct) > events.indexOf(deltas[deltas.length - 1]))
    assert.equal(events[events.length - 1].type, 'all-done')
  })

  it('verifies each task as soon as it finishes, reworks immediately, and serializes verify calls', async () => {
    const events = []
    const workerCalls = []
    const verifyCalls = []
    const verifyPrompts = []
    let verifyActive = 0
    let verifyPeak = 0
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: '做甲', acceptance: 'ok' },
        { title: '任务乙', brief: '做乙', acceptance: 'ok' },
      ],
    })
    let releaseSecond = () => {}
    const secondReady = new Promise((resolve) => { releaseSecond = resolve })
    const safety = setTimeout(() => releaseSecond(), 3000)
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        const user = String(body.messages?.[1]?.content || '')
        const title = workerTaskTitle(body)
        workerCalls.push({ title, model: body.model, user })
        if (title === '任务甲' && user.includes('主管验收未通过')) return sseResponse('任务甲 返工稿', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
        if (title === '任务甲') return sseResponse('任务甲 初稿', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
        await secondReady
        return sseResponse('任务乙 初稿', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        verifyActive += 1
        verifyPeak = Math.max(verifyPeak, verifyActive)
        const userText = String(body.messages?.[1]?.content || '')
        const taskId = (userText.match(/### (t\d+)/u) || [])[1] || ''
        verifyCalls.push({ taskId, user: userText })
        verifyPrompts.push(userText)
        const nth = verifyCalls.filter((call) => call.taskId === taskId).length
        await new Promise((resolve) => setTimeout(resolve, 10))
        verifyActive -= 1
        const pass = taskId !== 't1' || nth >= 2
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId, pass, feedback: pass ? '' : '补齐验收点' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    try {
      await runProjectStream({
        question: '做两件事',
        roster: [seat('a'), seat('b'), seat('c')],
        targets: ['a', 'b', 'c'],
        leadId: 'a',
        fetchImpl,
        emit: (event) => {
          events.push(event)
          // 任务乙只有在任务甲已经验收失败并触发返工后才放行。
          if (event.type === 'task-rework') releaseSecond()
        },
      })
    } finally {
      clearTimeout(safety)
      releaseSecond()
    }

    const verifyDones = events.filter((event) => event.type === 'verify-done')
    const verifyStarts = events.filter((event) => event.type === 'verify-start')
    const taskDones = events.filter((event) => event.type === 'task-done')
    const rework = events.find((event) => event.type === 'task-rework')
    const t1First = verifyDones.find((event) => event.taskId === 't1' && event.round === 1)
    const t1Second = verifyDones.find((event) => event.taskId === 't1' && event.round === 2)
    const t2Verified = verifyDones.find((event) => event.taskId === 't2')
    const t2Done = taskDones.find((event) => event.taskId === 't2')
    assert.ok(t1First && t1Second && t2Verified && rework && t2Done)

    // 首个完成的任务立即验收：t1 的首次验收与返工都发生在 t2 完成之前。
    assert.ok(events.indexOf(t1First) < events.indexOf(t2Done), 't1 must be verified before t2 finishes')
    assert.ok(events.indexOf(rework) < events.indexOf(t2Done), 't1 must be reworked before t2 finishes')
    // 返工后立刻重新验收（round 2 在返工之后）。
    assert.ok(events.indexOf(t1Second) > events.indexOf(rework))
    // 验收调用串行：同一时刻只有一个 verify 在途。
    assert.equal(verifyPeak, 1)
    assert.equal(verifyStarts.length, 3)
    assert.equal(verifyDones.length, 3)
    assert.deepEqual(verifyStarts.map((event) => `${event.taskId}#${event.round}`).sort(), ['t1#1', 't1#2', 't2#1'])
    // verify-done.verdicts 只包含当前任务的那一条裁决。
    for (const event of verifyDones) {
      assert.equal(event.verdicts.length, 1)
      assert.equal(event.verdicts[0].taskId, event.taskId)
    }
    assert.deepEqual(t1First.verdicts, [{ taskId: 't1', pass: false, feedback: '补齐验收点' }])
    assert.deepEqual(t1Second.verdicts, [{ taskId: 't1', pass: true, feedback: '' }])
    assert.deepEqual(t2Verified.verdicts, [{ taskId: 't2', pass: true, feedback: '' }])
    assert.equal(t1First.round, 1)
    assert.equal(t1Second.round, 2)
    assert.equal(t2Verified.round, 1)
    assert.equal(rework.taskId, 't1')
    assert.equal(rework.round, 1)
    assert.match(rework.feedback, /补齐验收点/)

    // 每次验收只带一个子任务；返工验收带上次未通过的原因。
    assert.equal(verifyPrompts.length, 3)
    for (const prompt of verifyPrompts) {
      assert.equal((prompt.match(/### t\d+/gu) || []).length, 1, 'a verify prompt must carry exactly one task')
    }
    const t1ReworkVerify = verifyCalls.filter((call) => call.taskId === 't1')[1]
    assert.match(t1ReworkVerify.user, /上次验收未通过的原因：补齐验收点/)
    const currentVerifySection = (user) => user.slice(user.indexOf('本次要验收的子任务与产出：'))
    // The shared project memory may list every task's title, but the actual
    // per-verdict section must still contain only the task under review.
    assert.doesNotMatch(currentVerifySection(verifyCalls.find((call) => call.taskId === 't1').user), /任务乙/)
    assert.doesNotMatch(currentVerifySection(verifyCalls.find((call) => call.taskId === 't2').user), /任务甲/)

    // 返工请求带上了验收反馈；t1 执行了两次，t2 执行一次。
    const t1Calls = workerCalls.filter((call) => call.title === '任务甲')
    assert.equal(t1Calls.length, 2)
    assert.match(t1Calls[1].user, /主管验收未通过，请按反馈返工/)
    assert.match(t1Calls[1].user, /补齐验收点/)
    assert.equal(workerCalls.filter((call) => call.title === '任务乙').length, 1)
    const t1Starts = events.filter((event) => event.type === 'task-start' && event.taskId === 't1')
    assert.deepEqual(t1Starts.map((event) => ({ attempt: event.attempt, retry: event.retry, workerId: event.workerId })), [
      { attempt: 1, retry: false, workerId: 'b' },
      { attempt: 2, retry: false, workerId: 'b' },
    ])

    // 汇总必须等全部验收/返工结束之后才进入。
    const synthStart = events.find((event) => event.type === 'synthesis-start')
    assert.ok(synthStart)
    assert.ok(events.indexOf(synthStart) > events.indexOf(t1Second))
    assert.ok(events.indexOf(synthStart) > events.indexOf(t2Verified))
    assert.equal(events[events.length - 1].type, 'all-done')
    assert.equal(events[events.length - 1].stopped, false)
    assert.equal(events.filter((event) => event.type === 'project-aborted').length, 0)
  })

  it('stops a run on external abort: project-aborted{stopped:true, failure:null}, all-done{stopped:true}, no synthesis', async () => {
    const events = []
    const controller = new AbortController()
    let workerCalls = 0
    const plan = JSON.stringify({
      tasks: [
        { title: '任务甲', brief: 'a', acceptance: 'ok' },
        { title: '任务乙', brief: 'b', acceptance: 'ok' },
      ],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        workerCalls += 1
        // 第一个 worker 调用已经发出后用户点停止：在途调用应被取消。
        if (workerCalls === 1) controller.abort()
        return new Promise((resolve, reject) => {
          const abort = () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (init.signal.aborted) return abort()
          init.signal.addEventListener('abort', abort, { once: true })
        })
      }
      throw new Error(`unexpected request after stop: ${system.slice(0, 30)}`)
    }
    const startedAt = Date.now()
    const outcome = await runProjectStream({
      question: '做两件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      signal: controller.signal,
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const elapsed = Date.now() - startedAt

    // 停止是正常收尾：resolve（不 throw）、不发合成、不发 failed。
    assert.equal(outcome, undefined)
    assert.ok(elapsed < 1500, `stop must cancel in-flight calls promptly (elapsed ${elapsed}ms)`)
    assert.equal(workerCalls, 1, 'the second worker call must not start after stop')
    assert.equal(events.filter((event) => event.type === 'failed').length, 0)
    assert.equal(events.filter((event) => event.type === 'project-direct').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-done').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 0)
    assert.equal(events.filter((event) => event.type === 'task-rework').length, 0)
    assert.equal(events.filter((event) => event.type === 'task-retry').length, 0)
    assert.equal(events.filter((event) => event.type === 'task-reassign').length, 0)
    assert.equal(events.filter((event) => event.type === 'member-failed').length, 0)

    // 只有已经发出的那个 worker 调用被取消；第二个任务不再启动（停止调度）。
    assert.equal(events.filter((event) => event.type === 'task-start').length, 1)
    const dones = events.filter((event) => event.type === 'task-done')
    assert.equal(dones.length, 1)
    assert.ok(dones.every((event) => event.result.ok === false && event.result.aborted === true))

    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.stopped, true)
    assert.equal(aborted.failure, null)
    assert.deepEqual(aborted.failures, [])
    assert.deepEqual(aborted.failedMembers, [])
    assert.equal(aborted.leadId, 'a')
    assert.equal(aborted.leadLabel, 'A')
    assert.equal(aborted.leadModel, 'mock-a')
    assert.match(aborted.report, /本轮已由用户停止/)
    assert.match(aborted.report, /没有生成最终汇总/)

    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.mode, 'project')
    assert.equal(last.stopped, true)
    assert.equal(last.aborted, undefined)
  })

  it('parses optional delivery formats, drops invalid ones and preserves them through assignTasks', () => {
    assert.deepEqual(TASK_FORMATS, ['pptx', 'docx', 'xlsx', 'pdf', 'html', 'md', 'txt', 'csv', 'png', 'other'])
    const parsed = parsePlan(JSON.stringify({
      tasks: [
        { title: 'PPT 汇报', brief: '做 PPT', deliverable: 'file', format: 'PPTX' },
        { title: '数据表', brief: '出表', deliverable: 'file', format: 'xlsx' },
        { title: '脚本', brief: '写脚本', format: 'exe' },
        { title: '网页', brief: '做页面', deliverable: 'file', format: '.html' },
        { title: '其他', brief: '按说明', deliverable: 'file', format: 'other' },
      ],
    }))
    assert.equal(parsed.length, 5)
    assert.equal(parsed[0].format, 'pptx', 'format is normalized to lower case without a leading dot')
    assert.equal(parsed[1].format, 'xlsx')
    assert.equal('format' in parsed[2], false, 'invalid format must be dropped')
    assert.equal(parsed[3].format, 'html')
    assert.equal(parsed[4].format, 'other')
    // 常见但不合法的别名（ppt/excel）不会被当成合法格式。
    assert.deepEqual(parsePlan('{"tasks":[{"title":"A","brief":"a","format":"ppt"}]}'), [
      { title: 'A', brief: 'a', acceptance: '', deliverable: 'text', dependsOnRaw: [] },
    ])
    // assignTasks 保留合法 format；缺失/非法时为空串。
    const assigned = assignTasks(parsed, seat('lead'), [seat('w1')])
    assert.deepEqual(assigned.map((task) => task.format), ['pptx', 'xlsx', '', 'html', 'other'])
    const noFormat = assignTasks(parsePlan('{"tasks":[{"title":"A","brief":"a"}]}'), seat('lead'), [seat('w1')])
    assert.equal(noFormat[0].format, '')
  })

  it('tells the lead, workers, verifier and synthesis about delivery format rules', async () => {
    const events = []
    const bodies = []
    const plan = JSON.stringify({
      tasks: [{ title: '做 PPT', brief: '做一份汇报 PPT', acceptance: '页数够', deliverable: 'file', format: 'pptx' }],
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        return sseResponse('已生成 out.pptx', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId: 't1', pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('交付文件：out.pptx', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '请做一份 PPT 汇报，不要用 HTML',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    const systemOf = (body) => String(body.messages?.[0]?.content || '')
    const userOf = (body) => String(body.messages?.find((message) => message.role === 'user')?.content || '')
    const RULE = '用户指定格式优先；图表/数据默认 Excel 或 PPT；除非用户明确要求网页/交互页面，禁止用 HTML 替代 PPT/Excel。'

    // 计划提示：显式格式规则 + 可选 format 字段。
    const planBody = bodies.find((body) => systemOf(body).includes('supervisor'))
    assert.ok(planBody)
    assert.ok(userOf(planBody).includes(RULE))
    assert.match(userOf(planBody), /"format":"pptx\|docx\|xlsx\|pdf\|html\|md\|txt\|csv\|png\|other/)
    assert.match(userOf(planBody), /不要单独拆成任务/)
    // 计划事件透传 format。
    const planEvent = events.find((event) => event.type === 'project-plan')
    assert.equal(planEvent.tasks[0].format, 'pptx')

    // worker 提示写明产出格式与禁止 HTML 替代。
    const workerBody = bodies.find((body) => systemOf(body).includes('执行成员（worker）'))
    assert.ok(workerBody)
    assert.match(userOf(workerBody), /产出类型：文件（交付格式：PPT（pptx））/)
    assert.match(userOf(workerBody), /必须按「PPT（pptx）」交付/)
    assert.match(userOf(workerBody), /禁止用 HTML 替代 PPT\/Excel/)
    assert.match(userOf(workerBody), /验收标准（必须逐条满足；主管验收时也按它检查）：\n页数够/)
    assert.match(userOf(workerBody), /确认文件存在/)

    // 验收提示：检查是否按指定格式交付。
    const verifyBody = bodies.find((body) => systemOf(body).includes('验收裁决'))
    assert.ok(verifyBody)
    assert.match(userOf(verifyBody), /交付要求：文件 · 格式 PPT（pptx）（必须按此格式交付）/)
    assert.match(systemOf(verifyBody), /不能用 HTML 替代 PPT\/Excel/)
    assert.match(systemOf(verifyBody), /验收标准没有要求的文件、额外报告或可选改进，不得作为 fail 的理由/)

    // 汇总提示：交付物按用户要求格式，并保留子目录前缀，具体卡片由界面生成。
    const synthBody = bodies.find((body) => systemOf(body).includes('汇总裁决阶段'))
    assert.ok(synthBody)
    assert.ok(userOf(synthBody).includes(RULE))
    assert.match(userOf(synthBody), /本轮任务的交付格式：t1=pptx/)
    assert.match(userOf(synthBody), /交付格式：PPT（pptx）/)
    assert.match(userOf(synthBody), /最终答案里用相对路径列出最终交付物/)
    assert.match(userOf(synthBody), /保留 data\/、output\/ 等子目录前缀/)
  })

  it('runs up to maxConcurrency=5 worker tasks while verifying every task', async () => {
    const events = []
    let running = 0
    let peak = 0
    const plan = JSON.stringify({
      tasks: Array.from({ length: 5 }, (_, index) => ({ title: `任务${index + 1}`, brief: 'x', acceptance: 'ok' })),
    })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        running += 1
        peak = Math.max(peak, running)
        await new Promise((resolve) => setTimeout(resolve, 8))
        running -= 1
        return sseResponse(`结果-${workerTaskTitle(body)}`, { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        const userText = String(body.messages?.[1]?.content || '')
        const taskId = (userText.match(/### (t\d+)/u) || [])[1] || 't1'
        return jsonResponse(JSON.stringify({ verdicts: [{ taskId, pass: true, feedback: '' }] }))
      }
      if (system.includes('汇总裁决阶段')) {
        return sseResponse('最终汇总', { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 })
      }
      throw new Error(`unexpected request: ${system.slice(0, 30)}`)
    }
    await runProjectStream({
      question: '做五件事',
      roster: [seat('a'), seat('b'), seat('c')],
      targets: ['a', 'b', 'c'],
      leadId: 'a',
      fetchImpl,
      emit: (event) => events.push(event),
    })
    assert.equal(PROJECT_LIMITS.maxConcurrency, 5)
    assert.equal(peak, 5, 'all five tasks may run at once, maximizing worker throughput')
    assert.equal(events.filter((event) => event.type === 'task-done').length, 5)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 5)
    assert.ok(events.some((event) => event.type === 'synthesis-done'))
    assert.equal(events[events.length - 1].type, 'all-done')
  })

  it('stops cleanly when the user aborts during verification: no verify-done/rework/synthesis', async () => {
    const events = []
    const controller = new AbortController()
    const plan = JSON.stringify({ tasks: [{ title: '任务甲', brief: 'a', acceptance: 'ok' }] })
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body)
      const system = String(body.messages?.[0]?.content || '')
      if (body.stream && system.includes('supervisor')) {
        return sseResponse(plan, { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 })
      }
      if (system.includes('执行成员（worker）')) {
        return sseResponse('结果', { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 })
      }
      if (system.includes('验收裁决')) {
        controller.abort()
        return new Promise((resolve, reject) => {
          const abort = () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (init.signal.aborted) return abort()
          init.signal.addEventListener('abort', abort, { once: true })
        })
      }
      throw new Error(`unexpected request after stop: ${system.slice(0, 30)}`)
    }
    const outcome = await runProjectStream({
      question: '做一件事',
      roster: [seat('a'), seat('b')],
      targets: ['a', 'b'],
      leadId: 'a',
      signal: controller.signal,
      fetchImpl,
      emit: (event) => events.push(event),
    })
    assert.equal(outcome, undefined)
    assert.equal(events.filter((event) => event.type === 'verify-start').length, 1)
    assert.equal(events.filter((event) => event.type === 'verify-done').length, 0)
    assert.equal(events.filter((event) => event.type === 'task-rework').length, 0)
    assert.equal(events.filter((event) => event.type === 'synthesis-start').length, 0)
    assert.equal(events.filter((event) => event.type === 'failed').length, 0)
    const aborted = events.find((event) => event.type === 'project-aborted')
    assert.ok(aborted)
    assert.equal(aborted.stopped, true)
    assert.equal(aborted.failure, null)
    assert.match(aborted.report, /本轮已由用户停止/)
    const last = events[events.length - 1]
    assert.equal(last.type, 'all-done')
    assert.equal(last.stopped, true)
  })
})
