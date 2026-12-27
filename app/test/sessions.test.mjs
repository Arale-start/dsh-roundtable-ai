import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  LEGACY_ROUNDS_KEY,
  MAX_MEMBERS,
  PEER_MAX_MEMBERS,
  SESSIONS_KEY,
  applyAutoSessionTitle,
  createSession,
  effectiveSeatIds,
  formatTokenCount,
  isDefaultSessionTitle,
  loadSessions,
  migrateLegacy,
  nextDefaultSessionTitle,
  normalizeSession,
  normalizeSessions,
  saveSessions,
  sessionTitleFromContent,
  sessionSummary,
  usageTotals,
} from '../public/sessions.js'

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    dump: () => Object.fromEntries(map),
  }
}

const seat = (id) => ({ id, label: id.toUpperCase() })

describe('normalizeSession', () => {
  it('keeps the title, seats and rounds; trims and dedupes seats', () => {
    const session = normalizeSession({
      id: 's1',
      title: '  周末读什么  ',
      seatIds: ['a', 'a', 'b'],
      rounds: [{ content: ' 你好 ', answers: [{ id: 'a', label: 'A', ok: true, text: '在' }] }],
    })
    assert.equal(session.title, '周末读什么')
    assert.deepEqual(session.seatIds, ['a', 'b'])
    assert.equal(session.rounds.length, 1)
    assert.equal(session.rounds[0].answers[0].text, '在')
  })

  it('caps peer sessions at 4 seats and project sessions at 5', () => {
    const peer = normalizeSession({ title: 'x', seatIds: ['a', 'b', 'c', 'd', 'e', 'f'] })
    assert.equal(peer.seatIds.length, PEER_MAX_MEMBERS)
    const project = normalizeSession({ title: 'x', seatIds: ['a', 'b', 'c', 'd', 'e', 'f'], architecture: 'project' })
    assert.equal(project.seatIds.length, MAX_MEMBERS)
  })

  it('keeps the project lead when a legacy table is capped to five', () => {
    const session = normalizeSession({
      title: 'x',
      seatIds: ['a', 'b', 'c', 'd', 'e', 'f'],
      architecture: 'project',
      leadSeatId: 'f',
    })
    assert.deepEqual(session.seatIds, ['f', 'a', 'b', 'c', 'd'])
    assert.equal(session.leadSeatId, 'f')
  })

  it('keeps the answer style (defaults to concise)', () => {
    assert.equal(normalizeSession({ seatIds: ['a'] }).answerStyle, 'concise')
    assert.equal(normalizeSession({ seatIds: ['a'], answerStyle: 'detailed' }).answerStyle, 'detailed')
  })

  it('drops malformed rounds and answers', () => {
    const session = normalizeSession({
      title: 'x',
      rounds: [
        null,
        { content: '   ' },
        { content: 'ok', answers: [null, { id: 'a' }, { id: 'b', text: 'hi', ok: true }] },
      ],
    })
    assert.equal(session.rounds.length, 1)
    assert.equal(session.rounds[0].answers.length, 1)
    assert.equal(session.rounds[0].answers[0].id, 'b')
  })

  it('rejects an empty session and falls back to a default title', () => {
    assert.equal(normalizeSession(null), null)
    assert.equal(normalizeSession({}), null)
    const session = normalizeSession({ seatIds: ['a'] })
    assert.equal(session.title, '未命名课题组')
  })

  it('normalizeSessions drops duplicates and junk', () => {
    const sessions = normalizeSessions([
      { id: 's1', title: 'A' },
      { id: 's1', title: 'A again' },
      'nope',
      { id: 's2', title: 'B' },
    ])
    assert.deepEqual(sessions.map((session) => session.id), ['s1', 's2'])
  })
})

