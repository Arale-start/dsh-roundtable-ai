import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  REWORK_LIMITS,
  appendIncrementalReworkPrompt,
  buildIncrementalReworkPrompt,
  buildIncrementalVerifyHint,
  buildPriorAttemptBlock,
  extractDeliverables,
  formatFileLedger,
  inferAcceptancePoints,
  normalizeWorkLedger,
  recordAttemptLedger,
  recordAttemptOnTask,
  recordVerdictLedger,
  recordVerdictOnTask,
  splitAcceptancePoints,
  stripHiddenReasoning,
} from '../src/rework.js'

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

const textTask = (extra = {}) => ({
  id: 't1',
  title: '复核结论',
  brief: '核对结论与数据，给出引用来源',
  deliverable: 'text',
  format: '',
  acceptance: '1. 结论与原始数据一致\n2. 给出引用来源\n3. 不超过 300 字',
  feedback: '',
  ...extra,
})

const pptTask = (extra = {}) => ({
  id: 't2',
  title: '销售报告',
  brief: '交付销售报告 PPT',
  deliverable: 'file',
  format: 'pptx',
  acceptance: '1. 交付 output/销售报告.pptx，共 8-10 页\n2. 包含 2026 年销售数据图表\n3. 每页有页码',
  feedback: '',
  ...extra,
})

const CHART_FEEDBACK = '第 2 页缺少销售数据图表，请补齐；其他内容保持。'

describe('rework · 验收点解析与通过/失败推断', () => {
  it('把编号 / 换行 / 分号 / 行内括号编号拆成验收点，并去掉「验收：」标签行', () => {
    assert.deepEqual(splitAcceptancePoints(pptTask()), [
      '交付 output/销售报告.pptx，共 8-10 页',
      '包含 2026 年销售数据图表',
      '每页有页码',
    ])
    assert.deepEqual(
      splitAcceptancePoints({ acceptance: '1) 交付报告；2) 包含图表；3) 每页有页码' }),
      ['交付报告', '包含图表', '每页有页码'],
    )
    assert.deepEqual(
      splitAcceptancePoints({ acceptance: '（1）交付报告（2）包含图表（3）每页有页码' }),
      ['交付报告', '包含图表', '每页有页码'],
    )
    assert.deepEqual(
      splitAcceptancePoints({ acceptance: '验收：\n- 交付报告\n- 包含图表\n- 每页有页码' }),
      ['交付报告', '包含图表', '每页有页码'],
    )
    assert.deepEqual(splitAcceptancePoints({ acceptance: '交付报告\n交付报告' }), ['交付报告'])
  })

  it('没有 acceptance 时退回 brief；超长验收点与数量都有上限', () => {
    assert.deepEqual(splitAcceptancePoints({ brief: '只有简述的要求' }), ['只有简述的要求'])
    assert.deepEqual(splitAcceptancePoints({}), [])
    assert.deepEqual(splitAcceptancePoints(null), [])
    const many = Array.from({ length: 20 }, (_, index) => `${index + 1}. 第 ${index + 1} 项验收要求`).join('\n')
    const points = splitAcceptancePoints({ acceptance: many })
    assert.equal(points.length, REWORK_LIMITS.maxPoints)
    const long = splitAcceptancePoints({ acceptance: '要求'.repeat(500) })
    assert.equal(long.length, 1)
    assert.ok(long[0].length <= REWORK_LIMITS.pointChars)
  })

  it('反馈点到的验收点判为 failed，没被点到的判为 passed（默认保留）', () => {
    const inferred = inferAcceptancePoints(pptTask(), CHART_FEEDBACK)
    assert.deepEqual(inferred.map((item) => item.status), ['passed', 'failed', 'passed'])
    assert.match(inferred[1].text, /销售数据图表/)
    assert.ok(inferred[1].hits.length > 0)
    assert.deepEqual(inferred[0].hits, [])
  })

  it('格式别名（PPT↔pptx）与文件名点名都能命中对应验收点', () => {
    const byFormat = inferAcceptancePoints(pptTask(), 'PPT 页数不对，只有 5 页。')
    assert.equal(byFormat[0].status, 'failed')
    assert.equal(byFormat[1].status, 'passed')

    // 只点名文件时，不应因为文件名里的「销售」误伤「销售数据图表」这一条。
    const byFile = inferAcceptancePoints(pptTask(), '销售报告.pptx 打不开，请重新生成。')
    assert.deepEqual(byFile.map((item) => item.status), ['failed', 'passed', 'passed'])
  })

  it('反馈未逐条对应验收点 / 没有反馈时返回 unknown，不臆断通过或失败', () => {
    assert.ok(inferAcceptancePoints(pptTask(), '整体质量不行，请改进。').every((item) => item.status === 'unknown'))
    assert.ok(inferAcceptancePoints(pptTask(), '').every((item) => item.status === 'unknown'))
    assert.deepEqual(inferAcceptancePoints({ acceptance: '' }, '反馈'), [])
  })
})

