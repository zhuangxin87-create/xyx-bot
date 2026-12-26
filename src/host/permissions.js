// Tool-layer permission checks, enforced in code — never by prompt.
//
// The plan's rule (from the ecosystem's own security model): who may run a
// team-management action is decided here, in the tool layer, so a prompt
// injection that talks a Bot into "just creating another Bot" still hits a
// wall. Three actor kinds exist:
//
//   user    — the human owner, acting through a user-side surface (client
//             UI, service invocation, bench script). The only actor that
//             may delete a Bot or change who is Main.
//   bot     — a Bot, identified by resolving the calling session through
//             resolve.js. Main Bots manage the roster; worker Bots do not.
//   unknown — a session no Bot owns. Treated as untrusted: read-nothing,
//             write-nothing.
//
// Permission presets rank a Bot's general capability level. Roster tools
// gate on Main-ness; later stages gate their own tools on presets through
// assertPresetAllows (a read-only Bot must never reach a write tool).

import { resolveSession } from './resolve.js'

export const PERMISSION_PRESETS = Object.freeze({
  'read-only': 0,
  'workspace-write': 1,
})

export function isPermissionPreset(value) {
  return typeof value === 'string' && Object.hasOwn(PERMISSION_PRESETS, value)
}

export function presetAllows(preset, minimum) {
  if (!isPermissionPreset(preset) || !isPermissionPreset(minimum)) return false
  return PERMISSION_PRESETS[preset] >= PERMISSION_PRESETS[minimum]
}

export class PermissionDeniedError extends Error {
  constructor(message) {
    super(`xyx-bot-team: permission denied: ${message}`)
    this.name = 'PermissionDeniedError'
    this.code = 'xyx-permission-denied'
  }
}

function deny(message) {
  throw new PermissionDeniedError(message)
}

export function userActor() {
  return { kind: 'user' }
}

export function botActor(botId) {
  return { kind: 'bot', botId }
}

export function unknownActor() {
  return { kind: 'unknown' }
}

// S9: an external IM sender (Feishu/WeCom). Deliberately the weakest
// actor: it may only post into the one room bound to its channel chat
// (assertRoomMember), and every management/dispatch/memory assertion
// denies it by falling through the user/bot branches.
export function channelActor(channel, externalUserId, roomId) {
  return { kind: 'channel', channel, externalUserId, roomId }
}

// Resolve the actor behind a session id. Sessions are the only handle a
// tool call carries, so this is where session -> Bot identity happens.
export function actorOfSession(state, sessionId) {
  const resolved = resolveSession(state, sessionId)
  return resolved ? botActor(resolved.botId) : unknownActor()
}

// Resolve the actor behind a tool execution. The agent loop always sets
// exec.agent (its id is the calling session's id). A call with no agent is
// a standalone service invocation — host-side, not model-driven — and is
// treated as the user. S3 must revisit this once Bots hold root sessions:
// the invariant relied on here is that model-driven calls always carry an
// agent, which the pinned host's tool contracts guarantee.
export function actorOfExec(state, exec) {
  const sessionId = exec?.agent?.id
  if (!sessionId) return userActor()
  return actorOfSession(state, sessionId)
}

export function describeActor(state, actor) {
  if (actor.kind === 'user') return 'the user'
  if (actor.kind === 'bot') {
    const bot = state.bots[actor.botId]
    return bot ? `bot ${bot.id} (${bot.name})` : `unknown bot ${actor.botId}`
  }
  return 'an unbound session'
}

function requireMainBot(state, actor, action) {
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') {
    deny(`${action} requires the user or a Main Bot; the calling session belongs to no Bot`)
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`${action} was attempted by unknown bot ${actor.botId}`)
  if (!bot.isMain) {
    deny(`${action} is restricted to Main Bots; bot ${bot.id} (${bot.name}) is not a Main Bot`)
  }
}

// Creating a Bot: Main Bots and the user may. Minting another Main Bot is
// an identity-level act and stays user-only even for Main Bots.
export function assertCanCreateBot(state, actor, def = {}) {
  requireMainBot(state, actor, 'creating a Bot')
  if (def.isMain === true && actor.kind !== 'user') {
    deny('only the user can create a Bot that is itself a Main Bot')
  }
}

// Updating a Bot: Main Bots and the user may, with two identity guards —
// the isMain flag itself is user-only, and a Main Bot may not edit another
// Main Bot (it may edit itself and any worker Bot).
export function assertCanUpdateBot(state, actor, targetBot, patch = {}) {
  if (!targetBot) deny('cannot update a Bot that does not exist')
  requireMainBot(state, actor, 'updating a Bot')
  if (actor.kind === 'user') return
  if (Object.hasOwn(patch, 'isMain')) {
    deny('only the user can change which Bots are Main Bots')
  }
  if (targetBot.isMain && targetBot.id !== actor.botId) {
    deny(`a Main Bot may not edit another Main Bot (${targetBot.id}); only the user can`)
  }
}

