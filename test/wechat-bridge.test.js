import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWechatBridge, normalizeWechatInbound } from '../src/host/wechat-bridge.js'

function kfMsg(overrides = {}) {
  return {
    msgid: 'kf-1', msgtype: 'text', origin: 3,
    text: { content: '黄精礼盒多少钱' },
    external_userid: 'wm-customer-1', open_kfid: 'wk-kf-1',
    send_time: 1767139200,
    ...overrides,
  }
}

function harness({ config = {}, sendOutbound, onInbound, startAt = 1767139200000 } = {}) {
  let clock = startAt
  const state = {}
  let saves = 0
  const store = { save: () => { saves += 1 } }
  const sent = []
  const bridge = createWechatBridge({
    state, store, config, onInbound,
    sendOutbound: sendOutbound === undefined
      ? async (payload) => { sent.push(payload); return { msgid: `out-${sent.length}` } }
      : sendOutbound,
    now: () => clock,
  })
  return { bridge, state, sent, saves: () => saves, advance: (ms) => { clock += ms } }
}

test('wechat-bridge: normalize kf and wecom-app shapes', () => {
  const kf = normalizeWechatInbound(kfMsg())
  assert.equal(kf.channel, 'wechat-kf')
  assert.equal(kf.senderId, 'wm-customer-1')
  assert.equal(kf.text, '黄精礼盒多少钱')
  assert.equal(kf.replyContext.openKfid, 'wk-kf-1')

  const app = normalizeWechatInbound({
    MsgId: 123, MsgType: 'text', Content: '在吗', FromUserName: 'zhangsan',
    AgentID: 1000002, CreateTime: 1767139200,
  })
  assert.equal(app.channel, 'wecom-app')
  assert.equal(app.senderId, 'zhangsan')
  assert.equal(app.msgId, '123')
  assert.equal(app.replyContext.agentId, 1000002)

  // 客服回声/事件不驱动 Bot
  assert.equal(normalizeWechatInbound(kfMsg({ origin: 5 })).ignored, 'not-customer')
  assert.equal(normalizeWechatInbound(kfMsg({ msgtype: 'event', origin: 4 })).ignored, 'kf-event')
})

test('wechat-bridge: default-deny whitelist, * is explicit opt-in', async () => {
  let handled = 0
  const denied = harness({ onInbound: async () => { handled += 1; return 'hi' } })
  const res = await denied.bridge.handleInbound(kfMsg())
  assert.equal(res.ignored, 'sender-not-allowed')
  assert.equal(handled, 0)
  assert.equal(denied.sent.length, 0)
  assert.equal(denied.bridge.listSessions().length, 0)
  assert.ok(denied.bridge.auditLog().some((e) => e.event === 'inbound-denied'))

  const open = harness({ config: { allowSenders: ['*'] }, onInbound: async () => '您好' })
  assert.equal((await open.bridge.handleInbound(kfMsg())).ok, true)
  assert.equal(open.sent.length, 1)
  assert.equal(open.sent[0].text, '您好')
  assert.equal(open.sent[0].externalUserid, 'wm-customer-1')
  assert.equal(open.sent[0].openKfid, 'wk-kf-1')
})

test('wechat-bridge: msgId dedupe survives redelivery', async () => {
  let handled = 0
  const { bridge, sent } = harness({
    config: { allowSenders: ['wm-customer-1'] },
    onInbound: async () => { handled += 1; return '收到' },
  })
  assert.equal((await bridge.handleInbound(kfMsg())).ok, true)
  const again = await bridge.handleInbound(kfMsg())
  assert.equal(again.ignored, 'duplicate')
  assert.equal(handled, 1)
  assert.equal(sent.length, 1)
})

test('wechat-bridge: session maps wechat user to dialog/bot, bindSession rebinds', async () => {
  const { bridge } = harness({
    config: { allowSenders: ['wm-customer-1'], defaultBotId: 'support' },
    onInbound: async () => null,
  })
  const res = await bridge.handleInbound(kfMsg())
  assert.equal(res.session.botId, 'support')
  assert.match(res.session.dialogId, /^dialog-wx-/)
  const rebound = bridge.bindSession({ sessionId: res.session.id, dialogId: 'dialog-main', botId: 'chief' })
  assert.equal(rebound.dialogId, 'dialog-main')
  assert.equal(bridge.getSession({ senderId: 'wm-customer-1' }).botId, 'chief')
  // 同一用户第二条消息复用同一会话
  const res2 = await bridge.handleInbound(kfMsg({ msgid: 'kf-2', send_time: 1767139260 }))
  assert.equal(res2.session.id, res.session.id)
  assert.equal(res2.session.inboundCount, 2)
})

