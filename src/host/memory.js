// Three-scope memory: what the team remembers, and who may read it.
//
// Scopes, from narrowest to widest:
// bot — a Bot's private notes. Only that Bot (and the user) may read
// or write them; no other Bot can reach them on any path.
// group — notes shared inside one room. Only members of that room may
// read or write them. S4 landed the interface and the on-disk shape;
// S5 made rooms real, and the live in-room round-trip (a member Bot
// writing and reading group notes inside its room session) is covered
// by the S5 verification scripts.
// team — facts any Bot may read. Every entry carries the Bot that
// wrote it and when, because shared memory is a convenience,
// not an authority: readers are told to re-check volatile facts
// at their source instead of trusting the note.
//
// On disk, under the plugin's data directory:
// memory/bots/<botId>/<entryId>.md
// memory/groups/<roomId>/<entryId>.md
// memory/team/<entryId>.md
// memory/snapshots/<sessionId>.json (frozen per-session sections)
//
// Each entry is one small Markdown file: a front-matter block with the
// entry's bookkeeping (id, scope, source, timestamps), then the remembered
// text itself. One file per entry keeps writes atomic (temp + rename, the
// same discipline as store.js) and makes forget a plain file removal.
//
// Who may do what is NOT decided here: the actor-checked service at the
// bottom of this file calls the assertions in permissions.js before it
// touches any of the data operations, exactly like the roster tool layer.

import {
existsSync,
mkdirSync,
readFileSync,
readdirSync,
renameSync,
rmSync,
writeFileSync,
} from 'node:fs'
import { randomUUID} from 'node:crypto'
import { join} from 'node:path'
import {
assertCanForget,
assertCanRecall,
assertCanRemember,
describeActor,
} from './permissions.js'

export const MEMORY_SCOPES = Object.freeze(['bot', 'group', 'team'])

// Tool-facing scope names. Models say 'private' for what the data layer
// calls the 'bot' scope; 'group' and 'team' spell the same both ways.
export const TOOL_SCOPE_TO_SCOPE = Object.freeze({
private: 'bot',
group: 'group',
team: 'team',
})

// Remembered text is a note, not a document dump. The cap keeps one Bot
// from stuffing the shared layers with bulk text.
export const MAX_MEMORY_TEXT_LENGTH = 4000

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

export function memoryRoot(dataDir) {
return join(dataDir, 'memory')
}

function requireScopeId(kind, value) {
if (typeof value!== 'string' ||!ID_PATTERN.test(value)) {
throw new Error(`xyx-bot-team: memory ${kind} id must match ${ID_PATTERN}, got ${JSON.stringify(value)}`)
}
return value
}

// Directory holding one scope's entry files. The shape is part of the S4
// contract: S5's group layer builds on groups/<roomId>/ existing.
export function scopeDir(root, ref) {
if (!ref ||!MEMORY_SCOPES.includes(ref.scope)) {
throw new Error(`xyx-bot-team: unknown memory scope: ${JSON.stringify(ref?.scope)}`)
}
if (ref.scope === 'bot') return join(root, 'bots', requireScopeId('bot', ref.botId))
if (ref.scope === 'group') return join(root, 'groups', requireScopeId('room', ref.roomId))
return join(root, 'team')
}

function entryFileName(entryId) {
if (typeof entryId!== 'string' ||!/^mem-[a-z0-9-]+$/.test(entryId)) {
throw new Error(`xyx-bot-team: malformed memory entry id: ${JSON.stringify(entryId)}`)
}
return `${entryId}.md`
}

function mintEntryId() {
return `mem-${randomUUID().slice(0, 8)}-${randomUUID().slice(0, 4)}`
}

function renderEntryFile(entry) {
const lines = [
'---',
`id: ${entry.id}`,
`scope: ${entry.scope}`,
]
if (entry.scope === 'bot') lines.push(`bot: ${entry.botId}`)
if (entry.scope === 'group') lines.push(`room: ${entry.roomId}`)
lines.push(`source: ${entry.sourceBotId}`)
lines.push(`volatile: ${entry.volatile? 'true': 'false'}`)
lines.push(`created: ${entry.createdAt}`)
lines.push(`updated: ${entry.updatedAt}`)
lines.push('---', '', entry.text, '')
return lines.join('\n')
}

function parseEntryFile(content, ref) {
const match = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/.exec(content)
if (!match) throw new Error('xyx-bot-team: corrupt memory entry file (no front matter)')
const meta = {}
for (const line of match[1].split('\n')) {
const colon = line.indexOf(':')
if (colon > 0) meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
}
const entry = {
id: meta.id,
scope: ref.scope,
text: match[2].replace(/\n+$/, ''),
sourceBotId: meta.source?? 'user',
volatile: meta.volatile === 'true',
createdAt: meta.created,
updatedAt: meta.updated,
}
if (ref.scope === 'bot') entry.botId = ref.botId
if (ref.scope === 'group') entry.roomId = ref.roomId
return entry
}