// Deleting a Bot: user-only, no exceptions. There is deliberately no
// model-facing delete tool; this assertion guards the user-side runtime
// path as a second line of defence.
export function assertCanDeleteBot(state, actor) {
  if (actor.kind !== 'user') {
    deny(`deleting a Bot is restricted to the user; ${describeActor(state, actor)} may not delete Bots`)
  }
}

// Memory scope checks (S4). A target names one of the three scopes:
//   { scope: 'bot', botId }   — that Bot's private notes
//   { scope: 'group', roomId } — one room's shared notes
//   { scope: 'team' }          — the team-wide layer
// The rules mirror the scope definitions: private memory belongs to its
// Bot alone, group memory to the room's members, team memory to everyone
// on the roster. Unknown actors get nothing, on any scope, in either
// direction — a session no Bot owns must not be able to plant "facts"
// into shared memory either.
function assertMemoryScopeAccess(state, actor, target, action) {
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') {
    deny(`${action} is not available to an unbound session`)
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`${action} was attempted by unknown bot ${actor.botId}`)
  if (!target || !['bot', 'group', 'team'].includes(target.scope)) {
    deny(`${action} named an unknown memory scope: ${JSON.stringify(target?.scope)}`)
  }
  if (target.scope === 'bot') {
    if (target.botId !== actor.botId) {
      deny(`${action}: a Bot may only touch its own private memory; bot ${bot.id} asked for bot ${target.botId}'s`)
    }
    return
  }
  if (target.scope === 'group') {
    const room = state.rooms[target.roomId]
    if (!room) deny(`${action}: unknown room ${target.roomId}`)
    if (!room.memberBotIds.includes(actor.botId)) {
      deny(`${action}: bot ${bot.id} (${bot.name}) is not a member of room ${room.id}`)
    }
  }
  // scope 'team': any roster Bot may proceed.
}

export function assertCanRemember(state, actor, target) {
  assertMemoryScopeAccess(state, actor, target, 'remembering')
}

export function assertCanRecall(state, actor, target) {
  assertMemoryScopeAccess(state, actor, target, 'recalling')
}

// Forgetting is narrower than recalling on the shared layers: having read
// a team note does not entitle a Bot to erase someone else's. On the team
// scope the writer, a Main Bot, or the user may forget; on the group
// scope the writer, the room's admin Bot, or the user. Private memory
// needs nothing beyond scope access (only its owner ever gets that far).
export function assertCanForget(state, actor, target, entry) {
  assertMemoryScopeAccess(state, actor, target, 'forgetting')
  if (actor.kind === 'user') return
  if (!entry || entry.sourceBotId === actor.botId) return
  if (target.scope === 'team') {
    const bot = state.bots[actor.botId]
    if (bot?.isMain) return
    deny(`forgetting a team memory written by ${entry.sourceBotId} is restricted to its writer, a Main Bot, or the user`)
  }
  if (target.scope === 'group') {
    const room = state.rooms[target.roomId]
    if (room && room.adminBotId === actor.botId) return
    deny(`forgetting a group memory written by ${entry.sourceBotId} is restricted to its writer, the room admin, or the user`)
  }
}

// Room checks (S5). A room is team structure, so creating one is a
// Main-level act, like creating a Bot. Running a room day to day —
// changing its members or its admin — belongs to the user, a Main Bot,
// or the room's own admin Bot. Dissolving a room is stricter (user or
// Main Bot only), mirroring how Bot deletion is stricter than Bot
// updates. Speaking in a room and receiving its dispatches is for
// members only: a Bot outside the room has no presence there at all.
// Dispatching — assigning work to members — belongs to the room's
// admin (or the user); a Main Bot that wants to run a room it does not
// administer first takes the admin seat through the manage path.
export function assertCanCreateRoom(state, actor) {
  requireMainBot(state, actor, 'creating a room')
}

export function assertCanManageRoom(state, actor, room) {
  if (!room) deny('cannot manage a room that does not exist')
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') {
    deny('managing a room requires the user, a Main Bot, or the room admin; the calling session belongs to no Bot')
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`managing a room was attempted by unknown bot ${actor.botId}`)
  if (bot.isMain) return
  if (room.adminBotId === actor.botId) return
  deny(
    `managing room ${room.id} is restricted to the user, a Main Bot, or the room admin (${room.adminBotId}); bot ${bot.id} (${bot.name}) is none of those`,
  )
}

export function assertCanDeleteRoom(state, actor, room) {
  if (!room) deny('cannot delete a room that does not exist')
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') {
    deny('deleting a room requires the user or a Main Bot; the calling session belongs to no Bot')
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`deleting a room was attempted by unknown bot ${actor.botId}`)
  if (!bot.isMain) {
    deny(`deleting room ${room.id} is restricted to the user or a Main Bot; bot ${bot.id} (${bot.name}) is not a Main Bot`)
  }
}