describe('rework · 首轮兜底与 feedback-only 返工', () => {
  it('首轮（无 previous 且无 feedback）返回空串，不改变原提示词', () => {
    assert.equal(buildPriorAttemptBlock({ task: textTask(), previous: undefined, feedback: '' }), '')
    assert.equal(buildPriorAttemptBlock({ task: textTask() }), '')
    assert.equal(buildPriorAttemptBlock(), '')
    const base = '原有 worker 提示词\n\n验收标准：…'
    assert.equal(buildIncrementalReworkPrompt({ basePrompt: base, task: textTask() }), base)
    assert.equal(appendIncrementalReworkPrompt(base, { task: textTask() }), base)
    assert.equal(
      buildIncrementalReworkPrompt({ basePrompt: base, task: textTask(), previous: { ok: false, text: '失败残留文本' }, feedback: '' }),
      base,
    )
  })

  it('没有 previous、或 previous.ok !== true 时只带反馈重新做，不引用失败残留的 text', () => {
    const feedback = '结论与数据不一致，请核对后重写结论段。'
    for (const previous of [undefined, null, { ok: false, text: 'FAILED_ATTEMPT_TEXT' }, { ok: 'yes', text: 'FAILED_ATTEMPT_TEXT' }, { text: 'FAILED_ATTEMPT_TEXT' }]) {
      const block = buildPriorAttemptBlock({ task: textTask(), previous, feedback })
      assert.match(block, /主管验收未通过，请按反馈返工/)
      assert.ok(block.includes(feedback), '反馈原文必须保留')
      assert.doesNotMatch(block, /FAILED_ATTEMPT_TEXT/, 'previous.ok 不为 true 时不能引用其 text')
      assert.doesNotMatch(block, /上次产出（/, '没有可用产出时不生成产出节选')
      assert.match(block, /上次没有留下可复用的最终回答/)
      assert.match(block, /按验收反馈逐条修复/)
    }
  })

  it('feedback-only 仍给出验收点列表（能推断的失败点 + 默认保留点），且不声称已有上次产出', () => {
    const block = buildPriorAttemptBlock({ task: pptTask(), feedback: '销售报告.pptx 打不开，请重新生成可打开的 PPT。' })
    assert.match(block, /\[需修复\][^\n]*交付 output\/销售报告\.pptx/u)
    assert.match(block, /\[保留·勿重做\][^\n]*包含 2026 年销售数据图表/u)
    assert.match(block, /\[保留·勿重做\][^\n]*每页有页码/u)
    assert.doesNotMatch(block, /上次交付文件记录/)
    assert.match(block, /是按反馈重新完成|请按验收反馈重新完成/)
  })

  it('增量提示助手会把提示块追加在 basePrompt 之后，首轮原样返回', () => {
    const base = '用户这一轮的完整需求：…\n\n只完成这个子任务。'
    const previous = { ok: true, text: '上次回答：结论 A，引用来源 data/sales.xlsx。' }
    const prompt = buildIncrementalReworkPrompt({ basePrompt: base, task: textTask({ attempts: 2 }), previous, feedback: '结论与原始数据不一致，请按原始数据改正。' })
    assert.ok(prompt.startsWith(base))
    assert.ok(prompt.includes('主管验收未通过，请按反馈返工'))
    assert.ok(prompt.includes('上次回答：结论 A，引用来源 data/sales.xlsx。'))
    assert.ok(prompt.length <= base.length + REWORK_LIMITS.blockChars + 2)
    assert.equal(appendIncrementalReworkPrompt(base, { task: textTask({ attempts: 2 }), previous, feedback: '请修正。' }), buildIncrementalReworkPrompt({ basePrompt: base, task: textTask({ attempts: 2 }), previous, feedback: '请修正。' }))
    // 不传 basePrompt 时等价于 buildPriorAttemptBlock
    assert.equal(buildIncrementalReworkPrompt({ task: textTask({ attempts: 2 }), previous, feedback: '请修正。' }), buildPriorAttemptBlock({ task: textTask({ attempts: 2 }), previous, feedback: '请修正。' }))
  })
})

