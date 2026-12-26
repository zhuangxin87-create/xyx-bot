// @ handoffs: one Bot committing a piece of work to another Bot.
//
// A handoff is a small structured contract — task, context, expected
// output — with a lifecycle the code enforces:
//
// offered -> accepted -> returned
// offered -> declined
// offered / accepted -> stalled (a deadline passed with no contact)
//
// The receiver confirms before work starts (accept, or decline with a
// reason), may ask one clarifying question back (ask-back, answered by
// the sender), reports progress while working, and finally returns the
// result to the sender. Delivery rides the channels S5 already built:
// a group handoff is posted into its room by the sender Bot through
// groups.postMessage (@-ing the receiver); a private handoff is a turn
// in the receiver's root session through turns.sendTurn. Delivery is
// best-effort and reported back to the caller — the record and its
// audit trail are written first, so a failed delivery never unmakes a
// handoff, it only marks how the news travelled.
//
// Two rulings made at S6 kickoff, by the simplest auditable principle:
//
// 1. Records: every lifecycle event writes exactly one entry into the
// team-wide exchange log (kinds handoff-offer / -accept / -decline /
// -ask / -answer / -progress / -return / -stalled), private
// handoffs included (roomId null). There is no second, private
// handoff log to reconcile. The structured working records live in
// state.handoffs, parallel to how rooms live in state.rooms while
// their trail lives in the room log + exchanges.
//
// 2. Timeouts: each handoff carries one deadline for its current phase
// (accept phase, then work phase). Ask-backs, answers and progress
// notes count as contact and push the work-phase deadline out.
// Nothing runs on a background timer in v1: sweepTimeouts(now) is
// an explicit pass (user surface today, a scheduler later) that
// marks overdue open handoffs stalled and raises the alert in three
// places — the record itself, an exchange entry addressed to the
// waiting sender, and the room log for room handoffs. Stalled means
// stalled: no automatic re-dispatch, no retry loop.
//
// Loop safety is structural, not hopeful: the open handoffs form a
// waiting graph (sender -> receiver), and an offer that would close a
// cycle in that graph (A->B open, B->A offered) is refused before it
// is recorded. A chain-depth cap bounds long acyclic chains as well.
// Handing work onward (B passes A's job to C) goes through parentId:
// only the addressed receiver of an accepted handoff may spawn its
// child, and the child inherits the chain id.
//
// Who the parties are is checked in permissions.js before any state
// moves; identity never comes from caller-supplied arguments beyond
// the user naming a sender on the user-side surface.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import { join} from 'node:path'
import { getBot, getRoom, logExchange} from './roster.js'
import {
PermissionDeniedError,
assertCanOfferHandoff,
assertHandoffParty,
botActor,
} from './permissions.js'

export const HANDOFF_STATUSES = Object.freeze(['offered', 'accepted', 'declined', 'returned', 'stalled'])

export const HANDOFF_STATUS_LABELS = Object.freeze({
offered: '待接单',
accepted: '进行中',
declined: '已婉拒',
returned: '已交回',
stalled: '已超时停滞',
})

export const OPEN_HANDOFF_STATUSES = Object.freeze(['offered', 'accepted'])

export const DEFAULT_ACCEPT_TIMEOUT_MS = 15 * 60 * 1000
export const DEFAULT_WORK_TIMEOUT_MS = 2 * 60 * 60 * 1000
export const DEFAULT_MAX_CHAIN_DEPTH = 8

// --- Data operations (no permission logic below this line) ---------------

export function handoffsOf(state) {
if (!state.handoffs || typeof state.handoffs!== 'object') state.handoffs = {}
return state.handoffs
}

function mintHandoffId(state) {
let max = 0
for (const id of Object.keys(handoffsOf(state))) {
const match = /^ho-(\d+)$/.exec(id)
if (match) max = Math.max(max, Number(match[1]))
}
return `ho-${max + 1}`
}

export function createHandoffRecord(state, fields) {
const id = mintHandoffId(state)
const record = {
id,
chainId: fields.chainId?? id,
parentId: fields.parentId?? null,
fromBotId: fields.fromBotId,
toBotId: fields.toBotId,
roomId: fields.roomId?? null,
task: fields.task,
context: fields.context?? '',
expected: fields.expected?? '',
status: 'offered',
createdAt: fields.at,
updatedAt: fields.at,
deadlineAt: fields.deadlineAt,
acceptedAt: null,
returnedAt: null,
stalledAt: null,
stallReason: null,
escalatedToBotId: null,
lastProgressAt: null,
pendingQuestion: null,
lastAnswer: null,
declineReason: null,
result: null,
}
handoffsOf(state)[id] = record
return record
}