export function assertRoomMember(state, actor, room, action) {
  if (!room) deny(`${action}: unknown room`)
  if (actor.kind === 'user') return
  if (actor.kind === 'channel') {
    // Only its own bound external room, nothing else.
    if (actor.roomId === room.id && room.channelBinding?.channel === actor.channel) return
    deny(`${action}: channel sender may only post into its bound room`)
  }
  if (actor.kind !== 'bot') {
    deny(`${action} is not available to an unbound session`)
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`${action} was attempted by unknown bot ${actor.botId}`)
  if (!room.memberBotIds.includes(actor.botId)) {
    deny(`${action}: bot ${bot.id} (${bot.name}) is not a member of room ${room.id}`)
  }
}

export function assertCanDispatchInRoom(state, actor, room) {
  if (!room) deny('dispatching: unknown room')
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') {
    deny('dispatching in a room is not available to an unbound session')
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`dispatching was attempted by unknown bot ${actor.botId}`)
  if (room.adminBotId !== actor.botId) {
    deny(
      `dispatching in room ${room.id} is restricted to its admin (${room.adminBotId}) or the user; bot ${bot.id} (${bot.name}) is not the admin`,
    )
  }
}

// Handoff checks (S6). A handoff is one Bot committing work to another
// Bot, so the identity rules are about the two parties, not about rank:
// any roster Bot may hand work to any other roster Bot (Main-ness is
// not required — peers hand work to peers), but a Bot can only ever
// offer AS ITSELF. Nobody accepts, declines, returns, asks about or
// reports progress on a handoff except its named receiver, and nobody
// answers a receiver's question except its named sender; the user may
// act for either party on the user-side surface. A group handoff
// additionally requires both parties to be members of that room — a
// Bot outside the room has no presence to hand work through.
export function assertCanOfferHandoff(state, actor, senderBotId, receiverBotId, room) {
  if (actor.kind === 'unknown') {
    deny('offering a handoff is not available to an unbound session')
  }
  if (actor.kind === 'bot' && actor.botId !== senderBotId) {
    deny(`a Bot may only offer handoffs as itself; bot ${actor.botId} tried to offer as ${senderBotId}`)
  }
  const sender = state.bots[senderBotId]
  if (!sender) deny(`offering a handoff: unknown sender bot ${senderBotId}`)
  const receiver = state.bots[receiverBotId]
  if (!receiver) deny(`offering a handoff: unknown receiver bot ${receiverBotId}`)
  if (senderBotId === receiverBotId) {
    deny(`a Bot cannot hand work to itself (${senderBotId})`)
  }
  if (room) {
    if (!room.memberBotIds.includes(senderBotId)) {
      deny(`offering a handoff in room ${room.id}: sender ${senderBotId} is not a member`)
    }
    if (!room.memberBotIds.includes(receiverBotId)) {
      deny(`offering a handoff in room ${room.id}: receiver ${receiverBotId} is not a member`)
    }
  }
}

// One lifecycle act on an existing handoff. party is 'receiver' for
// accept / decline / return / ask-back / progress, and 'sender' for
// answering the receiver's question.
export function assertHandoffParty(state, actor, handoff, party, action) {
  if (!handoff) deny(`${action}: unknown handoff`)
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') {
    deny(`${action} is not available to an unbound session`)
  }
  const bot = state.bots[actor.botId]
  if (!bot) deny(`${action} was attempted by unknown bot ${actor.botId}`)
  const expected = party === 'sender' ? handoff.fromBotId : handoff.toBotId
  if (actor.botId !== expected) {
    deny(
      `${action} on handoff ${handoff.id} is restricted to its ${party} (${expected}); bot ${bot.id} (${bot.name}) is not that Bot`,
    )
  }
}

// Assembling the preset team (S7) installs several Bots in one act,
// so it sits at the same rank as creating a Bot: the user or a Main
// Bot. (Minting a Main Bot inside assembly follows assertCanCreateBot's
// rule and is checked again where it happens, in presets.js.)
export function assertCanAssemblePresets(state, actor) {
  requireMainBot(state, actor, 'assembling the preset team')
}

// Generic preset gate for capability tools (used by later stages; the
// roster tools above gate on Main-ness instead). The user always passes;
// a Bot must meet the minimum preset; unknown actors never pass.
export function assertPresetAllows(state, actor, minimumPreset, action) {
  if (actor.kind === 'user') return
  if (actor.kind !== 'bot') deny(`${action} is not available to an unbound session`)
  const bot = state.bots[actor.botId]
  if (!bot) deny(`${action} was attempted by unknown bot ${actor.botId}`)
  if (!presetAllows(bot.permissionPreset, minimumPreset)) {
    deny(`${action} requires the ${minimumPreset} permission preset; bot ${bot.id} is ${bot.permissionPreset}`)
  }
}