describe('rework · 上次产出保留、反馈保留与截断上限', () => {
  it('带上 previous.text 与完整多条反馈，要求只修失败点、保留通过部分', () => {
    const feedback = '1. 结论第二段与原始数据不一致，请按原始数据改正。\n2. 其余内容保持原样，不要改动。'
    const previous = {
      ok: true,
      text: '结论：2026 年增长 20%。\n引用来源：data/sales.xlsx。\n第三段：总结与建议。',
    }
    const block = buildPriorAttemptBlock({ task: textTask({ attempts: 2 }), previous, feedback })
    assert.match(block, /主管验收未通过，请按反馈返工/)
    assert.ok(block.includes('1. 结论第二段与原始数据不一致，请按原始数据改正。'))
    assert.ok(block.includes('2. 其余内容保持原样，不要改动。'))
    assert.ok(block.includes('结论：2026 年增长 20%。'))
    assert.ok(block.includes('引用来源：data/sales.xlsx。'))
    assert.match(block, /上次产出（第 1 次尝试的最终回答/)
    assert.match(block, /只修复「需修复」的验收点和验收反馈指出的问题/)
    assert.match(block, /必须保留/)
    assert.match(block, /不要重写全文或整套重做/)
    assert.match(block, /文本任务：在上次产出基础上局部改写/)
    // 反馈没点到验收点 2（引用来源）与 3（字数），它们应被标为保留。
    assert.match(block, /\[保留·勿重做\][^\n]*给出引用来源/u)
    assert.match(block, /\[保留·勿重做\][^\n]*不超过 300 字/u)
    assert.match(block, /\[需修复\][^\n]*结论与原始数据一致/u)
    assert.doesNotMatch(block, /\[需修复\][^\n]*给出引用来源/u)
  })

  it('feedback 缺省时回退 task.feedback / previousVerdict.feedback；显式 feedback 优先', () => {
    const previous = { ok: true, text: '上次产出正文。' }
    const task = textTask({ attempts: 2, feedback: 'task 里的反馈：结论不一致。' })
    assert.ok(buildPriorAttemptBlock({ task, previous }).includes('task 里的反馈：结论不一致。'))
    assert.ok(buildPriorAttemptBlock({ task: textTask({ attempts: 2 }), previous, previousVerdict: { pass: false, feedback: 'verdict 里的反馈：缺少引用。' } }).includes('verdict 里的反馈：缺少引用。'))
    assert.ok(buildPriorAttemptBlock({ task, previous, feedback: '显式反馈：字数超了。' }).includes('显式反馈：字数超了。'))
  })

  it('上次产出超长时保留开头与结尾、标注节选，总长度有硬上限且反馈不丢', () => {
    const longText = `开头结论：必须保留的已通过部分。\n${'中间过程说明。'.repeat(2000)}\n结尾交付：output/最终报告.pptx。`
    const feedback = '只改第 2 页的图表标题。'
    const block = buildPriorAttemptBlock({ task: pptTask({ attempts: 2 }), previous: { ok: true, text: longText }, feedback })
    assert.ok(block.length <= REWORK_LIMITS.blockChars, `块长度 ${block.length} 应 <= ${REWORK_LIMITS.blockChars}`)
    assert.ok(block.includes('开头结论：必须保留的已通过部分。'))
    assert.ok(block.includes('结尾交付：output/最终报告.pptx。'))
    assert.ok(block.includes('中间内容已省略'))
    assert.ok(block.includes(feedback))
    assert.match(block, /以下为节选/)
    assert.ok(block.includes('上次交付文件记录'))
  })

  it('最坏情况（长反馈 + 8 条验收点 + 多文件 + 超长产出）仍不超过 blockChars', () => {
    const points = Array.from({ length: 12 }, (_, index) => `${index + 1}. 第 ${index + 1} 项验收要求：交付物必须包含${'甲乙丙丁戊己庚辛壬癸'[index] || '其他'}部分与对应数据明细`)
    const feedback = `${points.slice(0, 8).join('；')}。${'补充问题'.repeat(300)}`
    const expectedFeedback = feedback.length > REWORK_LIMITS.feedbackChars
      ? `${feedback.slice(0, REWORK_LIMITS.feedbackChars - 1)}…`
      : feedback
    const files = Array.from({ length: 12 }, (_, index) => ({
      path: `output/第 ${index + 1} 份交付文件-${'很长'.repeat(20)}.xlsx`,
      status: 'fix',
    }))
    const task = { acceptance: points.join('\n'), deliverable: 'file', format: 'xlsx', attempts: 2, files }
    const previous = { ok: true, text: `头部结论\n${'中间内容'.repeat(4000)}\n尾部 output/最终.xlsx` }
    const block = buildPriorAttemptBlock({ task, previous, feedback })
    assert.ok(block.length <= REWORK_LIMITS.blockChars, `块长度 ${block.length} 应 <= ${REWORK_LIMITS.blockChars}`)
    assert.ok(block.includes(expectedFeedback), '有界截断后的反馈正文应完整保留')
    assert.match(block, /另有 \d+ 个文件未列出/)
    assert.match(block, /XLSX 是二进制压缩文件/)
    assert.match(block, /中间内容已省略/)
    const prompt = buildIncrementalReworkPrompt({ basePrompt: 'BASE', task, previous, feedback })
    assert.ok(prompt.length <= 'BASE'.length + REWORK_LIMITS.blockChars + 2)
  })

  it('不把 previous.reasoning / <think> 等隐藏推理带进返工提示或台账', () => {
    assert.equal(stripHiddenReasoning('前<think>隐藏推理</think>后'), '前 后')
    assert.equal(stripHiddenReasoning('前<THINKING>隐藏推理</THINKING>后 <reasoning>x</reasoning>尾'), '前 后  尾')
    assert.equal(stripHiddenReasoning('可见<think>未闭合推理'), '可见')
    assert.equal(stripHiddenReasoning(null), '')

    const previous = {
      ok: true,
      text: '<think>SECRET_THINK</think>已交付：output/报告.pptx',
      reasoning: 'SECRET_REASONING',
      analysis: 'SECRET_ANALYSIS',
    }
    const block = buildPriorAttemptBlock({ task: pptTask({ attempts: 2 }), previous, feedback: '报告.pptx 缺少第 5 页。' })
    assert.doesNotMatch(block, /SECRET_THINK|SECRET_REASONING|SECRET_ANALYSIS/)
    assert.match(block, /已交付：output\/报告\.pptx/)

    const task = recordAttemptOnTask(pptTask(), { attempt: 1, ok: true, text: previous.text, at: 1, reasoning: 'SECRET_REASONING' })
    assert.doesNotMatch(JSON.stringify(task), /SECRET/)
    assert.match(task.workProgress[0].summary, /已交付/)

    const hint = buildIncrementalVerifyHint({
      task: pptTask({ attempts: 2 }),
      previousVerdict: { pass: false, feedback: '缺少销售额数字。' },
      previous: { ok: true, text: '<think>SECRET_THINK</think>旧回答：销售额未写明。' },
      current: { ok: true, text: '<reasoning>SECRET_CURRENT_REASONING</reasoning>新回答：销售额 100 万元。' },
      attempt: 2,
    })
    assert.doesNotMatch(hint, /SECRET_THINK|SECRET_CURRENT_REASONING/)
    assert.match(hint, /销售额 100 万元/)
  })
})