test('wechat-bridge: 48h window and 5-message budget block with hints', async () => {
  const { bridge, sent, advance } = harness({
    config: { allowSenders: ['wm-customer-1'] },
    onInbound: async () => null,
  })
  await bridge.handleInbound(kfMsg())
  for (let i = 0; i < 6; i++) bridge.enqueueOutbound({ senderId: 'wm-customer-1', text: `第${i + 1}条` })
  const summary = await bridge.flushOutbox()
  assert.equal(summary.sent, 5)
  assert.equal(summary.blocked, 1)
  assert.equal(sent.length, 5)
  const blocked = bridge.listOutbox({ status: 'blocked' })[0]
  assert.match(blocked.hint, /5 条上限/)

  // 客户再发一条：窗口条数刷新，blocked 条目可重发
  advance(3600 * 1000)
  await bridge.handleInbound(kfMsg({ msgid: 'kf-2', send_time: 1767142800 }))
  bridge.retryOutbound(blocked.id)
  assert.equal((await bridge.flushOutbox()).sent, 1)

  // 超过 48h 不发，带过期提示
  advance(49 * 3600 * 1000)
  const stale = bridge.enqueueOutbound({ senderId: 'wm-customer-1', text: '还在吗' })
  assert.match(stale.hint, /48 小时窗口已过期/)
  const summary2 = await bridge.flushOutbox()
  assert.equal(summary2.sent, 0)
  assert.equal(summary2.blocked, 1)
  assert.equal(bridge.windowState({ senderId: 'wm-customer-1' }).open, false)
})

test('wechat-bridge: no sendOutbound means queued-not-sent, said plainly', async () => {
  const { bridge } = harness({
    config: { allowSenders: ['wm-customer-1'] },
    sendOutbound: null,
    onInbound: async () => '回复',
  })
  const res = await bridge.handleInbound(kfMsg())
  assert.equal(res.ok, true)
  assert.equal(res.flush.skipped, 'no-sender-configured')
  assert.match(res.flush.hint, /未注入 sendOutbound/)
  assert.equal(bridge.listOutbox({ status: 'queued' }).length, 1)
  assert.equal(bridge.listOutbox({ status: 'sent' }).length, 0)
})

test('wechat-bridge: send failure is recorded, retry succeeds', async () => {
  let fail = true
  const { bridge } = harness({
    config: { allowSenders: ['wm-customer-1'] },
    sendOutbound: async () => {
      if (fail) throw new Error('errcode=95001 窗口过期')
      return { msgid: 'ok-1' }
    },
    onInbound: async () => '回复',
  })
  await bridge.handleInbound(kfMsg())
  const failed = bridge.listOutbox({ status: 'failed' })[0]
  assert.match(failed.error, /95001/)
  fail = false
  bridge.retryOutbound(failed.id)
  assert.equal((await bridge.flushOutbox()).sent, 1)
  assert.equal(bridge.listOutbox({ status: 'sent' })[0].providerMsgId, 'ok-1')
  assert.ok(bridge.auditLog().some((e) => e.event === 'outbound-failed'))
})

test('wechat-bridge: no handler queues to inbox; oversize text rejected', async () => {
  const { bridge } = harness({ config: { allowSenders: ['wm-customer-1'] } })
  const res = await bridge.handleInbound(kfMsg())
  assert.equal(res.queued, true)
  assert.equal(bridge.listInbox().length, 1)
  assert.equal(bridge.drainInbox()[0].text, '黄精礼盒多少钱')
  assert.equal(bridge.listInbox().length, 0)
  assert.throws(
    () => bridge.enqueueOutbound({ senderId: 'wm-customer-1', text: '长'.repeat(1000) }),
    /超过微信单条 2048 字节/,
  )
  assert.throws(
    () => bridge.enqueueOutbound({ senderId: 'nobody', text: 'hi' }),
    /找不到会话/,
  )
})
