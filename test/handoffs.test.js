import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { createBot, createRoom, ensureDefaultMain } from '../src/host/roster.js'
import { openStore } from '../src/host/store.js'
import { createHandoffsService, findOpenPath } from '../src/host/handoffs.js'
import { createHandoffTools } from '../src/host/handoffs-tools.js'
import { bindRootSession } from '../src/host/resolve.js'
import { botActor, unknownActor, userActor } from '../src/host/permissions.js'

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

// A controllable clock: now() reads the fake instant, advance moves it.
function fakeClock(startIso = '2026-12-04T00:00:00.000Z') {
  let t = Date.parse(startIso)
  return {
    now: () => new Date(t),
    advance(ms) { t += ms },
    iso: () => new Date(t).toISOString(),
    ms: () => t,
  }
}

function fakeTurns() {
  const calls = []
  return {
    calls,
    async sendTurn(botId, text) {
      calls.push({ botId, text })
      return { reply: '好的', turn: calls.length, sessionId: `fake-${botId}-root` }
    },
  }
}

function fakeGroups(state) {
  const posts = []
  const logs = []
  return {
    posts,
    logs,
    async postMessage(actor, roomId, text) {
      posts.push({ from: actor.botId, roomId, text })
      return { room: state.rooms[roomId], routedTo: [], replies: [] }
    },
    appendLog(roomId, entry) {
      logs.push({ roomId, ...entry })
      return entry
    },
  }
}

// A team on a bare store: chief (Main, 队长）, ops （小运）, sales （小销）,
// support （小服）, plus room-1 (admin chief; chief/ops/sales members).
function bareTeam(dir) {
  const store = openStore(dir)
  const state = store.state
  ensureDefaultMain(state)
  createBot(state, { id: 'ops', name: '小运', role: 'siyu-ops' })
  createBot(state, { id: 'sales', name: '小销', role: 'sales' })
  createBot(state, { id: 'support', name: '小服', role: 'support', permissionPreset: 'read-only' })
  createRoom(state, { id: 'room-1', name: '作战室', adminBotId: 'chief', memberBotIds: ['chief', 'ops', 'sales'] })
  store.save()
  return { store, state }
}

function serviceFor(dir, options = {}) {
  const { store, state } = bareTeam(dir)
  const turns = fakeTurns()
  const groups = fakeGroups(state)
  const handoffs = createHandoffsService({ state, store, groups, turns }, options)
  return { store, state, turns, groups, handoffs }
}

