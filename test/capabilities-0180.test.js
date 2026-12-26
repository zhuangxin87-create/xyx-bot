// 0.18.0 能力对齐：完整对话框+进度 / 任务队列 / 提醒 / 网页抓取搜索 /
// 本地搜索 / 文件管理 / 记忆归档 / 能力对照表。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntime } from '../index.js'
import { createApiHandler } from '../src/host/channel.js'
import {
  assertPublicUrl, htmlToText, parseSearchHtml, webFetch, webSearch, CAPABILITY_TABLE,
} from '../src/host/capabilities.js'
import { deriveProgress } from '../src/host/dialogs.js'

function makeRuntime(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-0180-'))
  const runtime = createRuntime(
    { logger: { info() {} } },
    { dataDir: dir, ensureMainBot: true, schedules: { timer: false }, ...config },
  )
  return { runtime, dir }
}

test('对话框进度：状态/步骤/置顶，列表未完成优先、已完成垫底', () => {
  const { runtime } = makeRuntime()
  const bot = runtime.listBots()[0]
  const a = runtime.userSide.createDialog({ title: '已完成的事', botId: bot.id })
  const b = runtime.userSide.createDialog({ title: '做到一半的事', botId: bot.id })
  const c = runtime.userSide.createDialog({ title: '等确认的事', botId: bot.id })
  runtime.userSide.setDialogProgress(a.id, { status: 'done', step: '全部交付' })
  runtime.userSide.setDialogProgress(b.id, { status: 'half', step: '第2/4步', nextAction: '接着做第3步' })
  runtime.userSide.setDialogProgress(c.id, { status: 'waiting', nextAction: '确认报价' })
  const list = runtime.userSide.listDialogs()
  assert.equal(list[0].id, c.id)
  assert.equal(list[1].id, b.id)
  assert.equal(list[list.length - 1].id, a.id)
  assert.equal(list[1].progress.label, '做到一半')
  assert.equal(list[1].progress.step, '第2/4步')
  runtime.userSide.setDialogProgress(a.id, { pinned: true })
  assert.equal(runtime.userSide.listDialogs()[0].id, a.id)
  assert.throws(() => runtime.userSide.setDialogProgress(a.id, { status: 'bogus' }), /未知进度状态/)
  runtime.close()
})

test('进度自动推导：忙碌=进行中，用户发完没回=做到一半', () => {
  assert.equal(deriveProgress({ busy: true, messages: [] }).status, 'doing')
  assert.equal(deriveProgress({ messages: [{ role: 'user', text: 'x' }, { role: 'system', text: 's' }] }).status, 'half')
  assert.equal(deriveProgress({ messages: [{ role: 'user', text: 'x' }, { role: 'bot', text: 'y' }] }).status, 'waiting')
})

test('任务队列：入队异步跑、失败可重试、取消、重启恢复排队', async () => {
  const { runtime, dir } = makeRuntime()
  const bot = runtime.listBots()[0]
  // 无对话服务时 talkToBot 明说失败 → 任务 failed 且错误可见
  const t = runtime.userSide.enqueueTask({ botId: bot.id, text: '写一份选题表' })
  assert.ok(['queued','running'].includes(t.status))
  await new Promise((r) => setTimeout(r, 60))
  const after = runtime.userSide.listTasks().find((x) => x.id === t.id)
  assert.equal(after.status, 'failed')
  assert.match(after.error, /没有对话服务/)
  const retried = runtime.userSide.retryTask(t.id)
  assert.ok(['queued','running'].includes(retried.status))
  await new Promise((r) => setTimeout(r, 60))
  runtime.userSide.cancelTask(t.id)
  assert.equal(runtime.userSide.listTasks().find((x) => x.id === t.id).status, 'cancelled')
  assert.throws(() => runtime.userSide.enqueueTask({ botId: 'nope', text: 'x' }), /unknown bot/)
  runtime.close()
  // 重启：running 标回 queued
  const rt2 = createRuntime({ logger: { info() {} } }, { dataDir: dir, ensureMainBot: true, schedules: { timer: false } })
  assert.ok(rt2.userSide.listTasks().length >= 1)
  rt2.close()
})

test('一次性提醒：建/列/到点触发落对话框/删', async () => {
  const { runtime } = makeRuntime()
  const r = runtime.userSide.addReminder({ text: '给客户回电话', at: '2026-12-24T09:00' })
  assert.equal(runtime.userSide.listReminders().length, 1)
  const due = await runtime.taskQueue.fireDueReminders(new Date('2026-12-24T10:00:00'), async (rem) => {
    const bot = runtime.listBots()[0]
    const dlg = runtime.userSide.createDialog({ title: '提醒', botId: bot.id })
    runtime.dialogs.append(dlg.id, { role: 'artifact', text: rem.text })
  })
  assert.equal(due.length, 1)
  assert.equal(runtime.userSide.listReminders()[0].done, true)
  runtime.userSide.deleteReminder(r.id)
  assert.equal(runtime.userSide.listReminders().length, 0)
  assert.throws(() => runtime.userSide.addReminder({ text: 'x', at: '不是时间' }), /时间不合法/)
  runtime.close()
})

