// 0.2.18 regression: project rounds show thinking/tool activity as a live
// upward stream, keep the task plan in a collapsed bottom fold, hide the
// activity stream once answer text starts, and never fight an upward wheel.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const nativeApp = await readFile(join(ROOT, 'app', 'public', 'native-app.js'), 'utf8')
const starStyles = await readFile(join(ROOT, 'app', 'public', 'star-hall.styles.js'), 'utf8')
const client = await readFile(join(ROOT, 'client.js'), 'utf8')

const between = (source, start, end) => {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, `missing slice: ${start} … ${end}`)
  return source.slice(from, to)
}

const feed = between(nativeApp, 'const projectActivityFeed = (project) => {', 'const projectTaskFold = (project) => {')
const fold = between(nativeApp, 'const projectTaskFold = (project) => {', 'const projectThinkingNode = (project) => {')
const round = between(nativeApp, 'const projectRound = (round, index) => {', 'const peerRound = (round, index) => {')

test('live layout is thinking feed above, task fold below; feed hides exactly when answer text starts', () => {
  assert.match(nativeApp, /const projectAnswerStarted = \(project\) => Boolean\(/u)
  assert.match(round, /const answerStarted = projectAnswerStarted\(project\)/u)
  assert.match(round, /const showActivityFeed = !gate && running && !answerStarted/u)
  assert.match(round, /const showTaskFold = !gate && !project\.direct && \(running \|\| abortedFinal\)/u)
  const feedAt = round.indexOf('showActivityFeed ? projectActivityFeed(project) : null')
  const foldAt = round.indexOf('showTaskFold ? projectTaskFold(project) : null')
  assert.ok(feedAt >= 0 && foldAt > feedAt, 'feed must be rendered before the bottom task fold')
  assert.ok(!/projectThinkingNode\(project\)/u.test(round), 'old monolithic thinking panel must no longer render')
  // While the answer is streaming, the fold stays (collapsed) above the body.
  assert.match(round, /showTaskFold \? projectTaskFold\(project\) : null,[\s\S]*?body,/u)
})

test('activity feed streams lead/worker/verify/synthesis thinking and tool calls in timestamp order', () => {
  for (const token of ['project.planReasoning', 'project.planSteps', 'task.reasoning', 'task.steps', 'project.verifyReasoning', 'project.verifySteps', 'project.synthesisReasoning', 'project.synthesisSteps', 'project.memberFailures']) {
    assert.ok(feed.includes(token), `feed must include ${token}`)
  }
  assert.match(feed, /items\.sort\(\(a, b\) => \(a\.at \|\| 0\) - \(b\.at \|\| 0\)\)/u)
  assert.match(nativeApp, /const atKey = key === 'reasoning' \? 'reasoningAt' : `\$\{key\}At`/u)
  assert.match(nativeApp, /if \(!target\[key\]\) target\[atKey\] = Date\.now\(\)/u)
  assert.ok(feed.includes("key: 'plan:pending'"))
  assert.ok(feed.includes("key: 'verify:pending'"))
  assert.ok(feed.includes("key: 'synthesis:pending'"))
  assert.ok(!feed.includes('planText'), 'raw plan JSON belongs to the fold, not the thinking stream')
  assert.ok(!feed.includes('task.text'), 'worker intermediate text stays in the fold; final answer streams separately')
})

test('each thinking/tool row is one line and expandable only when it has subcontent', () => {
  assert.match(feed, /h\('details', \{\s*className: `rtn-live-row/u)
  assert.match(feed, /h\('summary', \{ className: 'rtn-live-summary' \}/u)
  assert.match(feed, /h\('span', \{ className: 'rtn-live-text' \}, item\.summary/u)
  assert.match(feed, /item\.detail \? h\('span', \{ className: 'rtn-live-caret'/u)
  assert.match(feed, /if \(!item\.detail\) \{[\s\S]*?h\('div', \{ className: 'rtn-live-summary'/u)
  assert.match(starStyles, /\.rtn-app \.rtn-live-text \{[^}]*white-space: nowrap/u)
  assert.match(starStyles, /\.rtn-app \.rtn-live-text \{[^}]*text-overflow: ellipsis/u)
  assert.match(starStyles, /\.rtn-live-row\[open\] > \.rtn-live-summary \.rtn-live-caret/u)
  assert.match(starStyles, /\.rtn-app \.rtn-live-row > \.rtn-live-pre/u)
})

test('bottom task fold is collapsed by default and holds plan, assignments, rework and verdict', () => {
  assert.match(nativeApp, /const \[thinkingOpen, setThinkingOpen\] = useState\(false\)/u)
  assert.match(fold, /className: `rtn-thinking-panel rtn-live-task-fold\$\{open \? ' open' : ''\}`/u)
  assert.match(fold, /setThinkingOpen\(\(value\) => !value\)/u)
  assert.match(fold, /'任务拆解与分工'/u)
  for (const token of ['task.title', 'task.workerLabel', 'task.brief', 'task.acceptance', 'task.reassign', 'task.retry', 'task.feedback', 'task.verdict', 'task.error', '成员产出', '查看主管原始规划', 'project.planText']) {
    assert.ok(fold.includes(token), `fold must include ${token}`)
  }
  assert.match(fold, /tasks\.length\s*\n\s*\? taskRows/u)
})

test('answer text appends at model speed, and upward wheel immediately detaches follow', () => {
  assert.match(nativeApp, /project\.final\.text \+= event\.text\s*\n\s*paintStream\(\)/u)
  assert.match(nativeApp, /project\.final\.text \+= event\.text \|\| ''\s*\n\s*project\.phase = 'synthesizing'\s*\n\s*paintStream\(\)/u)
  // No per-character queue/sleep: paintStream only coalesces paints within 50ms.
  const paint = between(nativeApp, 'const paintStream = () => {', '// A panel remount must not orphan')
  assert.match(paint, /setTimeout\(\(\) => bump\(false\), 50\)/u)
  assert.ok(!/scroll|setInterval|typewriter|async|await/u.test(paint))
  // A wheel-up sets stick=false before any paint can scroll the transcript.
  assert.match(nativeApp, /onWheel: \(event\) => \{[\s\S]*?if \(event\.deltaY < 0\) \{[\s\S]*?stickRef\.current = false[\s\S]*?setStick\(false\)/u)
  assert.match(nativeApp, /const scrollIfStick = \(\) => \{\s*if \(stickRef\.current\) scrollBottom\(\)/u)
  assert.ok(!/scrollBottom|scrollTop/u.test(paint), 'streaming paints must not scroll')
  assert.match(client, /NATIVE_APP_URL = '\/roundtable-ai\/shared\/native-app\.js\?v=20261228-firstrun'/u)
})