test('lifecycle: offer -> ask -> answer -> accept -> progress -> return, every step in the exchange log', async () => {
  const dir = tempDir()
  try {
    const clock = fakeClock()
    const { state, turns, handoffs } = serviceFor(dir, {
      now: clock.now, acceptTimeoutMs: 60_000, workTimeoutMs: 120_000,
    })
    const chief = botActor('chief')
    const ops = botActor('ops')

    const offered = await handoffs.offer(chief, {
      toBotId: 'ops',
      task: '整理本周触达名单',
      context: '名单在共享盘',
      expected: '一张分层表',
    })
    const handoff = offered.handoff
    assert.equal(handoff.id, 'ho-1')
    assert.equal(handoff.chainId, 'ho-1')
    assert.equal(handoff.status, 'offered')
    assert.equal(handoff.deadlineAt, new Date(clock.ms() + 60_000).toISOString())
    // Delivered as a private turn to the receiver, carrying the structure.
    assert.equal(offered.delivery.mode, 'dm-turn')
    assert.equal(turns.calls.length, 1)
    assert.equal(turns.calls[0].botId, 'ops')
    assert.match(turns.calls[0].text, /交接·ho-1/)
    assert.match(turns.calls[0].text, /任务：整理本周触达名单/)
    assert.match(turns.calls[0].text, /期望产出：一张分层表/)

    await handoffs.askBack(ops, 'ho-1', '名单按哪个口径分层？')
    assert.equal(handoff.pendingQuestion.text, '名单按哪个口径分层？')
    await assert.rejects(() => handoffs.askBack(ops, 'ho-1', '再问一个'), /already has an unanswered question/)
    await handoffs.answerAsk(chief, 'ho-1', '按最近一次购买时间分层')
    assert.equal(handoff.pendingQuestion, null)
    assert.equal(handoff.lastAnswer.answer, '按最近一次购买时间分层')

    clock.advance(10_000)
    const accepted = await handoffs.accept(ops, 'ho-1')
    assert.equal(accepted.handoff.status, 'accepted')
    assert.equal(accepted.handoff.deadlineAt, new Date(clock.ms() + 120_000).toISOString())

    clock.advance(30_000)
    handoffs.noteProgress(ops, 'ho-1', '已拉完名单，正在分层')
    assert.equal(handoff.lastProgressAt, clock.iso())
    assert.equal(handoff.deadlineAt, new Date(clock.ms() + 120_000).toISOString())

    const returned = await handoffs.returnResult(ops, 'ho-1', {
      result: '分层表已完成，共 3 层',
      resultFile: 'rooms/room-1/分层表.xlsx',
    })
    assert.equal(returned.handoff.status, 'returned')
    assert.equal(returned.handoff.result.summary, '分层表已完成，共 3 层')
    assert.equal(returned.handoff.result.file, 'rooms/room-1/分层表.xlsx')

    const kinds = state.exchanges.filter((e) => e.kind.startsWith('handoff-')).map((e) => e.kind)
    assert.deepEqual(kinds, [
      'handoff-offer', 'handoff-ask', 'handoff-answer',
      'handoff-accept', 'handoff-progress', 'handoff-return',
    ])
    // Deliveries: offer->ops, ask->chief, answer->ops, accept->chief,
    // return->chief. Progress is a heartbeat, not a conversation.
    assert.deepEqual(turns.calls.map((c) => c.botId), ['ops', 'chief', 'ops', 'chief', 'chief'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('party checks: only the named receiver and sender may act; nobody offers as someone else', async () => {
  const dir = tempDir()
  try {
    const { handoffs } = serviceFor(dir)
    const chief = botActor('chief')
    const ops = botActor('ops')
    const sales = botActor('sales')

    await handoffs.offer(chief, { toBotId: 'ops', task: '排触达' })
    await assert.rejects(() => handoffs.accept(sales, 'ho-1'), /permission denied/)
    await assert.rejects(() => handoffs.accept(chief, 'ho-1'), /permission denied/)
    await assert.rejects(() => handoffs.answerAsk(ops, 'ho-1', '自问自答'), /permission denied/)
    await assert.rejects(() => handoffs.offer(unknownActor(), { fromBotId: 'chief', toBotId: 'ops', task: 'x' }), /permission denied/)
    await assert.rejects(() => handoffs.offer(ops, { fromBotId: 'chief', toBotId: 'sales', task: '冒名' }), /permission denied/)
    await assert.rejects(() => handoffs.offer(ops, { toBotId: 'ops', task: '给自己' }), /cannot hand work to itself/)
    await assert.rejects(() => handoffs.offer(chief, { toBotId: 'ghost', task: '给不存在的人' }), /permission denied/)
    await assert.rejects(async () => handoffs.listFor(unknownActor(), {}), /permission denied/)

    const declined = await handoffs.decline(ops, 'ho-1', '这周排满了')
    assert.equal(declined.handoff.status, 'declined')
    assert.equal(declined.handoff.declineReason, '这周排满了')
    await assert.rejects(() => handoffs.accept(ops, 'ho-1'), /only an offered handoff can be accepted/)
    await assert.rejects(() => handoffs.returnResult(ops, 'ho-1', { result: 'x' }), /only an accepted handoff can be returned/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('loop detection: direct and transitive cycles are refused; closing an edge frees the graph', async () => {
  const dir = tempDir()
  try {
    const { state, handoffs } = serviceFor(dir)
    const chief = botActor('chief')
    const ops = botActor('ops')
    const sales = botActor('sales')

    await handoffs.offer(chief, { toBotId: 'ops', task: '第一件' })
    assert.deepEqual(findOpenPath(state, 'chief', 'ops'), ['chief', 'ops'])
    await assert.rejects(
      () => handoffs.offer(ops, { toBotId: 'chief', task: '反手交回' }),
      /would close a waiting loop \(ops -> chief -> ops\)/,
    )
    await handoffs.offer(ops, { toBotId: 'sales', task: '转给销售' })
    await assert.rejects(
      () => handoffs.offer(sales, { toBotId: 'chief', task: '绕一圈回来' }),
      /would close a waiting loop/,
    )
    // Declining the first edge breaks the cycle path chief -> ops.
    await handoffs.decline(ops, 'ho-1', '接不了')
    const freed = await handoffs.offer(sales, { toBotId: 'chief', task: '现在可以了' })
    assert.equal(freed.handoff.status, 'offered')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('chains: handing onward needs an accepted parent held by the sender, and depth is capped', async () => {
  const dir = tempDir()
  try {
    const { handoffs } = serviceFor(dir, { maxChainDepth: 2 })
    const chief = botActor('chief')
    const ops = botActor('ops')
    const sales = botActor('sales')

    await handoffs.offer(chief, { toBotId: 'ops', task: '大活' })
    await assert.rejects(
      () => handoffs.offer(ops, { toBotId: 'sales', task: '分一段', parentId: 'ho-1' }),
      /accept it before handing its work onward/,
    )
    await assert.rejects(
      () => handoffs.offer(sales, { toBotId: 'support', task: '冒领', parentId: 'ho-1' }),
      /only the receiver of ho-1/,
    )
    await handoffs.accept(ops, 'ho-1')
    const child = await handoffs.offer(ops, { toBotId: 'sales', task: '分一段', parentId: 'ho-1' })
    assert.equal(child.handoff.chainId, 'ho-1')
    assert.equal(child.handoff.parentId, 'ho-1')
    await handoffs.accept(sales, child.handoff.id)
    await assert.rejects(
      () => handoffs.offer(sales, { toBotId: 'support', task: '再分一段', parentId: child.handoff.id }),
      /already has 2 links/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('timeout sweep: accept and work deadlines stall with alerts; progress pushes the deadline out', async () => {
  const dir = tempDir()
  try {
    const clock = fakeClock()
    const { state, groups, handoffs } = serviceFor(dir, {
      now: clock.now, acceptTimeoutMs: 1000, workTimeoutMs: 5000,
    })
    const chief = botActor('chief')
    const ops = botActor('ops')
    const sales = botActor('sales')
    const at = (offset) => new Date(clock.ms() + offset).toISOString()

    // Accept-phase timeout.
    const first = await handoffs.offer(chief, { toBotId: 'ops', task: '没人接的活' })
    assert.deepEqual(handoffs.sweepTimeouts(at(999)), [])
    const stalled1 = handoffs.sweepTimeouts(at(1001))
    assert.equal(stalled1.length, 1)
    assert.equal(stalled1[0].id, first.handoff.id)
    assert.equal(stalled1[0].stallReason, 'accept-timeout')
    assert.equal(stalled1[0].escalatedToBotId, null)
    assert.deepEqual(handoffs.sweepTimeouts(at(2000)), [])
    const alert = state.exchanges.find((e) => e.kind === 'handoff-stalled')
    assert.equal(alert.toBotId, 'chief')
    assert.equal(alert.fromBotId, null)

    // Work-phase timeout, with a progress note moving the deadline.
    const second = await handoffs.offer(chief, { toBotId: 'sales', task: '慢慢干的活' })
    await handoffs.accept(sales, second.handoff.id)
    clock.advance(4000)
    handoffs.noteProgress(sales, second.handoff.id, '干了一半')
    assert.deepEqual(handoffs.sweepTimeouts(at(4999)), [])
    const stalled2 = handoffs.sweepTimeouts(at(5001))
    assert.equal(stalled2.length, 1)
    assert.equal(stalled2[0].stallReason, 'work-timeout')

    // A room handoff stalls too, and the alert escalates to the admin.
    const third = await handoffs.offer(ops, { roomId: 'room-1', toBotId: 'sales', task: '群里的活' })
    const stalled3 = handoffs.sweepTimeouts(at(60_000))
    assert.equal(stalled3.length, 1)
    assert.equal(stalled3[0].id, third.handoff.id)
    assert.equal(stalled3[0].escalatedToBotId, 'chief')
    assert.ok(groups.logs.some((e) => e.roomId === 'room-1' && e.kind === 'handoff-stalled'))
    assert.ok(groups.posts.some((p) => p.roomId === 'room-1' && p.from === 'ops'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('frozen section: scope separation, contents, stability, and closed handoffs dropping out', async () => {
  const dir = tempDir()
  try {
    const { handoffs } = serviceFor(dir)
    const chief = botActor('chief')
    const ops = botActor('ops')
    const sales = botActor('sales')

    await handoffs.offer(chief, {
      toBotId: 'ops', task: '整理本周触达名单', context: '名单在共享盘', expected: '一张分层表',
    })
    const section = handoffs.frozenSectionFor('sess-ops-1', 'ops', null)
    assert.match(section.text, /待你处理/)
    assert.match(section.text, /队长（chief）/)
    assert.match(section.text, /整理本周触达名单/)
    assert.match(section.text, /名单在共享盘/)
    assert.match(section.text, /一张分层表/)
    // Byte-stable: the second render of the same session is the snapshot.
    assert.deepEqual(handoffs.frozenSectionFor('sess-ops-1', 'ops', null), section)
    // The sender sees the outgoing side; the room scope does not leak
    // a private handoff, and a bystander sees nothing.
    assert.match(handoffs.frozenSectionFor('sess-chief-1', 'chief', null).text, /你交出的/)
    assert.equal(handoffs.frozenSectionFor('sess-ops-room', 'ops', 'room-1').text, '')
    assert.equal(handoffs.frozenSectionFor('sess-sales-1', 'sales', null).text, '')

    // A room handoff shows in the room section only.
    await handoffs.offer(ops, { roomId: 'room-1', toBotId: 'sales', task: '群里写话术' })
    assert.match(handoffs.frozenSectionFor('sess-sales-room', 'sales', 'room-1').text, /群里写话术/)
    assert.equal(handoffs.frozenSectionFor('sess-sales-root', 'sales', null).text, '')

    // Once returned, the handoff leaves the next session's section.
    await handoffs.accept(ops, 'ho-1')
    await handoffs.returnResult(ops, 'ho-1', { result: '表已交' })
    assert.equal(handoffs.frozenSectionFor('sess-ops-2', 'ops', null).text, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('handoff tools: the tool set, identity from the calling session, list scoping', async () => {
  const dir = tempDir()
  try {
    const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    runtime.userSide.createBot({ id: 'ops', name: '小运', role: 'siyu-ops' })
    runtime.userSide.createBot({ id: 'sales', name: '小销', role: 'sales' })
    runtime.userSide.createBot({ id: 'support', name: '小服', role: 'support', permissionPreset: 'read-only' })
    const tools = Object.fromEntries(createHandoffTools(runtime).map((d) => [d.name, d]))
    assert.deepEqual(Object.keys(tools).sort(), [
      'team_accept_handoff',
      'team_answer_handoff_question',
      'team_ask_about_handoff',
      'team_decline_handoff',
      'team_list_handoffs',
      'team_note_handoff_progress',
      'team_offer_handoff',
      'team_return_handoff',
    ])
    bindRootSession(runtime.state, 'chief', 'sess-chief')
    bindRootSession(runtime.state, 'ops', 'sess-ops')
    bindRootSession(runtime.state, 'sales', 'sess-sales')
    bindRootSession(runtime.state, 'support', 'sess-support')
    runtime.store.save()

    const offered = await tools.team_offer_handoff.execute(
      { toBotId: 'sales', task: '写跟进话术' },
      fakeExec('sess-ops'),
    )
    assert.equal(offered.handoff.fromBotId, 'ops')
    assert.equal(offered.handoff.toBotId, 'sales')

    await assert.rejects(
      () => tools.team_accept_handoff.execute({ handoffId: 'ho-1' }, fakeExec('sess-support')),
      /permission denied/,
    )
    const accepted = await tools.team_accept_handoff.execute({ handoffId: 'ho-1' }, fakeExec('sess-sales'))
    assert.equal(accepted.handoff.status, 'accepted')

    const opsList = await tools.team_list_handoffs.execute({}, fakeExec('sess-ops'))
    assert.deepEqual(opsList.handoffs.map((h) => h.id), ['ho-1'])
    const supportList = await tools.team_list_handoffs.execute({}, fakeExec('sess-support'))
    assert.deepEqual(supportList.handoffs, [])
    await assert.rejects(() => tools.team_list_handoffs.execute({}, fakeExec('sess-stranger')), /permission denied/)
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('restart: an open handoff keeps its status, deadline and question across a runtime restart', async () => {
  const dir = tempDir()
  try {
    const first = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    first.userSide.createBot({ id: 'ops', name: '小运', role: 'siyu-ops' })
    const offered = await first.userSide.offerHandoff({
      fromBotId: 'chief', toBotId: 'ops', task: '重启后还在的活', expected: '一份清单',
    })
    assert.equal(offered.delivery.mode, 'dm-turn')
    assert.ok(offered.delivery.error, 'without conversation services the delivery must say so, not pretend')
    const deadline = offered.handoff.deadlineAt
    await first.handoffs.askBack(botActor('ops'), 'ho-1', '清单要哪几列？')
    first.close()

    const second = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    const revived = second.handoffs.getHandoff('ho-1')
    assert.equal(revived.status, 'offered')
    assert.equal(revived.deadlineAt, deadline)
    assert.equal(revived.pendingQuestion.text, '清单要哪几列？')
    const accepted = await second.userSide.acceptHandoff('ho-1')
    assert.equal(accepted.handoff.status, 'accepted')
    const returned = await second.userSide.returnHandoff('ho-1', { result: '清单已交' })
    assert.equal(returned.handoff.status, 'returned')
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
