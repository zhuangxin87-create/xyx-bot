// WeCom (企业微信) adapter: intelligent robot (智能机器人) over the
// official WebSocket long connection — no public webhook, no message
// crypto, works from a local/intranet process. Protocol per WeCom
// developer docs "智能机器人长连接": connect wss://openws.work.weixin.qq.com,
// send aibot_subscribe {bot_id, secret}, JSON ping heartbeat every
// 30s, inbound aibot_msg_callback frames, reply with aibot_respond_msg
// reusing the callback req_id, proactive aibot_send_msg by chatid.
// One live connection per robot: a new subscribe kicks the old one,
// and a disconnected_event means another instance took over — we stop
// reconnecting instead of fighting it.
//
// This is the internal-employee robot surface. External customers via
// 微信客服 (kf) are a different API (callback + sync_msg + 48h/5-msg
// window) and are intentionally NOT in this MVP; see docs.

const DEFAULT_WS_URL = 'wss://openws.work.weixin.qq.com'

export function parseWecomFrame(frame) {
  if (frame?.cmd !== 'aibot_msg_callback') return null
  const body = frame.body ?? {}
  const attachments = []
  if (body.msgtype === 'image') attachments.push({ kind: 'image', url: body.image?.url, aesKey: body.image?.aeskey })
  if (body.msgtype === 'file') attachments.push({ kind: 'file', url: body.file?.url, aesKey: body.file?.aeskey })
  if (body.msgtype === 'voice') attachments.push({ kind: 'voice', url: body.voice?.url, aesKey: body.voice?.aeskey })
  if (body.msgtype === 'video') attachments.push({ kind: 'video', url: body.video?.url, aesKey: body.video?.aeskey })
  const text = body.text?.content ?? body.mixed?.msg_item?.filter((i) => i.msgtype === 'text')
    .map((i) => i.text?.content ?? '').join(' ') ?? ''
  return {
    channel: 'wecom',
    messageId: body.msgid,
    chatId: body.chatid ?? body.from?.userid,
    chatType: body.chattype === 'group' ? 'group' : 'p2p',
    senderId: body.from?.userid ?? 'unknown',
    text: String(text).trim(),
    attachments,
    replyContext: { reqId: frame.headers?.req_id },
    raw: frame,
  }
}

export function createWecomAdapter(config = {}, { onMessage, log = () => {}, WebSocketImpl = globalThis.WebSocket } = {}) {
  let ws = null
  let heartbeat = null
  let reconnectTimer = null
  let stopped = false
  let backoffMs = 1000
  let seq = 0
  const pending = new Map() // req_id -> {resolve, reject, timer}

  const nextReqId = () => `xyx-${Date.now()}-${++seq}`

  function sendFrame(frame) {
    if (!ws || ws.readyState !== 1) throw new Error('xyx channels: wecom not connected')
    ws.send(JSON.stringify(frame))
  }

  function request(cmd, body, reqId = nextReqId()) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId)
        reject(new Error(`xyx channels: wecom ${cmd} ack timeout`))
      }, config.ackTimeoutMs ?? 10000)
      pending.set(reqId, { resolve, reject, timer })
      try {
        sendFrame(body === undefined ? { cmd, headers: { req_id: reqId } } : { cmd, headers: { req_id: reqId }, body })
      } catch (err) {
        clearTimeout(timer)
        pending.delete(reqId)
        reject(err)
      }
    })
  }

  async function send({ chatId, text, card, replyContext }) {
    const body = card
      ? { msgtype: 'template_card', template_card: card }
      : { msgtype: 'markdown', markdown: { content: text } }
    if (replyContext?.reqId) {
      // Passive reply: must reuse the callback req_id.
      return request('aibot_respond_msg', body, replyContext.reqId)
    }
    return request('aibot_send_msg', { chatid: chatId, ...body })
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect().catch((err) => log(`xyx channels: wecom reconnect failed: ${err.message}`))
    }, backoffMs)
    backoffMs = Math.min(backoffMs * 2, 30000)
  }

  async function connect() {
    if (!config.botId || !config.secret) {
      throw new Error('xyx channels: wecom needs botId/secret (env XYX_WECOM_BOT_ID / XYX_WECOM_SECRET)')
    }
    if (!WebSocketImpl) throw new Error('xyx channels: no WebSocket implementation (Node >= 22 required)')
    ws = new WebSocketImpl(config.wsUrl ?? DEFAULT_WS_URL)
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true })
      ws.addEventListener('error', (e) => reject(new Error(`xyx channels: wecom ws error ${e.message ?? ''}`)), { once: true })
    })
    ws.addEventListener('message', (event) => {
      let frame
      try { frame = JSON.parse(String(event.data)) } catch { return }
      const reqId = frame.headers?.req_id
      if (frame.cmd === 'aibot_msg_callback') {
        const msg = parseWecomFrame(frame)
        if (msg) Promise.resolve(onMessage(msg)).catch((err) => log(`xyx channels: wecom handle failed: ${err.message}`))
        return
      }
      if (frame.cmd === 'aibot_event_callback' && frame.body?.event?.eventtype === 'disconnected_event') {
        log('xyx channels: wecom connection replaced by another instance; stopping reconnect')
        stopped = true
        try { ws.close() } catch { /* ignore */ }
        return
      }
      // Ack frames carry errcode and the req_id we sent.
      if (reqId && pending.has(reqId)) {
        const entry = pending.get(reqId)
        pending.delete(reqId)
        clearTimeout(entry.timer)
        if (frame.errcode && frame.errcode !== 0) entry.reject(new Error(`xyx channels: wecom errcode=${frame.errcode} ${frame.errmsg ?? ''}`))
        else entry.resolve(frame)
      }
    })
    ws.addEventListener('close', () => {
      if (heartbeat) clearInterval(heartbeat)
      heartbeat = null
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(new Error('xyx channels: wecom connection closed'))
      }
      pending.clear()
      scheduleReconnect()
    })
    await request('aibot_subscribe', { bot_id: config.botId, secret: config.secret })
    backoffMs = 1000
    heartbeat = setInterval(() => {
      request('ping').catch((err) => log(`xyx channels: wecom ping failed: ${err.message}`))
    }, config.heartbeatMs ?? 30000)
    log('xyx channels: wecom long connection subscribed')
  }

  async function start() {
    stopped = false
    await connect()
  }

  async function stop() {
    stopped = true
    if (reconnectTimer) clearTimeout(reconnectTimer)
    if (heartbeat) clearInterval(heartbeat)
    try { ws?.close() } catch { /* ignore */ }
    ws = null
  }

  return { id: 'wecom', start, stop, send }
}