describe('createSession', () => {
  it('gives an id, a default title and capped seats', () => {
    const peer = createSession({ seatIds: ['a', 'b', 'c', 'd', 'e', 'f'] })
    assert.match(peer.id, /^s_/)
    assert.equal(peer.title, '新会话')
    assert.equal(peer.seatIds.length, PEER_MAX_MEMBERS)
    assert.equal(peer.architecture, 'peer')
    assert.ok(Number.isFinite(peer.createdAt))
    const project = createSession({ seatIds: ['a', 'b', 'c', 'd', 'e', 'f'], architecture: 'project', answerStyle: 'detailed' })
    assert.equal(project.seatIds.length, MAX_MEMBERS)
    assert.equal(project.answerStyle, 'detailed')
  })
})

describe('workspace storage', () => {
  it('round-trips sessions through storage', () => {
    const storage = fakeStorage()
    const sessions = [createSession({ title: '一', seatIds: ['a'] }), createSession({ title: '二', seatIds: ['b'] })]
    assert.equal(saveSessions(storage, sessions), true)
    const loaded = loadSessions(storage)
    assert.equal(loaded.length, 2)
    assert.equal(loaded[0].title, '一')
  })

  it('migrates the old flat round list into one session', () => {
    const storage = fakeStorage({
      [LEGACY_ROUNDS_KEY]: JSON.stringify([
        { content: '旧问题', answers: [{ id: 'a', label: 'A', ok: true, text: '旧回答' }] },
      ]),
    })
    const sessions = loadSessions(storage, { maxMembers: MAX_MEMBERS })
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].title, '历史对话')
    assert.equal(sessions[0].rounds.length, 1)
    assert.deepEqual(sessions[0].seatIds, [])
  })

  it('returns nothing for a corrupt or empty workspace', () => {
    assert.deepEqual(loadSessions(fakeStorage({ [SESSIONS_KEY]: '{oops' })), [])
    assert.deepEqual(loadSessions(fakeStorage()), [])
    assert.deepEqual(migrateLegacy(fakeStorage({ [LEGACY_ROUNDS_KEY]: '[]' })), [])
  })

  it('survives a storage that refuses writes', () => {
    const storage = {
      getItem: () => null,
      setItem: () => { throw new Error('quota') },
    }
    assert.equal(saveSessions(storage, []), false)
  })
})

describe('session membership', () => {
  it('keeps only seats that still exist', () => {
    const session = { seatIds: ['a', 'gone'] }
    assert.deepEqual(effectiveSeatIds(session, [seat('a'), seat('b')]), ['a'])
  })

  it('returns nobody when every chosen seat was deleted', () => {
    const session = { seatIds: ['gone', 'also-gone'] }
    assert.deepEqual(effectiveSeatIds(session, [seat('a'), seat('b')]), [])
  })

  it('falls back to every seat when none are chosen', () => {
    assert.deepEqual(effectiveSeatIds({ seatIds: [] }, [seat('a'), seat('b')]), ['a', 'b'])
  })

  it('summarises members and rounds for the sidebar', () => {
    const session = { seatIds: ['a'], rounds: [{}, {}] }
    assert.equal(sessionSummary(session, [seat('a'), seat('b')]), '1 位成员 · 2 轮')
  })
})

