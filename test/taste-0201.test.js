// 审美档案（0.20.1）：存一次品牌审美，设计/内容岗派活自动带上，
// 对话框可见提示；非设计岗不注入；模板一键启用；本地持久化。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { createApiHandler } from '../src/host/channel.js'
import { TASTE_TEMPLATES } from '../src/host/taste.js'

function mockHost(seen) {
  return {
    logger: { info() {} },
    reflect: {
      get(name) {
        if (name === 'agentDefaultModel') {
          return { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) }
        }
        return null
      },
    },
    agentLoop: {
      async create() {
        const events = []
        return {
          status: 'idle',
          session: { snapshotEvents: () => events },
          send(message) {
            const text = message.content.map((b) => b.text ?? '').join('')
            seen.push(text)
            events.push({ type: 'user/message', seq: events.length, data: { content: [{ type: 'text', text }] } })
            events.push({
              type: 'assistant/message', seq: events.length,
              data: { message: { content: [{ type: 'text', text: '收到。' }] } },
            })
          },
          async whenIdle() {},
        }
      },
    },
  }
}

function harness(t, seen = []) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-taste-'))
  const runtime = createRuntime(mockHost(seen), {
    dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true },
  })
  t.after(() => { try { runtime.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  return { dir, runtime, seen }
}

test('taste: 空状态无档案、无注入；模板两套可一键启用且不重复堆', (t) => {
  const { runtime } = harness(t)
  const snap = runtime.userSide.tasteSnapshot()
  assert.equal(snap.profiles.length, 0)
  assert.equal(snap.active, null)
  assert.equal(snap.templates.length, 2)
  assert.match(snap.templates[0].name, /深棕亮金/)
  assert.match(snap.templates[1].name, /紫色深灰黑/)
  const designer = runtime.listBots().find((b) => b.role === 'designer')
  assert.equal(runtime.taste.injectionFor(designer), null, '没启用前不注入')

  const on = runtime.userSide.tasteEnableTemplate(TASTE_TEMPLATES[0].id)
  assert.equal(on.profiles.length, 1)
  assert.equal(on.active.name, TASTE_TEMPLATES[0].name)
  const again = runtime.userSide.tasteEnableTemplate(TASTE_TEMPLATES[0].id)
  assert.equal(again.profiles.length, 1, '同模板重复启用不堆档案')
})

test('taste: 自建/编辑/切换/删除，名字必填原地报错', (t) => {
  const { runtime } = harness(t)
  assert.throws(() => runtime.userSide.tasteSave({ primary: '红' }), /先起个名字/)
  const a = runtime.userSide.tasteSave({ name: '我的品牌套', primary: '深棕 #3B2A20', dislikes: '黑底荧光绿' })
  assert.equal(a.active.name, '我的品牌套', '第一套存下即生效')
  const id = a.active.id
  const b = runtime.userSide.tasteSave({ id, name: '我的品牌套 v2', primary: '深棕 #3B2A20', likes: '米白底' })
  assert.equal(b.profiles.length, 1)
  assert.equal(b.active.name, '我的品牌套 v2')
  const c = runtime.userSide.tasteSave({ name: '活动套', primary: '红 #C0392B' })
  assert.equal(c.active.name, '我的品牌套 v2', '已有生效套不被新套抢')
  const switched = runtime.userSide.tasteSetActive(c.profiles.find((p) => p.name === '活动套').id)
  assert.equal(switched.active.name, '活动套')
  const off = runtime.userSide.tasteSetActive(null)
  assert.equal(off.active, null)
  const del = runtime.userSide.tasteDelete(switched.active.id)
  assert.equal(del.profiles.length, 1)
  assert.throws(() => runtime.userSide.tasteDelete('nope'), /找不到要删的审美档案/)
})

test('taste: 派活注入设计岗且对话框可见，非设计岗不注入', async (t) => {
  const seen = []
  const { runtime } = harness(t, seen)
  runtime.userSide.tasteEnableTemplate(TASTE_TEMPLATES[0].id)
  const designer = runtime.listBots().find((b) => b.role === 'designer')
  const finance = runtime.listBots().find((b) => b.role === 'finance')

  const r1 = await runtime.userSide.talkToBot(designer.id, '出个封面方案')
  assert.match(r1.tasteProfile, /深棕亮金/)
  assert.ok(seen.at(-1).includes('【审美档案'), '注入块进了任务上下文')
  assert.ok(seen.at(-1).includes('深棕 #3B2A20'))
  assert.ok(seen.at(-1).includes('不要：'), '不要什么也带上')
  const dlg1 = runtime.userSide.getDialog(r1.dialogId)
  assert.ok(dlg1.messages.some((m) => m.role === 'system' && m.text.includes('已带审美档案')), '对话框可见提示')

  const r2 = await runtime.userSide.talkToBot(finance.id, '算一下毛利')
  assert.equal(r2.tasteProfile, null)
  assert.ok(!seen.at(-1).includes('【审美档案'), '财务岗不注入省 token')
})

test('taste: 对话框续聊注入 + API 路由 + 重启持久化', async (t) => {
  const seen = []
  const { dir, runtime } = harness(t, seen)
  const api = createApiHandler({ userSide: runtime.userSide, state: runtime.panelState })
  const saved = await api({ method: 'POST', path: '/taste/template', body: { templateId: TASTE_TEMPLATES[1].id } })
  assert.equal(saved.status, 200)
  assert.match(saved.body.result.active.name, /紫色深灰黑/)
  const got = await api({ method: 'GET', path: '/taste' })
  assert.equal(got.body.result.profiles.length, 1)
  const bad = await api({ method: 'POST', path: '/taste/save', body: {} })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error.message, /先起个名字/)

  const media = runtime.listBots().find((b) => b.role === 'media-ops')
  const dlg = runtime.userSide.createDialog({ title: '选题', botId: media.id })
  await runtime.userSide.sendDialogMessage(dlg.id, '给三个选题')
  assert.ok(seen.at(-1).includes('紫色 #7C6CF0'), '续聊也带审美')
  assert.ok(runtime.userSide.getDialog(dlg.id).messages
    .some((m) => m.role === 'system' && m.text.includes('已带审美档案')))

  runtime.close()
  const runtime2 = createRuntime(mockHost([]), { dataDir: dir, ensureMainBot: true })
  t.after(() => { try { runtime2.close() } catch {} })
  assert.match(runtime2.userSide.tasteSnapshot().active.name, /紫色深灰黑/, '重启后档案还在')
})

test('taste: 对话页入口/空状态/编辑抽屉在页面里', () => {
  const chat = readFileSync(new URL('../src/host/chat-page.html', import.meta.url), 'utf8')
  assert.match(chat, /id="tasteBox"/)
  assert.match(chat, /还没设审美/)
  assert.match(chat, /设审美档案/)
  assert.match(chat, /id="tasteDrawer"/)
  assert.match(chat, /示例模板（一键启用/)
  assert.match(chat, /\/taste\/save/)
  assert.match(chat, /XYX 0\.20\.1 错误/)
})