describe('rework · 文件任务与交付物台账', () => {
  it('extractDeliverables 识别 pptx/xlsx 等交付物，排除脚本与 URL，支持引号内空格路径和绝对路径收敛', () => {
    assert.deepEqual(
      extractDeliverables('交付 output/销售报告.pptx 与 data\\2026Q1.xlsx。', { max: 20 }),
      ['output/销售报告.pptx', 'data/2026Q1.xlsx'],
    )
    assert.deepEqual(
      extractDeliverables('成品：`交付/报告 最终.pptx` 与 "output/销售 报告.pptx"，另见 C:\\Users\\a\\ws\\output\\报告 最终.docx，还有 https://x.com/a.pdf 和 scripts/make.py。', { max: 20 }),
      ['交付/报告 最终.pptx', 'output/销售 报告.pptx', 'output/报告 最终.docx'],
    )
    assert.deepEqual(extractDeliverables('重复提到 output/a.pptx 和 output/a.pptx，最多列 1 个。', { max: 1 }), ['output/a.pptx'])
    assert.deepEqual(extractDeliverables('没有文件，只有 output/ 目录和 make_ppt.py 脚本。'), [])
    assert.deepEqual(extractDeliverables('<think>output/隐藏推理.pptx</think>'), [])
  })

  it('PPT 文件任务：返工提示带交付物清单、fix/keep 状态、二进制提醒与「原文件上修改」', () => {
    const task = pptTask({ attempts: 2, feedback: '数据明细.xlsx 中 Q3 数据与源表不一致，请更正。' })
    const previous = {
      ok: true,
      text: '已完成：\n- `output/销售报告.pptx`（9 页）\n- output/数据明细.xlsx\n已用工具核对文件大小。',
    }
    const block = buildPriorAttemptBlock({ task, previous, feedback: task.feedback })
    assert.match(block, /- output\/销售报告\.pptx｜保留/)
    assert.match(block, /- output\/数据明细\.xlsx｜需修复/)
    assert.match(block, /PPTX 是二进制压缩文件/)
    assert.match(block, /在原文件上修改/)
    assert.match(block, /用相对路径列出全部交付物/)
    assert.match(block, /保留其余文件名、目录与内容/)
    // 反馈点名了 xlsx，不应因此把 pptx 的内容验收点也判失败（图表那条来自「数据」关键词，属合理命中）。
    assert.match(block, /\[保留·勿重做\][^\n]*每页有页码/u)
    assert.match(block, /\[需修复\][^\n]*包含 2026 年销售数据图表/u)
  })

  it('XLSX 文件任务同样有二进制提醒；任务已有 task.files 时也会列出台账', () => {
    const task = {
      id: 't3', title: '数据表', brief: '交付 Excel', deliverable: 'file', format: 'xlsx', attempts: 2,
      acceptance: '交付 output/数据表.xlsx，包含 3 个工作表',
      files: [{ path: 'output/数据表.xlsx', status: 'pending' }, { path: 'output/原始数据.csv', status: 'keep' }],
    }
    const block = buildPriorAttemptBlock({ task, feedback: '工作表 Sheet2 缺少数值，请补齐。' })
    assert.match(block, /XLSX 是二进制压缩文件/)
    assert.match(block, /- output\/数据表\.xlsx｜保留/)
    assert.match(block, /- output\/原始数据\.csv｜保留/)
  })

  it('recordAttemptOnTask / recordVerdictOnTask 是纯更新：不改入参，按反馈标记 fix/keep，并记录进度', () => {
    const base = deepFreeze(pptTask({ attempts: 1, reasoning: 'SECRET_REASONING' }))
    const snapshot = JSON.stringify(base)
    let task = recordAttemptOnTask(base, {
      attempt: 1,
      ok: true,
      text: '## 交付\n- output/销售报告.pptx（9 页）\n- output/数据明细.xlsx\n摘要：含销售图表。',
      at: 100,
    })
    assert.equal(JSON.stringify(base), snapshot, 'recordAttemptOnTask 不能改入参')
    assert.deepEqual(task.files.map((file) => [file.path, file.status, file.attempts]), [
      ['output/销售报告.pptx', 'pending', 1],
      ['output/数据明细.xlsx', 'pending', 1],
    ])
    assert.equal(task.workProgress.length, 1)
    assert.equal(task.workProgress[0].attempt, 1)
    assert.equal(task.workProgress[0].ok, true)
    assert.equal(task.workProgress[0].pass, null)
    assert.match(task.workProgress[0].summary, /交付/)
    assert.doesNotMatch(JSON.stringify(task.workProgress), /SECRET_REASONING/)

    const attemptSnapshot = deepFreeze(task)
    const attemptJson = JSON.stringify(attemptSnapshot.files)
    task = recordVerdictOnTask(attemptSnapshot, { attempt: 1, pass: false, feedback: '数据明细.xlsx 中 Q3 数据错误。', at: 200 })
    assert.equal(JSON.stringify(attemptSnapshot.files), attemptJson, 'recordVerdictOnTask 不能改入参')
    assert.deepEqual(task.files.map((file) => [file.path, file.status]), [
      ['output/销售报告.pptx', 'keep'],
      ['output/数据明细.xlsx', 'fix'],
    ])
    assert.equal(task.workProgress[0].pass, false)
    assert.equal(task.workProgress[0].feedback, '数据明细.xlsx 中 Q3 数据错误。')
    assert.equal(task.workProgress[0].at, 200)

    const ledgerText = formatFileLedger(task, { feedback: '数据明细.xlsx 中 Q3 数据错误。' })
    assert.match(ledgerText, /- output\/销售报告\.pptx｜保留/)
    assert.match(ledgerText, /- output\/数据明细\.xlsx｜需修复/)
    assert.equal(formatFileLedger({}), '')

    // 第二次尝试：重新打开 pending；通过后全部保留。
    task = recordAttemptOnTask(task, {
      attempt: 2,
      ok: true,
      text: '- output/销售报告.pptx（9 页）\n- output/数据明细.xlsx（Q3 数据已更正）',
      at: 300,
    })
    assert.deepEqual(task.files.map((file) => [file.path, file.status, file.attempts, file.lastAttempt]), [
      ['output/销售报告.pptx', 'pending', 2, 2],
      ['output/数据明细.xlsx', 'pending', 2, 2],
    ])
    assert.equal(task.workProgress.length, 2)
    assert.equal(task.workProgress[1].attempt, 2)
    assert.equal(task.workProgress[1].pass, null)

    task = recordVerdictOnTask(task, { attempt: 2, pass: true, feedback: '', at: 400 })
    assert.deepEqual(task.files.map((file) => file.status), ['keep', 'keep'])
    assert.equal(task.workProgress[1].pass, true)
    assert.equal(task.workProgress[0].feedback, '数据明细.xlsx 中 Q3 数据错误。', '旧进度条目要保留')
  })

  it('台账纯函数接受 { files, workProgress }，有上限且能容错脏数据', () => {
    const ledger = recordAttemptLedger({}, {
      attempt: 1,
      ok: true,
      text: 'output/a.pptx 和 output/b.xlsx',
      at: 10,
    })
    assert.deepEqual(ledger.files.map((file) => file.path), ['output/a.pptx', 'output/b.xlsx'])
    assert.equal(ledger.workProgress.length, 1)
    const next = recordVerdictLedger(ledger, { attempt: 1, pass: false, feedback: 'PPT 第 3 页空白。', at: 20 })
    assert.deepEqual(next.files.map((file) => file.status), ['fix', 'keep'])
    assert.deepEqual(ledger.files.map((file) => file.status), ['pending', 'pending'], '原台账不变')

    const normalized = normalizeWorkLedger({
      files: ['output/only-path.pptx', { path: 'output/only-path.pptx', status: 'fix' }, { path: 'output/b.xlsx', status: 'weird' }, { nope: true }, null],
      workProgress: [
        { attempt: 2, pass: false, feedback: 'x'.repeat(5000), summary: 's'.repeat(1000), text: 'NOT_A_FIELD' },
        { attempt: 1, ok: true },
        'bad',
      ],
    })
    assert.deepEqual(normalized.files.map((file) => [file.path, file.status]), [
      ['output/only-path.pptx', 'pending'],
      ['output/b.xlsx', 'pending'],
    ])
    assert.equal(normalized.workProgress.length, 2)
    assert.equal(normalized.workProgress[0].attempt, 1)
    assert.equal(normalized.workProgress[1].feedback.length, REWORK_LIMITS.feedbackChars)
    assert.ok(normalized.workProgress[1].summary.length <= REWORK_LIMITS.ledgerSummaryChars)
    assert.equal('text' in normalized.workProgress[1], false)

    // 进度与文件数量有上限：只保留最近的记录。
    let rolling = {}
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      rolling = recordAttemptLedger(rolling, { attempt, ok: true, text: `output/第${attempt}份-${'长'.repeat(5)}.pptx`, at: attempt })
      rolling = recordVerdictLedger(rolling, { attempt, pass: false, feedback: `第 ${attempt} 次有误` })
    }
    assert.equal(rolling.workProgress.length, REWORK_LIMITS.ledgerEntries)
    assert.equal(rolling.workProgress.at(-1).attempt, 10)
    assert.ok(rolling.files.length <= REWORK_LIMITS.ledgerFiles)
    assert.deepEqual(normalizeWorkLedger('garbage'), { files: [], workProgress: [] })
    assert.doesNotThrow(() => recordAttemptOnTask(null))
    assert.ok(Array.isArray(recordAttemptOnTask(null).files))
  })
})