describe('usage accounting', () => {
  const answered = (id, usage) => ({
    id,
    label: id,
    ok: true,
    text: 'hi',
    usage,
  })

  it('round-trips usage through normalizeSession', () => {
    const session = normalizeSession({
      id: 's1',
      title: '用量',
      seatIds: ['a'],
      rounds: [{
        content: '问题',
        at: 1700000000000,
        answers: [answered('a', { input: 10, output: 5, total: 15, cacheRead: 2 })],
      }],
    })
    assert.equal(session.rounds[0].at, 1700000000000)
    assert.deepEqual(session.rounds[0].answers[0].usage, { input: 10, output: 5, total: 15, cacheRead: 2 })
  })

  it('sums only answers that carried usage', () => {
    const session = {
      rounds: [
        { answers: [answered('a', { input: 10, output: 5, total: 15, cacheRead: 2 }), answered('b', null)] },
        { answers: [answered('a', { input: 20, output: 8, total: 28, cacheRead: 0 })] },
      ],
    }
    assert.deepEqual(usageTotals(session), { requests: 2, input: 30, output: 13, total: 43, cacheRead: 2 })
  })

  it('keeps the sidebar summary free of token totals (the status bar shows them)', () => {
    const session = { seatIds: ['a'], rounds: [{ answers: [answered('a', { input: 900, output: 334, total: 1234, cacheRead: 0 })] }] }
    assert.equal(sessionSummary(session, [seat('a')]), '1 位成员 · 1 轮')
    assert.equal(formatTokenCount(1234567), '1.23M')
  })

  it('keeps a rolling summary and clamps summaryUpTo to the rounds', () => {
    const session = normalizeSession({
      seatIds: ['a'],
      rounds: [{ content: 'q1' }, { content: 'q2' }],
      summary: '  旧对话摘要  ',
      summaryUpTo: 99,
    })
    assert.equal(session.summary, '旧对话摘要')
    assert.equal(session.summaryUpTo, 2)
    assert.equal(normalizeSession({ seatIds: ['a'] }).summary, '')
    assert.equal(normalizeSession({ seatIds: ['a'] }).summaryUpTo, 0)
  })
})

