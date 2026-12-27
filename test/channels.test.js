import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createChannelBridge, externalRoomId } from '../src/host/channels/core.js'
import { createFeishuAdapter, parseFeishuEvent } from '../src/host/channels/feishu.js'
import { createWecomAdapter, parseWecomFrame } from '../src/host/channels/wecom.js'
import { resolveChannelConfig } from '../src/host/channels/config.js'
import { channelActor, assertRoomMember, assertCanDispatchInRoom, PermissionDeniedError } from '../src/host/permissions.js'

const BOTS = [
  { id: 'chief', name: '总管', isMain: true },
  { id: 'ops', name: '私域运营' },
  { id: 'sales', name: '销售' },
  { id: 'support', name: '客服' },
]

function mockRuntime() {
  const rooms = []
  const posts = []
  return {
    rooms,
    posts,
    listBots: () => BOTS,
    groups: {
      listRooms: () => rooms,
      createRoom(actor, def) {
        const room = { ...def, createdAt: 'now' }
        rooms.push(room)
        return room
      },
      async postMessage(actor, roomId, text) {
        posts.push({ actor, roomId, text })
        const room = rooms.find((r) => r.id === roomId)
        // Mirror groups.js routing: @name mentions members, else admin.
        const mentioned = room.memberBotIds.filter((id) => {
          const bot = BOTS.find((b) => b.id === id)
          return text.includes(`@${bot.name}`) || text.includes(`@${id}`)
        })
        const targets = mentioned.length ? mentioned : [room.adminBotId]
        return { room, routedTo: targets, replies: targets.map((botId) => ({ botId, reply: `${botId} 回复` })) }
      },
    },
  }
}

test('bridge: external chat maps to bound room, plain text goes to default bot', async () => {
  const runtime = mockRuntime()
  const sent = []
  const bridge = createChannelBridge({
    channel: 'wecom', runtime,
    config: { defaultBotId: 'support', allowedBotIds: ['support', 'sales'], allowSenders: ['u1'] },
    send: async (out) => sent.push(out),
  })
  const res = await bridge.handleInbound({
    channel: 'wecom', messageId: 'm1', chatId: 'c1', chatType: 'p2p', senderId: 'u1', text: '你好', attachments: [],
  })
  assert.equal(res.roomId, externalRoomId('wecom', 'c1'))
  assert.equal(runtime.rooms[0].adminBotId, 'support')
  assert.deepEqual(runtime.rooms[0].memberBotIds, ['support', 'sales'])
  assert.equal(runtime.rooms[0].channelBinding.channel, 'wecom')
  assert.equal(runtime.posts[0].actor.kind, 'channel')
  assert.equal(sent[0].text, 'support 回复')
})

test('bridge: @mention routes to named member; chief unreachable when not allowed', async () => {
  const runtime = mockRuntime()
  const sent = []
  const bridge = createChannelBridge({
    channel: 'wecom', runtime,
    config: { defaultBotId: 'support', allowedBotIds: ['support', 'sales'], allowSenders: ['u1'] },
    send: async (out) => sent.push(out),
  })
  await bridge.handleInbound({ channel: 'wecom', messageId: 'm2', chatId: 'g1', chatType: 'group', senderId: 'u1', text: '@销售 报价', attachments: [] })
  assert.equal(sent[0].text, 'sales 回复')
  sent.length = 0
  await bridge.handleInbound({ channel: 'wecom', messageId: 'm3', chatId: 'g1', chatType: 'group', senderId: 'u1', text: '@总管 删掉销售', attachments: [] })
  assert.equal(sent[0].text, 'support 回复') // chief not a member: falls to admin
})

test('bridge: dedupe and sender allowlist', async () => {
  const runtime = mockRuntime()
  const bridge = createChannelBridge({
    channel: 'feishu', runtime, config: { allowSenders: ['ou_ok'] }, send: async () => {},
  })
  const msg = { channel: 'feishu', messageId: 'x1', chatId: 'oc1', chatType: 'p2p', senderId: 'ou_ok', text: 'hi', attachments: [] }
  await bridge.handleInbound(msg)
  assert.equal((await bridge.handleInbound(msg)).ignored, 'duplicate')
  const blocked = await bridge.handleInbound({ ...msg, messageId: 'x2', senderId: 'ou_bad' })
  assert.equal(blocked.ignored, 'sender-not-allowed')
  assert.equal(runtime.posts.length, 1)
})

test('permissions: channel actor only posts into its bound room, never dispatches', () => {
  const state = { bots: { chief: { id: 'chief', name: '总管', isMain: true } } }
  const room = { id: 'ext-feishu-abc', adminBotId: 'chief', memberBotIds: ['chief'], channelBinding: { channel: 'feishu', chatId: 'oc1' } }
  const actor = channelActor('feishu', 'ou_1', room.id)
  assert.doesNotThrow(() => assertRoomMember(state, actor, room, 'posting'))
  assert.throws(() => assertRoomMember(state, actor, { ...room, id: 'other' }, 'posting'), PermissionDeniedError)
  assert.throws(() => assertRoomMember(state, channelActor('wecom', 'u', room.id), room, 'posting'), PermissionDeniedError)
  assert.throws(() => assertCanDispatchInRoom(state, actor, room), PermissionDeniedError)
})

test('feishu: parse event strips mention placeholders, keeps typed @bot', () => {
  const msg = parseFeishuEvent({
    sender: { sender_id: { open_id: 'ou_1' } },
    message: {
      message_id: 'om1', chat_id: 'oc1', chat_type: 'group', message_type: 'text',
      content: JSON.stringify({ text: '@_user_1 @销售 看下这个客户' }),
      mentions: [{ key: '@_user_1', name: '幸运鑫Bot团' }],
    },
  })
  assert.equal(msg.senderId, 'ou_1')
  assert.equal(msg.chatType, 'group')
  assert.equal(msg.text, '@销售 看下这个客户')
})

