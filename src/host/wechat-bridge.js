// 微信私聊双向桥：把微信侧私聊消息归一化进 XYX，把 Bot 回复排队发回微信。
//
// 通道口径（必须说清）：个人微信没有官方 API，本模块明确不做逆向、hook、
// 模拟登录之类非官方接入——那种做法封号风险在机主头上。只支持两条官方通道：
//   1. 企业微信自建应用：企业成员在企业微信里私聊应用（成员↔应用）。
//   2. 微信客服（kf）：外部微信客户扫码/点链接进客服会话（客户↔客服账号）。
// 本模块是桥接层，不碰平台协议细节：回调验签解密、access_token、sync_msg
// 拉取、send_msg 调用都由集成层负责（仓内 channels/kf.js、channels/wecom.js
// 已有对应适配器），集成层把解密后的原始消息喂给 handleInbound()，并注入
// sendOutbound(payload) 真正发消息。没有注入 sendOutbound 时出站只排队不发，
// flushOutbox() 会明说原因，绝不假装发出去了。
//
// 安全模型（与 channels/core.js 同一语义）：
// - 白名单 default-deny：config.allowSenders 没配 = 谁都不放行；只有机主
//   显式写 '*' 才放行所有人（公开微信客服场景）。外部微信用户永远不是机主，
//   本桥只把消息递给集成层的 onInbound 处理，不给它任何宿主权限。
// - msgId 去重且落盘：平台会重投回调，同一 msgId 只处理一次，重启也不重复。
// - 出站受微信客服窗口规则约束并本地记账：客户最后一条消息后 48 小时内、
//   最多回 5 条（企业微信自建应用无此限制时由 config 放宽）。超窗/超条数
//   不硬发、不吃平台报错，条目留在队列标 blocked 并带人话提示，等客户再
//   发消息开新窗口后由宿主 retryOutbound() 重发。
// - 入站、出站、拦截、失败全部进审计日志；失败不静默。

import { createHash, randomBytes, randomUUID } from 'node:crypto'

export const WECHAT_WINDOW_MS = 48 * 3600 * 1000
export const WECHAT_WINDOW_MAX_SENDS = 5
export const WECHAT_MAX_TEXT_BYTES = 2048

const MAX_AUDIT = 1000
const MAX_DEDUPE = 1000
const MAX_INBOX = 200
const MAX_OUTBOX = 500
const ATTACHMENT_TYPES = ['image', 'voice', 'video', 'file', 'location', 'link', 'miniprogram']

function cleanText(value, max = 10000) {
  return String(value ?? '').trim().slice(0, max)
}

function sessionIdFor(channel, senderId) {
  const hash = createHash('sha256').update(`${channel}:${senderId}`).digest('hex').slice(0, 16)
  return `wx-${hash}`
}

