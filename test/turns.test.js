import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  buildInstructionsSection,
  buildRoomSection,
  createTurns,
  messageText,
  mintRoomSessionId,
  mintRootSessionId,
  parseModelSelection,
  sessionMessages,
} from '../src/host/turns.js'
import { createBot, createRoom } from '../src/host/roster.js'
import { resolveSession } from '../src/host/resolve.js'

test('mintRootSessionId is deterministic per bot', () => {
  assert.equal(mintRootSessionId('ops'), 'xyx-ops-root')
  assert.equal(mintRootSessionId('ops'), mintRootSessionId('ops'))
  assert.notEqual(mintRootSessionId('ops'), mintRootSessionId('sales'))
})

test('parseModelSelection accepts provider/model and bare model spellings', () => {
  assert.deepEqual(
    parseModelSelection({ model: 'deepseek/deepseek-chat' }, {}),
    { provider: 'deepseek', model: 'deepseek-chat' },
  )
  assert.deepEqual(
    parseModelSelection({ model: 'deepseek-chat' }, { provider: 'deepseek' }),
    { provider: 'deepseek', model: 'deepseek-chat' },
  )
  assert.equal(parseModelSelection({ model: 'deepseek-chat' }, {}), null)
  assert.deepEqual(
    parseModelSelection({ model: null }, { provider: 'mock', model: 'mock-1' }),
    { provider: 'mock', model: 'mock-1' },
  )
  assert.equal(parseModelSelection({ model: null }, {}), null)
  // A bot-level route always wins over the runtime fallback.
  assert.deepEqual(
    parseModelSelection({ model: 'a/b' }, { provider: 'x', model: 'y' }),
    { provider: 'a', model: 'b' },
  )
})

test('buildInstructionsSection carries identity and the roster instructions verbatim', () => {
  const bot = {
    id: 'ops',
    name: '小运',
    role: 'siyu-ops',
    instructions: '先分层，再触达。{{not_a_variable}}',
  }
  const section = buildInstructionsSection(bot)
  assert.equal(section.name, 'xyx-bot-team:instructions')
  assert.equal(section.interpolate, false)
  assert.match(section.text, /小运/)
  assert.match(section.text, /siyu-ops/)
  assert.match(section.text, /ops/)
  assert.ok(section.text.includes(bot.instructions))
})

test('buildInstructionsSection fills a placeholder when a bot has no instructions', () => {
  const section = buildInstructionsSection({ id: 'x', name: 'X', role: '', instructions: '' })
  assert.match(section.text, /暂无专门指令/)
  assert.match(section.text, /队员/)
})

test('messageText joins text blocks and ignores everything else', () => {
  assert.equal(
    messageText({ content: [{ type: 'text', text: 'a' }, { type: 'tool-call', id: '1' }, { type: 'text', text: 'b' }] }),
    'ab',
  )
  assert.equal(messageText(null), '')
  assert.equal(messageText({ content: 'nope' }), '')
})

test('sessionMessages reads user and assistant events off the log in order', () => {
  const session = {
    snapshotEvents: () => [
      { type: 'turn/start', seq: 0, data: { turn: 1 } },
      { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '你好' }] } },
      { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: '在的' }] } } },
      { type: 'turn/end', seq: 3, data: { turn: 1, reason: 'completed' } },
    ],
  }
  assert.deepEqual(sessionMessages(session), [
    { role: 'user', text: '你好', seq: 1 },
    { role: 'assistant', text: '在的', seq: 2 },
  ])
  assert.deepEqual(sessionMessages(null), [])
})

test('createTurns is a no-op without host conversation services', () => {
  assert.equal(createTurns({}, { state: {}, store: {} }), null)
  assert.equal(createTurns({ tools: {} }, { state: {}, store: {} }), null)
})

test('mintRoomSessionId is deterministic per bot and room', () => {
  assert.equal(mintRoomSessionId('ops', 'room-1'), 'xyx-ops-room-room-1')
  assert.equal(mintRoomSessionId('ops', 'room-1'), mintRoomSessionId('ops', 'room-1'))
  assert.notEqual(mintRoomSessionId('ops', 'room-1'), mintRoomSessionId('ops', 'room-2'))
  assert.notEqual(mintRoomSessionId('ops', 'room-1'), mintRootSessionId('ops'))
})