describe('project mode data', () => {
  it('defaults old sessions to the peer architecture', () => {
    const session = normalizeSession({ id: 's1', title: '旧组', seatIds: ['a'] })
    assert.equal(session.architecture, 'peer')
    assert.deepEqual(session.seatCards, {})
  })

  it('keeps the architecture, lead and seat→card bindings', () => {
    const session = createSession({ title: '项目组', seatIds: ['a', 'b'], architecture: 'project', leadSeatId: 'a', seatCards: { a: 'preset-host', b: 'preset-engineer' } })
    const normalized = normalizeSession(session)
    assert.equal(normalized.architecture, 'project')
    assert.equal(normalized.leadSeatId, 'a')
    assert.deepEqual(normalized.seatCards, { a: 'preset-host', b: 'preset-engineer' })
  })

  it('round-trips a project round with tasks and the final answer', () => {
    const session = normalizeSession({
      id: 's1',
      title: '项目组',
      seatIds: ['a', 'b'],
      architecture: 'project',
      rounds: [{
        content: '问题',
        at: 1700000000000,
        project: {
          leadLabel: 'A',
          fallback: false,
          planContext: { total: 10, system: 2, tools: 0, conversation: 8 },
          verifyContext: { total: 20, system: 2, tools: 0, conversation: 18 },
          tasks: [{ id: 't1', title: '拆解', brief: '拆', workerId: 'b', workerLabel: 'B', workerColor: '#123', text: '结果', ok: true, usage: { input: 10, output: 5, total: 15, cacheRead: 0 } }],
          final: { text: '最终答案', ok: true, usage: { input: 20, output: 8, total: 28, cacheRead: 0 } },
        },
      }],
    })
    const round = session.rounds[0]
    assert.equal(round.project.tasks[0].text, '结果')
    assert.equal(round.project.final.text, '最终答案')
    assert.equal(round.project.verifyContext.total, 20)
    assert.deepEqual(usageTotals({ rounds: [round] }), { requests: 2, input: 30, output: 13, total: 43, cacheRead: 0 })
  })

  it('does not double-count aggregate usage on a stopped or aborted final', () => {
    const round = {
      project: {
        planUsage: { input: 100, output: 20, total: 120, cacheRead: 0 },
        tasks: [{ id: 't1', workerId: 'b', workerLabel: 'B', usage: { input: 500, output: 10, total: 510, cacheRead: 0 } }],
        verifyUsage: [{ input: 50, output: 5, total: 55, cacheRead: 0 }],
        final: {
          ok: false,
          aborted: true,
          stopped: true,
          usage: { input: 650, output: 35, total: 685, cacheRead: 0 },
        },
      },
    }
    assert.deepEqual(usageTotals({ rounds: [round] }), { requests: 3, input: 650, output: 35, total: 685, cacheRead: 0 })
  })

  it('keeps the live phase, plan and trace fields across a refresh', () => {
    const startedAt = 1700000001000
    const session = normalizeSession({
      id: 's2',
      title: '项目组',
      seatIds: ['a', 'b'],
      architecture: 'project',
      rounds: [{
        content: '再试一次',
        at: startedAt,
        running: true,
        runStartedAt: startedAt,
        runId: 'run_abc123',
        project: {
          phase: 'executing',
          leadLabel: '主管',
          planText: '{"tasks":[]}',
          planReasoning: '先核对数据',
          planSteps: [{ id: 'p1', kind: 'tool', name: 'read', summary: '读取数据', status: 'done', ok: true, ms: 12 }],
          tasks: [{
            id: 't1',
            title: '数据核对',
            brief: '核对',
            workerId: 'b',
            workerLabel: 'B',
            status: 'running',
            attempts: 2,
            startedAt,
            steps: [{ id: 's1', kind: 'think', summary: '正在核对', status: 'running' }],
            reasoning: '逐项比对',
          }],
          failedMembers: ['a'],
        },
      }],
    })
    const round = session.rounds[0]
    assert.equal(round.running, true)
    assert.equal(round.runStartedAt, startedAt)
    assert.equal(round.project.phase, 'executing')
    assert.equal(round.project.planText, '{"tasks":[]}')
    assert.equal(round.project.planReasoning, '先核对数据')
    assert.equal(round.project.planSteps[0].summary, '读取数据')
    assert.equal(round.project.tasks[0].status, 'running')
    assert.equal(round.project.tasks[0].startedAt, startedAt)
    assert.equal(round.project.tasks[0].steps[0].summary, '正在核对')
    assert.equal(round.project.tasks[0].reasoning, '逐项比对')

    // Old records without `phase` must not fall back to "planning" once tasks exist.
    const legacy = normalizeSession({
      id: 's3',
      title: '项目组',
      seatIds: ['a', 'b'],
      architecture: 'project',
      rounds: [{
        content: '旧记录',
        project: {
          tasks: [{ id: 't1', title: '任务', brief: '做', workerId: 'b', workerLabel: 'B' }],
          final: { text: '答案', ok: true },
        },
      }],
    })
    assert.equal(legacy.rounds[0].project.phase, 'done')
    assert.equal(legacy.rounds[0].project.tasks[0].status, 'done')

    const stalePlanning = normalizeSession({
      id: 's4',
      title: '项目组',
      seatIds: ['a', 'b'],
      architecture: 'project',
      rounds: [{
        content: '旧运行',
        project: {
          phase: 'planning',
          tasks: [{ id: 't1', title: '任务', brief: '做', workerId: 'b', workerLabel: 'B' }],
        },
      }],
    })
    assert.equal(stalePlanning.rounds[0].project.phase, 'executing')
  })

  it('keeps pending debate answers and host placeholders across a refresh', () => {
    const session = normalizeSession({
      id: 's5',
      title: '辩论会',
      seatIds: ['a', 'b', 'c'],
      architecture: 'peer',
      hostSeatId: 'c',
      rounds: [{
        content: '辩一辩',
        at: 1700000000000,
        running: true,
        runStartedAt: 1700000001000,
        runId: 'run_debate1',
        answers: [
          { id: 'a', label: 'A', ok: true, text: '', pending: true },
          { id: 'b', label: 'B', ok: true, text: '部分回复', pending: true },
        ],
        host: { id: 'c', label: 'C', ok: true, text: '', pending: true },
      }],
    })
    const round = session.rounds[0]
    assert.equal(round.running, true)
    assert.equal(round.answers.length, 2)
    assert.equal(round.answers[0].pending, true)
    assert.equal(round.answers[0].ok, true)
    assert.equal(round.answers[1].text, '部分回复')
    assert.equal(round.answers[1].pending, true)
    assert.equal(round.host.pending, true)
    assert.equal(round.host.ok, true)
  })
})