export function getHandoff(state, handoffId) {
return handoffsOf(state)[handoffId]?? null
}

export function listHandoffRecords(state, filter = {}) {
let out = Object.values(handoffsOf(state))
if (filter.botId) out = out.filter((h) => h.fromBotId === filter.botId || h.toBotId === filter.botId)
if (filter.status) out = out.filter((h) => h.status === filter.status)
if (filter.roomId!== undefined) out = out.filter((h) => h.roomId === filter.roomId)
if (filter.chainId) out = out.filter((h) => h.chainId === filter.chainId)
out.sort((a, b) => (a.createdAt < b.createdAt? -1: a.createdAt > b.createdAt? 1: a.id < b.id? -1: 1))
return out
}

export function chainLength(state, chainId) {
return Object.values(handoffsOf(state)).filter((h) => h.chainId === chainId).length
}

// The waiting graph: one directed edge sender -> receiver per open
// handoff. findOpenPath walks it (breadth-first) and returns the botId
// path from ->... -> to, or null when no open chain connects them.
// An offer A->B is a loop exactly when a path B ->... -> A is open.
export function findOpenPath(state, fromBotId, toBotId) {
if (fromBotId === toBotId) return [fromBotId]
const edges = new Map()
for (const handoff of Object.values(handoffsOf(state))) {
if (!OPEN_HANDOFF_STATUSES.includes(handoff.status)) continue
if (!edges.has(handoff.fromBotId)) edges.set(handoff.fromBotId, [])
edges.get(handoff.fromBotId).push(handoff.toBotId)
}
const prev = new Map([[fromBotId, null]])
const queue = [fromBotId]
while (queue.length > 0) {
const current = queue.shift()
for (const next of edges.get(current)?? []) {
if (prev.has(next)) continue
prev.set(next, current)
if (next === toBotId) {
const path = [next]
let cursor = current
while (cursor!== null) {
path.unshift(cursor)
cursor = prev.get(cursor)
}
return path
}
queue.push(next)
}
}
return null
}

// --- Frozen prompt section -------------------------------------------------
//
// Like memory, a session's handoff section is rendered once when the
// session is set up and then held stable: a Bot should not watch its
// system prompt mutate mid-conversation. Scope follows the S5 memory
// ruling — a room session's section lists that room's open handoffs, a
// root session's section lists the private (roomless) ones; the other
// scope never leaks in. Snapshots persist under handoffs/snapshots so
// a restart does not silently refresh a live session either.

function snapshotFile(root, sessionId) {
const safe = String(sessionId).replace(/[^a-zA-Z0-9-_]+/g, '_')
return join(root, 'snapshots', `${safe}.json`)
}

function writeFileAtomic(file, content) {
const tmp = `${file}.tmp-${process.pid}`
writeFileSync(tmp, content, 'utf8')
renameSync(tmp, file)
}

// --- Actor-checked service -------------------------------------------------

