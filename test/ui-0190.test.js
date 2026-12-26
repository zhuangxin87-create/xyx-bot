// 0.19.0 借鉴 Werk 操作体验：汇总条/任务总览/模板卡/错误持久/提醒/本地搜索/快捷键。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const chat = readFileSync(new URL('../src/host/chat-page.html', import.meta.url), 'utf8')
const panel = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('等你确认汇总条与后台任务总览', () => {
  assert.match(chat, /id="attentionBtn"/)
  assert.match(chat, /件事等你确认，点我逐个处理/)
  assert.match(chat, /id="taskOverview"/)
  assert.match(chat, /后台任务/)
  assert.match(chat, /function nextWaiting\(\)/)
})

test('首派活模板卡点选填框', () => {
  assert.match(chat, /data-tpl=/)
  assert.match(chat, /私域今日跟进清单/)
  assert.match(chat, /直播话术合规自查/)
  assert.match(chat, /竞品直播间拆解/)
})

test('失败人话分类、刷新不消失、可复制', () => {
  assert.match(chat, /function humanizeErr\(/)
  assert.match(chat, /模型 Key 没填对或没被接受/)
  assert.match(chat, /xyx-last-error/)
  assert.match(chat, /function restoreErr\(\)/)
  assert.match(chat, /复制错误/)
  // 切对话框不再清掉错误
  assert.doesNotMatch(chat, /currentId=id;clearErr\(\)/)
})

test('提醒入口与本地全文搜索接线', () => {
  assert.match(chat, /\/reminders\/create/)
  assert.match(chat, /\/search\/local/)
  assert.match(chat, /本地搜索/)
})

test('快捷键 Ctrl+K/N/J', () => {
  assert.match(chat, /k==='k'/)
  assert.match(chat, /k==='n'/)
  assert.match(chat, /k==='j'/)
})

test('主面板进度徽标与对话界面入口', () => {
  assert.match(panel, /dlg-progress/)
  assert.match(panel, /href="\/xyx-team\/chat"/)
})

test('版本号 0.20.1 与开源门面文件在包内', () => {
  assert.equal(pkg.version, '0.20.1')
  assert.ok(pkg.files.includes('CHANGELOG.md'))
  assert.ok(pkg.files.includes('docs/capabilities-0.20.1.md'))
})
