// Model-facing roster tools, registered with the host's tools service.
//
// This is the layer the plan insists on: roster permissions are enforced
// here, in code, on every call — the caller's identity comes from the
// execution's agent (its session id, resolved to a Bot by resolve.js),
// never from anything the model wrote in its arguments. A worker Bot that
// asks to create another Bot is denied by permissions.js before any state
// changes, however politely it asks.
//
// There is deliberately no delete tool. Deleting a Bot is user-only and
// lives on the runtime's user-side surface (index.js), where no model can
// reach it.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { createBot, getBot, listBots, updateBot } from './roster.js'
import {
  actorOfExec,
  assertCanCreateBot,
  assertCanUpdateBot,
} from './permissions.js'

const BOT_SUMMARY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string' },
    isMain: { type: 'boolean' },
    permissionPreset: { type: 'string' },
  },
}

const BOT_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    bot: BOT_SUMMARY_SCHEMA,
  },
}

function summarize(bot) {
  return {
    id: bot.id,
    name: bot.name,
    role: bot.role,
    isMain: bot.isMain,
    permissionPreset: bot.permissionPreset,
  }
}

function renderBot(args, value) {
  const bot = value.bot
  return [{
    type: 'text',
    text: `Bot ${bot.id} (${bot.name}) — role: ${bot.role || 'none'}, Main: ${bot.isMain ? 'yes' : 'no'}, permission preset: ${bot.permissionPreset}.`,
  }]
}

export function createRosterTools(runtime) {
  const { state } = runtime
  const save = () => runtime.store.save()

  const listTool = defineTool({
    name: 'team_list_bots',
    description:
      'List every Bot on the XYX Bot team roster, with each Bot\'s role, Main Bot flag and permission preset. Any team member may call this.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          bots: { type: 'array', items: BOT_SUMMARY_SCHEMA },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: value.bots.length === 0
          ? 'The team roster is empty.'
          : value.bots.map((b) => `- ${b.id} (${b.name}) — role: ${b.role || 'none'}, Main: ${b.isMain ? 'yes' : 'no'}, preset: ${b.permissionPreset}`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      if (actor.kind === 'unknown') {
        throw new Error('xyx-bot-team: permission denied: the calling session belongs to no Bot on the roster')
      }
      return { bots: listBots(state).map(summarize) }
    },
  })

  const createTool = defineTool({
    name: 'team_create_bot',
    description:
      'Create a new Bot on the XYX Bot team roster. Restricted: only a Main Bot (or the user) may create Bots, and only the user can create a Bot that is itself a Main Bot. The call is denied in code for anyone else.',
    parameters: {
      id: { type: 'string', required: true, description: 'Unique Bot id: lowercase letters, digits and dashes.' },
      name: { type: 'string', required: true, description: 'Display name of the new Bot.' },
      role: { type: 'string', description: 'Short role label, e.g. the job this Bot does.' },
      instructions: { type: 'string', description: 'Standing instructions for the new Bot.' },
      permissionPreset: {
        type: 'string',
        enum: ['read-only', 'workspace-write'],
        description: 'Capability preset. Customer-service style Bots should start at read-only.',
      },
      workspaceDir: { type: 'string', description: 'Working folder for the new Bot, if any.' },
    },
    output: { schema: BOT_RESULT_SCHEMA, render: renderBot },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const def = {
        id: args.id,
        name: args.name,
        role: args.role ?? '',
        instructions: args.instructions ?? '',
        permissionPreset: args.permissionPreset ?? 'workspace-write',
        workspaceDir: args.workspaceDir ?? null,
        isMain: false,
      }
      assertCanCreateBot(state, actor, def)
      const bot = createBot(state, def)
      save()
      return { bot: summarize(bot) }
    },
  })

  const updateTool = defineTool({
    name: 'team_update_bot',
    description:
      'Update a Bot on the XYX Bot team roster (name, role, instructions, permission preset, working folder). Restricted: only a Main Bot (or the user) may update Bots; a Main Bot may not edit another Main Bot, and changing which Bots are Main is user-only and not possible through this tool.',
    parameters: {
      botId: { type: 'string', required: true, description: 'Id of the Bot to update.' },
      name: { type: 'string', description: 'New display name.' },
      role: { type: 'string', description: 'New role label.' },
      instructions: { type: 'string', description: 'New standing instructions.' },
      permissionPreset: {
        type: 'string',
        enum: ['read-only', 'workspace-write'],
        description: 'New capability preset.',
      },
      workspaceDir: { type: 'string', description: 'New working folder.' },
    },
    output: { schema: BOT_RESULT_SCHEMA, render: renderBot },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const target = getBot(state, args.botId)
      if (!target) throw new Error(`xyx-bot-team: unknown bot: ${args.botId}`)
      const patch = {}
      for (const key of ['name', 'role', 'instructions', 'permissionPreset', 'workspaceDir']) {
        if (args[key] !== undefined) patch[key] = args[key]
      }
      assertCanUpdateBot(state, actor, target, patch)
      const bot = updateBot(state, args.botId, patch)
      save()
      return { bot: summarize(bot) }
    },
  })

  return [listTool, createTool, updateTool]
}

// Register the roster tools on the host's tools service. Returns a
// disposer that unregisters all of them, or null when the host context
// has no tools service (unit tests, tooling scripts).
export function registerRosterTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createRosterTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) {
    ctx.logger.info(`xyx-bot-team: registered ${disposers.length} roster tool(s)`)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
