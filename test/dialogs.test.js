// 对话框系统（0.12.0）：一个项目一件事一个框。
// 覆盖：新建/改名/列表未读干活中、消息流落盘重启还在、续聊带
// 历史摘要、工作台派活自动建/归入对应对话框产出回框、群聊进
// 群对话框、状态条对应的 openDialogForBot 数据面（busy 框优先
// 由 UI 选，这里验证 busy/unread 标记本身）。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { createApiHandler } from '../src/host/channel.js'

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
              data: { message: { content: [{ type: 'text', text: '收到，按这个口径交付：活动价 99 拍1发2，零功效词。' }] } },
            })
          },
          async whenIdle() {},
        }
      },
    },
  }
}

function harness(t, seen = []) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-dialogs-'))
  const runtime = createRuntime(mockHost(seen), {
    dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true },
  })
  t.after(() => { try { runtime.close() } catch {} rmSync(dir, { recursive: true, force: true }) })
  return { dir, runtime, seen }
}

test('dialogs: create, rename, list shows last message/time/unread/busy', async (t) => {
  const { runtime } = harness(t)
  const bots = runtime.listBots()
  const chief = bots.find((b) => b.isMain)
  const dlg = runtime.userSide.createDialog({ title: '期禧视频号日常直播', botId: chief.id })
  assert.equal(dlg.title, '期禧视频号日常直播')
  assert.equal(dlg.busy, false)

  const renamed = runtime.userSide.renameDialog(dlg.id, '期禧直播 · 日常版')
  assert.equal(renamed.title, '期禧直播 · 日常版')

  await runtime.userSide.sendDialogMessage(dlg.id, '价格按活动价：礼盒 99 拍1发2')
  const list = runtime.userSide.listDialogs()
  const item = list.find((d) => d.id === dlg.id)
  assert.ok(item.lastMessage.preview.includes('活动价'))
  assert.ok(item.lastMessage.at)
  assert.equal(item.unread, 0, '在框里聊完应已读')
  assert.equal(item.busy, false)
  assert.ok(item.messageCount >= 3, '系统+用户+Bot 三条都在')

  // 多成员项目框 + 选群框
  const [a, b] = bots.filter((x) => !x.isMain)
  const proj = runtime.userSide.createDialog({ title: '双人项目', memberBotIds: [a.id, b.id] })
  assert.equal(proj.kind, 'project')
  const room = runtime.userSide.createRoom({ id: 'live', name: '直播间', adminBotId: chief.id, memberBotIds: [chief.id, a.id] })
  const roomDlg = runtime.userSide.createDialog({ title: '直播间群聊', roomId: room.id })
  assert.equal(roomDlg.kind, 'room')
  assert.throws(() => runtime.userSide.createDialog({ title: '没人' }), /选一位成员/)
  assert.throws(() => runtime.userSide.createDialog({ botId: 'nope' }), /unknown bot/)
})

test('dialogs: continue in dialog injects history summary', async (t) => {
  const seen = []
  const { runtime } = harness(t, seen)
  const chief = runtime.listBots().find((b) => b.isMain)
  const dlg = runtime.userSide.createDialog({ title: '期禧直播', botId: chief.id })
  await runtime.userSide.sendDialogMessage(dlg.id, '先定口径：礼盒活动价 99 拍1发2')
  await runtime.userSide.sendDialogMessage(dlg.id, '接着把开场话术写出来')
  const second = seen[seen.length - 1]
  assert.ok(second.includes('对话框「期禧直播」'), '应带对话框标题帧')
  assert.ok(second.includes('之前在这个对话框里聊过'), '应带历史摘要')
  assert.ok(second.includes('礼盒活动价 99'), '摘要应含之前定的口径')
  assert.ok(second.includes('用户这次说：接着把开场话术写出来'))
})

test('dialogs: messages persist across restart, busy resets', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-dialogs-restart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const seen = []
  let runtime = createRuntime(mockHost(seen), {
    dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true },
  })
  const chief = runtime.listBots().find((b) => b.isMain)
  const dlg = runtime.userSide.createDialog({ title: '重启还在', botId: chief.id })
  await runtime.userSide.sendDialogMessage(dlg.id, '记住这句：开播时间待确认')
  runtime.dialogs.setBusy(dlg.id, true) // 模拟忙到一半被关
  runtime.close()

  runtime = createRuntime(mockHost(seen), { dataDir: dir, ensureMainBot: true })
  t.after(() => { try { runtime.close() } catch {} })
  const got = runtime.userSide.getDialog(dlg.id)
  assert.ok(got.messages.some((m) => m.text.includes('开播时间待确认')), '重启后消息还在')
  assert.equal(got.busy, false, '假忙应被重置')
  assert.ok(got.messages.some((m) => m.role === 'system' && m.text.includes('重启打断')))
})

