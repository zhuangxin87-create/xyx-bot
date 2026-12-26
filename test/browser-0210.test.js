// 浏览器操作 v1（0.21.0）：闸门逻辑、报错分类、动作日志、
// 未连接提示；本机有 Chromium 时真跑 CDP 全链路（打开/读/填/
// 安全点击/敏感点击待确认/批准执行/截图/黑名单/密码框拒绝）。
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { createApiHandler } from '../src/host/channel.js'
import {
  classifyClick, domainBlocked, detectBrowser, humanizeBrowserError, BROWSER_ROLES,
} from '../src/host/browser.js'
import { assertBrowserRole } from '../src/host/browser-tools.js'

const HEADLESS = join(homedir(), '.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
const hasBrowser = existsSync(HEADLESS) || Boolean(detectBrowser())

function harness(t, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-browser-'))
  const runtime = createRuntime(
    { logger: { info() {} }, reflect: { get: () => null } },
    {
      dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true },
      browser: { executablePath: existsSync(HEADLESS) ? HEADLESS : undefined, headless: true, port: 19331 },
      ...config,
    },
  )
  t.after(async () => {
    try { await runtime.browser.disconnect() } catch {}
    try { runtime.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, runtime }
}

test('browser: 闸门分类——发送/付款/删除/submit 敏感，普通按钮免确认', () => {
  for (const text of ['发送', '提交订单', '立即付款', '删除', '发布', '确认订单', 'Pay now', 'Delete']) {
    assert.equal(classifyClick({ text }).sensitive, true, text)
  }
  assert.equal(classifyClick({ text: '确定', type: 'submit' }).sensitive, true)
  for (const text of ['下一页', '查看详情', '搜索', '展开']) {
    assert.equal(classifyClick({ text }).sensitive, false, text)
  }
})

test('browser: 域名黑名单与报错人话分类', () => {
  assert.equal(domainBlocked('https://pay.example.com/x', ['example.com']), true)
  assert.equal(domainBlocked('https://example.com.evil.com/', ['example.com']), false)
  assert.match(humanizeBrowserError(new Error('浏览器未连接')), /浏览器.*盒点连接/)
  assert.match(humanizeBrowserError(new Error('动作超时')), /没在时限内回应/)
  assert.match(humanizeBrowserError(new Error('EADDRINUSE')), /端口被占/)
})

test('browser: 未连接时派活明说先连接；岗位名单外拒绝', async (t) => {
  const { runtime } = harness(t)
  assert.equal(runtime.userSide.browserStatus().connected, false)
  await assert.rejects(() => runtime.userSide.browserAction({ action: 'open', url: 'https://example.com' }), /未连接/)
  assert.ok(BROWSER_ROLES.includes('brand-strategy') && BROWSER_ROLES.includes('chief'))
  const finance = runtime.listBots().find((b) => b.role === 'finance')
  assert.throws(
    () => assertBrowserRole(runtime.state, { agent: { id: finance.sessionId ?? 'x' } }),
    /只对队长|不在名单|no Bot|属于/,
  )
})

test('browser: API 路由状态/黑名单/确认卡不存在时人话报错', async (t) => {
  const { runtime } = harness(t)
  const api = createApiHandler({ userSide: runtime.userSide, state: runtime.panelState })
  const st = await api({ method: 'GET', path: '/browser/status' })
  assert.equal(st.body.result.connected, false)
  const bl = await api({ method: 'POST', path: '/browser/blocked-domains', body: { domains: 'pay.example.com, bank.test' } })
  assert.deepEqual(bl.body.result.blockedDomains, ['pay.example.com', 'bank.test'])
  const bad = await api({ method: 'POST', path: '/browser/approve', body: { id: 'nope' } })
  assert.equal(bad.body.ok, false)
  assert.match(bad.body.error.message, /确认卡不存在/)
})

test('browser: CDP 真跑——打开/读/填/安全点/敏感待确认/批准/截图/黑名单/密码拒绝', { skip: !hasBrowser }, async (t) => {
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(`<!DOCTYPE html><title>测试店后台</title>
      <h1>竞品价格表</h1><p id="out">初始</p>
      <input placeholder="搜索商品"><input type="password" placeholder="密码">
      <button onclick="document.getElementById('out').textContent='已翻页'">下一页</button>
      <button onclick="document.getElementById('out').textContent='已发送'">发送</button>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${server.address().port}/`

  const { runtime } = harness(t)
  const chief = runtime.listBots().find((b) => b.role === 'chief')
  const dlg = runtime.userSide.createDialog({ title: '浏览器测试', botId: chief.id })
  const meta = { dialogId: dlg.id }

  const snap = await runtime.userSide.browserConnect({})
  assert.equal(snap.connected, true)

  const opened = await runtime.userSide.browserAction({ action: 'open', url, ...meta })
  assert.match(opened.title, /测试店后台/)
  const read = await runtime.userSide.browserAction({ action: 'read', ...meta })
  assert.match(read.text, /竞品价格表/)

  await runtime.userSide.browserAction({ action: 'fill', label: '搜索商品', value: '黄精茶', ...meta })
  await assert.rejects(
    () => runtime.userSide.browserAction({ action: 'fill', label: '密码', value: 'x', ...meta }),
    /不碰密码/,
  )

  const safe = await runtime.userSide.browserAction({ action: 'click', text: '下一页', ...meta })
  assert.equal(safe.needsConfirmation, undefined)
  assert.match((await runtime.userSide.browserAction({ action: 'read', ...meta })).text, /已翻页/)

  const gated = await runtime.userSide.browserAction({ action: 'click', text: '发送', ...meta })
  assert.equal(gated.needsConfirmation, true, '敏感点击只生成确认卡')
  assert.match((await runtime.userSide.browserAction({ action: 'read', ...meta })).text, /已翻页/, '确认前没真点')
  assert.equal(runtime.userSide.browserStatus().pending.length, 1)

  await runtime.userSide.browserApprove(gated.pending.id)
  assert.match((await runtime.userSide.browserAction({ action: 'read', ...meta })).text, /已发送/, '批准后才执行')

  const shot = await runtime.userSide.browserAction({ action: 'screenshot', ...meta })
  assert.ok(shot.size > 1000 && shot.downloadPath.includes('browser-'))

  runtime.userSide.browserSetBlockedDomains(['127.0.0.1'])
  await assert.rejects(() => runtime.userSide.browserAction({ action: 'open', url, ...meta }), /黑名单/)

  // 动作日志回对话框：打开/截图/待确认都看得见
  const dialog = runtime.userSide.getDialog(dlg.id)
  const texts = dialog.messages.map((m) => m.text).join('\n')
  assert.match(texts, /打开 测试店后台/)
  assert.match(texts, /待确认：点「发送」/)
  assert.ok(dialog.messages.some((m) => m.attachment?.name?.startsWith('browser-')), '截图作附件回对话框')
  assert.ok(runtime.userSide.browserStatus().log.length >= 6)
})