export function createHandoffsService(runtime, options = {}) {
const { state, store, groups, turns} = runtime
const dataDir = store.dir
const snapshotRoot = join(dataDir, 'handoffs')
const save = () => store.save()
const acceptTimeoutMs = options.acceptTimeoutMs?? DEFAULT_ACCEPT_TIMEOUT_MS
const workTimeoutMs = options.workTimeoutMs?? DEFAULT_WORK_TIMEOUT_MS
const maxChainDepth = options.maxChainDepth?? DEFAULT_MAX_CHAIN_DEPTH
const clock = typeof options.now === 'function'? options.now: () => new Date()
const nowIso = () => new Date(clock()).toISOString()
const deadlineFrom = (baseIso, ms) => new Date(new Date(baseIso).getTime() + ms).toISOString()

function requireHandoff(handoffId) {
const handoff = getHandoff(state, handoffId)
if (!handoff) throw new Error(`xyx-bot-team: unknown handoff: ${handoffId}`)
return handoff
}

function requireText(value, what) {
if (typeof value!== 'string' || value.trim() === '') {
throw new Error(`xyx-bot-team: a handoff needs a non-empty ${what}, got ${JSON.stringify(value)}`)
}
return value.trim()
}

function botName(botId) {
return state.bots[botId]?.name?? botId
}

// The bracketed tag that opens every framed private handoff message,
// built by concatenation on purpose (same lesson as groups' roomTag):
// it names the handoff so the receiving Bot always knows which piece
// of work a message belongs to.
function handoffTag(handoff) {
return '【交接·' + handoff.id + '】'
}

function exchange(handoff, kind, summary, fromBotId, toBotId) {
return logExchange(state, {
fromBotId,
toBotId,
roomId: handoff.roomId,
kind,
summary: String(summary?? '').slice(0, 200),
})
}

function roomNote(handoff, from, kind, text) {
if (!handoff.roomId ||!groups) return
groups.appendLog(handoff.roomId, { from, kind, text})
}

// Best-effort delivery of one framed message from one Bot to another
// over the handoff's own channel. Never throws: the outcome is
// reported to the caller and the state transition stands either way.
async function notify(handoff, fromBotId, toBotId, text) {
const mode = handoff.roomId? 'room-post': 'dm-turn'
try {
if (handoff.roomId) {
if (!groups) return { mode, error: 'this runtime has no groups service to post through'}
await groups.postMessage(botActor(fromBotId), handoff.roomId, text)
return { mode}
}
if (!turns) return { mode, error: "this runtime has no conversation services to deliver through"}
await turns.sendTurn(toBotId, text)
return { mode}
} catch (error) {
return { mode, error: error.message}
}
}

function offerText(handoff) {
const lines = [
`交接给你一件活（编号 ${handoff.id}）：`,
`任务：${handoff.task}`,
`背景：${handoff.context || '（无补充背景）'}`,
`期望产出：${handoff.expected || '（按任务说明交付）'}`,
`接单请用 team_accept_handoff（编号 ${handoff.id}），接不了用 team_decline_handoff 并说明原因；有不清楚的先用 team_ask_about_handoff 问我。`,
]
if (handoff.roomId) return `@${botName(handoff.toBotId)} ` + lines.join('\n')
return `${handoffTag(handoff)}${botName(handoff.fromBotId)}（${handoff.fromBotId}）把一件活交给你：\n` + lines.slice(1).join('\n')
}

// Contact from either party while work is in flight: the work-phase
// deadline is measured from the last sign of life, not from accept.
function touchProgress(handoff, at) {
handoff.lastProgressAt = at
if (handoff.status === 'accepted') handoff.deadlineAt = deadlineFrom(at, workTimeoutMs)
}

return {
// --- lifecycle ----------------------------------------------------

async offer(actor, def = {}) {
const senderBotId = def.fromBotId?? (actor.kind === 'bot'? actor.botId: null)
if (!senderBotId) {
throw new Error('xyx-bot-team: a user-side handoff offer must name fromBotId')
}
const room = def.roomId? getRoom(state, def.roomId): null
if (def.roomId &&!room) throw new Error(`xyx-bot-team: unknown room: ${def.roomId}`)
assertCanOfferHandoff(state, actor, senderBotId, def.toBotId, room)
const task = requireText(def.task, 'task')

let chainId = null
if (def.parentId) {
const parent = getHandoff(state, def.parentId)
if (!parent) throw new Error(`xyx-bot-team: unknown parent handoff: ${def.parentId}`)
if (parent.toBotId!== senderBotId) {
throw new Error(
`xyx-bot-team: only the receiver of ${parent.id} (${parent.toBotId}) can hand its work onward; ${senderBotId} is not that Bot`,
)
}
if (parent.status!== 'accepted') {
throw new Error(`xyx-bot-team: handoff ${parent.id} is ${parent.status}; accept it before handing its work onward`)
}
chainId = parent.chainId
if (chainLength(state, chainId) >= maxChainDepth) {
throw new Error(`xyx-bot-team: handoff chain ${chainId} already has ${maxChainDepth} links; refusing to extend it further`)
}
}

const loopPath = findOpenPath(state, def.toBotId, senderBotId)
if (loopPath) {
const cycle = [senderBotId,...loopPath].join(' -> ')
throw new Error(`xyx-bot-team: handoff ${senderBotId} -> ${def.toBotId} would close a waiting loop (${cycle}); refusing it`)
}

const at = nowIso()
const handoff = createHandoffRecord(state, {
fromBotId: senderBotId,
toBotId: def.toBotId,
roomId: def.roomId?? null,
task,
context: typeof def.context === 'string'? def.context.trim(): '',
expected: typeof def.expected === 'string'? def.expected.trim(): '',
parentId: def.parentId?? null,
chainId,
at,
deadlineAt: deadlineFrom(at, acceptTimeoutMs),
})
exchange(handoff, 'handoff-offer', `交接 ${handoff.id}：${task}`, senderBotId, def.toBotId)
roomNote(handoff, senderBotId, 'handoff-offer', `${botName(senderBotId)} 把交接 ${handoff.id} 交给 ${botName(def.toBotId)}：${task}`)
save()

const delivery = await notify(handoff, senderBotId, def.toBotId, offerText(handoff))
return { handoff, delivery}
},

async accept(actor, handoffId) {
const handoff = requireHandoff(handoffId)
assertHandoffParty(state, actor, handoff, 'receiver', 'accepting a handoff')
if (handoff.status!== 'offered') {
throw new Error(`xyx-bot-team: handoff ${handoff.id} is ${handoff.status}; only an offered handoff can be accepted`)
}
const at = nowIso()
handoff.status = 'accepted'
handoff.acceptedAt = at
handoff.lastProgressAt = at
handoff.deadlineAt = deadlineFrom(at, workTimeoutMs)
handoff.updatedAt = at
exchange(handoff, 'handoff-accept', `交接 ${handoff.id} 已接单`, handoff.toBotId, handoff.fromBotId)
roomNote(handoff, handoff.toBotId, 'handoff-accept', `${botName(handoff.toBotId)} 接下了交接 ${handoff.id}`)
save()
const text = handoff.roomId
? `@${botName(handoff.fromBotId)} 交接 ${handoff.id} 已接单，我开始处理。`
: `${handoffTag(handoff)}${botName(handoff.toBotId)} 已接单，开始处理。`
const delivery = await notify(handoff, handoff.toBotId, handoff.fromBotId, text)
return { handoff, delivery}
},

async decline(actor, handoffId, reason = '') {
const handoff = requireHandoff(handoffId)
assertHandoffParty(state, actor, handoff, 'receiver', 'declining a handoff')
if (handoff.status!== 'offered') {
throw new Error(`xyx-bot-team: handoff ${handoff.id} is ${handoff.status}; only an offered handoff can be declined`)
}
const at = nowIso()
handoff.status = 'declined'
handoff.declineReason = typeof reason === 'string'? reason.trim(): ''
handoff.updatedAt = at
exchange(handoff, 'handoff-decline', `交接 ${handoff.id} 被婉拒${handoff.declineReason? `：${handoff.declineReason}`: ''}`, handoff.toBotId, handoff.fromBotId)
roomNote(handoff, handoff.toBotId, 'handoff-decline', `${botName(handoff.toBotId)} 婉拒了交接 ${handoff.id}${handoff.declineReason? `：${handoff.declineReason}`: ''}`)
save()
const text = handoff.roomId
? `@${botName(handoff.fromBotId)} 交接 ${handoff.id} 我接不了${handoff.declineReason? `：${handoff.declineReason}`: ''}。`
: `${handoffTag(handoff)}${botName(handoff.toBotId)} 婉拒了这件活${handoff.declineReason? `：${handoff.declineReason}`: ''}。`
const delivery = await notify(handoff, handoff.toBotId, handoff.fromBotId, text)
return { handoff, delivery}
},

async askBack(actor, handoffId, question) {
const handoff = requireHandoff(handoffId)
assertHandoffParty(state, actor, handoff, 'receiver', 'asking back on a handoff')
if (!OPEN_HANDOFF_STATUSES.includes(handoff.status)) {
throw new Error(`xyx-bot-team: handoff ${handoff.id} is ${handoff.status}; questions only make sense while it is open`)
}
if (handoff.pendingQuestion) {
throw new Error(`xyx-bot-team: handoff ${handoff.id} already has an unanswered question; wait for the answer before asking another`)
}
const text = requireText(question, 'question')
const at = nowIso()
handoff.pendingQuestion = { text, at, byBotId: handoff.toBotId}
touchProgress(handoff, at)
handoff.updatedAt = at
exchange(handoff, 'handoff-ask', `交接 ${handoff.id} 反问：${text}`, handoff.toBotId, handoff.fromBotId)
save()
const framed = handoff.roomId
? `@${botName(handoff.fromBotId)} 交接 ${handoff.id} 我先确认一件事：${text}（请用 team_answer_handoff_question 回我）`
: `${handoffTag(handoff)}${botName(handoff.toBotId)} 反问：${text}（请用 team_answer_handoff_question 回复）`
const delivery = await notify(handoff, handoff.toBotId, handoff.fromBotId, framed)
return { handoff, delivery}
},

async answerAsk(actor, handoffId, answer) {
const handoff = requireHandoff(handoffId)
assertHandoffParty(state, actor, handoff, 'sender', 'answering a handoff question')
if (!handoff.pendingQuestion) {
throw new Error(`xyx-bot-team: handoff ${handoff.id} has no unanswered question to answer`)
}
const text = requireText(answer, 'answer')
const at = nowIso()
handoff.lastAnswer = {
question: handoff.pendingQuestion.text,
answer: text,
at,
byBotId: handoff.fromBotId,
}
handoff.pendingQuestion = null
touchProgress(handoff, at)
handoff.updatedAt = at
exchange(handoff, 'handoff-answer', `交接 ${handoff.id} 答复：${text}`, handoff.fromBotId, handoff.toBotId)
save()
const framed = handoff.roomId
? `@${botName(handoff.toBotId)} 交接 ${handoff.id} 你问的事：${text}`
: `${handoffTag(handoff)}${botName(handoff.fromBotId)} 答复你问的事：${text}`
const delivery = await notify(handoff, handoff.fromBotId, handoff.toBotId, framed)
return { handoff, delivery}
},

noteProgress(actor, handoffId, note) {
const handoff = requireHandoff(handoffId)
assertHandoffParty(state, actor, handoff, 'receiver', 'reporting progress on a handoff')
if (handoff.status!== 'accepted') {
throw new Error(`xyx-bot-team: handoff ${handoff.id} is ${handoff.status}; progress is reported on an accepted handoff`)
}
const text = requireText(note, 'progress note')
const at = nowIso()
touchProgress(handoff, at)
handoff.updatedAt = at
exchange(handoff, 'handoff-progress', `交接 ${handoff.id} 进度：${text}`, handoff.toBotId, handoff.fromBotId)
roomNote(handoff, handoff.toBotId, 'handoff-progress', `${botName(handoff.toBotId)} 汇报交接 ${handoff.id} 进度：${text}`)
save()
return { handoff}
},

async returnResult(actor, handoffId, outcome = {}) {
const handoff = requireHandoff(handoffId)
assertHandoffParty(state, actor, handoff, 'receiver', 'returning a handoff')
if (handoff.status!== 'accepted') {
throw new Error(`xyx-bot-team: handoff ${handoff.id} is ${handoff.status}; only an accepted handoff can be returned`)
}
const result = requireText(outcome.result, 'result')
const at = nowIso()
handoff.status = 'returned'
handoff.returnedAt = at
handoff.result = {
summary: result,
file: typeof outcome.resultFile === 'string' && outcome.resultFile.trim()!== ''? outcome.resultFile.trim(): null,
}
handoff.updatedAt = at
exchange(handoff, 'handoff-return', `交接 ${handoff.id} 交回：${result}`, handoff.toBotId, handoff.fromBotId)
roomNote(handoff, handoff.toBotId, 'handoff-return', `${botName(handoff.toBotId)} 交回了交接 ${handoff.id}：${result}`)
save()
const fileLine = handoff.result.file? `（完整产出在文件：${handoff.result.file}）`: ''
const text = handoff.roomId
? `@${botName(handoff.fromBotId)} 交接 ${handoff.id} 已交回：${result}${fileLine}`
: `${handoffTag(handoff)}${botName(handoff.toBotId)} 已交回：${result}${fileLine}`
const delivery = await notify(handoff, handoff.toBotId, handoff.fromBotId, text)
return { handoff, delivery}
},

// --- timeout sweep --------------------------------------------------

// One explicit pass over the open handoffs. Anything whose current
// phase deadline has passed is marked stalled and alerted (record +
// exchange entry to the waiting sender + room log line); the newly
// stalled records are returned so the caller can notify further.
// Nothing is re-dispatched and nothing retries — a human or the
// sender Bot decides what happens next.
sweepTimeouts(at) {
const now = at? new Date(at).toISOString(): nowIso()
const stalled = []
for (const handoff of Object.values(handoffsOf(state))) {
if (!OPEN_HANDOFF_STATUSES.includes(handoff.status)) continue
if (handoff.deadlineAt > now) continue
const phase = handoff.status
handoff.status = 'stalled'
handoff.stalledAt = now
handoff.stallReason = phase === 'offered'? 'accept-timeout': 'work-timeout'
const room = handoff.roomId? getRoom(state, handoff.roomId): null
handoff.escalatedToBotId = room && room.adminBotId!== handoff.fromBotId? room.adminBotId: null
handoff.updatedAt = now
const reasonText = phase === 'offered'? '超时无人接单': '接单后超时没有交回'
exchange(
handoff,
'handoff-stalled',
`交接 ${handoff.id} 已停滞：${reasonText}${handoff.escalatedToBotId? `（已抄送群管理员 ${handoff.escalatedToBotId}）`: ''}`,
null,
handoff.fromBotId,
)
roomNote(handoff, 'system', 'handoff-stalled', `交接 ${handoff.id} 已停滞：${reasonText}，请发起方 ${botName(handoff.fromBotId)} 跟进`)
stalled.push(handoff)
}
if (stalled.length > 0) save()
return stalled
},

// --- reads ------------------------------------------------------------

getHandoff(handoffId) {
return getHandoff(state, handoffId)
},

// What one actor may see: the user sees the whole board; a Bot sees
// only handoffs it is a party to; an unbound session sees nothing.
listFor(actor, filter = {}) {
if (actor.kind === 'unknown') {
throw new PermissionDeniedError('listing handoffs is not available to an unbound session')
}
const scoped = actor.kind === 'bot'? {...filter, botId: actor.botId}: filter
return listHandoffRecords(state, scoped)
},

// The frozen handoff section for one Bot session: its open
// handoffs in this session's scope (the room's, for a room session;
// the private ones, for a root session), rendered once and then
// held stable — including across restarts, via the snapshot file.
frozenSectionFor(sessionId, botId, roomId = null) {
const file = snapshotFile(snapshotRoot, sessionId)
if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
const bot = getBot(state, botId)
if (!bot) return { sessionId, botId, text: '', persisted: false}
const open = listHandoffRecords(state, { roomId: roomId?? null})
.filter((h) => OPEN_HANDOFF_STATUSES.includes(h.status))
.filter((h) => h.fromBotId === botId || h.toBotId === botId)
if (open.length === 0) {
return { sessionId, botId, frozenAt: nowIso(), text: '', persisted: false}
}
const lines = [
`以下是你（${bot.name}）当前未完成的交接，本段在本次会话开始时冻结，会话中新发生的交接从下一段会话起出现在这里；最新状态以 team_list_handoffs 为准：`,
]
for (const handoff of open) {
const label = HANDOFF_STATUS_LABELS[handoff.status]
if (handoff.toBotId === botId) {
let line = `- 待你处理：${botName(handoff.fromBotId)}（${handoff.fromBotId}）交给你的交接 ${handoff.id}，状态：${label}。任务：${handoff.task}`
if (handoff.context) line += `；背景：${handoff.context}`
if (handoff.expected) line += `；期望产出：${handoff.expected}`
line += `；本阶段截止：${handoff.deadlineAt.slice(0, 16).replace('T', ' ')}`
lines.push(line)
} else {
let line = `- 你交出的：给 ${botName(handoff.toBotId)}（${handoff.toBotId}）的交接 ${handoff.id}，状态：${label}。任务：${handoff.task}`
if (handoff.pendingQuestion) line += `；对方反问你：${handoff.pendingQuestion.text}（等你用 team_answer_handoff_question 回复）`
lines.push(line)
}
}
const snapshot = {
sessionId,
botId,
roomId: roomId?? null,
frozenAt: nowIso(),
text: lines.join('\n'),
}
mkdirSync(join(snapshotRoot, 'snapshots'), { recursive: true})
writeFileAtomic(file, `${JSON.stringify(snapshot, null, 2)}\n`)
return snapshot
},

dropFrozenSection(sessionId) {
rmSync(snapshotFile(snapshotRoot, sessionId), { force: true})
},
}
}
