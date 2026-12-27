import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const app = await readFile(new URL('../app/public/native-app.js', import.meta.url), 'utf8')
const styles = await readFile(new URL('../app/public/star-hall.styles.js', import.meta.url), 'utf8')
const server = await readFile(new URL('../app/src/server.js', import.meta.url), 'utf8')

test('the composer stays editable during a project run and exposes a separate steer action plus stop', () => {
  assert.match(app, /const canSteer = runningNow && Boolean\(runningRound && runningRound\.project\)/)
  assert.match(app, /const steerActive = canSteer && !draft\.pending && booted && input\.trim\(\)\.length > 0/)
  assert.match(app, /disabled: !booted \|\| \(runningNow && !canSteer\)/)
  assert.match(app, /执行中可输入补充要求，Enter 追加；■ 停止本轮/)
  assert.match(app, /send-btn steer\$\{steerActive \? ' active' : ''\}/)
  assert.match(app, /aria-label': '追加要求'/)
  // The red stop button remains in the send slot and is still wired to requestStop.
  assert.match(app, /className: `send-btn stop\$\{stopping \? ' stopping' : ''\}`/)
  assert.match(app, /onClick: requestStop/)
  assert.match(app, /if \(sendActive \|\| steerActive\) sendQuestion\(\)/)
})

test('mid-run input posts to /api/runs/steer instead of starting a new round', () => {
  assert.match(app, /const postRunSteer = async \(runId, text\) =>/)
  assert.match(app, /fetch\(`\$\{apiBase\}\/api\/runs\/steer`/)
  assert.match(app, /const posted = await postRunSteer\(steerRunId, steerText\)/)
  assert.match(app, /if \(!runningRoundNow\.project\) return/)
  assert.match(app, /runningRoundNow\.content = runningRoundNow\.content/)
  assert.match(app, /runningRoundNow\.steering = \[/)
  assert.match(app, /setGuidanceNotice\(posted\.pending > 1/)
  assert.match(app, /if \(posted\.code === 'inactive'\)/)
  assert.match(app, /if \(posted\.code === 'full'\)/)
  // Guard the branch sits before the old "runsRef has activeId" early return.
  const branch = app.indexOf('const runningRoundNow = current ?')
  const early = app.indexOf('if (!booted || current?.id !== activeId || draft.pending || runsRef.current.has(activeId)) return')
  assert.ok(branch > 0 && early > branch, 'steering branch must run before the normal-send guards')
  // Stop is still an explicit, separate action; steering never calls abort.
  const postSteerAt = app.indexOf('const postRunSteer')
  const postAbortAt = app.indexOf('const postRunAbort')
  assert.ok(postSteerAt > postAbortAt)
  const steerBody = app.slice(postSteerAt, app.indexOf('/** One AbortController', postSteerAt))
  assert.doesNotMatch(steerBody, /api\/runs\/abort/)
})

test('the guidance confirmation is cleared when the run ends or a new round starts', () => {
  assert.match(app, /const \[guidanceNotice, setGuidanceNotice\] = useState\(''\)/)
  assert.match(app, /rtn-steer-note/)
  assert.match(app, /setGuidanceNotice\(''\)/)
  assert.match(styles, /\.rtn-app \.rtn-legacy-ui \.rtn-steer-note \{/)
})

test('the host exposes the steering route and the UI can explain terminal states', () => {
  assert.match(server, /pathname === '\/api\/runs\/steer'/)
  assert.match(server, /capabilities: \['harness-tools', 'steering'\]/)
  assert.match(app, /本轮已结束，无法追加/)
  assert.match(app, /补充要求最多 2000 字/)
  assert.match(app, /执行中插话只支持文字/)
})

test('steering UI does not reintroduce the old custom preview drawer', () => {
  assert.doesNotMatch(app, /rtn-artifact-backdrop|artifactScope|artifactLinksOpen/)
  assert.match(app, /openNativeFile/)
})
