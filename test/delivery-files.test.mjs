import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

import { collectDeliverableFiles } from '../app/public/links.js'

const ROOTS = {
  workspace: 'C:\\Users\\Administrator\\.dsh\\profiles\\desktop',
  sessionWorkspace: 'C:\\Users\\Administrator\\.dsh\\profiles\\desktop\\roundtable\\s_live',
  sessionId: 's_live',
}

test('a failed/unaccepted xlsx task does not become a deliverable card just because final text links it', () => {
  const files = collectDeliverableFiles({
    finalText: '已交付：`服装出口与国内市场_两页版.pptx`。未完成项：`服装出口与国内零售_数据说明.xlsx`。',
    taskTexts: ['交付物：服装出口与国内市场_两页版.pptx（工作区根目录）。'],
    rejectedTaskTexts: ['结论：已生成 服装出口与国内零售_数据说明.xlsx（工作区根目录）。'],
  }, ROOTS)
  assert.deepEqual(files.map((file) => file.name), ['服装出口与国内市场_两页版.pptx'])
  assert.equal(files.some((file) => file.extension === 'xlsx'), false)
})

test('a rejected file alone produces no deliverable cards and an accepted basename wins a collision', () => {
  const onlyRejected = collectDeliverableFiles({
    finalText: '未完成项：[数据说明](服装出口与国内零售_数据说明.xlsx)。',
    taskTexts: [],
    rejectedTaskTexts: ['output/服装出口与国内零售_数据说明.xlsx'],
  }, ROOTS)
  assert.equal(onlyRejected.length, 0)

  const collision = collectDeliverableFiles({
    finalText: '已交付 report.pptx。',
    taskTexts: ['output/report.pptx'],
    rejectedTaskTexts: ['draft/report.pptx'],
  }, ROOTS)
  assert.deepEqual(collision.map((file) => file.resolved.path), ['output/report.pptx'])
})

test('roundDeliverables passes unaccepted task texts as rejected, so failed xlsx links never get cards', async () => {
  const app = await readFile(new URL('../app/public/native-app.js', import.meta.url), 'utf8')
  assert.match(app, /const rejectedTaskTexts = \(project\.tasks \|\| \[\]\)/)
  assert.match(app, /task\.status === 'done' && task\.verdict && task\.verdict\.pass !== false/)
  assert.match(app, /taskTexts: passedTaskTexts,\s*rejectedTaskTexts,/)
})