function writeFileAtomic(file, content) {
const tmp = `${file}.tmp-${process.pid}`
writeFileSync(tmp, content, 'utf8')
renameSync(tmp, file)
}

// --- Data operations (no permission logic below this line) ---------------

export function writeMemoryEntry(root, ref, { text, sourceBotId, volatile = false}) {
if (typeof text!== 'string' || text.trim() === '') {
throw new Error('xyx-bot-team: memory text must be a non-empty string')
}
if (text.length > MAX_MEMORY_TEXT_LENGTH) {
throw new Error(`xyx-bot-team: memory text is ${text.length} chars; the cap is ${MAX_MEMORY_TEXT_LENGTH}`)
}
const now = new Date().toISOString()
const entry = {
id: mintEntryId(),
scope: ref.scope,
text: text.trim(),
sourceBotId: sourceBotId?? 'user',
volatile: volatile === true,
createdAt: now,
updatedAt: now,
}
if (ref.scope === 'bot') entry.botId = ref.botId
if (ref.scope === 'group') entry.roomId = ref.roomId
const dir = scopeDir(root, ref)
mkdirSync(dir, { recursive: true})
writeFileAtomic(join(dir, entryFileName(entry.id)), renderEntryFile(entry))
return entry
}

export function listMemoryEntries(root, ref) {
const dir = scopeDir(root, ref)
if (!existsSync(dir)) return []
const entries = []
for (const name of readdirSync(dir)) {
if (!name.endsWith('.md')) continue
entries.push(parseEntryFile(readFileSync(join(dir, name), 'utf8'), ref))
}
entries.sort((a, b) => (a.createdAt < b.createdAt? -1: a.createdAt > b.createdAt? 1: a.id < b.id? -1: 1))
return entries
}

export function getMemoryEntry(root, ref, entryId) {
const file = join(scopeDir(root, ref), entryFileName(entryId))
if (!existsSync(file)) return null
return parseEntryFile(readFileSync(file, 'utf8'), ref)
}

export function deleteMemoryEntry(root, ref, entryId) {
const entry = getMemoryEntry(root, ref, entryId)
if (!entry) return null
rmSync(join(scopeDir(root, ref), entryFileName(entryId)))
return entry
}

// --- Session freeze --------------------------------------------------------
//
// A session's memory section is rendered once, the first time that session
// is set up, and then frozen: facts remembered mid-session do not leak
// into the running conversation's prompt (which also keeps the prompt
// bytes stable), they take effect from the next session or segment. The
// frozen text is persisted, so a host restart does not silently refresh
// a live session's memory either.

function snapshotFile(root, sessionId) {
const safe = String(sessionId).replace(/[^a-zA-Z0-9-_]+/g, '_')
return join(root, 'snapshots', `${safe}.json`)
}

export function readSessionSnapshot(root, sessionId) {
const file = snapshotFile(root, sessionId)
if (!existsSync(file)) return null
return JSON.parse(readFileSync(file, 'utf8'))
}

export function freezeSessionSnapshot(root, sessionId, botId, buildText) {
const existing = readSessionSnapshot(root, sessionId)
if (existing) return existing
const snapshot = {
sessionId,
botId,
frozenAt: new Date().toISOString(),
text: buildText(),
}
const file = snapshotFile(root, sessionId)
mkdirSync(join(root, 'snapshots'), { recursive: true})
writeFileAtomic(file, `${JSON.stringify(snapshot, null, 2)}\n`)
return snapshot
}

export function dropSessionSnapshot(root, sessionId) {
rmSync(snapshotFile(root, sessionId), { force: true})
}

// --- Actor-checked service -------------------------------------------------
//
// The surface tools and the runtime call. Every method takes the actor
// resolved by permissions.js (actorOfExec / actorOfSession / userActor)
// and runs the matching assertion before any data moves — identity is
// never taken from caller-supplied arguments.

export const TEAM_RECALL_NOTE =
'团队共享记忆由各 Bot 自行写入，是便签而不是权威记录；引用其中易变的信息前，应回到来源处核对。'