// 把三类入站原始形状归一化成一种：
//   A. 微信客服 sync_msg 条目 {msgid, msgtype, text:{content}, external_userid, open_kfid, send_time, origin}
//   B. 企业微信自建应用回调（解密后）{MsgId, MsgType, Content, FromUserName, AgentID, CreateTime}
//   C. 集成层已归一化的 {msgId/messageId, senderId, text, channel, ...}
// 返回 {channel, msgId, senderId, chatId, chatType:'p2p', msgType, text,
// attachments, receivedAt, replyContext}；事件/客服回声返回 {ignored: 原因}。
export function normalizeWechatInbound(raw) {
  if (!raw || typeof raw !== 'object') return { ignored: 'not-an-object' }

  // A. 微信客服
  if (raw.external_userid || raw.open_kfid) {
    if (raw.msgtype === 'event' || raw.origin === 4) return { ignored: 'kf-event' }
    if (raw.origin !== undefined && raw.origin !== 3) return { ignored: 'not-customer' }
    const msgType = String(raw.msgtype ?? 'text')
    const attachments = ATTACHMENT_TYPES.includes(msgType)
      ? [{ kind: msgType, mediaId: raw[msgType]?.media_id }]
      : []
    return {
      channel: 'wechat-kf',
      msgId: raw.msgid ? String(raw.msgid) : '',
      senderId: String(raw.external_userid ?? ''),
      chatId: `${raw.open_kfid ?? ''}:${raw.external_userid ?? ''}`,
      chatType: 'p2p',
      msgType,
      text: msgType === 'text' ? cleanText(raw.text?.content) : '',
      attachments,
      receivedAt: raw.send_time ? raw.send_time * 1000 : undefined,
      replyContext: { openKfid: raw.open_kfid, externalUserid: raw.external_userid },
    }
  }

  // B. 企业微信自建应用
  if (raw.FromUserName || raw.MsgType) {
    const msgType = String(raw.MsgType ?? 'text').toLowerCase()
    if (msgType === 'event') return { ignored: 'wecom-event' }
    const attachments = ATTACHMENT_TYPES.includes(msgType) ? [{ kind: msgType }] : []
    return {
      channel: 'wecom-app',
      msgId: raw.MsgId ? String(raw.MsgId) : '',
      senderId: String(raw.FromUserName ?? ''),
      chatId: String(raw.FromUserName ?? ''),
      chatType: 'p2p',
      msgType,
      text: msgType === 'text' ? cleanText(raw.Content) : '',
      attachments,
      receivedAt: raw.CreateTime ? Number(raw.CreateTime) * 1000 : undefined,
      replyContext: { agentId: raw.AgentID, toUser: raw.FromUserName },
    }
  }

  // C. 已归一化
  const senderId = String(raw.senderId ?? raw.fromUser ?? raw.externalUserid ?? '')
  if (!senderId) return { ignored: 'no-sender' }
  if (raw.chatType && raw.chatType !== 'p2p') return { ignored: 'group-not-supported' }
  const channel = String(raw.channel ?? 'wechat-kf')
  return {
    channel,
    msgId: String(raw.msgId ?? raw.messageId ?? ''),
    senderId,
    chatId: String(raw.chatId ?? senderId),
    chatType: 'p2p',
    msgType: String(raw.msgType ?? raw.msgtype ?? 'text'),
    text: cleanText(raw.text ?? raw.content),
    attachments: Array.isArray(raw.attachments) ? raw.attachments : [],
    receivedAt: raw.receivedAt ?? raw.sendTime,
    replyContext: raw.replyContext ?? { externalUserid: senderId },
  }
}

