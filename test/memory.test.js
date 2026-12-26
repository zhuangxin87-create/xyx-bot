import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { bindRootSession } from '../src/host/resolve.js'
import { createRoom } from '../src/host/roster.js'
import { createMemoryTools } from '../src/host/memory-tools.js'
import { memoryRoot, scopeDir } from '../src/host/memory.js'
import { botActor } from '../src/host/permissions.js'
import { createTurns, MEMORY_SECTION_NAME } from '../src/host/turns.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'xyx-bot-team-test-'))
}

const stubCtx = { effect() {}, logger: { info() {} } }

// Same stand-in as tools.test.js: the agent's id is the calling session's
// id; a null session id is a user-side service invocation.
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

function memoryTools(runtime) {
  return Object.fromEntries(createMemoryTools(runtime).map((def) => [def.name, def]))
}

// A team with a Main Bot (chief), an ops Bot (ops) and a support Bot
// (support), each with a bound root session.
function teamRuntime(dir) {
  const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
  runtime.userSide.createBot({ id: 'ops', name: '小运', role: 'siyu-ops' })
  runtime.userSide.createBot({ id: 'support', name: '小服', role: 'support', permissionPreset: 'read-only' })
  bindRootSession(runtime.state, 'chief', 'sess-chief')
  bindRootSession(runtime.state, 'ops', 'sess-ops')
  bindRootSession(runtime.state, 'support', 'sess-support')
  runtime.store.save()
  return runtime
}