export function createMemoryService({ state, dataDir}) {
const root = memoryRoot(dataDir)

function sourceName(sourceBotId) {
if (sourceBotId === 'user') return '用户'
return state.bots[sourceBotId]?.name?? sourceBotId
}

function decorate(entry) {
return {
...entry,
sourceName: sourceName(entry.sourceBotId),
advisory: entry.volatile
? '这条记忆被标记为易变信息，引用前请回到来源处核对，不要直接当作现行事实。'
: '',
}
}

// Turn a tool-facing request into a data-layer scope ref, pinning the
// target Bot for the private scope: a Bot actor's target is always
// itself (assertions reject a mismatched botId), the user names the Bot.
function targetRef(actor, input) {
const scope = TOOL_SCOPE_TO_SCOPE[input?.scope]
if (!scope) {
throw new Error(`xyx-bot-team: memory scope must be one of ${Object.keys(TOOL_SCOPE_TO_SCOPE).join(', ')}, got ${JSON.stringify(input?.scope)}`)
}
if (scope === 'bot') {
const botId = actor.kind === 'bot'? actor.botId: input.botId
return { scope, botId}
}
if (scope === 'group') return { scope, roomId: input.roomId}
return { scope}
}

function assertionTarget(actor, input, ref) {
return {
scope: ref.scope,
botId: ref.scope === 'bot'? (input.botId?? ref.botId): undefined,
roomId: ref.roomId,
}
}

function requireRoom(ref) {
if (ref.scope === 'group' &&!state.rooms[ref.roomId]) {
throw new Error(`xyx-bot-team: cannot use group memory for unknown room: ${ref.roomId}`)
}
}

return {
root,

remember(actor, input = {}) {
const ref = targetRef(actor, input)
assertCanRemember(state, actor, assertionTarget(actor, input, ref))
requireRoom(ref)
const entry = writeMemoryEntry(root, ref, {
text: input.text,
sourceBotId: actor.kind === 'bot'? actor.botId: 'user',
volatile: input.volatile === true,
})
return decorate(entry)
},

recall(actor, input = {}) {
const ref = targetRef(actor, input)
assertCanRecall(state, actor, assertionTarget(actor, input, ref))
requireRoom(ref)
let entries = listMemoryEntries(root, ref)
if (typeof input.query === 'string' && input.query.trim()!== '') {
const needle = input.query.trim().toLowerCase()
entries = entries.filter((entry) => entry.text.toLowerCase().includes(needle))
}
return {
scope: ref.scope,
entries: entries.map(decorate),
note: ref.scope === 'team'? TEAM_RECALL_NOTE: null,
}
},

forget(actor, input = {}) {
const ref = targetRef(actor, input)
const target = assertionTarget(actor, input, ref)
assertCanRecall(state, actor, target)
requireRoom(ref)
const entry = getMemoryEntry(root, ref, input.entryId)
if (!entry) {
throw new Error(`xyx-bot-team: no memory entry ${JSON.stringify(input.entryId)} in scope ${ref.scope} for ${describeActor(state, actor)}`)
}
assertCanForget(state, actor, target, entry)
deleteMemoryEntry(root, ref, entry.id)
return decorate(entry)
},

// The frozen memory section for one Bot session: the Bot's own
// private notes plus the team layer, rendered once and then held
// stable for the life of that session id. An empty section is not
// persisted (see the end of the method): "no memory yet" must never
// be frozen over a session permanently.
//
// S5 ruling on the group layer: a room session's frozen section DOES
// include that room's group notes (pass roomId) — a member working in
// the room needs the room's shared facts as its working context, and
// the freeze discipline is unchanged (notes written mid-session take
// effect from the next session). A root (private) session NEVER
// carries group notes: they belong to one room's scope, and a Bot may
// sit in many rooms, so the private section sticks to private + team.
// A roomId naming a room the Bot is not a member of contributes
// nothing — membership is enforced by turns.js before this is called,
// and this method double-checks instead of throwing, so a stale
// binding degrades to "no group notes" rather than a broken session.
frozenSectionFor(sessionId, botId, roomId = null) {
const existing = readSessionSnapshot(root, sessionId)
if (existing) return existing
const buildText = () => {
const bot = state.bots[botId]
if (!bot) return ''
const lines = []
const privates = listMemoryEntries(root, { scope: 'bot', botId})
if (privates.length > 0) {
lines.push('[我的私记]')
for (const entry of privates) lines.push(`- ${entry.text}`)
}
if (roomId) {
const room = state.rooms[roomId]
if (room && room.memberBotIds.includes(botId)) {
const group = listMemoryEntries(root, { scope: 'group', roomId})
if (group.length > 0) {
lines.push(`[本群共享记忆·${room.name || roomId}]（只有本群成员可见；由群内成员写入，不是权威记录，易变信息引用前回源核对）`)
for (const entry of group) {
const mark = entry.volatile? '（易变信息）': ''
lines.push(`- ${entry.text}（来源：${sourceName(entry.sourceBotId)}，记于 ${entry.createdAt.slice(0, 10)}）${mark}`)
}
}
}
}
const team = listMemoryEntries(root, { scope: 'team'})
if (team.length > 0) {
lines.push('[团队共享记忆]（由各 Bot 写入，不是权威记录；易变信息引用前回源核对）')
for (const entry of team) {
const mark = entry.volatile? '（易变信息）': ''
lines.push(`- ${entry.text}（来源：${sourceName(entry.sourceBotId)}，记于 ${entry.createdAt.slice(0, 10)}）${mark}`)
}
}
if (lines.length === 0) return ''
return `以下是你（${bot.name}）目前的长期记忆，本段在本次会话开始时冻结，会话中新记的事实从下一段会话起生效：\n${lines.join('\n')}`
}
const text = buildText()
if (text.trim() === '') {
return { sessionId, botId, frozenAt: new Date().toISOString(), text: '', persisted: false }
}
return freezeSessionSnapshot(root, sessionId, botId, () => text)
},
}
}