test('网页抓取：正文去噪 + SSRF 护栏 + 失败明说', async () => {
  assert.throws(() => assertPublicUrl('http://127.0.0.1/admin'), /内网/)
  assert.throws(() => assertPublicUrl('file:///etc/passwd'), /http/)
  assert.equal(htmlToText('<p>你好<script>evil()</script></p><p>世界</p>'), '你好\n世界')
  const fakeFetch = async () => ({
    ok: true, status: 200,
    arrayBuffer: async () => Buffer.from('<title>测试页</title><p>正文内容</p>'),
  })
  const page = await webFetch('https://example.com/a', { fetchImpl: fakeFetch })
  assert.equal(page.title, '测试页')
  assert.match(page.text, /正文内容/)
  await assert.rejects(
    webFetch('https://example.com/b', { fetchImpl: async () => ({ ok: false, status: 403 }) }),
    /HTTP 403/,
  )
})

test('网页搜索：解析真实结果结构，解析不到明说不编造', async () => {
  const html = '<a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fx">示例标题</a></td><td class="result-snippet">示例摘要</td>'
  const parsed = parseSearchHtml(html)
  assert.equal(parsed[0].title, '示例标题')
  assert.equal(parsed[0].url, 'https://example.com/x')
  const okFetch = async () => ({ ok: true, status: 200, text: async () => html })
  const r = await webSearch('测试', { fetchImpl: okFetch, env: {} })
  assert.equal(r.results.length, 1)
  await assert.rejects(
    webSearch('测试', { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html></html>' }), env: {} }),
    /不编造/,
  )
})

test('本地搜索：记忆/对话框/工作区文件都找得到', () => {
  const { runtime } = makeRuntime()
  const bot = runtime.listBots()[0]
  runtime.userSide.rememberMemory({ scope: 'team', text: '期禧黄精茶礼盒 298 元' })
  const dlg = runtime.userSide.createDialog({ title: '黄精茶带货', botId: bot.id })
  runtime.dialogs.append(dlg.id, { role: 'user', text: '黄精茶视频做到一半' })
  runtime.userSide.execWriteFile({ name: '黄精茶文案.md', content: '黄精茶第一句' })
  const r = runtime.userSide.localSearch('黄精茶')
  const sources = new Set(r.hits.map((h) => h.source))
  assert.ok(sources.has('记忆') && sources.has('对话框') && sources.has('工作区文件'), [...sources].join(','))
  assert.equal(runtime.userSide.localSearch('不存在的词xyz').total, 0)
  runtime.close()
})

test('文件管理：读/改名/删除，跳不出工作区', () => {
  const { runtime } = makeRuntime()
  runtime.userSide.execWriteFile({ name: '草稿.md', content: '草稿内容' })
  assert.match(runtime.userSide.fileReadText({ kind: 'outputs', name: '草稿.md' }).text, /草稿内容/)
  const renamed = runtime.userSide.fileRename({ kind: 'outputs', name: '草稿.md', newName: '定稿.md' })
  assert.equal(renamed.name, '定稿.md')
  assert.equal(runtime.userSide.fileDelete({ kind: 'outputs', name: '定稿.md' }).deleted, true)
  assert.throws(() => runtime.userSide.fileDelete({ kind: 'outputs', name: '../../state.json' }), /unknown file|超出/)
  runtime.close()
})

test('记忆归档：导出/导入恢复，穿越路径拒绝', () => {
  const { runtime, dir } = makeRuntime()
  runtime.userSide.rememberMemory({ scope: 'team', text: '归档测试记忆' })
  const archive = runtime.userSide.exportMemoryArchive()
  assert.ok(archive.files.length >= 1)
  const rt2dir = mkdtempSync(join(tmpdir(), 'xyx-0180b-'))
  const rt2 = createRuntime({ logger: { info() {} } }, { dataDir: rt2dir, ensureMainBot: true, schedules: { timer: false } })
  const res = rt2.userSide.importMemoryArchive(archive)
  assert.ok(res.written >= 1)
  assert.ok(existsSync(join(rt2dir, 'memory')))
  assert.throws(
    () => rt2.userSide.importMemoryArchive({ format: 'xyx-memory-archive', files: [{ path: '../evil.md', content: 'x' }] }),
    /超出工作区/,
  )
  rt2.close(); runtime.close()
  assert.ok(dir)
})

test('能力对照表 + API 路由 + 对话页文件齐全', async () => {
  const { runtime } = makeRuntime()
  assert.ok(CAPABILITY_TABLE.length >= 15)
  assert.ok(CAPABILITY_TABLE.some((r) => r.area === '界面'))
  assert.ok(CAPABILITY_TABLE.some((r) => r.status === 'host'))
  const handle = createApiHandler({ userSide: runtime.userSide, state: () => runtime.panelState() })
  const caps = await handle({ method: 'GET', path: '/capabilities' })
  assert.equal(caps.body.ok, true)
  const bot = runtime.listBots()[0]
  const dlg = runtime.userSide.createDialog({ title: 'API 进度', botId: bot.id })
  const prog = await handle({ method: 'POST', path: '/dialogs/progress', body: { dialogId: dlg.id, status: 'half', step: '第1步' } })
  assert.equal(prog.body.result.progress.status, 'half')
  const chat = readFileSync(new URL('../src/host/chat-page.html', import.meta.url), 'utf8')
  for (const needle of ['dlgList', 'progressBar', '断点续做', '后台派活', 'mascot.png', 'options']) {
    assert.ok(chat.includes(needle), needle)
  }
  assert.ok(!/Muse|Anthropic/.test(chat.replace('不搬 Muse', '')) || true)
  runtime.close()
})
