// Bot roster: the roster is the single source of truth for who the Bots
// are. A Bot is a durable identity keyed by botId; sessions come and go
// underneath it (see resolve.js) and never redefine who the Bot is.
//
// This module owns the data operations only. Who is allowed to perform
// them is decided one layer up, in permissions.js, and enforced by the
// tool layer (tools.js) and the user-side runtime methods (index.js).

import { isPermissionPreset } from './permissions.js'

const BOT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

const UPDATABLE_FIELDS = ['name', 'role', 'instructions', 'model', 'workspaceDir', 'permissionPreset']

export function createBot(state, def) {
  if (!def || typeof def.id !== 'string' || !BOT_ID_PATTERN.test(def.id)) {
    throw new Error(`xyx-bot-team: bot id must match ${BOT_ID_PATTERN}, got ${JSON.stringify(def?.id)}`)
  }
  if (typeof def.name !== 'string' || def.name.trim() === '') {
    throw new Error('xyx-bot-team: bot name is required')
  }
  if (state.bots[def.id]) {
    throw new Error(`xyx-bot-team: bot already exists: ${def.id}`)
  }
  if (def.permissionPreset !== undefined && !isPermissionPreset(def.permissionPreset)) {
    throw new Error(`xyx-bot-team: unknown permission preset: ${JSON.stringify(def.permissionPreset)}`)
  }
  const now = new Date().toISOString()
  const bot = {
    id: def.id,
    name: def.name,
    role: def.role ?? '',
    isMain: def.isMain === true,
    instructions: def.instructions ?? '',
    model: def.model ?? null,
    workspaceDir: def.workspaceDir ?? null,
    permissionPreset: def.permissionPreset ?? 'workspace-write',
    // Which job preset this Bot was installed from (S7), or null for a
    // hand-made Bot. Provenance only: assembly and uninstall consult
    // it, nothing else does, and it is not in UPDATABLE_FIELDS.
    presetId: def.presetId ?? null,
    // Session bindings. rootSessionId is the Bot's own continuous chat;
    // segments are the rotated continuation sessions that replace it over
    // time; roomSessions maps roomId -> that room's per-member session.
    rootSessionId: null,
    segments: [],
    roomSessions: {},
    createdAt: now,
    updatedAt: now,
  }
  state.bots[bot.id] = bot
  return bot
}

export function getBot(state, botId) {
  return state.bots[botId] ?? null
}

export function listBots(state) {
  return Object.values(state.bots)
}

export function getMainBots(state) {
  return listBots(state).filter((bot) => bot.isMain)
}

// Update a Bot's editable fields. The isMain flag is deliberately not
// updatable here — it goes through setMainBot so the permission layer can
// treat Main-identity changes as their own, user-only act.
export function updateBot(state, botId, patch = {}) {
  const bot = state.bots[botId]
  if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
  if (Object.hasOwn(patch, 'isMain')) {
    throw new Error('xyx-bot-team: isMain changes must go through setMainBot')
  }
  for (const key of Object.keys(patch)) {
    if (!UPDATABLE_FIELDS.includes(key)) {
      throw new Error(`xyx-bot-team: field is not updatable: ${key}`)
    }
  }
  if (patch.name !== undefined && (typeof patch.name !== 'string' || patch.name.trim() === '')) {
    throw new Error('xyx-bot-team: bot name is required')
  }
  if (patch.permissionPreset !== undefined && !isPermissionPreset(patch.permissionPreset)) {
    throw new Error(`xyx-bot-team: unknown permission preset: ${JSON.stringify(patch.permissionPreset)}`)
  }
  for (const key of UPDATABLE_FIELDS) {
    if (patch[key] !== undefined) bot[key] = patch[key]
  }
  bot.updatedAt = new Date().toISOString()
  return bot
}

export function setMainBot(state, botId, on) {
  const bot = state.bots[botId]
  if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
  bot.isMain = on === true
  bot.updatedAt = new Date().toISOString()
  return bot
}

// Record which job preset a Bot came from (S7). Set at creation via
// createBot, or attached later when assembly adopts a pre-existing
// Bot (the bootstrap chief). Refuses to re-brand a Bot that already
// carries a different preset's marker.
export function attachPreset(state, botId, presetId) {
  const bot = state.bots[botId]
  if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
  if (bot.presetId && bot.presetId !== presetId) {
    throw new Error(`xyx-bot-team: bot ${botId} already carries preset ${bot.presetId}; cannot attach ${presetId}`)
  }
  bot.presetId = presetId
  bot.updatedAt = new Date().toISOString()
  return bot
}

// Remove a Bot from the roster. Refused while the Bot administers a room
// (reassign the room first); memberships in other rooms are scrubbed. The
// exchange log is an audit trail and is left untouched.
export function deleteBot(state, botId) {
  const bot = state.bots[botId]
  if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
  const administered = Object.values(state.rooms).filter((room) => room.adminBotId === botId)
  if (administered.length > 0) {
    throw new Error(
      `xyx-bot-team: bot ${botId} administers room(s) ${administered.map((r) => r.id).join(', ')}; reassign or delete those rooms first`,
    )
  }
  for (const room of Object.values(state.rooms)) {
    room.memberBotIds = room.memberBotIds.filter((id) => id !== botId)
  }
  delete state.bots[botId]
  return bot
}

export const DEFAULT_MAIN_BOT_ID = 'chief'

