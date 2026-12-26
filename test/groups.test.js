import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import {
  addRoomMember,
  createRoom,
  deleteRoom,
  removeRoomMember,
  setRoomAdmin,
} from '../src/host/roster.js'
import { bindRoomSession, resolveSession } from '../src/host/resolve.js'
import { createGroupsService, parseMentions, roomDir, routeRoomMessage } from '../src/host/groups.js'
import { createGroupTools } from '../src/host/groups-tools.js'
import { botActor, userActor } from '../src/host/permissions.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'xyx-bot-team-test-'))
}

const stubCtx = { effect() {}, logger: { info() {} } }

function fakeExec(sessionId) {
  return {
    callId: 'call-test',
    name: 'test',
    arguments: {},
    agent: sessionId ? { id: sessionId } : undefined,
    signal: new AbortController().signal,
    deferContext() {},
  }
}

// A team: chief (Main), ops （小运）, sales （小销）, support （小服）.
function teamRuntime(dir) {
  const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
  runtime.userSide.createBot({ id: 'ops', name: '小运', role: 'siyu-ops' })
  runtime.userSide.createBot({ id: 'sales', name: '小销', role: 'sales' })
  runtime.userSide.createBot({ id: 'support', name: '小服', role: 'support', permissionPreset: 'read-only' })
  return runtime
}

// A stand-in turns driver that records room turns and answers in the
// voice of the Bot it is driving.
function fakeTurns() {
  const calls = []
  return {
    calls,
    async sendRoomTurn(botId, roomId, text) {
      calls.push({ botId, roomId, text })
      return { reply: `${botId} 的回报：已处理「${text.slice(0, 12)}…」`, turn: calls.length, sessionId: `fake-${botId}-${roomId}` }
    },
  }
}

function groupsWith(runtime, turns) {
  return createGroupsService({ state: runtime.state, store: runtime.store, turns })
}

