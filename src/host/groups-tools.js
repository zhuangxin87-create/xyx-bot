// Model-facing room tools, registered with the host's tools service
// beside the roster and memory tools, under the same discipline: the
// caller's identity comes from the execution's agent (resolved to a Bot
// by resolve.js), and every call is permission-checked in code inside
// the groups service before any state changes. Creating a room is a
// Main-level act; running one (members, admin) belongs to the user, a
// Main Bot, or the room's admin.
//
// There is deliberately no delete-room tool, exactly as there is no
// delete-Bot tool: dissolving a room is user-side only, on the
// runtime's user surface (index.js). Talking in rooms is not a tool
// either — it flows through the groups service's conversation surface,
// which the host's group UI drives.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { getMainBots } from './roster.js'
import { actorOfExec } from './permissions.js'

const ROOM_SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    adminBotId: { type: 'string' },
    memberBotIds: { type: 'array', items: { type: 'string' } },
  },
}

const ROOM_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { room: ROOM_SUMMARY_SCHEMA },
}

function summarize(room) {
  return {
    id: room.id,
    name: room.name,
    adminBotId: room.adminBotId,
    memberBotIds: [...room.memberBotIds],
  }
}

function renderRoom(args, value) {
  const room = value.room
  return [{
    type: 'text',
    text: `群 ${room.id}（${room.name || '未命名'}）— 管理员：${room.adminBotId}，成员：${room.memberBotIds.join('、')}`,
  }]
}

export function createGroupTools(runtime) {
  const { state, groups } = runtime

  const createTool = defineTool({
    name: 'team_create_room',
    description:
      'Create a group room on the XYX Bot team. Restricted: only a Main Bot (or the user) may create rooms. The admin must be one of the members; when you create a room yourself you are its default admin. Members answer in the room through their own room sessions, and the room gets a shared working folder.',
    parameters: {
      id: { type: 'string', required: true, description: 'Unique room id: lowercase letters, digits and dashes.' },
      name: { type: 'string', description: 'Display name of the room.' },
      adminBotId: { type: 'string', description: 'Bot id of the room admin. Defaults to you when you create the room.' },
      memberBotIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Bot ids of the room members. The admin is added automatically when missing.',
      },
    },
    output: { schema: ROOM_RESULT_SCHEMA, render: renderRoom },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const adminBotId = args.adminBotId
        ?? (actor.kind === 'bot' ? actor.botId : getMainBots(state)[0]?.id)
      if (!adminBotId) {
        throw new Error('xyx-bot-team: a room needs an admin Bot; name one in adminBotId')
      }
      const memberBotIds = [...new Set([adminBotId, ...(args.memberBotIds ?? [])])]
      const room = groups.createRoom(actor, {
        id: args.id,
        name: args.name ?? '',
        adminBotId,
        memberBotIds,
      })
      return { room: summarize(room) }
    },
  })

  const listTool = defineTool({
    name: 'team_list_rooms',
    description:
      'List every group room on the XYX Bot team, with each room\'s admin and members. Any team member may call this.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          rooms: { type: 'array', items: ROOM_SUMMARY_SCHEMA },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: value.rooms.length === 0
          ? '团队里还没有群。'
          : value.rooms.map((r) => `- ${r.id}（${r.name || '未命名'}）— 管理员：${r.adminBotId}，成员：${r.memberBotIds.join('、')}`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      if (actor.kind === 'unknown') {
        throw new Error('xyx-bot-team: permission denied: the calling session belongs to no Bot on the roster')
      }
      return { rooms: groups.listRooms().map(summarize) }
    },
  })

  const addMemberTool = defineTool({
    name: 'team_add_room_member',
    description:
      'Add a Bot to a group room. Restricted: the user, a Main Bot, or the room\'s admin may change membership.',
    parameters: {
      roomId: { type: 'string', required: true, description: 'Id of the room.' },
      botId: { type: 'string', required: true, description: 'Id of the Bot to add.' },
    },
    output: { schema: ROOM_RESULT_SCHEMA, render: renderRoom },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const room = groups.addMember(actor, args.roomId, args.botId)
      return { room: summarize(room) }
    },
  })

  const removeMemberTool = defineTool({
    name: 'team_remove_room_member',
    description:
      'Remove a Bot from a group room. Restricted: the user, a Main Bot, or the room\'s admin may change membership. The room admin cannot be removed — hand the admin seat over first.',
    parameters: {
      roomId: { type: 'string', required: true, description: 'Id of the room.' },
      botId: { type: 'string', required: true, description: 'Id of the Bot to remove.' },
    },
    output: { schema: ROOM_RESULT_SCHEMA, render: renderRoom },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const room = groups.removeMember(actor, args.roomId, args.botId)
      return { room: summarize(room) }
    },
  })

  const setAdminTool = defineTool({
    name: 'team_set_room_admin',
    description:
      'Make a member Bot the admin of a group room. Restricted: the user, a Main Bot, or the room\'s current admin may hand over the seat. The new admin must already be a member.',
    parameters: {
      roomId: { type: 'string', required: true, description: 'Id of the room.' },
      botId: { type: 'string', required: true, description: 'Id of the member Bot that becomes admin.' },
    },
    output: { schema: ROOM_RESULT_SCHEMA, render: renderRoom },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const room = groups.setAdmin(actor, args.roomId, args.botId)
      return { room: summarize(room) }
    },
  })

  return [createTool, listTool, addMemberTool, removeMemberTool, setAdminTool]
}

// Register the room tools on the host's tools service. Returns a
// disposer that unregisters all of them, or null when the host context
// has no tools service (unit tests, tooling scripts).
export function registerGroupTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createGroupTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) {
    ctx.logger.info(`xyx-bot-team: registered ${disposers.length} room tool(s)`)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