describe('rework · 增量复验提示 buildIncrementalVerifyHint', () => {
  const task = pptTask({ attempts: 2 })
  const previousVerdict = { pass: false, feedback: CHART_FEEDBACK }
  const previous = { ok: true, text: '交付 output/销售报告.pptx，共 9 页。\n第 1 页：封面。\n第 2 页：销售概览（无图表）。\n末页：总结。' }
  const current = { ok: true, text: '交付 output/销售报告.pptx，共 9 页。\n第 1 页：封面。\n第 2 页：销售数据图表（2026 年柱状图已补充）。\n末页：总结。' }

  it('首轮或上次已通过时返回空串', () => {
    assert.equal(buildIncrementalVerifyHint({ task: pptTask(), previousVerdict: null, feedback: '' }), '')
    assert.equal(buildIncrementalVerifyHint({ task: pptTask(), previousVerdict: { pass: true, feedback: '' }, feedback: '' }), '')
    assert.equal(buildIncrementalVerifyHint({ task: pptTask(), previousVerdict: { pass: true, feedback: '无需修改' }, feedback: '无需修改' }), '')
    assert.equal(buildIncrementalVerifyHint(), '')
  })

  it('带上上次失败反馈、失败点与默认通过点，并要求只复核失败点与本次变化', () => {
    const hint = buildIncrementalVerifyHint({ task, previousVerdict, feedback: CHART_FEEDBACK, previous, current, attempt: 2 })
    assert.match(hint, /增量复验/)
    assert.match(hint, /上次裁决：未通过/)
    assert.ok(hint.includes(CHART_FEEDBACK))
    assert.match(hint, /上次失败点/)
    assert.match(hint, /- 包含 2026 年销售数据图表/)
    assert.match(hint, /上次未指出问题/)
    assert.match(hint, /- 每页有页码/)
    assert.match(hint, /本次新增\/变化的表述节选/)
    assert.ok(hint.includes('2026 年柱状图已补充'))
    assert.ok(!hint.includes('第 2 页：销售概览（无图表）'), '上次独有的旧文本不应整段重塞给 verifier')
    assert.match(hint, /只判断两件事/)
    assert.match(hint, /上次已通过且本次未改动的部分不再作为 fail 理由/)
    assert.match(hint, /不要用 grep 读正文/)
    assert.match(hint, /仍只输出原 JSON 裁决格式/)
  })

  it('反馈未逐条对应验收点时改用「以反馈原文为准」，不臆断失败点', () => {
    const hint = buildIncrementalVerifyHint({
      task: pptTask({ attempts: 2 }),
      previousVerdict: { pass: false, feedback: '整体质量不行，请改进。' },
      attempt: 2,
    })
    assert.match(hint, /失败反馈未逐条对应验收点/)
    assert.doesNotMatch(hint, /上次失败点（逐条核对/)
    assert.match(hint, /以反馈原文为准/)
  })

  it('只给出变化证据：相同文本、新增文件、点名失败文件', () => {
    const same = buildIncrementalVerifyHint({ task, previousVerdict, previous, current: { ok: true, text: previous.text } })
    assert.match(same, /本次最终回答与上次相同（未检测到文字改动）/)

    const newFile = buildIncrementalVerifyHint({
      task: textTask({ attempts: 2 }),
      previousVerdict: { pass: false, feedback: '缺少引用来源，请补充。' },
      previous: { ok: true, text: '结论：增长 20%。\n来源：output/依据.md' },
      current: { ok: true, text: '结论：增长 20%。\n来源：output/依据.md\n新增：data/明细.csv 与 output/新图表.png' },
      attempt: 2,
    })
    assert.match(newFile, /本次新出现的交付文件/)
    assert.ok(newFile.includes('output/新图表.png'))
    assert.match(newFile, /本次最终回答有改动/)

    // 台账里被标为 fix 的文件进入复验重点。
    const attemptTask = recordAttemptOnTask(pptTask({ attempts: 1 }), {
      attempt: 1,
      ok: true,
      text: 'output/销售报告.pptx 与 output/数据明细.xlsx',
      at: 1,
    })
    const failedTask = recordVerdictOnTask(attemptTask, { attempt: 1, pass: false, feedback: '数据明细.xlsx 的 Q3 数字不对。', at: 2 })
    const withLedger = buildIncrementalVerifyHint({
      task: { ...failedTask, attempts: 2 },
      previousVerdict: { pass: false, feedback: '数据明细.xlsx 的 Q3 数字不对。' },
      attempt: 2,
    })
    assert.match(withLedger, /上次反馈指向、需要重点复核的文件/)
    assert.ok(withLedger.includes('  - output/数据明细.xlsx'))
    assert.ok(!withLedger.includes('  - output/销售报告.pptx'), '未被反馈点名的文件不进复验重点（验收点文本里仍可能出现该路径）')
  })

  it('没有 previous / current 时安全退化；previous.ok 不为 true 时不引用其文本', () => {
    const bare = buildIncrementalVerifyHint({ task, previousVerdict, feedback: CHART_FEEDBACK })
    assert.ok(bare.includes(CHART_FEEDBACK))
    assert.match(bare, /没有可用的上次\/本次产出文本对比/)
    assert.match(bare, /上次失败点/)

    const badPrevious = buildIncrementalVerifyHint({
      task,
      previousVerdict,
      previous: { ok: false, text: 'BAD_PREVIOUS_TEXT' },
      current: { ok: true, text: '本次新产出：已补齐第 2 页图表。' },
      attempt: 2,
    })
    assert.ok(!badPrevious.includes('BAD_PREVIOUS_TEXT'))
    assert.match(badPrevious, /本次有新的最终产出/)

    // 只给了 current、没给 previous（例如调用方忘了传上次产出）：不能把本次文件都说成「新出现」。
    const currentOnly = buildIncrementalVerifyHint({
      task,
      previousVerdict,
      feedback: CHART_FEEDBACK,
      current: { ok: true, text: '本次新产出：已补齐第 2 页图表，文件 output/新图表.png。' },
      attempt: 2,
    })
    assert.match(currentOnly, /未提供上次产出文本，无法对比本次变化/)
    assert.ok(!currentOnly.includes('本次新出现的交付文件'))
  })

  it('feedback 缺省时回退 previousVerdict.feedback 或 task.feedback', () => {
    const viaVerdict = buildIncrementalVerifyHint({ task: pptTask({ attempts: 2 }), previousVerdict: { pass: false, feedback: '缺少 2026 年销售数据图表。' } })
    assert.ok(viaVerdict.includes('缺少 2026 年销售数据图表。'))
    const viaTask = buildIncrementalVerifyHint({
      task: pptTask({ attempts: 2, feedback: '缺少 2026 年销售数据图表。' }),
      previousVerdict: { pass: false, feedback: '' },
    })
    assert.ok(viaTask.includes('缺少 2026 年销售数据图表。'))
  })

  it('最坏情况（长反馈 + 8 条验收点 + 多文件 + 长 diff）仍不超过 verifyHintChars', () => {
    const points = Array.from({ length: 10 }, (_, index) => `${index + 1}. 第 ${index + 1} 项验收要求：必须交付对应图表并写明数据${index + 1}来源`)
    const feedback = `${points.join('；')}。${'补充问题'.repeat(200)}`
    const task = {
      acceptance: points.join('\n'),
      deliverable: 'file',
      format: 'xlsx',
      attempts: 2,
      files: Array.from({ length: 10 }, (_, index) => ({ path: `output/文件${index + 1}.xlsx`, status: 'fix' })),
    }
    const previous = { ok: true, text: `旧答案${'旧内容'.repeat(2000)}\n旧文件 output/旧.xlsx` }
    const current = { ok: true, text: `${Array.from({ length: 20 }, (_, index) => `新增修改说明第 ${index + 1} 条：${'内容'.repeat(30)}`).join('\n')}\n新文件 output/新.xlsx` }
    const hint = buildIncrementalVerifyHint({
      task,
      previousVerdict: { pass: false, feedback },
      feedback,
      previous,
      current,
      attempt: 2,
    })
    assert.ok(hint.length <= REWORK_LIMITS.verifyHintChars, `hint 长度 ${hint.length} 应 <= ${REWORK_LIMITS.verifyHintChars}`)
    assert.ok(hint.includes('第 1 项验收要求'), '截断后仍应保留失败点列表开头')
    assert.ok(!hint.includes('旧内容'.repeat(100)), '不应把上次整段旧文本塞进复验提示')
  })

  it('对奇怪入参不抛异常', () => {
    assert.doesNotThrow(() => buildPriorAttemptBlock({ task: null, previous: 'str', feedback: 123 }))
    assert.equal(buildPriorAttemptBlock({ task: null, previous: 'str', feedback: 123 }), '')
    assert.doesNotThrow(() => buildIncrementalVerifyHint({ task: 'x', previousVerdict: 'bad', feedback: [] }))
    assert.equal(buildIncrementalVerifyHint({ task: textTask(), previousVerdict: 'bad', feedback: [] }), '')
    assert.doesNotThrow(() => buildIncrementalReworkPrompt(null))
    assert.equal(appendIncrementalReworkPrompt(undefined, undefined), '')
  })
})