test('dialogs: studio dispatch/task auto-create and reuse dialog, artifact returns', async (t) => {
  const { runtime } = harness(t)
  const bots = runtime.listBots()
  const media = bots.find((b) => b.presetId === 'media-ops' || b.id === 'media-ops')
  const card = runtime.userSide.studioCreateCard({ title: '我用AI组了一支团队' })

  const r1 = await runtime.userSide.studioDispatch(card.id, media.id)
  assert.ok(r1.dialogId, '卡片派活应建对话框')
  const r2 = await runtime.userSide.studioTask('topic-score', { title: card.title, cardId: card.id }, media.id)
  assert.equal(r2.dialogId, r1.dialogId, '同一张卡的活归入同一个框')

  const got = runtime.userSide.getDialog(r1.dialogId)
  assert.ok(got.title.includes('我用AI组了一支团队'))
  const artifacts = got.messages.filter((m) => m.role === 'artifact')
  assert.equal(artifacts.length, 2, '两次产出都回框')
  assert.ok(got.messages.some((m) => m.role === 'user'))

  // 无卡的 Skill 任务按 kind+Bot 归框
  const r3 = await runtime.userSide.studioTask('comment-reply', { comment: '多少钱' }, media.id)
  const r4 = await runtime.userSide.studioTask('comment-reply', { comment: '怎么买' }, media.id)
  assert.equal(r3.dialogId, r4.dialogId)
  assert.notEqual(r3.dialogId, r1.dialogId)

  // 直接派活 = 新事情新框，未读计上
  const talk = await runtime.userSide.talkToBot(media.id, '帮我看看明天的选题')
  assert.ok(talk.dialogId && talk.dialogId !== r1.dialogId)
  const item = runtime.userSide.listDialogs().find((d) => d.id === talk.dialogId)
  assert.equal(item.unread, 1)
  assert.ok(item.title.includes('帮我看看明天的选题'))
})

test('dialogs: room chat lands in room dialog; old rooms get dialog with log', async (t) => {
  const { runtime } = harness(t)
  const bots = runtime.listBots()
  const chief = bots.find((b) => b.isMain)
  const member = bots.find((b) => !b.isMain)
  runtime.userSide.createRoom({ id: 'ops', name: '运营群', adminBotId: chief.id, memberBotIds: [chief.id, member.id] })

  // 老群（没手动建框）列对话框时自动补框
  let list = runtime.userSide.listDialogs()
  const roomDlg = list.find((d) => d.sourceKey === 'room:ops')
  assert.ok(roomDlg, '已有群应自动有对话框')

  const posted = await runtime.userSide.postToRoom('ops', '今天先排直播流程')
  assert.equal(posted.dialogId, roomDlg.id)
  const got = runtime.userSide.getDialog(roomDlg.id)
  assert.ok(got.messages.some((m) => m.role === 'user' && m.text.includes('排直播流程')))
  assert.ok(got.messages.some((m) => m.role === 'bot'))

  // 在群对话框里继续聊，带摘要且不双份记用户消息
  const before = got.messages.filter((m) => m.role === 'user').length
  await runtime.userSide.sendDialogMessage(roomDlg.id, '接着把逼单节点排上')
  const after = runtime.userSide.getDialog(roomDlg.id)
  assert.equal(after.messages.filter((m) => m.role === 'user').length, before + 1)
})

test('dialogs: API routes list/get/create/rename/send/delete', async (t) => {
  const { runtime } = harness(t)
  const handle = createApiHandler({
    userSide: runtime.userSide,
    state: () => ({ bots: runtime.listBots(), dialogs: runtime.userSide.listDialogs() }),
  })
  const chief = runtime.listBots().find((b) => b.isMain)
  const created = await handle({ method: 'POST', path: '/dialogs/create', body: { title: 'API框', botId: chief.id } })
  assert.equal(created.status, 200)
  const id = created.body.result.id
  const sent = await handle({ method: 'POST', path: '/dialogs/send', body: { dialogId: id, text: '开干' } })
  assert.equal(sent.status, 200)
  assert.ok(sent.body.result.dialog.messages.length >= 3)
  const list = await handle({ method: 'GET', path: '/dialogs' })
  assert.ok(list.body.result.some((d) => d.id === id))
  const renamed = await handle({ method: 'POST', path: '/dialogs/rename', body: { dialogId: id, title: 'API框2' } })
  assert.equal(renamed.body.result.title, 'API框2')
  const got = await handle({ method: 'GET', path: '/dialogs/get', query: { dialogId: id } })
  assert.equal(got.body.result.title, 'API框2')
  const del = await handle({ method: 'POST', path: '/dialogs/delete', body: { dialogId: id } })
  assert.equal(del.status, 200)
  const missing = await handle({ method: 'GET', path: '/dialogs/get', query: { dialogId: id } })
  assert.equal(missing.status, 404)
})
