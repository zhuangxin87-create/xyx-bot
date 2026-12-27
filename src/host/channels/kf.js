// WeCom 微信客服 (kf) adapter: external WeChat customers, the 导购 surface.
//
// Official flow (WeCom developer docs, 微信客服):
// - Callback: platform POSTs an encrypted kf_msg_or_event notice to our
//   public HTTPS URL. It carries only OpenKfId + a short-lived Token,
//   NOT the message body. We ack fast, then pull bodies via kf/sync_msg.
// - sync_msg: cursor + token, has_more/next_cursor incremental pull,
//   last 3 days only; origin 3=customer, 4=system event, 5=servicer.
// - send_msg: only while session state is 0 （新接入待处理） or 1
//   （由智能助手接待）, and only within 48h of the customer's last
//   message, max 5 messages per customer-message cycle. We enforce
//   the budget locally instead of eating errcode 95001/95002.
// - service_state/trans: 0→1/2/3/4, 1→2/3/4, 2→3/4, 3→4. 转人工 =
//   trans to 2 （待接入池） or 3 (named servicer); after that the API
//   send channel closes, so the customer notice goes out BEFORE trans.
// - Access token must come from the 微信客服 dedicated secret
//   (system-app secret stopped working 2023-12-01).
//
// Unlike Feishu/WeCom-robot long connections, kf needs a public HTTPS
// callback URL: this adapter runs a small HTTP server (config.port,
// config.path) meant to sit behind a reverse proxy / tunnel / cloud
// host. See docs/channels-kf-guide.md for the Windows trade-offs.

import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { createWxCrypt, xmlField } from './wxcrypt.js'

const API_BASE = 'https://qyapi.weixin.qq.com'
export const KF_WINDOW_MS = 48 * 3600 * 1000
export const KF_WINDOW_MAX_SENDS = 5

export class KfWindowError extends Error {
  constructor(message) { super(message); this.name = 'KfWindowError' }
}

// Normalize one sync_msg item into the channel shape, or null to skip
// (servicer echoes, unknown events). Events return {event:...} instead.
export function parseKfItem(item) {
  if (!item) return null
  if (item.msgtype === 'event') {
    const ev = item.event ?? {}
    return {
      event: ev.event_type,
      openKfid: ev.open_kfid ?? item.open_kfid,
      externalUserid: ev.external_userid ?? item.external_userid,
      welcomeCode: ev.welcome_code,
      changeType: ev.change_type,
      failType: ev.fail_type,
      raw: item,
    }
  }
  if (item.origin !== 3) return null // only customer messages drive the team
  const attachments = []
  if (['image', 'voice', 'video', 'file'].includes(item.msgtype)) {
    attachments.push({ kind: item.msgtype, mediaId: item[item.msgtype]?.media_id })
  }
  const text = item.msgtype === 'text'
    ? item.text?.content ?? ''
    : item.msgtype === 'location'
      ? `[位置] ${item.location?.name ?? ''} ${item.location?.address ?? ''}`.trim()
      : ''
  return {
    channel: 'kf',
    messageId: item.msgid,
    chatId: `${item.open_kfid}:${item.external_userid}`,
    chatType: 'p2p',
    senderId: item.external_userid,
    text: String(text).trim(),
    attachments,
    sendTime: item.send_time ? item.send_time * 1000 : undefined,
    replyContext: { openKfid: item.open_kfid, externalUserid: item.external_userid },
    raw: item,
  }
}