test('memory tools are exactly remember / recall / forget', () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    assert.deepEqual(Object.keys(memoryTools(runtime)).sort(), ['bot_forget', 'bot_recall', 'bot_remember'])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('private memory is isolated: another Bot cannot read it on any path', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const tools = memoryTools(runtime)
    const secret = '客户陈总的预算上限是三千元，只谈分层不谈降价'

    const written = await tools.bot_remember.execute(
      { scope: 'private', text: secret },
      fakeExec('sess-ops'),
    )
    assert.equal(written.entry.scope, 'private')
    assert.equal(written.entry.sourceBotId, 'ops')

    const own = await tools.bot_recall.execute({ scope: 'private' }, fakeExec('sess-ops'))
    assert.deepEqual(own.entries.map((e) => e.text), [secret])

    // The other Bot's own private layer is simply empty of it.
    const other = await tools.bot_recall.execute({ scope: 'private' }, fakeExec('sess-support'))
    assert.deepEqual(other.entries, [])

    // Aiming the botId argument at the victim is denied in code.
    await assert.rejects(
      () => tools.bot_recall.execute({ scope: 'private', botId: 'ops' }, fakeExec('sess-support')),
      /permission denied/,
    )
    await assert.rejects(
      () => tools.bot_remember.execute({ scope: 'private', botId: 'ops', text: '伪造的私记' }, fakeExec('sess-support')),
      /permission denied/,
    )

    // The shared layer does not leak private notes either.
    const team = await tools.bot_recall.execute({ scope: 'team' }, fakeExec('sess-support'))
    assert.deepEqual(team.entries, [])

    // An unbound session gets nothing and can plant nothing.
    await assert.rejects(() => tools.bot_recall.execute({ scope: 'private' }, fakeExec('sess-stranger')), /permission denied/)
    await assert.rejects(
      () => tools.bot_remember.execute({ scope: 'team', text: '来历不明的事实' }, fakeExec('sess-stranger')),
      /permission denied/,
    )

    // The user may read a Bot's private notes (user-side surface).
    const userView = await tools.bot_recall.execute({ scope: 'private', botId: 'ops' }, fakeExec(null))
    assert.deepEqual(userView.entries.map((e) => e.text), [secret])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('team memory is shared with source attribution and a volatile advisory', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const tools = memoryTools(runtime)
    await tools.bot_remember.execute(
      { scope: 'team', text: '厦门门店本月主推秋收七号活动', volatile: true },
      fakeExec('sess-ops'),
    )
    await tools.bot_remember.execute(
      { scope: 'team', text: '团队周会固定在周一上午' },
      fakeExec('sess-support'),
    )

    const recalled = await tools.bot_recall.execute({ scope: 'team' }, fakeExec('sess-support'))
    assert.equal(recalled.entries.length, 2)
    const volatileEntry = recalled.entries.find((e) => e.volatile)
    assert.equal(volatileEntry.sourceBotId, 'ops')
    assert.equal(volatileEntry.sourceName, '小运')
    assert.match(volatileEntry.advisory, /来源处核对/)
    assert.ok(volatileEntry.createdAt)
    const stableEntry = recalled.entries.find((e) => !e.volatile)
    assert.equal(stableEntry.sourceBotId, 'support')
    assert.equal(stableEntry.advisory, '')
    assert.match(recalled.note, /不是权威记录/)

    const filtered = await tools.bot_recall.execute({ scope: 'team', query: '秋收' }, fakeExec('sess-chief'))
    assert.deepEqual(filtered.entries.map((e) => e.text), ['厦门门店本月主推秋收七号活动'])
    const none = await tools.bot_recall.execute({ scope: 'team', query: '不存在的词' }, fakeExec('sess-chief'))
    assert.deepEqual(none.entries, [])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('forget on the team layer is limited to the writer, a Main Bot, or the user', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const tools = memoryTools(runtime)
    const first = await tools.bot_remember.execute({ scope: 'team', text: '事实一' }, fakeExec('sess-ops'))
    const second = await tools.bot_remember.execute({ scope: 'team', text: '事实二' }, fakeExec('sess-ops'))

    await assert.rejects(
      () => tools.bot_forget.execute({ scope: 'team', entryId: first.entry.id }, fakeExec('sess-support')),
      /permission denied/,
    )

    const ownForgot = await tools.bot_forget.execute({ scope: 'team', entryId: second.entry.id }, fakeExec('sess-ops'))
    assert.equal(ownForgot.forgotten.text, '事实二')

    const mainForgot = await tools.bot_forget.execute({ scope: 'team', entryId: first.entry.id }, fakeExec('sess-chief'))
    assert.equal(mainForgot.forgotten.text, '事实一')

    const third = await tools.bot_remember.execute({ scope: 'team', text: '事实三' }, fakeExec('sess-ops'))
    const userForgot = await tools.bot_forget.execute({ scope: 'team', entryId: third.entry.id }, fakeExec(null))
    assert.equal(userForgot.forgotten.text, '事实三')

    const after = await tools.bot_recall.execute({ scope: 'team' }, fakeExec('sess-ops'))
    assert.deepEqual(after.entries, [])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('memory survives a host restart, as files on disk', async () => {
  const dir = tempDir()
  try {
    const first = teamRuntime(dir)
    const tools = memoryTools(first)
    await tools.bot_remember.execute({ scope: 'private', text: '私记：陈总只认先分层再触达' }, fakeExec('sess-ops'))
    await tools.bot_remember.execute({ scope: 'team', text: '共享：秋收七号是本月活动代号' }, fakeExec('sess-ops'))
    first.close()

    const botsDir = join(dir, 'memory', 'bots', 'ops')
    const teamDir = join(dir, 'memory', 'team')
    assert.ok(existsSync(botsDir) && readdirSync(botsDir).some((n) => n.endsWith('.md')))
    assert.ok(existsSync(teamDir) && readdirSync(teamDir).some((n) => n.endsWith('.md')))

    const second = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    const privates = second.memory.recall(botActor('ops'), { scope: 'private' })
    assert.deepEqual(privates.entries.map((e) => e.text), ['私记：陈总只认先分层再触达'])
    const team = second.memory.recall(botActor('support'), { scope: 'team' })
    assert.deepEqual(team.entries.map((e) => e.text), ['共享：秋收七号是本月活动代号'])
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('session freeze: a frozen section is stable, a new session sees new facts, empty is not frozen', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    const memory = runtime.memory

    // Nothing remembered yet: the freeze must not stick.
    const empty = memory.frozenSectionFor('sess-chief', 'chief')
    assert.equal(empty.text, '')
    assert.equal(empty.persisted, false)

    await memoryTools(runtime).bot_remember.execute(
      { scope: 'team', text: '冻结前事实：活动代号秋收七号' },
      fakeExec('sess-ops'),
    )
    const frozen1 = memory.frozenSectionFor('sess-chief', 'chief')
    assert.match(frozen1.text, /活动代号秋收七号/)
    assert.match(frozen1.text, /小运/)

    await memoryTools(runtime).bot_remember.execute(
      { scope: 'team', text: '冻结后事实：预算上限三千元' },
      fakeExec('sess-ops'),
    )
    const frozenAgain = memory.frozenSectionFor('sess-chief', 'chief')
    assert.equal(frozenAgain.text, frozen1.text)
    assert.doesNotMatch(frozenAgain.text, /预算上限/)

    const newSession = memory.frozenSectionFor('sess-chief-2', 'chief')
    assert.match(newSession.text, /预算上限三千元/)
    runtime.close()

    // The persisted snapshot survives a restart byte for byte.
    const reopened = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    assert.equal(reopened.memory.frozenSectionFor('sess-chief', 'chief').text, frozen1.text)
    reopened.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('turns registers the frozen memory section next to the instructions section', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    await memoryTools(runtime).bot_remember.execute(
      { scope: 'team', text: '进提示词的事实：活动代号秋收七号' },
      fakeExec('sess-ops'),
    )

    // A minimal agent-loop driver that captures the sections turns.js
    // registers on the agent's system prompt.
    const captured = []
    const fakeCtx = {
      agentLoop: {
        create: async () => ({
          ctx: {
            systemPrompt: {
              section(def) {
                captured.push(def)
                return () => {}
              },
            },
          },
          session: { snapshotEvents: () => [] },
          send() {},
          async whenIdle() {},
          status: 'idle',
        }),
      },
    }
    const turnsRuntime = { state: runtime.state, store: runtime.store, memory: runtime.memory }
    const turns = createTurns(fakeCtx, turnsRuntime, { provider: 'mock', model: 'mock-1' })
    assert.ok(turns)
    await turns.ensureAgent('chief')
    const memorySection = captured.find((s) => s.name === MEMORY_SECTION_NAME)
    assert.ok(memorySection, 'memory section was not registered')
    assert.match(memorySection.text, /活动代号秋收七号/)
    assert.ok(captured.some((s) => s.name === 'xyx-bot-team:instructions'))
    await turns.dispose()

    // A fact remembered afterwards does not rewrite the frozen section,
    // even when the agent is torn down and created again on the same
    // session id.
    await memoryTools(runtime).bot_remember.execute(
      { scope: 'team', text: '后来才记的事实：预算上限三千元' },
      fakeExec('sess-ops'),
    )
    captured.length = 0
    const turns2 = createTurns(fakeCtx, turnsRuntime, { provider: 'mock', model: 'mock-1' })
    await turns2.ensureAgent('chief')
    const refrozen = captured.find((s) => s.name === MEMORY_SECTION_NAME)
    assert.equal(refrozen.text, memorySection.text)
    await turns2.dispose()
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('frozen sections: a room session carries its group notes, a root session never does (S5 ruling)', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    createRoom(runtime.state, { id: 'room-alpha', name: 'Alpha', adminBotId: 'chief', memberBotIds: ['chief', 'ops'] })
    runtime.store.save()
    const tools = memoryTools(runtime)
    await tools.bot_remember.execute(
      { scope: 'group', roomId: 'room-alpha', text: '群内约定：报价先过队长再对外' },
      fakeExec('sess-ops'),
    )
    await tools.bot_remember.execute(
      { scope: 'group', roomId: 'room-alpha', text: '群内事实：首发日定在周五', volatile: true },
      fakeExec('sess-chief'),
    )

    // The member's room session freezes private + group + team.
    const roomFrozen = runtime.memory.frozenSectionFor('sess-ops-room-alpha', 'ops', 'room-alpha')
    assert.match(roomFrozen.text, /本群共享记忆/)
    assert.match(roomFrozen.text, /报价先过队长再对外/)
    assert.match(roomFrozen.text, /首发日定在周五/)
    assert.match(roomFrozen.text, /队长/)

    // The same Bot's private (root) session never carries group notes.
    const rootFrozen = runtime.memory.frozenSectionFor('sess-ops', 'ops')
    assert.doesNotMatch(rootFrozen.text, /报价先过队长/)

    // A non-member asking with a room id gets nothing from that room.
    const outsider = runtime.memory.frozenSectionFor('sess-support-room-alpha', 'support', 'room-alpha')
    assert.doesNotMatch(outsider.text, /报价先过队长/)
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('group scope: on-disk shape exists and non-members are denied (live round-trip deferred to S5)', async () => {
  const dir = tempDir()
  try {
    const runtime = teamRuntime(dir)
    createRoom(runtime.state, { id: 'room-alpha', name: 'Alpha', adminBotId: 'chief', memberBotIds: ['chief', 'ops'] })
    runtime.store.save()
    const tools = memoryTools(runtime)

    const root = memoryRoot(dir)
    assert.equal(scopeDir(root, { scope: 'bot', botId: 'ops' }), join(dir, 'memory', 'bots', 'ops'))
    assert.equal(scopeDir(root, { scope: 'group', roomId: 'room-alpha' }), join(dir, 'memory', 'groups', 'room-alpha'))
    assert.equal(scopeDir(root, { scope: 'team' }), join(dir, 'memory', 'team'))

    await assert.rejects(
      () => tools.bot_remember.execute({ scope: 'group', roomId: 'room-alpha', text: '群外人想塞的话' }, fakeExec('sess-support')),
      /permission denied.*not a member/,
    )
    await assert.rejects(
      () => tools.bot_recall.execute({ scope: 'group', roomId: 'room-alpha' }, fakeExec('sess-support')),
      /permission denied.*not a member/,
    )
    await assert.rejects(
      () => tools.bot_remember.execute({ scope: 'group', roomId: 'room-ghost', text: 'x' }, fakeExec(null)),
      /unknown room/,
    )
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
