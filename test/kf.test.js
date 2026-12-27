import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWxCrypt, wxSignature, xmlField } from '../src/host/channels/wxcrypt.js'
import { createKfAdapter, parseKfItem, KfWindowError } from '../src/host/channels/kf.js'
import {
  parseCatalog, loadCatalog, guideFrame, detectHandoffIntent,
  extractHandoffMarker, isOrderSummary, DEMO_CATALOG,
} from '../src/host/channels/guide.js'
import { resolveChannelConfig } from '../src/host/channels/config.js'
import { createChannels } from '../src/host/channels/index.js'

const CORP = 'ww1234567890abcdef'
const TOKEN = 'xyx-test-token'
const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' // 43 chars

function mockFetch(routes) {
  const calls = []
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url)
    const body = opts.body ? JSON.parse(opts.body) : undefined
    calls.push({ path: u.pathname, body, query: Object.fromEntries(u.searchParams) })
    const handler = routes[u.pathname]
    const data = typeof handler === 'function' ? handler(body, calls) : handler
    return { json: async () => data ?? { errcode: 0, errmsg: 'ok' } }
  }
  return { fetchImpl, calls }
}

const KF_CFG = {
  corpId: CORP, secret: 'kf-secret', token: TOKEN, encodingAesKey: AES_KEY,
  port: 0, host: '127.0.0.1', path: '/xyx-kf-callback',
}

test('wxcrypt: sign/decrypt roundtrip, tamper and wrong corp rejected', () => {
  const crypt = createWxCrypt({ token: TOKEN, encodingAesKey: AES_KEY, receiveId: CORP })
  const plain = '<xml><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[tok-1]]></Token><OpenKfId><![CDATA[wk1]]></OpenKfId></xml>'
  const encrypt = crypt.encrypt(plain)
  const sig = wxSignature(TOKEN, '1700000000', 'nonce1', encrypt)
  const bodyXml = `<xml><Encrypt><![CDATA[${encrypt}]]></Encrypt></xml>`
  assert.equal(crypt.decryptCallback({ msgSignature: sig, timestamp: '1700000000', nonce: 'nonce1', bodyXml }), plain)
  assert.equal(xmlField(plain, 'Token'), 'tok-1')
  assert.throws(() => crypt.decryptCallback({ msgSignature: 'bad', timestamp: '1', nonce: 'n', bodyXml }), /signature mismatch/)
  const other = createWxCrypt({ token: TOKEN, encodingAesKey: AES_KEY, receiveId: 'ww-other' })
  assert.throws(() => other.decrypt(encrypt), /corpId/)
  const echo = crypt.encrypt('echo-plain')
  assert.equal(crypt.verifyUrl({
    msgSignature: wxSignature(TOKEN, '2', 'n2', echo), timestamp: '2', nonce: 'n2', echostr: echo,
  }), 'echo-plain')
})

test('kf: parse sync items (customer text/voice, servicer echo skipped, events)', () => {
  const msg = parseKfItem({
    msgid: 'm1', open_kfid: 'wk1', external_userid: 'wm1', send_time: 1700000000,
    origin: 3, msgtype: 'text', text: { content: '瑜伽裤多少钱' },
  })
  assert.equal(msg.channel, 'kf')
  assert.equal(msg.chatId, 'wk1:wm1')
  assert.equal(msg.text, '瑜伽裤多少钱')
  const voice = parseKfItem({
    msgid: 'm2', open_kfid: 'wk1', external_userid: 'wm1', origin: 3,
    msgtype: 'voice', voice: { media_id: 'media-1' },
  })
  assert.equal(voice.attachments[0].kind, 'voice')
  assert.equal(parseKfItem({ msgid: 'm3', origin: 5, msgtype: 'text', text: { content: '接待回复' } }), null)
  const ev = parseKfItem({ msgid: 'm4', origin: 4, msgtype: 'event', event: { event_type: 'enter_session', open_kfid: 'wk1', external_userid: 'wm1', welcome_code: 'wc1' } })
  assert.equal(ev.event, 'enter_session')
  assert.equal(ev.welcomeCode, 'wc1')
})

