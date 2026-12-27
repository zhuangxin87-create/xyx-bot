// S9: IM channel adapter layer (Feishu + WeCom only, by owner decision).
//
// One normalized shape in, one normalized shape out, so the Bot team
// never learns platform dialects:
//
// inbound { channel, messageId, chatId, chatType: 'p2p'|'group',
// senderId, senderName?, text, attachments: [], raw}
// outbound { chatId, chatType, text?, card?, imageKey?, replyContext?}
//
// Trust model (code-enforced, see permissions.js channelActor):
// an external IM user is NEVER the owner. Each external chat maps to
// one internal room bound to that channel+chat; the channel actor may
// only post into its own bound room. It cannot create/delete Bots or
// rooms, cannot dispatch, and cannot reach the user-side surface.
// Which Bots an external chat can reach is config, not prompt:
// room membership = allowedBotIds, room admin = defaultBotId, and
// @-mentions only route to members (groups.js routeRoomMessage).
// Session + room memory are therefore isolated per external chat.

import { createHash} from 'node:crypto'
import { channelActor, userActor} from '../permissions.js'

export function externalRoomId(channel, chatId) {
const hash = createHash('sha256').update(`${channel}:${chatId}`).digest('hex').slice(0, 16)
return `ext-${channel}-${hash}`
}

// Bounded dedupe: platforms redeliver (Feishu retries when a handler
// exceeds ~3s, WeCom callbacks repeat). First sight wins.
export function createDedupe(limit = 1000) {
const seen = new Map()
return {
check(id) {
if (!id) return false
if (seen.has(id)) return true
seen.set(id, true)
if (seen.size > limit) seen.delete(seen.keys().next().value)
return false
},
}
}

export function normalizeText(text) {
return typeof text === 'string'? text.trim(): ''
}

// Bridge between one adapter and the runtime. `runtime` is the object
// createRuntime returns (listBots/groups/...); tests inject a mock
// with the same surface. `send` is the adapter's outbound function.
export function createChannelBridge({ channel, runtime, config = {}, send, log = () => {}, frameText, transformReply, afterReplies }) {
const allowedBotIds = config.allowedBotIds?.length? [...config.allowedBotIds]: null
const defaultBotId = config.defaultBotId?? null
// Default-deny identity gate: with no allowlist configured, NO external
// sender is admitted. The owner must list sender ids explicitly
// (XYX_*_ALLOW_SENDERS); a literal '*' entry is the owner's explicit
// opt-in to admit any sender (e.g. public 微信客服), never the default.
const allowSenders = new Set(config.allowSenders?? [])
const allowAnySender = allowSenders.has('*')
const dedupe = createDedupe()

function resolveBots() {
const bots = runtime.listBots()
const byId = new Map(bots.map((b) => [b.id, b]))
const members = (allowedBotIds?? bots.map((b) => b.id)).filter((id) => byId.has(id))
if (members.length === 0) throw new Error(`xyx channels: no allowed bots exist for ${channel}`)
const admin = defaultBotId && members.includes(defaultBotId)
? defaultBotId
: (members.find((id) => byId.get(id).isMain)?? members[0])
return { members, admin}
}

function ensureRoom(msg) {
const roomId = externalRoomId(channel, msg.chatId)
const existing = runtime.groups.listRooms().find((r) => r.id === roomId)
if (existing) return existing
const { members, admin} = resolveBots()
// Room creation is host-side setup authorized by the owner's
// channel config; the external sender never holds this actor.
try {
return runtime.groups.createRoom(userActor(), {
id: roomId,
name: `${channel}:${msg.chatType}:${msg.chatId}`,
adminBotId: admin,
memberBotIds: members,
channelBinding: { channel, chatId: msg.chatId, chatType: msg.chatType},
})
} catch (err) {
// Concurrent first messages from one chat race to create it.
const raced = runtime.groups.listRooms().find((r) => r.id === roomId)
if (raced) return raced
throw err
}
}

async function handleInbound(msg) {
const text = normalizeText(msg.text)
if (!text &&!(msg.attachments?.length)) return { ignored: 'empty'}
if (dedupe.check(msg.messageId)) return { ignored: 'duplicate'}
if (!allowAnySender &&!allowSenders.has(msg.senderId)) {
log(`xyx channels: ${channel} sender ${msg.senderId} not in allowlist (default-deny), ignored`)
return { ignored: 'sender-not-allowed'}
}
const isNewRoom = !runtime.groups.listRooms().some((r) => r.id === externalRoomId(channel, msg.chatId))
const room = ensureRoom(msg)
const actor = channelActor(channel, msg.senderId, room.id)
const withAttachments = msg.attachments?.length
? `${text}\n[附件：${msg.attachments.map((a) => a.kind).join('、')}，渠道 MVP 暂不解析内容]`.trim()
: text
const framed = frameText ? frameText(msg, withAttachments, { room, isNewRoom }) : withAttachments
const { replies} = await runtime.groups.postMessage(actor, room.id, framed)
const bots = new Map(runtime.listBots().map((b) => [b.id, b]))
const sent = []
for (const { botId, reply} of replies) {
const name = bots.get(botId)?.name?? botId
const out = transformReply ? transformReply(reply, msg) : { text: reply }
const text2 = typeof out === 'string' ? out : out.text
if (text2) {
await send({
chatId: msg.chatId,
chatType: msg.chatType,
text: replies.length > 1? `【${name}】${text2}`: text2,
replyContext: msg.replyContext,
})
}
sent.push({ botId, reply: text2, handoff: Boolean(out?.handoff) })
}
if (afterReplies) await afterReplies(msg, sent)
return { roomId: room.id, replies: sent}
}

return { handleInbound, ensureRoom}
}