describe('debate host seat', () => {
  it('keeps an explicit hostSeatId and infers the legacy 3+ host from the first seat', () => {
    const created = createSession({ architecture: 'peer', seatIds: ['a', 'b', 'c', 'd'], hostSeatId: 'c' })
    assert.equal(created.hostSeatId, 'c')

    const explicit = normalizeSession({ architecture: 'peer', title: 'x', seatIds: ['a', 'b', 'c', 'd'], hostSeatId: 'c' })
    assert.equal(explicit.hostSeatId, 'c')

    const legacy = normalizeSession({ architecture: 'peer', title: 'x', seatIds: ['a', 'b', 'c'] })
    assert.equal(legacy.hostSeatId, 'a')

    const tiny = normalizeSession({ architecture: 'peer', title: 'x', seatIds: ['a', 'b'] })
    assert.equal(tiny.hostSeatId, '')
  })
})

describe('session titles', () => {
  it('recognizes generated titles but not user-chosen titles', () => {
    for (const title of ['默认课题组', '未命名课题组', '新会话', '新辩论会', '会话 3', '会话3', '辩论会 4']) {
      assert.equal(isDefaultSessionTitle(title), true, title)
    }
    for (const title of ['周末读什么', '会话', '辩论会纪要', 'GPT API 信用卡']) {
      assert.equal(isDefaultSessionTitle(title), false, title)
    }
  })

  it('numbers each architecture from existing same-type titles, starting at 1', () => {
    assert.equal(nextDefaultSessionTitle([], 'project'), '会话 1')
    assert.equal(nextDefaultSessionTitle([{ architecture: 'project', title: '默认课题组' }], 'project'), '会话 1')
    assert.equal(nextDefaultSessionTitle([
      { architecture: 'project', title: '会话 1' },
      { architecture: 'project', title: '会话 4' },
      { architecture: 'peer', title: '辩论会 9' },
      { architecture: 'project', title: '周末读什么' },
    ], 'project'), '会话 5')
    assert.equal(nextDefaultSessionTitle([
      { architecture: 'peer', title: '新辩论会' },
      { architecture: 'peer', title: '辩论会 2' },
      { architecture: 'project', title: '会话 7' },
    ], 'peer'), '辩论会 3')
    assert.equal(nextDefaultSessionTitle([{ architecture: 'project', title: '会话 7' }], 'peer'), '辩论会 1')
  })

  it('derives a local title from the first question and strips command/markdown noise', () => {
    const session = {
      rounds: [{
        content: '/in-your-own-words 请帮我分析一下这个项目的架构，重点看成员卡和工具桥的实现。',
      }],
    }
    assert.equal(sessionTitleFromContent(session), '分析一下这个项目的架构，重点看成员卡和工具桥的实现')
  })

  it('falls back to a short answer or attachment name and avoids empty titles', () => {
    assert.equal(sessionTitleFromContent({
      rounds: [{ content: '', answers: [{ text: '这是一段模型回答，用来生成标题。' }] }],
    }), '这是一段模型回答，用来生成标题')
    assert.equal(sessionTitleFromContent({
      rounds: [{ content: '', attachments: [{ kind: 'image', name: 'architecture.png' }] }],
    }), '关于 architecture.png')
    assert.equal(sessionTitleFromContent({ rounds: [] }), '')
  })

  it('auto-titles generated titles only, and only when there is a round', () => {
    const generated = {
      title: '会话 2',
      rounds: [{ content: '帮我写一个 CSV 导出脚本。' }],
    }
    assert.equal(applyAutoSessionTitle(generated), true)
    assert.equal(generated.title, '写一个 CSV 导出脚本')

    const custom = {
      title: '我的发布计划',
      rounds: [{ content: '帮我写一个 CSV 导出脚本。' }],
    }
    assert.equal(applyAutoSessionTitle(custom), false)
    assert.equal(custom.title, '我的发布计划')

    const empty = { title: '会话 1', rounds: [] }
    assert.equal(applyAutoSessionTitle(empty), false)
    assert.equal(empty.title, '会话 1')
  })
})