export function createKfAdapter(config = {}, { onMessage, onHandoff, log = () => {}, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const apiBase = config.apiBase ?? API_BASE
  const crypt = createWxCrypt({
    token: config.token,
    encodingAesKey: config.encodingAesKey,
    receiveId: config.corpId,
  })
  let server = null
  let cursor = config.cursor ?? ''
  if (!cursor && config.cursorFile) {
    try { cursor = readFileSync(config.cursorFile, 'utf8').trim() } catch { /* first run */ }
  }
  let tokenCache = null // {value, expiresAt}
  const windows = new Map() // chatId -> {lastCustomerAt, sent}
  const states = new Map() // chatId -> service_state (best-known)
  let seq = 0
  let syncing = false
  let syncQueued = null

  async function accessToken() {
    if (tokenCache && tokenCache.expiresAt > now() + 60000) return tokenCache.value
    const url = `${apiBase}/cgi-bin/gettoken?corpid=${encodeURIComponent(config.corpId)}&corpsecret=${encodeURIComponent(config.secret)}`
    const res = await fetchImpl(url)
    const data = await res.json()
    if (data.errcode) throw new Error(`xyx kf: gettoken errcode=${data.errcode} ${data.errmsg ?? ''}`)
    tokenCache = { value: data.access_token, expiresAt: now() + (data.expires_in ?? 7200) * 1000 }
    return tokenCache.value
  }

  async function api(path, body) {
    const token = await accessToken()
    const res = await fetchImpl(`${apiBase}${path}?access_token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json()
    if (data.errcode) {
      const err = new Error(`xyx kf: ${path} errcode=${data.errcode} ${data.errmsg ?? ''}`)
      err.errcode = data.errcode
      throw err
    }
    return data
  }

  function touchWindow(chatId, at = now()) {
    // Each customer message reopens the 48h / 5-message budget.
    windows.set(chatId, { lastCustomerAt: at, sent: 0 })
  }

  function windowState(chatId) {
    const w = windows.get(chatId)
    if (!w) return { open: false, reason: 'no customer message seen (48h window unknown)' }
    if (now() - w.lastCustomerAt > KF_WINDOW_MS) return { open: false, reason: '48h window expired' }
    if (w.sent >= KF_WINDOW_MAX_SENDS) return { open: false, reason: '5-message budget exhausted' }
    return { open: true, remaining: KF_WINDOW_MAX_SENDS - w.sent }
  }

  async function transState(openKfid, externalUserid, serviceState, servicerUserid) {
    const body = { open_kfid: openKfid, external_userid: externalUserid, service_state: serviceState }
    if (servicerUserid) body.servicer_userid = servicerUserid
    const data = await api('/cgi-bin/kf/service_state/trans', body)
    states.set(`${openKfid}:${externalUserid}`, serviceState)
    return data
  }

  // Mark the session as AI-served (state 1) so send_msg is allowed and
  // the back office shows 智能助手接待. Best-effort: state may already
  // be 1, or a human may have taken it (then sends will fail loudly).
  async function ensureAssistantState(openKfid, externalUserid) {
    const chatId = `${openKfid}:${externalUserid}`
    if (states.get(chatId) === 1) return
    try {
      await transState(openKfid, externalUserid, 1)
    } catch (err) {
      log(`xyx kf: trans to assistant state failed for ${chatId}: ${err.message}`)
    }
  }

  async function send({ chatId, text, replyContext }) {
    const openKfid = replyContext?.openKfid ?? chatId?.split(':')[0]
    const externalUserid = replyContext?.externalUserid ?? chatId?.split(':').slice(1).join(':')
    const key = `${openKfid}:${externalUserid}`
    const win = windowState(key)
    if (!win.open) throw new KfWindowError(`xyx kf: cannot send to ${key}: ${win.reason}`)
    const data = await api('/cgi-bin/kf/send_msg', {
      touser: externalUserid,
      open_kfid: openKfid,
      msgid: `xyx-kf-${now()}-${++seq}`,
      msgtype: 'text',
      text: { content: String(text ?? '') },
    })
    windows.get(key).sent += 1
    return data
  }

  // 转人工: notice first (API send closes after trans), then move the
  // session to the pool (2) or a named servicer (3).
  async function handoff({ chatId, replyContext, notice = '好的，我帮您转人工客服，请稍等。' } = {}) {
    const openKfid = replyContext?.openKfid ?? chatId?.split(':')[0]
    const externalUserid = replyContext?.externalUserid ?? chatId?.split(':').slice(1).join(':')
    try {
      await send({ chatId, text: notice, replyContext: { openKfid, externalUserid } })
    } catch (err) {
      log(`xyx kf: handoff notice not sent (${err.message}); trans anyway`)
    }
    const target = config.servicerUserid ? 3 : 2
    await transState(openKfid, externalUserid, target, config.servicerUserid)
    log(`xyx kf: ${openKfid}:${externalUserid} handed off to ${target === 3 ? `servicer ${config.servicerUserid}` : 'reception pool'}`)
    return { state: target }
  }

  async function handleEvent(ev) {
    const chatId = ev.openKfid && ev.externalUserid ? `${ev.openKfid}:${ev.externalUserid}` : null
    if (ev.event === 'enter_session' && ev.welcomeCode && config.welcomeText) {
      try {
        await api('/cgi-bin/kf/send_msg_on_event', {
          code: ev.welcomeCode,
          msgtype: 'text',
          text: { content: config.welcomeText },
        })
      } catch (err) {
        log(`xyx kf: welcome message failed: ${err.message}`)
      }
    } else if (ev.event === 'session_status_change' && chatId) {
      log(`xyx kf: session ${chatId} status change_type=${ev.changeType} (servicer-side)`)
    } else if (ev.event === 'msg_send_fail') {
      log(`xyx kf: msg_send_fail ${chatId} fail_type=${ev.failType} (4=48h过期 6=超5条 10=用户拒收)`)
    }
  }

  async function syncOnce({ token, openKfid } = {}) {
    let pulled = 0
    for (;;) {
      const body = { limit: 1000 }
      if (cursor) body.cursor = cursor
      if (token) body.token = token
      if (openKfid ?? config.openKfid) body.open_kfid = openKfid ?? config.openKfid
      const data = await api('/cgi-bin/kf/sync_msg', body)
      if (data.next_cursor) {
        cursor = data.next_cursor
        if (config.cursorFile) {
          try { writeFileSync(config.cursorFile, cursor) } catch (err) { log(`xyx kf: cursor persist failed: ${err.message}`) }
        }
      }
      for (const item of data.msg_list ?? []) {
        pulled += 1
        const parsed = parseKfItem(item)
        if (!parsed) continue
        if (parsed.event) { await handleEvent(parsed); continue }
        touchWindow(parsed.chatId, parsed.sendTime ?? now())
        await ensureAssistantState(parsed.replyContext.openKfid, parsed.replyContext.externalUserid)
        await onMessage(parsed)
      }
      if (!data.has_more) break
    }
    return pulled
  }

  // Callbacks can burst; serialize syncs and coalesce queued tokens.
  function requestSync(opts) {
    if (syncing) { syncQueued = opts; return Promise.resolve(0) }
    syncing = true
    return (async () => {
      try {
        let total = await syncOnce(opts)
        while (syncQueued) {
          const next = syncQueued
          syncQueued = null
          total += await syncOnce(next)
        }
        return total
      } finally {
        syncing = false
      }
    })()
  }

  function handleHttp(req, res) {
    const url = new URL(req.url, 'http://localhost')
    if (config.path && url.pathname !== config.path) {
      res.writeHead(404).end('not found')
      return
    }
    const q = Object.fromEntries(url.searchParams)
    if (req.method === 'GET') {
      try {
        const plain = crypt.verifyUrl({
          msgSignature: q.msg_signature, timestamp: q.timestamp, nonce: q.nonce, echostr: q.echostr,
        })
        res.writeHead(200, { 'content-type': 'text/plain' }).end(plain)
      } catch (err) {
        log(`xyx kf: callback URL verification failed: ${err.message}`)
        res.writeHead(403).end('signature mismatch')
      }
      return
    }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      let noticeXml
      try {
        noticeXml = crypt.decryptCallback({
          msgSignature: q.msg_signature, timestamp: q.timestamp, nonce: q.nonce,
          bodyXml: Buffer.concat(chunks).toString('utf8'),
        })
      } catch (err) {
        log(`xyx kf: callback decrypt/verify failed: ${err.message}`)
        res.writeHead(403).end('signature mismatch')
        return
      }
      // Ack first (platform retries on slow acks; bridge dedupe absorbs
      // redelivery), pull bodies async via sync_msg.
      res.writeHead(200, { 'content-type': 'text/plain' }).end('success')
      const token = xmlField(noticeXml, 'Token')
      const openKfid = xmlField(noticeXml, 'OpenKfId')
      requestSync({ token: token ?? undefined, openKfid: openKfid ?? undefined })
        .catch((err) => log(`xyx kf: sync after callback failed: ${err.message}`))
    })
  }

  async function start() {
    if (!config.corpId || !config.secret) {
      throw new Error('xyx kf: needs corpId/secret (env XYX_KF_CORP_ID / XYX_KF_SECRET, 微信客服专用 secret)')
    }
    server = createServer(handleHttp)
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port ?? 8787, config.host ?? '127.0.0.1', resolve)
    })
    log(`xyx kf: callback server listening on ${config.host ?? '127.0.0.1'}:${server.address().port}${config.path ?? ''} (loopback by default; put public HTTPS reverse proxy in front, or set XYX_KF_HOST explicitly to expose)`)
    return server.address()
  }

  async function stop() {
    if (server) await new Promise((resolve) => server.close(resolve))
    server = null
  }

  return {
    id: 'kf', start, stop, send, handoff,
    syncOnce: requestSync, windowState, transState,
    address: () => server?.address(),
  }
}