test('kf: callback verify + POST ack + sync pull + send within window', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/cgi-bin/gettoken': { errcode: 0, access_token: 'AT', expires_in: 7200 },
    '/cgi-bin/kf/sync_msg': (body) => body.cursor
      ? { errcode: 0, next_cursor: 'c2', has_more: 0, msg_list: [] }
      : {
          errcode: 0, next_cursor: 'c1', has_more: 1,
          msg_list: [{
            msgid: 'm1', open_kfid: 'wk1', external_userid: 'wm1',
            send_time: Math.floor(Date.now() / 1000), origin: 3,
            msgtype: 'text', text: { content: '在吗' },
          }],
        },
    '/cgi-bin/kf/send_msg': { errcode: 0, msgid: 'sent-1' },
    '/cgi-bin/kf/service_state/trans': { errcode: 0 },
  })
  const inbound = []
  const adapter = createKfAdapter(KF_CFG, { fetchImpl, onMessage: async (m) => inbound.push(m) })
  const addr = await adapter.start()
  try {
    const crypt = createWxCrypt({ token: TOKEN, encodingAesKey: AES_KEY, receiveId: CORP })
    const base = `http://127.0.0.1:${addr.port}/xyx-kf-callback`
    // GET URL verification
    const echo = crypt.encrypt('hello-echo')
    const getUrl = `${base}?msg_signature=${wxSignature(TOKEN, '11', 'n', echo)}&timestamp=11&nonce=n&echostr=${encodeURIComponent(echo)}`
    assert.equal(await (await fetch(getUrl)).text(), 'hello-echo')
    const bad = await fetch(`${base}?msg_signature=bad&timestamp=11&nonce=n&echostr=${encodeURIComponent(echo)}`)
    assert.equal(bad.status, 403)
    // POST encrypted notice -> ack success -> async sync
    const notice = '<xml><ToUserName><![CDATA[ww1234567890abcdef]]></ToUserName><MsgType><![CDATA[event]]></MsgType><Event><![CDATA[kf_msg_or_event]]></Event><Token><![CDATA[tok-9]]></Token><OpenKfId><![CDATA[wk1]]></OpenKfId></xml>'
    const encrypt = crypt.encrypt(notice)
    const postUrl = `${base}?msg_signature=${wxSignature(TOKEN, '12', 'n2', encrypt)}&timestamp=12&nonce=n2`
    const res = await fetch(postUrl, { method: 'POST', body: `<xml><Encrypt><![CDATA[${encrypt}]]></Encrypt></xml>` })
    assert.equal(await res.text(), 'success')
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(inbound.length, 1)
    assert.equal(inbound[0].text, '在吗')
    const syncCalls = calls.filter((c) => c.path.endsWith('sync_msg'))
    assert.equal(syncCalls[0].body.token, 'tok-9')
    assert.equal(syncCalls[0].body.open_kfid, 'wk1')
    assert.equal(syncCalls[1].body.cursor, 'c1') // has_more续拉
    // session moved to assistant state before replying
    const trans = calls.filter((c) => c.path.endsWith('service_state/trans'))
    assert.equal(trans[0].body.service_state, 1)
    // send within window
    await adapter.send({ chatId: 'wk1:wm1', text: '在的', replyContext: inbound[0].replyContext })
    const send = calls.find((c) => c.path.endsWith('send_msg'))
    assert.equal(send.body.touser, 'wm1')
    assert.equal(send.body.open_kfid, 'wk1')
    assert.ok(send.body.msgid)
  } finally {
    await adapter.stop()
  }
})

