// 对话框系统（0.12.0）：一个项目 / 一件事 = 一个对话框。
//
// 用户原话：「要有对话框 一个项目一个事件一个对话框 要开新的事情
// 再有新的对话框 这样方便了解之前聊过什么 才能继续深入」。
//
// 对话框是面板层的会话容器，落 state.json 持久化（重启还在）：
// - 每个对话框绑一位成员、多位成员或一个群，标题可改；
// - 消息流完整记录用户消息、Bot 回复、派活产出与系统事件；
// - 在对话框里继续发消息时，把该对话框的历史摘要注入本轮
// （contextFrame），Bot 知道之前聊过什么、接着深入；
// - 工作台派活按 sourceKey 自动建 / 归入对应对话框，产出回对话框；
// - 未读数与干活中状态挂在对话框上，列表一眼看清。
//
// 只学 Grok Bot / 微信会话列表的结构清晰度，不搬皮肤。

let seq = 0
function newId(prefix) {
seq += 1
return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function cleanTitle(title, fallback) {
const t = String(title?? '').replace(/\s+/g, ' ').trim()
return (t || fallback || '新事情').slice(0, 60)
}

export function titleFromText(text, fallback = '新事情') {
const first = String(text?? '').split('\n').map((s) => s.trim()).find(Boolean) || ''
return cleanTitle(first.slice(0, 28), fallback)
}

// 进度状态（0.18.0）：对话列表一眼看清做到哪——进行中/做到一半/
// 等你确认/已完成/待开始。手动可设，忙碌/失败/重启打断自动落状态。
export const PROGRESS_STATUSES = {
doing: '进行中', half: '做到一半', waiting: '等你确认', done: '已完成', todo: '待开始',
}
const PROGRESS_ORDER = { waiting: 0, half: 1, doing: 2, todo: 3, done: 4 }
export function deriveProgress(d) {
const p = d.progress && typeof d.progress === 'object' ? d.progress : {}
let status = PROGRESS_STATUSES[p.status] ? p.status : null
if (d.busy) status = 'doing'
if (!status) {
const msgs = Array.isArray(d.messages) ? d.messages : []
const last = [...msgs].reverse().find((m) => m.role !== 'system') ?? msgs[msgs.length - 1]
if (!last || msgs.length <= 1) status = 'todo'
else if (last.role === 'user') status = 'half'
else status = 'waiting'
}
return {
status, label: PROGRESS_STATUSES[status],
step: p.step ?? null, nextAction: p.nextAction ?? (status === 'half' ? '点进来接着上次继续' : null),
pinned: p.pinned === true, updatedAt: p.updatedAt ?? d.updatedAt ?? null,
}
}

export function createDialogsService(runtime) {
const { state, store} = runtime
const save = () => store.save()
if (!state.dialogs || typeof state.dialogs!== 'object') state.dialogs = {}

// 重启恢复：干活中是「此刻」的事实，进程重启后不可能还在干。
// 上次忙到一半被关掉的对话框，标回空闲并留一条系统事件说明，
// 不让假忙状态永远挂在列表上。
let recovered = false
for (const d of Object.values(state.dialogs)) {
if (d.busy) {
d.busy = false
d.messages = Array.isArray(d.messages)? d.messages: []
d.messages.push({
id: newId('dm'), role: 'system', botId: null,
text: '上次执行被重启打断，已恢复为空闲；可以直接在这个对话框里继续。',
at: new Date().toISOString(),
})
d.updatedAt = new Date().toISOString()
d.progress = {...(d.progress ?? {}), status: 'half', nextAction: '上次被重启打断，点进来断点续做', updatedAt: d.updatedAt}
recovered = true
}
}
if (recovered) save()

function botName(botId) {
return state.bots?.[botId]?.name?? botId
}

function requireDialog(dialogId) {
const d = state.dialogs[dialogId]
if (!d) throw new Error(`xyx-bot-team: unknown dialog: ${dialogId}`)
return d
}

function summary(d) {
const msgs = Array.isArray(d.messages)? d.messages: []
const last = msgs[msgs.length - 1]?? null
return {
id: d.id,
title: d.title,
kind: d.kind,
botId: d.botId?? null,
roomId: d.roomId?? null,
memberBotIds: d.memberBotIds?? [],
sourceKey: d.sourceKey?? null,
busy: d.busy === true,
progress: deriveProgress(d),
unread: d.unread?? 0,
messageCount: msgs.length,
lastMessage: last
? {
role: last.role,
botId: last.botId?? null,
preview: String(last.title? ``: '')
+ String(last.text?? '').replace(/\s+/g, ' ').slice(0, 80),
at: last.at,
}
: null,
createdAt: d.createdAt,
updatedAt: d.updatedAt,
}
}

function append(dialogId, entry, options = {}) {
const d = requireDialog(dialogId)
if (!Array.isArray(d.messages)) d.messages = []
const record = {
id: newId('dm'),
role: entry.role?? 'system',
botId: entry.botId?? null,
title: entry.title?? null,
text: String(entry.text?? ''),
at: entry.at?? new Date().toISOString(),
// 真执行产出附件（0.15.0）：文件/视频/生图提示词卡的下载信息随消息落盘。
attachment: entry.attachment && typeof entry.attachment === 'object'
? {
kind: String(entry.attachment.kind?? 'file'),
name: String(entry.attachment.name?? ''),
size: Number(entry.attachment.size?? 0) || 0,
downloadPath: String(entry.attachment.downloadPath?? ''),
}
: null,
}
d.messages.push(record)
d.updatedAt = record.at
if (record.role === 'system' && /执行失败|发送失败|被重启打断/.test(record.text)) {
d.progress = {...(d.progress ?? {}), status: 'half', nextAction: '上次没跑完，点进来断点续做', updatedAt: record.at}
}
// Bot 回复 / 产出默认计未读（派活的人可能不在这个对话框里看）；
// 正在对话框里聊时由调用方传 read:true 或事后 markRead。
if ((record.role === 'bot' || record.role === 'artifact') && options.read!== true) {
d.unread = (d.unread?? 0) + 1
}
save()
return record
}

function create(def = {}) {
const roomId = def.roomId?? null
let memberBotIds = Array.isArray(def.memberBotIds)? [...new Set(def.memberBotIds.filter(Boolean))]: []
if (def.botId &&!memberBotIds.includes(def.botId)) memberBotIds.unshift(def.botId)
if (roomId) {
const room = state.rooms?.[roomId]
if (!room) throw new Error(`xyx-bot-team: unknown room: ${roomId}`)
if (memberBotIds.length === 0) memberBotIds = [...(room.memberBotIds?? [])]
}
for (const botId of memberBotIds) {
if (!state.bots?.[botId]) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
}
if (!roomId && memberBotIds.length === 0) {
throw new Error('xyx-bot-team: 新建对话框要选一位成员（或一个群）')
}
const fallbackTitle = roomId
? `${state.rooms[roomId].name || roomId} · 群聊`
: `${memberBotIds.map(botName).join('、')} · 新事情`
const now = new Date().toISOString()
const d = {
id: def.id?? newId('dlg'),
title: cleanTitle(def.title, fallbackTitle),
kind: def.kind?? (roomId? 'room': memberBotIds.length > 1? 'project': 'bot'),
botId: memberBotIds.length === 1? memberBotIds[0]: (def.botId?? null),
roomId,
memberBotIds,
sourceKey: def.sourceKey?? null,
busy: false,
unread: 0,
messages: [],
createdAt: now,
updatedAt: now,
}
state.dialogs[d.id] = d
save()
append(d.id, {
role: 'system',
text: `对话框「${d.title}」已开，参与：${memberBotIds.map(botName).join('、') || '—'}${roomId? `（群 ${state.rooms[roomId].name || roomId}）`: ''}。这件事的来龙去脉都记在这里，之后回来接着聊。`,
})
return summary(d)
}

// 按 sourceKey 找对应对话框，没有就建——工作台派活归入的落点。
function ensureForSource(sourceKey, def = {}) {
const existing = Object.values(state.dialogs).find((d) => d.sourceKey === sourceKey)
if (existing) {
// 归入时补齐参与成员（同一张卡这次派给了另一位）。
const add = (def.memberBotIds?? (def.botId? [def.botId]: []))
.filter((id) => state.bots?.[id] &&!existing.memberBotIds.includes(id))
if (add.length) {
existing.memberBotIds.push(...add)
if (existing.memberBotIds.length > 1 && existing.kind === 'bot') existing.kind = 'project'
existing.updatedAt = new Date().toISOString()
save()
}
return summary(existing)
}
return create({...def, sourceKey})
}

// 老群聊补对话框：升级前建的群，第一次列对话框时自动补一个，
// 并把已有群日志导入消息流——之前聊过什么不丢。
function ensureRoomDialogs() {
for (const room of Object.values(state.rooms?? {})) {
const sourceKey = `room:${room.id}`
if (Object.values(state.dialogs).some((d) => d.sourceKey === sourceKey)) continue
const created = create({
title: `${room.name || room.id} · 群聊`,
kind: 'room',
roomId: room.id,
sourceKey,
})
const d = requireDialog(created.id)
const log = (state.roomLog?? []).filter((e) => e.roomId === room.id)
for (const e of log) {
d.messages.push({
id: newId('dm'),
role: e.from === 'user'? 'user': e.kind === 'system'? 'system': 'bot',
botId: e.from && e.from!== 'user'? e.from: null,
title: e.kind && e.kind!== 'message'? e.kind: null,
text: String(e.text?? ''),
at: e.at?? d.createdAt,
})
}
if (log.length) d.updatedAt = log[log.length - 1].at?? d.updatedAt
d.unread = 0
save()
}
}

function list() {
ensureRoomDialogs()
return Object.values(state.dialogs)
.map(summary)
.sort((a, b) =>
(Number(b.progress.pinned) - Number(a.progress.pinned))
|| (PROGRESS_ORDER[a.progress.status] - PROGRESS_ORDER[b.progress.status])
|| String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

function get(dialogId, options = {}) {
const d = requireDialog(dialogId)
if (options.markRead!== false && (d.unread?? 0) > 0) {
d.unread = 0
save()
}
return {...summary(d), messages: [...(d.messages?? [])]}
}

function rename(dialogId, title) {
const d = requireDialog(dialogId)
d.title = cleanTitle(title, d.title)
d.updatedAt = new Date().toISOString()
save()
return summary(d)
}

function remove(dialogId) {
const d = requireDialog(dialogId)
delete state.dialogs[dialogId]
save()
return summary(d)
}

function markRead(dialogId) {
const d = requireDialog(dialogId)
d.unread = 0
save()
return summary(d)
}

function setBusy(dialogId, busy) {
const d = requireDialog(dialogId)
d.busy = busy === true
save()
return summary(d)
}

// 历史摘要注入：继续发消息时带上这个对话框之前聊过什么。
// 确定性摘要（不烧一次模型调用）：标题、参与者、最近若干条
// 截断原文。Bot 据此接着深入，不重复已定的事。
function contextFrame(dialogId) {
const d = requireDialog(dialogId)
const msgs = (d.messages?? []).filter((m) => m.role!== 'system')
const recent = msgs.slice(-10)
const lines = [
`对话框「${d.title}」：这是我们就这件事专开的对话框，参与：${(d.memberBotIds?? []).map(botName).join('、') || '—'}。`,
]
if (recent.length) {
lines.push(`之前在这个对话框里聊过 ${msgs.length} 条，最近的是：`)
for (const m of recent) {
const who = m.role === 'user'? '用户': m.role === 'artifact'? `${botName(m.botId)}的产出`: botName(m.botId)
const head = m.title? ``: ''
lines.push(`- ${who}：${head}${String(m.text?? '').replace(/\s+/g, ' ').slice(0, 280)}`)
}
lines.push('请接着上面的来龙去脉继续深入：已定的口径不要推翻重来，缺的信息直接问，不要重复已经交付过的内容。')
} else {
lines.push('这是这个对话框的第一件事，按标题和用户接下来的话开干。')
}
return lines.join('\n')
}

function setProgress(dialogId, patch = {}) {
const d = requireDialog(dialogId)
const cur = d.progress && typeof d.progress === 'object' ? d.progress : {}
const next = {...cur}
if (patch.status !== undefined) {
if (!PROGRESS_STATUSES[patch.status]) throw new Error(`xyx-bot-team: 未知进度状态 ${JSON.stringify(patch.status)}（可用 ${Object.keys(PROGRESS_STATUSES).join('/')}）`)
next.status = patch.status
}
if (patch.step !== undefined) next.step = patch.step ? String(patch.step).slice(0, 120) : null
if (patch.nextAction !== undefined) next.nextAction = patch.nextAction ? String(patch.nextAction).slice(0, 120) : null
if (patch.pinned !== undefined) next.pinned = patch.pinned === true
next.updatedAt = new Date().toISOString()
next.history = [...(Array.isArray(cur.history) ? cur.history : []), {at: next.updatedAt, status: next.status ?? null, step: next.step ?? null}].slice(-30)
d.progress = next
d.updatedAt = next.updatedAt
save()
if (patch.note) append(dialogId, {role: 'system', text: `进度更新：${PROGRESS_STATUSES[next.status] ?? ''}${next.step ? ` · ${next.step}` : ''}${patch.note ? `（${patch.note}）` : ''}`})
return summary(d)
}

return {
create, ensureForSource, ensureRoomDialogs, list, get, rename, remove,
markRead, setBusy, append, contextFrame, summary, setProgress,
raw: (dialogId) => requireDialog(dialogId),
}
}
