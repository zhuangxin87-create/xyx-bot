// UI 重做（0.16.0）：紫色高级感，视频四步。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const page = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')

test('① 8px 栅格：模块间距统一 16，内边距成倍数', () => {
  assert.match(page, /--sp:8px;--gap:16px/)
  assert.match(page, /\.grid3,\.grid2\{gap:16px\}/)
  assert.match(page, /\.panel\{border-radius:8px;padding:24px;margin-bottom:16px\}/)
})

test('② 降噪：单一产品主色、去冗余描边、胶囊圆角缩小', () => {
  assert.match(page, /--primary:#7C6CF0/)
  assert.match(page, /\.glass\{background:var\(--surface\);border:none/)
  assert.match(page, /button\.btn\{border:none[^}]*border-radius:999px/)
  assert.match(page, /\.nav\{background:var\(--surface\);border-radius:999px/)
  // 伙伴卡统一深紫灰，幸运心保留
  assert.match(page, /\.card\{border-radius:16px;padding:16px;box-shadow:none/)
  assert.match(page, /background:#0A0A0A/)
  assert.doesNotMatch(page, /#C85A7E|#FF5CA8|#F43F8E/i)
  assert.match(page, /幸运心/)
})

test('③ 图标图表：无 emoji，坞栏单色线性图标，图表单主色+灰阶', () => {
  assert.equal(/[\u{1F000}-\u{1FAFF}]/u.test(page), false)
  assert.match(page, /data-tab="dialogs"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"/)
  assert.match(page, /DONUT_COLORS = \['#7C6CF0', '#A99BFF', '#9AA0AE'/)
})

test('④ 字体文案：真实业务文案，数字等宽', () => {
  assert.match(page, /一支 AI 团队/)
  assert.doesNotMatch(page, /温暖你的生意/)
  assert.match(page, /font-variant-numeric:tabular-nums/)
  assert.match(page, /ui-monospace/)
})