test('buildRoomSection names the room, its admin and its members', () => {
  const state = {
    bots: {
      chief: { id: 'chief', name: '队长' },
      ops: { id: 'ops', name: '小运' },
      sales: { id: 'sales', name: '小销' },
    },
    rooms: {},
  }
  const room = { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops', 'sales'] }
  const section = buildRoomSection(state.bots.ops, room, state)
  assert.equal(section.name, 'xyx-bot-team:room')
  assert.equal(section.order, 105)
  assert.match(section.text, /作战室/)
  assert.match(section.text, /队长（chief）/)
  assert.match(section.text, /小销（sales）/)
  assert.match(section.text, /不要替其他成员发言/)
})

// A minimal agent-loop driver whose sessions keep an event log and
// whose agents answer by echoing the turn they were given.
function fakeDriver() {
  const captured = []
  const sessions = new Map()
  const ctx = {
    agentLoop: {
      create: async (sessionId, agentOptions, meta) => {
        if (!sessions.has(sessionId)) sessions.set(sessionId, { events: [], seq: 0 })
        const log = sessions.get(sessionId)
        captured.push({ sessionId, meta, sections: [] })
        const record = captured[captured.length - 1]
        return {
          ctx: {
            systemPrompt: {
              section(def) {
                record.sections.push(def)
                return () => {}
              },
            },
          },
          session: { snapshotEvents: () => log.events },
          send(message) {
            log.events.push({ type: 'user/message', seq: log.seq++, data: message })
            log.events.push({
              type: 'assistant/message',
              seq: log.seq++,
              data: { message: { content: [{ type: 'text', text: `回复：${messageText(message)}` }] } },
            })
          },
          async whenIdle() {},
          status: 'idle',
        }
      },
    },
  }
  return { ctx, captured, sessions }
}

function roomState() {
  const state = { version: 1, bots: {}, rooms: {}, roomLog: [], exchanges: [], createdAt: null, updatedAt: null }
  createBot(state, { id: 'chief', name: '队长', role: 'chief', isMain: true })
  createBot(state, { id: 'ops', name: '小运', role: 'siyu-ops', instructions: '先分层、再触达、后复购。' })
  createBot(state, { id: 'support', name: '小服', role: 'support' })
  createRoom(state, { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops'] })
  const saves = { count: 0 }
  const dir = mkdtempSync(join(tmpdir(), 'xyx-bot-team-turns-'))
  const store = { dir, save() { saves.count++ } }
  return { state, store, saves, dir }
}

test('sendRoomTurn drives a member through its own room session, bound and sectioned', async () => {
  const { state, store, dir } = roomState()
  try {
    const driver = fakeDriver()
    const turns = createTurns(driver.ctx, { state, store, memory: null }, { provider: 'mock', model: 'mock-1' })
    const first = await turns.sendRoomTurn('ops', 'room-1', '排一下本周触达')
    assert.match(first.reply, /排一下本周触达/)
    assert.equal(first.sessionId, 'xyx-ops-room-room-1')
    assert.deepEqual(resolveSession(state, first.sessionId), { botId: 'ops', via: 'room', roomId: 'room-1' })

    const created = driver.captured.find((c) => c.sessionId === first.sessionId)
    assert.ok(created.meta?.cwd?.endsWith(join('rooms', 'room-1')), 'room agent did not get the room folder as cwd')
    const sectionNames = created.sections.map((s) => s.name)
    assert.ok(sectionNames.includes('xyx-bot-team:instructions'))
    assert.ok(sectionNames.includes('xyx-bot-team:room'))

    const second = await turns.sendRoomTurn('ops', 'room-1', '再补一个复购提醒')
    assert.equal(second.turn, 2)
    assert.equal(turns.roomHistory('ops', 'room-1').length, 4)
    // The room conversation is not the private one.
    assert.deepEqual(turns.history('ops'), [])
    await turns.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sendRoomTurn refuses non-members and unknown rooms before any driving', async () => {
  const { state, store, dir } = roomState()
  try {
    const driver = fakeDriver()
    const turns = createTurns(driver.ctx, { state, store, memory: null }, { provider: 'mock', model: 'mock-1' })
    await assert.rejects(() => turns.sendRoomTurn('support', 'room-1', '我也说一句'), /not a member/)
    await assert.rejects(() => turns.sendRoomTurn('ops', 'room-ghost', '有人吗'), /unknown room/)
    await assert.rejects(() => turns.sendRoomTurn('ops', 'room-1', '  '), /non-empty string/)
    assert.equal(driver.captured.length, 0)
    await turns.dispose()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sendTurn refuses non-string input with a clear error', async () => {
  const turns = createTurns(
    { agents: { create: async () => { throw new Error('must not be reached') } } },
    { state: { bots: {} }, store: { save() {} } },
  )
  assert.ok(turns)
  await assert.rejects(() => turns.sendTurn('ops', undefined), /non-empty string/)
  await assert.rejects(() => turns.sendTurn('ops', '   '), /non-empty string/)
})
