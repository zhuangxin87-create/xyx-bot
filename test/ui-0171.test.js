// 派活错误就地显示（0.17.1）：错误原因直接进派活弹窗，不再指向被遮住的上方 errbox。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')

test('派活弹窗内有错误区，旧的“看上方错误提示”已删除', () => {
  assert.match(page, /id="sheet-err"/)
  assert.match(page, /function showSheetErr\(/)
  assert.match(page, /function humanizeDispatchErr\(/)
  assert.doesNotMatch(page, /没派成，看上方错误提示/)
})

test('派活请求走 inline 错误，刷新不清空弹窗错误', () => {
  assert.match(page, /call\('POST', '\/bots\/talk', \{ botId: sheetBotId, text: text\}, \{ inline: true \}\)/)
  assert.match(page, /refresh\(\{ inline: true \}\)/)
  assert.match(page, /没派成，原因在下面/)
})

test('模型/Key 类失败给可操作提示', () => {
  assert.match(page, /DSH 设置 → Models/)
  assert.match(page, /去模型页检查/)
  assert.match(page, /Key 只填本地，不要发聊天里/)
})
