// Feishu (飞书) adapter: enterprise self-built app + bot capability,
// events over the official SDK long connection (no public webhook),
// sends over the Open API. The SDK is an optional dependency loaded
// lazily so installs without Feishu never pay for it; tests inject a
// fake SDK via config.sdk.
//
// Inbound event: im.message.receive_v1. The handler must return fast
// (Feishu retries after ~3s), so handling is fire-and-forget with
// dedupe in core.js absorbing redelivery.

export function parseFeishuEvent(data) {
  const message = data?.message ?? data?.event?.message
  if (!message) return null
  let content = {}
  try { content = JSON.parse(message.content ?? '{}') } catch { content = {} }
  let text = typeof content.text === 'string' ? content.text : ''
  // Strip @_user_N placeholders; keep the rest so "@销售 ..." typed by
  // the user still routes by Bot name inside the room.
  for (const mention of message.mentions ?? []) {
    if (mention.key) text = text.split(mention.key).join(' ')
  }
  const attachments = []
  if (message.message_type === 'image') attachments.push({ kind: 'image', imageKey: content.image_key })
  if (message.message_type === 'file') attachments.push({ kind: 'file', fileKey: content.file_key, fileName: content.file_name })
  if (message.message_type === 'audio') attachments.push({ kind: 'audio', fileKey: content.file_key })
  return {
    channel: 'feishu',
    messageId: message.message_id,
    chatId: message.chat_id,
    chatType: message.chat_type === 'group' ? 'group' : 'p2p',
    senderId: data?.sender?.sender_id?.open_id ?? data?.event?.sender?.sender_id?.open_id ?? 'unknown',
    text: text.replace(/\s+/g, ' ').trim(),
    attachments,
    raw: data,
  }
}

export function createFeishuAdapter(config = {}, { onMessage, log = () => {} } = {}) {
  let client = config.client ?? null
  let wsClient = null

  async function loadSdk() {
    if (config.sdk) return config.sdk
    try {
      return await import('@larksuiteoapi/node-sdk')
    } catch {
      throw new Error('xyx channels: feishu enabled but @larksuiteoapi/node-sdk is not installed (optional dependency)')
    }
  }

  async function send({ chatId, text, card, imageKey }) {
    if (!client) throw new Error('xyx channels: feishu adapter not started')
    const msgType = card ? 'interactive' : imageKey ? 'image' : 'text'
    const content = card ? card : imageKey ? { image_key: imageKey } : { text }
    const res = await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, msg_type: msgType, content: JSON.stringify(content) },
    })
    if (res?.code && res.code !== 0) {
      throw new Error(`xyx channels: feishu send failed code=${res.code} msg=${res.msg ?? ''}`)
    }
    return res
  }

  async function start() {
    if (!config.appId || !config.appSecret) {
      throw new Error('xyx channels: feishu needs appId/appSecret (env XYX_FEISHU_APP_ID / XYX_FEISHU_APP_SECRET)')
    }
    const lark = await loadSdk()
    client = client ?? new lark.Client({ appId: config.appId, appSecret: config.appSecret })
    const dispatcher = new lark.EventDispatcher({})
    dispatcher.register({
      'im.message.receive_v1': async (data) => {
        const msg = parseFeishuEvent(data)
        if (!msg) return
        // Do not await the team turn: Feishu retries slow handlers.
        Promise.resolve(onMessage(msg)).catch((err) => log(`xyx channels: feishu handle failed: ${err.message}`))
      },
    })
    wsClient = new lark.WSClient({ appId: config.appId, appSecret: config.appSecret })
    await wsClient.start({ eventDispatcher: dispatcher })
    log('xyx channels: feishu long connection started')
  }

  async function stop() {
    // SDK WSClient has no documented stop in all versions; close if present.
    try { wsClient?.close?.() } catch { /* ignore */ }
    wsClient = null
  }

  return { id: 'feishu', start, stop, send }
}