test('room data ops: membership changes, admin handover, deletion scrubs bindings', () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const { state } = runtime
    createRoom(state, { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops'] })

    addRoomMember(state, 'room-1', 'sales')
    assert.deepEqual(state.rooms['room-1'].memberBotIds, ['chief', 'ops', 'sales'])
    assert.throws(() => addRoomMember(state, 'room-1', 'sales'), /already a member/)
    assert.throws(() => addRoomMember(state, 'room-1', 'ghost'), /unknown bot/)

    // The admin seat can only go to a member, and the sitting admin
    // cannot be removed before handing it over.
    assert.throws(() => setRoomAdmin(state, 'room-1', 'support'), /must be a member/)
    setRoomAdmin(state, 'room-1', 'ops')
    assert.equal(state.rooms['room-1'].adminBotId, 'ops')
    assert.throws(() => removeRoomMember(state, 'room-1', 'ops'), /administers room/)
    removeRoomMember(state, 'room-1', 'chief')
    assert.deepEqual(state.rooms['room-1'].memberBotIds, ['ops', 'sales'])

    bindRoomSession(state, 'sales', 'room-1', 'sess-sales-room-1')
    assert.deepEqual(resolveSession(state, 'sess-sales-room-1'), { botId: 'sales', via: 'room', roomId: 'room-1' })
    deleteRoom(state, 'room-1')
    assert.equal(state.rooms['room-1'], undefined)
    assert.equal(state.bots.sales.roomSessions['room-1'], undefined)
    assert.equal(resolveSession(state, 'sess-sales-room-1'), null)
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('room permissions: creating is Main-level, managing is admin/Main/user, deleting is user/Main', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const groups = groupsWith(runtime, fakeTurns())
    const user = userActor()

    await assert.rejects(
      async () => groups.createRoom(botActor('ops'), { id: 'r-x', adminBotId: 'ops', memberBotIds: ['ops'] }),
      /permission denied/,
    )
    const room = groups.createRoom(botActor('chief'), {
      id: 'r-main',
      name: '主群',
      adminBotId: 'chief',
      memberBotIds: ['chief', 'ops'],
    })
    assert.equal(room.adminBotId, 'chief')
    assert.ok(existsSync(roomDir(dir, 'r-main')), 'room folder was not created')

    // A plain member who is not the admin cannot change membership.
    await assert.rejects(async () => groups.addMember(botActor('ops'), 'r-main', 'sales'), /permission denied/)
    // The room admin can.
    groups.addMember(botActor('chief'), 'r-main', 'sales')
    // A Main Bot can manage a room it does not administer.
    groups.setAdmin(user, 'r-main', 'ops')
    groups.addMember(botActor('chief'), 'r-main', 'support')
    // The (non-Main) room admin can manage but cannot dissolve.
    await assert.rejects(async () => groups.deleteRoom(botActor('ops'), 'r-main'), /permission denied/)
    groups.deleteRoom(user, 'r-main')
    assert.equal(runtime.state.rooms['r-main'], undefined)
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('routing: @ by name or id reaches members in mention order, no @ lands on the admin', () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const { state } = runtime
    createRoom(state, { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops', 'sales'] })
    const room = state.rooms['room-1']

    assert.deepEqual(parseMentions(state, room, '@小销 先看报价，@ops 再排触达'), ['sales', 'ops'])
    assert.deepEqual(parseMentions(state, room, '请 @sales 出一版话术'), ['sales'])
    // Naming a Bot outside the room is not a route into it.
    assert.deepEqual(parseMentions(state, room, '@小服 也来一下'), [])
    assert.deepEqual(routeRoomMessage(state, room, '大家看一下这个事'), { mode: 'admin', targets: ['chief'] })
    assert.deepEqual(routeRoomMessage(state, room, '@小运 你先说'), { mode: 'mentions', targets: ['ops'] })
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('postMessage: @-ed members answer in parallel, plain posts land on the admin, everything is logged', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const turns = fakeTurns()
    const groups = groupsWith(runtime, turns)
    const user = userActor()
    groups.createRoom(user, { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops', 'sales'] })

    const mentioned = await groups.postMessage(user, 'room-1', '@小运 排触达，@小销 写话术')
    assert.deepEqual(mentioned.routedTo, ['ops', 'sales'])
    assert.deepEqual(mentioned.replies.map((r) => r.botId), ['ops', 'sales'])
    assert.equal(turns.calls.length, 2)
    assert.match(turns.calls[0].text, /点名请你回应/)

    const plain = await groups.postMessage(user, 'room-1', '这个新品首发整体怎么安排？')
    assert.deepEqual(plain.routedTo, ['chief'])
    assert.match(turns.calls[2].text, /在群里说/)

    const log = groups.roomLog('room-1')
    const kinds = log.map((e) => `${e.from}:${e.kind}`)
    assert.ok(kinds.includes('user:message'))
    assert.ok(kinds.includes('ops:message'))
    assert.ok(kinds.includes('sales:message'))
    assert.ok(kinds.includes('chief:message'))
    const exchanges = runtime.state.exchanges.filter((e) => e.roomId === 'room-1' && e.kind === 'room-reply')
    assert.equal(exchanges.length, 3)

    // A Bot outside the room cannot speak into it; a member Bot posting
    // never triggers itself.
    await assert.rejects(() => groups.postMessage(botActor('support'), 'room-1', '我也说一句'), /permission denied/)
    const selfPost = await groups.postMessage(botActor('chief'), 'room-1', '我先同步一个进度')
    assert.deepEqual(selfPost.routedTo, [])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dispatchRound: assignments out, member reports back, admin acceptance closes the round', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const turns = fakeTurns()
    const groups = groupsWith(runtime, turns)
    const user = userActor()
    groups.createRoom(user, { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops', 'sales'] })

    // Only the admin (or the user) may dispatch; members and outsiders
    // may not, and bad assignments fail before anything goes out.
    await assert.rejects(
      () => groups.dispatchRound(botActor('ops'), 'room-1', [{ botId: 'sales', task: '写话术' }]),
      /permission denied/,
    )
    await assert.rejects(
      () => groups.dispatchRound(user, 'room-1', [{ botId: 'support', task: '答疑' }]),
      /not a member/,
    )
    await assert.rejects(
      () => groups.dispatchRound(user, 'room-1', [{ botId: 'chief', task: '自己给自己派活' }]),
      /not its own assignee/,
    )
    assert.equal(turns.calls.length, 0)

    const round = await groups.dispatchRound(botActor('chief'), 'room-1', [
      { botId: 'ops', task: '排本周触达清单' },
      { botId: 'sales', task: '写新品跟进话术' },
    ])
    assert.deepEqual(round.results.map((r) => r.botId), ['ops', 'sales'])
    assert.ok(round.acceptance)
    assert.equal(round.acceptance.botId, 'chief')
    // Two member turns + one acceptance turn, the acceptance fed with
    // both reports.
    assert.equal(turns.calls.length, 3)
    assert.match(turns.calls[0].text, /派活/)
    const acceptanceText = turns.calls[2].text
    assert.match(acceptanceText, /验收/)
    assert.match(acceptanceText, /排本周触达清单/)
    assert.match(acceptanceText, /写新品跟进话术/)

    const kinds = groups.roomLog('room-1').map((e) => e.kind)
    assert.deepEqual(kinds.filter((k) => k !== 'system'), ['dispatch', 'report', 'report', 'acceptance'])
    const exchangeKinds = runtime.state.exchanges.filter((e) => e.roomId === 'room-1').map((e) => e.kind)
    assert.deepEqual(exchangeKinds, ['dispatch', 'dispatch', 'report', 'report', 'acceptance'])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('group tools: the room tool set, Main-gated creation, admin defaulting to the caller', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const groups = groupsWith(runtime, fakeTurns())
    const toolsRuntime = { state: runtime.state, store: runtime.store, groups }
    const tools = Object.fromEntries(createGroupTools(toolsRuntime).map((d) => [d.name, d]))
    assert.deepEqual(Object.keys(tools).sort(), [
      'team_add_room_member',
      'team_create_room',
      'team_list_rooms',
      'team_remove_room_member',
      'team_set_room_admin',
    ])

    const { bindRootSession } = await import('../src/host/resolve.js')
    bindRootSession(runtime.state, 'chief', 'sess-chief')
    bindRootSession(runtime.state, 'ops', 'sess-ops')
    runtime.store.save()

    await assert.rejects(
      () => tools.team_create_room.execute({ id: 'r-no', name: '不该建' }, fakeExec('sess-ops')),
      /permission denied/,
    )
    const created = await tools.team_create_room.execute(
      { id: 'r-ok', name: '工具群', memberBotIds: ['ops', 'sales'] },
      fakeExec('sess-chief'),
    )
    assert.equal(created.room.adminBotId, 'chief')
    assert.deepEqual(created.room.memberBotIds, ['chief', 'ops', 'sales'])

    const listed = await tools.team_list_rooms.execute({}, fakeExec('sess-ops'))
    assert.deepEqual(listed.rooms.map((r) => r.id), ['r-ok'])
    await assert.rejects(() => tools.team_list_rooms.execute({}, fakeExec('sess-stranger')), /permission denied/)
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
