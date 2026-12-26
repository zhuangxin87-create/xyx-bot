// Model-facing handoff tools, registered with the host's tools service
// beside the roster, memory and room tools, under the same discipline:
// the caller's identity comes from the execution's agent (resolved to
// a Bot by resolve.js) and every call is permission-checked in code
// inside the handoffs service before any state changes.
//
// The tool set mirrors the lifecycle: offer, accept, decline, ask back,
// answer, progress, return, list. There is deliberately no timeout or
// delete tool — sweeping stalled handoffs is a user-side / scheduler
// act, and a handoff record, once written, is audit history.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { actorOfExec } from './permissions.js'
import { HANDOFF_STATUS_LABELS } from './handoffs.js'

const HANDOFF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    chainId: { type: 'string' },
    parentId: { type: 'string' },
    fromBotId: { type: 'string' },
    toBotId: { type: 'string' },
    roomId: { type: 'string' },
    task: { type: 'string' },
    status: { type: 'string' },
    statusLabel: { type: 'string' },
    createdAt: { type: 'string' },
    deadlineAt: { type: 'string' },
    resultSummary: { type: 'string' },
  },
}

const HANDOFF_RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    handoff: HANDOFF_SCHEMA,
    deliveryMode: { type: 'string' },
    deliveryError: { type: 'string' },
  },
}

function summarize(handoff) {
  return {
    id: handoff.id,
    chainId: handoff.chainId,
    parentId: handoff.parentId ?? '',
    fromBotId: handoff.fromBotId,
    toBotId: handoff.toBotId,
    roomId: handoff.roomId ?? '',
    task: handoff.task,
    status: handoff.status,
    statusLabel: HANDOFF_STATUS_LABELS[handoff.status] ?? handoff.status,
    createdAt: handoff.createdAt,
    deadlineAt: handoff.deadlineAt,
    resultSummary: handoff.result?.summary ?? '',
  }
}

// One factory for the lifecycle tools: each runs one service method
// and renders one Chinese status line from the resulting handoff.
function makeOutcomeTool({ name, description, parameters, run, line }) {
  return defineTool({
    name,
    description,
    parameters,
    output: {
      schema: HANDOFF_RESULT_SCHEMA,
      render: (args, value) => [{
        type: 'text',
        text: line(value.handoff) + (value.deliveryError ? `（通知送达异常：${value.deliveryError}）` : ''),
      }],
    },
    async execute(args, exec) {
      const result = await run(args, exec)
      return {
        handoff: summarize(result.handoff),
        deliveryMode: result.delivery?.mode ?? '',
        deliveryError: result.delivery?.error ?? '',
      }
    },
  })
}