test('kf: 48h/5-message window enforced locally, customer msg reopens', async () => {
  let clock = 1700000000000
  const { fetchImpl } = mockFetch({
    '/cgi-bin/gettoken': { errcode: 0, access_token: 'AT', expires_in: 7200 },
    '/cgi-bin/kf/sync_msg': {
      errcode: 0, next_cursor: 'c', has_more: 0,
      msg_list: [{
        msgid: 'm1', open_kfid: 'wk1', external_userid: 'wm1',
        send_time: Math.floor(clock / 1000), origin: 3, msgtype: 'text', text: { content: 'hi' },
      }],
    },
    '/cgi-bin/kf/send_msg': { errcode: 0, msgid: 's' },
    '/cgi-bin/kf/service_state/trans': { errcode: 0 },
  })
  const adapter = createKfAdapter(KF_CFG, { fetchImpl, now: () => clock, onMessage: async () => {} })
  await adapter.syncOnce({})
  const ctx = { openKfid: 'wk1', externalUserid: 'wm1' }
  for (let i = 0; i < 5; i++) await adapter.send({ chatId: 'wk1:wm1', text: `r${i}`, replyContext: ctx })
  await assert.rejects(() => adapter.send({ chatId: 'wk1:wm1', text: 'r6', replyContext: ctx }), KfWindowError)
  // customer speaks again -> budget resets
  await adapter.syncOnce({})
  await adapter.send({ chatId: 'wk1:wm1', text: 'again', replyContext: ctx })
  // 49h later -> expired
  clock += 49 * 3600 * 1000
  await assert.rejects(() => adapter.send({ chatId: 'wk1:wm1', text: 'late', replyContext: ctx }), /48h/)
})

test('kf: handoff sends notice before trans to pool / named servicer', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/cgi-bin/gettoken': { errcode: 0, access_token: 'AT', expires_in: 7200 },
    '/cgi-bin/kf/sync_msg': {
      errcode: 0, next_cursor: 'c', has_more: 0,
      msg_list: [{
        msgid: 'm1', open_kfid: 'wk1', external_userid: 'wm1',
        send_time: Math.floor(Date.now() / 1000), origin: 3, msgtype: 'text', text: { content: '找真人' },
      }],
    },
    '/cgi-bin/kf/send_msg': { errcode: 0, msgid: 's' },
    '/cgi-bin/kf/service_state/trans': { errcode: 0 },
  })
  const adapter = createKfAdapter({ ...KF_CFG, servicerUserid: 'zhangsan' }, { fetchImpl, onMessage: async () => {} })
  await adapter.syncOnce({})
  calls.length = 0
  const res = await adapter.handoff({ chatId: 'wk1:wm1', replyContext: { openKfid: 'wk1', externalUserid: 'wm1' } })
  assert.equal(res.state, 3)
  assert.ok(calls[0].path.endsWith('send_msg')) // notice first
  assert.ok(calls[1].path.endsWith('service_state/trans'))
  assert.equal(calls[1].body.service_state, 3)
  assert.equal(calls[1].body.servicer_userid, 'zhangsan')
})

test('guide: catalog parse CSV/Markdown/JSON, broken path never falls back to demo', () => {
  const csv = parseCatalog('产品,价格,尺码,颜色,库存,卖点\n瑜伽裤,119,S-XL,黑,剩3条,高腰\n水壶,59,-,黑,充足,单手开盖')
  assert.equal(csv.products.length, 2)
  assert.equal(csv.products[0].price, 119)
  const md = parseCatalog('| 产品 | 价格 | 库存 |\n|---|---|---|\n| 腰包 | 69 | 剩8个 |')
  assert.equal(md.products[0].name, '腰包')
  const json = parseCatalog(JSON.stringify({ shopName: '茶店', products: [{ name: '黄精茶', price: 99, stock: '充足' }] }))
  assert.equal(json.shopName, '茶店')
  const broken = loadCatalog({ catalogPath: '/nonexistent/产品表.csv', log: () => {} })
  assert.equal(broken.broken, true)
  assert.match(guideFrame(broken, { first: true }), /不要报价/)
  const frame = guideFrame(DEMO_CATALOG, { first: true })
  assert.match(frame, /演示数据/)
  assert.match(frame, /女款高腰瑜伽裤/)
  assert.match(frame, /不自动成交/)
  assert.doesNotMatch(guideFrame(DEMO_CATALOG, { first: false }), /女款高腰瑜伽裤/)
})

