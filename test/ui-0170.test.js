// 吉祥物换装（0.17.0）：奶油毛绒小精灵+紫色幸运星芽替换小心，紫色系统不变。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const page = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')

test('吉祥物资产存在且已嵌入 UI', () => {
  assert.equal(existsSync(new URL('../src/host/mascot.png', import.meta.url)), true)
  assert.match(page, /MASCOT_SRC = 'data:image\/png;base64,/)
  assert.match(page, /class="mascot-img"/)
  assert.match(page, /幸运星芽吉祥物/)
})

test('小心形象已移除，紫色单主色保留', () => {
  assert.doesNotMatch(page, /heart-svg|HEART_D/)
  assert.match(page, /--primary:#7C6CF0/)
  assert.match(page, /background:#0A0A0A/)
})