export function createWechatBridge({ state, store, sendOutbound, config = {}, onInbound, now = () => Date.now() } = {}) {
  if (!state || typeof state !== 'object') throw new Error('xyx wechat-bridge: 需要 state 对象')
  if (!state.wechatBridge || typeof state.wechatBridge !== 'object') state.wechatBridge = {}
  const box = state.wechatBridge
  if (!box.sessions || typeof box.sessions !== 'object') box.sessions = {}
  if (!Array.isArray(box.outbox)) box.outbox = []
  if (!Array.isArray(box.inbox)) box.inbox = []
  if (!Array.isArray(box.audit)) box.audit = []
  if (!Array.isArray(box.seenMsgIds)) box.seenMsgIds = []

  const save = () => { if (store && typeof store.save === 'function') store.save() }
  // 与 channels/core.js 完全同义：空名单 = 全拒，'*' = 机主显式放行所有人。
  const allowSenders = new Set((config.allowSenders ?? []).map(String))
  const allowAnySender = allowSenders.has('*')
  const windowMs = config.windowMs ?? WECHAT_WINDOW_MS
  const maxPerWindow = config.maxPerWindow ?? WECHAT_WINDOW_MAX_SENDS
  const enforceWindow = config.enforceWindow !== false
  const maxTextBytes = config.maxTextBytes ?? WECHAT_MAX_TEXT_BYTES
  const autoFlush = config.autoFlush !== false
  const handler = onInbound ?? config.onInbound ?? config.onMessage ?? null
  let flushing = false

  function audit(event, fields = {}) {
    box.audit.push({
      id: randomUUID(),
      event,
      channel: fields.channel,
      senderId: fields.senderId,
      sessionId: fields.sessionId,
      msgId: fields.msgId,
      detail: fields.detail ? cleanText(fields.detail, 500) : undefined,
      at: new Date(now()).toISOString(),
    })
    if (box.audit.length > MAX_AUDIT) box.audit.splice(0, box.audit.length - MAX_AUDIT)
  }

  function sessionKey(channel, senderId) {
    return `${channel}:${senderId}`
  }

  function ensureSession(msg) {
    const key = sessionKey(msg.channel, msg.senderId)
    let session = box.sessions[key]
    if (!session) {
      const id = sessionIdFor(msg.channel, msg.senderId)
      session = {
        id,
        channel: msg.channel,
        senderId: msg.senderId,
        chatId: msg.chatId,
        // 会话映射：微信用户 ↔ XYX 对话框/bot。默认一用户一对话框，
        // 宿主可用 bindSession 改绑到已有对话框或指定 bot。
        dialogId: config.dialogIdBySender?.[msg.senderId] ?? `dialog-${id}`,
        botId: config.botIdBySender?.[msg.senderId] ?? config.defaultBotId ?? null,
        replyContext: msg.replyContext ?? {},
        createdAt: new Date(now()).toISOString(),
        lastInboundAt: null,
        lastCustomerAt: null,
        sentInWindow: 0,
        inboundCount: 0,
        outboundCount: 0,
      }
      box.sessions[key] = session
      audit('session-created', { channel: msg.channel, senderId: msg.senderId, sessionId: id })
    }
    if (msg.replyContext) session.replyContext = { ...session.replyContext, ...msg.replyContext }
    return session
  }

  function findSession({ sessionId, channel, senderId } = {}) {
    if (sessionId) return Object.values(box.sessions).find((s) => s.id === sessionId) ?? null
    if (senderId) {
      if (channel) return box.sessions[sessionKey(channel, senderId)] ?? null
      return Object.values(box.sessions).find((s) => s.senderId === String(senderId)) ?? null
    }
    return null
  }

  function windowState(session) {
    if (!enforceWindow) return { open: true, remaining: Infinity, reason: '窗口限制已由 config 关闭' }
    if (!session?.lastCustomerAt) {
      return { open: false, remaining: 0, reason: '还没收到过对方消息，48 小时窗口未开启', hint: '等对方先发一条消息，窗口开启后再回。' }
    }
    const expiresAt = Date.parse(session.lastCustomerAt) + windowMs
    if (now() > expiresAt) {
      return {
        open: false, remaining: 0, expiresAt: new Date(expiresAt).toISOString(),
        reason: `48 小时窗口已过期（对方最后一条消息 ${session.lastCustomerAt}）`,
        hint: '窗口外微信不让主动发消息；等对方再发消息开新窗口，或改用模板/订阅消息等官方触达方式。',
      }
    }
    if (session.sentInWindow >= maxPerWindow) {
      return {
        open: false, remaining: 0, expiresAt: new Date(expiresAt).toISOString(),
        reason: `本窗口已回 ${session.sentInWindow} 条，达到 ${maxPerWindow} 条上限`,
        hint: '把后续内容合并，等对方再发一条消息刷新条数后再回。',
      }
    }
    return {
      open: true,
      remaining: maxPerWindow - session.sentInWindow,
      expiresAt: new Date(expiresAt).toISOString(),
    }
  }

  function publicSession(session) {
    return session ? { ...session, replyContext: { ...session.replyContext } } : null
  }

  // 入站主入口：归一化 → 白名单 → 去重 → 会话映射/窗口刷新 → 交给 onInbound
  // → 回复自动入队并（默认）立即发送。白名单排在去重前面：陌生人先被拒、
  // 机主随后把他加进名单时，平台重投的同一条消息还能正常进来。
  async function handleInbound(raw) {
    const msg = normalizeWechatInbound(raw)
    if (msg.ignored) return { ok: false, ignored: msg.ignored }
    if (!msg.senderId) return { ok: false, ignored: 'no-sender' }
    if (!allowAnySender && !allowSenders.has(msg.senderId)) {
      audit('inbound-denied', {
        channel: msg.channel, senderId: msg.senderId, msgId: msg.msgId,
        detail: '不在 allowSenders 白名单（default-deny），已忽略',
      })
      save()
      return { ok: false, ignored: 'sender-not-allowed' }
    }
    if (!msg.text && !msg.attachments.length) return { ok: false, ignored: 'empty' }
    // 无 msgId 时用 发送者+时间+内容 派生去重键；连时间都没有则不去重
    // （宁可重复处理，不可误杀两条内容相同的真消息）。
    const dedupeKey = msg.msgId
      || (msg.receivedAt ? `derived:${createHash('sha256').update(`${msg.channel}:${msg.senderId}:${msg.receivedAt}:${msg.text}`).digest('hex')}` : '')
    if (dedupeKey) {
      if (box.seenMsgIds.includes(dedupeKey)) {
        audit('inbound-duplicate', { channel: msg.channel, senderId: msg.senderId, msgId: msg.msgId })
        save()
        return { ok: false, ignored: 'duplicate' }
      }
      box.seenMsgIds.push(dedupeKey)
      if (box.seenMsgIds.length > MAX_DEDUPE) box.seenMsgIds.splice(0, box.seenMsgIds.length - MAX_DEDUPE)
    }

    const session = ensureSession(msg)
    const at = msg.receivedAt && Number.isFinite(msg.receivedAt) ? msg.receivedAt : now()
    session.lastInboundAt = new Date(at).toISOString()
    // 对方每发一条，48h 窗口与条数预算刷新（微信客服规则）。
    session.lastCustomerAt = session.lastInboundAt
    session.sentInWindow = 0
    session.inboundCount += 1
    audit('inbound', { channel: msg.channel, senderId: msg.senderId, sessionId: session.id, msgId: msg.msgId })
    save()

    const message = { ...msg, sessionId: session.id, dialogId: session.dialogId, botId: session.botId }
    if (!handler) {
      // 没接处理器的桥不丢消息：落收件箱等宿主来取（listInbox/drainInbox）。
      box.inbox.push({ ...message, queuedAt: new Date(now()).toISOString() })
      if (box.inbox.length > MAX_INBOX) box.inbox.splice(0, box.inbox.length - MAX_INBOX)
      save()
      return { ok: true, queued: true, session: publicSession(session), message }
    }
    let reply
    try {
      reply = await handler(message, publicSession(session))
    } catch (err) {
      audit('inbound-handler-error', {
        channel: msg.channel, senderId: msg.senderId, sessionId: session.id, msgId: msg.msgId,
        detail: String(err?.message ?? err),
      })
      save()
      return { ok: false, error: String(err?.message ?? err), session: publicSession(session), message }
    }
    const texts = reply == null ? []
      : Array.isArray(reply) ? reply
      : typeof reply === 'object' ? (reply.texts ?? (reply.text ? [reply.text] : []))
      : [reply]
    const outbound = []
    for (const text of texts) {
      if (cleanText(text)) outbound.push(enqueueOutbound({ sessionId: session.id, text }))
    }
    let flush = null
    if (outbound.length && autoFlush) flush = await flushOutbox()
    return { ok: true, session: publicSession(session), message, outbound, flush }
  }

  function enqueueOutbound({ sessionId, channel, senderId, text } = {}) {
    const session = findSession({ sessionId, channel, senderId: senderId ? String(senderId) : undefined })
    if (!session) {
      throw new Error('xyx wechat-bridge: 找不到会话——对方还没发过消息，或 sessionId/senderId 写错了')
    }
    const clean = cleanText(text)
    if (!clean) throw new Error('xyx wechat-bridge: 出站文本不能为空')
    const bytes = Buffer.byteLength(clean, 'utf8')
    if (bytes > maxTextBytes) {
      throw new Error(`xyx wechat-bridge: 文本 ${bytes} 字节，超过微信单条 ${maxTextBytes} 字节上限，请拆成多条（注意窗口条数）`)
    }
    if (box.outbox.filter((i) => i.status === 'queued').length >= MAX_OUTBOX) {
      throw new Error(`xyx wechat-bridge: 出站队列已满（${MAX_OUTBOX} 条待发），先 flush 或清理后再入队`)
    }
    const win = windowState(session)
    const item = {
      id: `wxout-${randomBytes(6).toString('base64url')}`,
      sessionId: session.id,
      channel: session.channel,
      senderId: session.senderId,
      dialogId: session.dialogId,
      botId: session.botId,
      text: clean,
      status: 'queued',
      attempts: 0,
      createdAt: new Date(now()).toISOString(),
      sentAt: null,
      providerMsgId: null,
      error: '',
      // 入队时就把窗口提示带上，宿主不用等发送失败才知道发不出去。
      hint: win.open ? '' : `${win.reason}。${win.hint ?? ''}`,
    }
    box.outbox.push(item)
    audit('outbound-queued', { channel: session.channel, senderId: session.senderId, sessionId: session.id, detail: item.hint })
    save()
    return { ...item }
  }

  // 顺序发送队列。超窗/超条数的条目标 blocked 并带提示，不调用 sendOutbound；
  // 发送抛错标 failed 并记原因，可 retryOutbound 后重发。没注入 sendOutbound
  // 时整队原样保留并明说——真机发送需集成层接企业微信/微信客服配置。
  async function flushOutbox() {
    if (flushing) return { sent: 0, blocked: 0, failed: 0, skipped: 'flush-in-progress' }
    if (typeof sendOutbound !== 'function') {
      const queued = box.outbox.filter((i) => i.status === 'queued').length
      return {
        sent: 0, blocked: 0, failed: 0, queued,
        skipped: 'no-sender-configured',
        hint: '未注入 sendOutbound：消息只排队未发出。真机需集成层接企业微信自建应用/微信客服的官方发送接口。',
      }
    }
    flushing = true
    const summary = { sent: 0, blocked: 0, failed: 0 }
    try {
      for (const item of box.outbox) {
        if (item.status !== 'queued') continue
        const session = findSession({ sessionId: item.sessionId })
        if (!session) {
          item.status = 'failed'
          item.error = '会话不存在'
          summary.failed += 1
          continue
        }
        const win = windowState(session)
        if (!win.open) {
          item.status = 'blocked'
          item.hint = `${win.reason}。${win.hint ?? ''}`
          audit('outbound-blocked', { channel: item.channel, senderId: item.senderId, sessionId: item.sessionId, detail: item.hint })
          summary.blocked += 1
          continue
        }
        item.attempts += 1
        try {
          const result = await sendOutbound({
            channel: item.channel,
            senderId: item.senderId,
            toUser: item.senderId,
            externalUserid: session.replyContext?.externalUserid ?? item.senderId,
            openKfid: session.replyContext?.openKfid,
            agentId: session.replyContext?.agentId,
            chatId: session.chatId,
            sessionId: item.sessionId,
            dialogId: item.dialogId,
            botId: item.botId,
            msgType: 'text',
            text: item.text,
            outboxId: item.id,
          })
          item.status = 'sent'
          item.sentAt = new Date(now()).toISOString()
          item.providerMsgId = result?.msgid ?? result?.msgId ?? null
          item.error = ''
          item.hint = ''
          session.sentInWindow += 1
          session.outboundCount += 1
          audit('outbound-sent', { channel: item.channel, senderId: item.senderId, sessionId: item.sessionId, msgId: item.providerMsgId ?? undefined })
          summary.sent += 1
        } catch (err) {
          item.status = 'failed'
          item.error = cleanText(err?.message ?? err, 500)
          audit('outbound-failed', { channel: item.channel, senderId: item.senderId, sessionId: item.sessionId, detail: item.error })
          summary.failed += 1
        }
        save()
      }
    } finally {
      flushing = false
      save()
    }
    summary.queued = box.outbox.filter((i) => i.status === 'queued').length
    return summary
  }

  function retryOutbound(id) {
    const item = box.outbox.find((i) => i.id === id)
    if (!item) throw new Error(`xyx wechat-bridge: 未知出站条目 ${id}`)
    if (item.status === 'sent') throw new Error('xyx wechat-bridge: 这条已经发出去了，不能重发')
    item.status = 'queued'
    item.error = ''
    audit('outbound-requeued', { channel: item.channel, senderId: item.senderId, sessionId: item.sessionId })
    save()
    return { ...item }
  }

  function bindSession({ sessionId, channel, senderId, dialogId, botId } = {}) {
    const session = findSession({ sessionId, channel, senderId: senderId ? String(senderId) : undefined })
    if (!session) throw new Error('xyx wechat-bridge: 找不到要绑定的会话')
    if (dialogId !== undefined) session.dialogId = dialogId
    if (botId !== undefined) session.botId = botId
    audit('session-bound', {
      channel: session.channel, senderId: session.senderId, sessionId: session.id,
      detail: `dialogId=${session.dialogId} botId=${session.botId}`,
    })
    save()
    return publicSession(session)
  }

  return {
    handleInbound,
    normalizeInbound: normalizeWechatInbound,
    enqueueOutbound,
    flushOutbox,
    retryOutbound,
    bindSession,
    getSession: (query) => publicSession(findSession(query)),
    listSessions: () => Object.values(box.sessions).map(publicSession),
    windowState: (query) => windowState(findSession(query)),
    listOutbox: ({ status } = {}) => box.outbox
      .filter((i) => !status || i.status === status)
      .map((i) => ({ ...i })),
    listInbox: () => box.inbox.map((i) => ({ ...i })),
    drainInbox: () => {
      const taken = box.inbox.map((i) => ({ ...i }))
      box.inbox = []
      save()
      return taken
    },
    auditLog: ({ senderId, limit = 100 } = {}) => box.audit
      .filter((e) => !senderId || e.senderId === String(senderId))
      .slice(-Math.max(1, Math.min(Number(limit) || 100, MAX_AUDIT)))
      .map((e) => ({ ...e })),
  }
}
