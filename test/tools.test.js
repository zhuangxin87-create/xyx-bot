import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { openStore } from '../src/host/store.js'
import { bindRootSession } from '../src/host/resolve.js'
import { createRosterTools } from '../src/host/tools.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'xyx-bot-team-test-'))
}

const stubCtx = { effect() {}, logger: { info() {} } }

// A minimal stand-in for the host's tool execution context: the agent's
// id is the calling session's id, exactly as the pinned host contracts
// define it. Everything the tools read beyond that is provided inertly.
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

function toolsByName(runtime) {
  return Object.fromEntries(createRosterTools(runtime).map((def) => [def.name, def]))
}

test('roster tools expose create/list/update and deliberately no delete', () => {
  const dir = tempDir()
  try {
    const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    const tools = toolsByName(runtime)
    assert.deepEqual(Object.keys(tools).sort(), ['team_create_bot', 'team_list_bots', 'team_update_bot'])
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Main Bot creates a Bot through the tool; the worker Bot is denied in code', async () => {
  const dir = tempDir()
  try {
    const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    const tools = toolsByName(runtime)
    bindRootSession(runtime.state, 'chief', 'sess-chief')
    runtime.store.save()

    const created = await tools.team_create_bot.execute(
      { id: 'support', name: '客服', role: 'support', permissionPreset: 'read-only' },
      fakeExec('sess-chief'),
    )
    assert.equal(created.bot.id, 'support')
    assert.equal(created.bot.permissionPreset, 'read-only')
    runtime.close()

    // The creation is durable: a fresh store on the same directory sees it.
    const reopened = openStore(dir)
    assert.ok(reopened.state.bots.support)
    assert.equal(reopened.state.bots.chief.isMain, true)
    bindRootSession(reopened.state, 'support', 'sess-support')
    const tools2 = toolsByName({ state: reopened.state, store: reopened })
    await assert.rejects(
      () => tools2.team_create_bot.execute({ id: 'rogue', name: 'Rogue' }, fakeExec('sess-support')),
      /permission denied.*not a Main Bot/,
    )
    assert.equal(reopened.state.bots.rogue, undefined)
    reopened.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('update through the tool follows the same Main-only rule', async () => {
  const dir = tempDir()
  try {
    const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    const tools = toolsByName(runtime)
    bindRootSession(runtime.state, 'chief', 'sess-chief')
    await tools.team_create_bot.execute({ id: 'sales', name: '销售' }, fakeExec('sess-chief'))
    bindRootSession(runtime.state, 'sales', 'sess-sales')

    const updated = await tools.team_update_bot.execute(
      { botId: 'sales', permissionPreset: 'read-only' },
      fakeExec('sess-chief'),
    )
    assert.equal(updated.bot.permissionPreset, 'read-only')

    await assert.rejects(
      () => tools.team_update_bot.execute({ botId: 'sales', role: 'x' }, fakeExec('sess-sales')),
      /permission denied/,
    )
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('list is open to roster members but not to unbound sessions', async () => {
  const dir = tempDir()
  try {
    const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    const tools = toolsByName(runtime)
    bindRootSession(runtime.state, 'chief', 'sess-chief')
    const listed = await tools.team_list_bots.execute({}, fakeExec('sess-chief'))
    assert.deepEqual(listed.bots.map((b) => b.id), ['chief'])
    await assert.rejects(() => tools.team_list_bots.execute({}, fakeExec('sess-stranger')), /permission denied/)
    runtime.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('user-side runtime path creates, promotes and deletes with assertions intact', () => {
  const dir = tempDir()
  try {
    const runtime = createRuntime(stubCtx, { dataDir: dir, ensureMainBot: true })
    runtime.userSide.createBot({ id: 'sales', name: '销售' })
    runtime.userSide.updateBot('sales', { isMain: true })
    assert.equal(runtime.getBot('sales').isMain, true)
    runtime.userSide.deleteBot('sales')
    assert.equal(runtime.getBot('sales'), null)
    runtime.close()

    const reopened = openStore(dir)
    assert.equal(reopened.state.bots.sales, undefined)
    assert.equal(reopened.state.bots.chief.isMain, true)
    reopened.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