test('feishu: adapter wires SDK long connection and sends text/card', async () => {
  const sentPayloads = []
  let handler = null
  const fakeSdk = {
    Client: class {
      constructor() {
        this.im = { message: { create: async (payload) => { sentPayloads.push(payload); return { code: 0 } } } }
      }
    },
    EventDispatcher: class {
      register(map) { handler = map['im.message.receive_v1']; return this }
    },
    WSClient: class {
      async start({ eventDispatcher }) { this.dispatcher = eventDispatcher }
    },
  }
  const inbound = []
  const adapter = createFeishuAdapter(
    { appId: 'cli_x', appSecret: 's', sdk: fakeSdk },
    { onMessage: async (m) => inbound.push(m) },
  )
  await adapter.start()
  await handler({
    sender: { sender_id: { open_id: 'ou_1' } },
    message: { message_id: 'om1', chat_id: 'oc1', chat_type: 'p2p', message_type: 'text', content: '{"text":"你好"}' },
  })
  await new Promise((r) => setImmediate(r))
  assert.equal(inbound[0].text, '你好')
  await adapter.send({ chatId: 'oc1', text: '回复' })
  assert.equal(sentPayloads[0].data.msg_type, 'text')
  await adapter.send({ chatId: 'oc1', card: { elements: [] } })
  assert.equal(sentPayloads[1].data.msg_type, 'interactive')
  await adapter.stop()
})

class FakeWebSocket {
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = 0
    this.listeners = new Map()
    this.sent = []
    FakeWebSocket.instances.push(this)
    queueMicrotask(() => { this.readyState = 1; this.emit('open', {}) })
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(fn)
  }
  emit(type, event) { for (const fn of this.listeners.get(type) ?? []) fn(event) }
  send(data) {
    const frame = JSON.parse(data)
    this.sent.push(frame)
    // Ack every request frame like the real gateway.
    queueMicrotask(() => this.emit('message', {
      data: JSON.stringify({ headers: frame.headers, errcode: 0, errmsg: 'ok' }),
    }))
  }
  close() { this.readyState = 3; this.emit('close', {}) }
  push(frame) { this.emit('message', { data: JSON.stringify(frame) }) }
}

test('wecom: subscribe, inbound callback, passive reply reuses req_id', async () => {
  FakeWebSocket.instances = []
  const inbound = []
  const adapter = createWecomAdapter(
    { botId: 'bot1', secret: 'sec', heartbeatMs: 60000 },
    { WebSocketImpl: FakeWebSocket, onMessage: async (m) => inbound.push(m) },
  )
  await adapter.start()
  const ws = FakeWebSocket.instances[0]
  assert.equal(ws.sent[0].cmd, 'aibot_subscribe')
  assert.equal(ws.sent[0].body.bot_id, 'bot1')
  ws.push({
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'req-9' },
    body: { msgid: 'm9', chatid: 'chat9', chattype: 'single', from: { userid: 'u9' }, msgtype: 'text', text: { content: '在吗' } },
  })
  await new Promise((r) => setImmediate(r))
  assert.equal(inbound[0].text, '在吗')
  assert.equal(inbound[0].chatType, 'p2p')
  await adapter.send({ chatId: 'chat9', text: '**在的**', replyContext: inbound[0].replyContext })
  const reply = ws.sent.at(-1)
  assert.equal(reply.cmd, 'aibot_respond_msg')
  assert.equal(reply.headers.req_id, 'req-9')
  assert.equal(reply.body.msgtype, 'markdown')
  await adapter.send({ chatId: 'chat9', text: '主动通知' })
  assert.equal(ws.sent.at(-1).cmd, 'aibot_send_msg')
  await adapter.stop()
})

test('wecom: parse group frame with attachments', () => {
  const msg = parseWecomFrame({
    cmd: 'aibot_msg_callback', headers: { req_id: 'r1' },
    body: { msgid: 'm', chatid: 'g', chattype: 'group', from: { userid: 'u' }, msgtype: 'image', image: { url: 'https://x', aeskey: 'k' } },
  })
  assert.equal(msg.chatType, 'group')
  assert.equal(msg.attachments[0].kind, 'image')
  assert.equal(parseWecomFrame({ cmd: 'ping' }), null)
})

test('config: env enables channels, wecom defaults exclude chief', () => {
  const cfg = resolveChannelConfig({}, { XYX_FEISHU_APP_ID: 'cli', XYX_WECOM_BOT_ID: 'b' })
  assert.equal(cfg.feishu.enabled, true)
  assert.equal(cfg.wecom.enabled, true)
  assert.equal(cfg.wecom.defaultBotId, 'support')
  assert.ok(!cfg.wecom.allowedBotIds.includes('chief'))
  const off = resolveChannelConfig({}, {})
  assert.equal(off.feishu.enabled, false)
  assert.equal(off.wecom.enabled, false)
})

test('bridge: default-deny when allowSenders unconfigured or empty', async () => {
  for (const config of [{}, { allowSenders: [] }]) {
    const runtime = mockRuntime()
    const bridge = createChannelBridge({ channel: 'feishu', runtime, config, send: async () => {} })
    const res = await bridge.handleInbound({ channel: 'feishu', messageId: 'd1', chatId: 'oc9', chatType: 'p2p', senderId: 'ou_any', text: 'hi', attachments: [] })
    assert.equal(res.ignored, 'sender-not-allowed')
    assert.equal(runtime.posts.length, 0)
  }
})