export function createHandoffTools(runtime) {
  const { state, handoffs } = runtime

  const offerTool = makeOutcomeTool({
    name: 'team_offer_handoff',
    description:
      'Hand a piece of work to another Bot as a structured handoff: task, context, expected output. With roomId the handoff is posted into that room (both of you must be members); without it, it goes to the other Bot\'s private chat. The other Bot must accept before it counts as committed. An offer that would close a waiting loop (the other Bot is already waiting on you, directly or through a chain) is refused. To hand onward work you received, accept it first, then offer with parentHandoffId set to its id.',
    parameters: {
      toBotId: { type: 'string', required: true, description: 'Id of the Bot receiving the work.' },
      task: { type: 'string', required: true, description: 'What needs doing, in one clear statement.' },
      context: { type: 'string', description: 'Background the receiver needs: facts, links, prior decisions.' },
      expected: { type: 'string', description: 'What a finished return looks like: the deliverable and its shape.' },
      roomId: { type: 'string', description: 'Room id for a group handoff; omit for a private one.' },
      parentHandoffId: { type: 'string', description: 'Id of the accepted handoff whose work this hands onward.' },
      fromBotId: { type: 'string', description: 'Sender Bot id. Only honoured on user-side calls; a Bot always offers as itself.' },
    },
    run: (args, exec) => handoffs.offer(actorOfExec(state, exec), args),
    line: (h) => `交接 ${h.id} 已发出：${h.fromBotId} -> ${h.toBotId}「${h.task}」，状态：${h.statusLabel}，接单截止 ${h.deadlineAt.slice(0, 16).replace('T', ' ')}`,
  })

  const acceptTool = makeOutcomeTool({
    name: 'team_accept_handoff',
    description:
      'Accept a handoff addressed to you. Only the named receiver can accept. Accepting starts the work clock: return the result before the deadline, and report progress (team_note_handoff_progress) on long jobs so the deadline moves with real contact.',
    parameters: {
      handoffId: { type: 'string', required: true, description: 'Id of the handoff to accept.' },
    },
    run: (args, exec) => handoffs.accept(actorOfExec(state, exec), args.handoffId),
    line: (h) => `交接 ${h.id} 已接单，交回截止 ${h.deadlineAt.slice(0, 16).replace('T', ' ')}`,
  })

  const declineTool = makeOutcomeTool({
    name: 'team_decline_handoff',
    description:
      'Decline a handoff addressed to you, before accepting it. Only the named receiver can decline. Give a reason the sender can act on.',
    parameters: {
      handoffId: { type: 'string', required: true, description: 'Id of the handoff to decline.' },
      reason: { type: 'string', description: 'Why you cannot take it.' },
    },
    run: (args, exec) => handoffs.decline(actorOfExec(state, exec), args.handoffId, args.reason ?? ''),
    line: (h) => `交接 ${h.id} 已婉拒`,
  })

  const askTool = makeOutcomeTool({
    name: 'team_ask_about_handoff',
    description:
      'Ask the sender one clarifying question about a handoff addressed to you, before or while working on it. One open question at a time: wait for team_answer_handoff_question before asking another.',
    parameters: {
      handoffId: { type: 'string', required: true, description: 'Id of the handoff.' },
      question: { type: 'string', required: true, description: 'The one thing you need clarified.' },
    },
    run: (args, exec) => handoffs.askBack(actorOfExec(state, exec), args.handoffId, args.question),
    line: (h) => `交接 ${h.id} 的反问已发出`,
  })

  const answerTool = makeOutcomeTool({
    name: 'team_answer_handoff_question',
    description:
      'Answer the receiver\'s open question on a handoff you sent. Only the named sender can answer.',
    parameters: {
      handoffId: { type: 'string', required: true, description: 'Id of the handoff.' },
      answer: { type: 'string', required: true, description: 'Your answer to the open question.' },
    },
    run: (args, exec) => handoffs.answerAsk(actorOfExec(state, exec), args.handoffId, args.answer),
    line: (h) => `交接 ${h.id} 的反问已答复`,
  })

  const progressTool = defineTool({
    name: 'team_note_handoff_progress',
    description:
      'Report progress on a handoff you accepted. A progress note is a sign of life: it moves your return deadline out by one work window from now.',
    parameters: {
      handoffId: { type: 'string', required: true, description: 'Id of the handoff.' },
      note: { type: 'string', required: true, description: 'Where the work stands, briefly.' },
    },
    output: {
      schema: HANDOFF_RESULT_SCHEMA,
      render: (args, value) => [{
        type: 'text',
        text: `交接 ${value.handoff.id} 进度已记录，交回截止顺延到 ${value.handoff.deadlineAt.slice(0, 16).replace('T', ' ')}`,
      }],
    },
    async execute(args, exec) {
      const result = handoffs.noteProgress(actorOfExec(state, exec), args.handoffId, args.note)
      return { handoff: summarize(result.handoff), deliveryMode: '', deliveryError: '' }
    },
  })

  const returnTool = makeOutcomeTool({
    name: 'team_return_handoff',
    description:
      'Return a handoff you accepted, with the result. Only the named receiver can return it. Put the outcome summary in result; if the full output lives in a file (for example in the room\'s shared folder), name it in resultFile as well.',
    parameters: {
      handoffId: { type: 'string', required: true, description: 'Id of the handoff to return.' },
      result: { type: 'string', required: true, description: 'The outcome: what was done and what the sender gets.' },
      resultFile: { type: 'string', description: 'Path of a file holding the full output, when the summary is not the whole thing.' },
    },
    run: (args, exec) => handoffs.returnResult(actorOfExec(state, exec), args.handoffId, {
      result: args.result,
      resultFile: args.resultFile,
    }),
    line: (h) => `交接 ${h.id} 已交回`,
  })

  const listTool = defineTool({
    name: 'team_list_handoffs',
    description:
      'List handoffs. A Bot sees only handoffs it sent or received; the user sees the whole board. Filter by status (offered, accepted, declined, returned, stalled) or room when needed.',
    parameters: {
      status: { type: 'string', description: 'Only handoffs in this status.' },
      roomId: { type: 'string', description: 'Only handoffs in this room.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          handoffs: { type: 'array', items: HANDOFF_SCHEMA },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: value.handoffs.length === 0
          ? '没有符合条件的交接。'
          : value.handoffs.map((h) => `- ${h.id}：${h.fromBotId} -> ${h.toBotId}「${h.task}」（${h.statusLabel}）`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const filter = {}
      if (args.status) filter.status = args.status
      if (args.roomId) filter.roomId = args.roomId
      return { handoffs: handoffs.listFor(actor, filter).map(summarize) }
    },
  })

  return [offerTool, acceptTool, declineTool, askTool, answerTool, progressTool, returnTool, listTool]
}

// Register the handoff tools on the host's tools service. Returns a
// disposer that unregisters all of them, or null when the host context
// has no tools service (unit tests, tooling scripts).
export function registerHandoffTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createHandoffTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) {
    ctx.logger.info(`xyx-bot-team: registered ${disposers.length} handoff tool(s)`)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
