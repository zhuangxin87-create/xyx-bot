// Model-facing memory tools: bot_remember / bot_recall / bot_forget.
//
// Same discipline as the roster tools: the caller's identity comes from
// the execution's agent (its session id, resolved to a Bot by resolve.js)
// and every call is permission-checked in code before any memory moves.
// A Bot cannot name another Bot as the owner of a private note — the
// botId argument exists only for user-side calls (no agent attached) and
// is rejected by permissions.js when a Bot tries to aim it elsewhere.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { actorOfExec } from './permissions.js'

const ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    scope: { type: 'string' },
    text: { type: 'string' },
    sourceBotId: { type: 'string' },
    sourceName: { type: 'string' },
    volatile: { type: 'boolean' },
    advisory: { type: 'string' },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
}

const SCOPE_PARAM = {
  type: 'string',
  enum: ['private', 'team', 'group'],
  required: true,
  description: 'Which memory layer: private (only you), team (every Bot on the roster), or group (members of one room; needs roomId).',
}

const ROOM_PARAM = {
  type: 'string',
  description: 'Room id; required when scope is group.',
}

const BOT_PARAM = {
  type: 'string',
  description: 'Owner Bot of a private note. Only honoured on user-side calls; a Bot always writes and reads its own private memory.',
}

function summarize(entry) {
  const out = {
    id: entry.id,
    scope: entry.scope === 'bot' ? 'private' : entry.scope,
    text: entry.text,
    sourceBotId: entry.sourceBotId,
    sourceName: entry.sourceName,
    volatile: entry.volatile,
    advisory: entry.advisory ?? '',
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }
  return out
}

const SCOPE_LABEL = { private: '我的私记', team: '团队共享记忆', group: '群记忆' }

export function createMemoryTools(runtime) {
  const { state, memory } = runtime

  const rememberTool = defineTool({
    name: 'bot_remember',
    description:
      'Remember a fact in one of the team\'s memory layers. Private notes are yours alone — no other Bot can read them. Team notes are readable by every Bot and are stamped with your identity as their source; mark volatile facts (prices, stock, schedules) as volatile so readers know to re-check them. Group notes belong to one room and only its members can reach them.',
    parameters: {
      scope: SCOPE_PARAM,
      text: { type: 'string', required: true, description: 'The fact to remember, as one short self-contained note.' },
      roomId: ROOM_PARAM,
      botId: BOT_PARAM,
      volatile: { type: 'boolean', description: 'True when the fact can go stale (price, stock, schedule); readers are then told to re-check it at the source.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { entry: ENTRY_SCHEMA },
      },
      render: (args, value) => [{
        type: 'text',
        text: `已记入${SCOPE_LABEL[value.entry.scope] ?? '记忆'}：${value.entry.text}`,
      }],
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const entry = memory.remember(actor, args)
      return { entry: summarize(entry) }
    },
  })

  const recallTool = defineTool({
    name: 'bot_recall',
    description:
      'Recall facts from one memory layer. Private recall only ever returns your own notes. Team recall returns every Bot\'s team notes, each stamped with its source Bot and time — shared memory is a note, not an authority, and entries marked volatile should be re-checked at their source before you rely on them.',
    parameters: {
      scope: SCOPE_PARAM,
      roomId: ROOM_PARAM,
      botId: BOT_PARAM,
      query: { type: 'string', description: 'Optional substring filter over the note texts.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          entries: { type: 'array', items: ENTRY_SCHEMA },
          note: { type: 'string' },
        },
      },
      render: (args, value) => {
        const lines = []
        if (value.entries.length === 0) {
          lines.push('这一层记忆里现在没有符合的记录。')
        }
        for (const entry of value.entries) {
          const mark = entry.volatile ? '（易变信息，引用前请回源核对）' : ''
          lines.push(`- ${entry.text}（来源：${entry.sourceName}，记于 ${entry.createdAt.slice(0, 10)}）${mark}`)
        }
        if (value.note) lines.push(value.note)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const result = memory.recall(actor, args)
      return { entries: result.entries.map(summarize), note: result.note ?? '' }
    },
  })

  const forgetTool = defineTool({
    name: 'bot_forget',
    description:
      'Forget one memory entry by id. You may always forget your own notes. On the shared layers, someone else\'s note can only be forgotten by its writer, a Main Bot (team layer) or the room admin (group layer), or the user.',
    parameters: {
      scope: SCOPE_PARAM,
      entryId: { type: 'string', required: true, description: 'Id of the entry to forget, as returned by bot_recall.' },
      roomId: ROOM_PARAM,
      botId: BOT_PARAM,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { forgotten: ENTRY_SCHEMA },
      },
      render: (args, value) => [{
        type: 'text',
        text: `已遗忘${SCOPE_LABEL[value.forgotten.scope] ?? '记忆'}：${value.forgotten.text}`,
      }],
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const entry = memory.forget(actor, args)
      return { forgotten: summarize(entry) }
    },
  })

  return [rememberTool, recallTool, forgetTool]
}

// Register the memory tools on the host's tools service. Returns a
// disposer that unregisters all of them, or null when the host context
// has no tools service (unit tests, tooling scripts).
export function registerMemoryTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createMemoryTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) {
    ctx.logger.info(`xyx-bot-team: registered ${disposers.length} memory tool(s)`)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