test('guide: handoff intent + marker strip + order summary', () => {
  assert.equal(detectHandoffIntent('我要投诉，找真人'), true)
  assert.equal(detectHandoffIntent('团购50件什么价'), true)
  assert.equal(detectHandoffIntent('瑜伽裤多少钱'), false)
  assert.deepEqual(extractHandoffMarker('这个我帮您问下店里，马上回您。转人工'),
    { text: '这个我帮您问下店里，马上回您。', handoff: true })
  assert.equal(extractHandoffMarker('119元').handoff, false)
  assert.equal(isOrderSummary('订单摘要：瑜伽裤 L 黑 x1'), true)
})

test('config: kf env enables, defaults support/sales, chief excluded', () => {
  const cfg = resolveChannelConfig({}, { XYX_KF_CORP_ID: CORP, XYX_KF_PORT: '9999' })
  assert.equal(cfg.kf.enabled, true)
  assert.equal(cfg.kf.defaultBotId, 'support')
  assert.deepEqual(cfg.kf.allowedBotIds, ['support', 'sales'])
  assert.equal(cfg.kf.port, 9999)
  assert.equal(resolveChannelConfig({}, {}).kf.enabled, false)
})

test('channels: kf end-to-end via bridge — guide frame in, marker stripped, handoff trans', async () => {
  const { fetchImpl, calls } = mockFetch({
    '/cgi-bin/gettoken': { errcode: 0, access_token: 'AT', expires_in: 7200 },
    '/cgi-bin/kf/sync_msg': {
      errcode: 0, next_cursor: 'c', has_more: 0,
      msg_list: [{
        msgid: 'm1', open_kfid: 'wk1', external_userid: 'wm1',
        send_time: Math.floor(Date.now() / 1000), origin: 3,
        msgtype: 'text', text: { content: '我要投诉找真人' },
      }],
    },
    '/cgi-bin/kf/send_msg': { errcode: 0, msgid: 's' },
    '/cgi-bin/kf/service_state/trans': { errcode: 0 },
  })
  const rooms = []
  const posts = []
  const runtime = {
    listBots: () => [
      { id: 'chief', name: '队长', isMain: true },
      { id: 'support', name: '小服' },
      { id: 'sales', name: '小销' },
    ],
    groups: {
      listRooms: () => rooms,
      createRoom: (actor, def) => { const r = { ...def }; rooms.push(r); return r },
      postMessage: async (actor, roomId, text) => {
        posts.push(text)
        return { replies: [{ botId: 'support', reply: '抱歉给您添麻烦了，马上帮您转。转人工' }] }
      },
    },
  }
  const channels = createChannels(runtime, {
    kf: { ...KF_CFG, fetchImpl, allowSenders: ['*'] }, // owner explicitly admits any customer
  }, { env: {} })
  const adapter = channels.adapters[0]
  assert.equal(adapter.id, 'kf')
  await adapter.syncOnce({})
  // room bound to customer, support admin, chief not a member
  assert.equal(rooms[0].adminBotId, 'support')
  assert.deepEqual(rooms[0].memberBotIds, ['support', 'sales'])
  // guide frame + catalog injected on first message
  assert.match(posts[0], /导购系统/)
  assert.match(posts[0], /女款高腰瑜伽裤/)
  assert.match(posts[0], /我要投诉找真人/)
  // marker stripped from customer-facing send; handoff notice + trans to pool
  const sends = calls.filter((c) => c.path.endsWith('send_msg'))
  assert.doesNotMatch(sends[0].body.text.content, /转人工/)
  const trans = calls.filter((c) => c.path.endsWith('service_state/trans'))
  assert.equal(trans.at(-1).body.service_state, 2)
  await channels.stop()
})