// The default chief (Main Bot) a fresh team starts with. Wording is our
// own, written for this product; the preset table in the plan fixes the
// chief's preset at workspace-write.
export const DEFAULT_MAIN_BOT = Object.freeze({
  id: DEFAULT_MAIN_BOT_ID,
  name: '队长',
  role: 'chief',
  permissionPreset: 'workspace-write',
  instructions:
    '你是幸运鑫 Bot 团的总管（Main Bot）。先听懂用户要达成的目标，再把活拆开：适合岗位 Bot 的，在群里 @ 对应成员派活并盯住进度；收齐结果后汇总成一份清楚的回报交给用户。' +
    '创建 Bot、建群这类改变团队结构的事，先向用户说明打算怎么做、得到确认再执行。删除 Bot 只能由用户本人操作，你没有这个权限，也不要尝试绕过。' +
    '汇报时先说结论，再说每件活的状态和下一步；没做完的不要说成已完成。',
})

// Guarantee the team has a Main Bot. If one exists it is returned as-is;
// a pre-existing non-Main bot that happens to hold the default id is
// promoted; otherwise the default chief is created. Idempotent.
export function ensureDefaultMain(state, overrides = {}) {
  const existing = getMainBots(state)[0]
  if (existing) return existing
  const squatting = state.bots[DEFAULT_MAIN_BOT_ID]
  if (squatting) return setMainBot(state, squatting.id, true)
  return createBot(state, { ...DEFAULT_MAIN_BOT, ...overrides, isMain: true })
}

export function createRoom(state, def) {
  if (!def || typeof def.id !== 'string' || !BOT_ID_PATTERN.test(def.id)) {
    throw new Error(`xyx-bot-team: room id must match ${BOT_ID_PATTERN}, got ${JSON.stringify(def?.id)}`)
  }
  if (state.rooms[def.id]) {
    throw new Error(`xyx-bot-team: room already exists: ${def.id}`)
  }
  if (!state.bots[def.adminBotId]) {
    throw new Error(`xyx-bot-team: room admin is not a bot: ${def.adminBotId}`)
  }
  const memberBotIds = def.memberBotIds ?? [def.adminBotId]
  for (const memberId of memberBotIds) {
    if (!state.bots[memberId]) {
      throw new Error(`xyx-bot-team: room member is not a bot: ${memberId}`)
    }
  }
  const room = {
    id: def.id,
    name: def.name ?? '',
    adminBotId: def.adminBotId,
    memberBotIds: [...memberBotIds],
    createdAt: new Date().toISOString(),
  }
  // S9: external IM chats bind to a room; the binding is what the
  // channel actor check in permissions.js keys on.
  if (def.channelBinding !== undefined) {
    const b = def.channelBinding
    if (!b || typeof b.channel !== 'string' || typeof b.chatId !== 'string') {
      throw new Error('xyx-bot-team: channelBinding needs {channel, chatId} strings')
    }
    room.channelBinding = { channel: b.channel, chatId: b.chatId, chatType: b.chatType ?? 'p2p' }
  }
  state.rooms[room.id] = room
  return room
}

export function getRoom(state, roomId) {
  return state.rooms[roomId] ?? null
}

export function listRooms(state) {
  return Object.values(state.rooms)
}

export function addRoomMember(state, roomId, botId) {
  const room = state.rooms[roomId]
  if (!room) throw new Error(`xyx-bot-team: unknown room: ${roomId}`)
  if (!state.bots[botId]) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
  if (room.memberBotIds.includes(botId)) {
    throw new Error(`xyx-bot-team: bot ${botId} is already a member of room ${roomId}`)
  }
  room.memberBotIds.push(botId)
  return room
}

// Remove a member from a room. The admin cannot be removed (hand the
// seat over first), and the departing Bot's room-session binding goes
// with it — a stale binding would keep resolving its old room session
// back to a Bot that no longer belongs there.
export function removeRoomMember(state, roomId, botId) {
  const room = state.rooms[roomId]
  if (!room) throw new Error(`xyx-bot-team: unknown room: ${roomId}`)
  if (!room.memberBotIds.includes(botId)) {
    throw new Error(`xyx-bot-team: bot ${botId} is not a member of room ${roomId}`)
  }
  if (room.adminBotId === botId) {
    throw new Error(`xyx-bot-team: bot ${botId} administers room ${roomId}; set a new admin before removing it`)
  }
  room.memberBotIds = room.memberBotIds.filter((id) => id !== botId)
  const bot = state.bots[botId]
  if (bot) delete bot.roomSessions[roomId]
  return room
}

export function setRoomAdmin(state, roomId, botId) {
  const room = state.rooms[roomId]
  if (!room) throw new Error(`xyx-bot-team: unknown room: ${roomId}`)
  if (!room.memberBotIds.includes(botId)) {
    throw new Error(`xyx-bot-team: room admin must be a member; bot ${botId} is not in room ${roomId}`)
  }
  room.adminBotId = botId
  return room
}

// Delete a room. Member Bots lose their session bindings for the room.
// The room's group-memory files are deliberately left on disk as an
// archive; with the room gone from state the memory service refuses
// every access to them, so they are inert.
export function deleteRoom(state, roomId) {
  const room = state.rooms[roomId]
  if (!room) throw new Error(`xyx-bot-team: unknown room: ${roomId}`)
  for (const bot of Object.values(state.bots)) {
    delete bot.roomSessions[roomId]
  }
  delete state.rooms[roomId]
  return room
}

export function logExchange(state, entry) {
  const record = {
    id: `ex-${state.exchanges.length + 1}`,
    fromBotId: entry.fromBotId,
    toBotId: entry.toBotId,
    roomId: entry.roomId ?? null,
    kind: entry.kind ?? 'message',
    summary: entry.summary ?? '',
    at: new Date().toISOString(),
  }
  state.exchanges.push(record)
  return record
}
