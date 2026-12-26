import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openStore } from '../src/host/store.js'
import {
  createBot,
  createRoom,
  deleteBot,
  ensureDefaultMain,
  getBot,
  getMainBots,
  setMainBot,
  updateBot,
  DEFAULT_MAIN_BOT_ID,
} from '../src/host/roster.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'xyx-bot-team-test-'))
}

test('createBot rejects an unknown permission preset', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    assert.throws(
      () => createBot(store.state, { id: 'x', name: 'X', permissionPreset: 'root' }),
      /unknown permission preset/,
    )
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('updateBot edits fields, persists across reload, and guards its surface', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    createBot(store.state, { id: 'sales', name: '销售', permissionPreset: 'workspace-write' })
    updateBot(store.state, 'sales', { role: 'sales', permissionPreset: 'read-only', instructions: 'v2' })
    assert.throws(() => updateBot(store.state, 'sales', { isMain: true }), /setMainBot/)
    assert.throws(() => updateBot(store.state, 'sales', { rootSessionId: 's' }), /not updatable/)
    assert.throws(() => updateBot(store.state, 'sales', { permissionPreset: 'root' }), /unknown permission preset/)
    assert.throws(() => updateBot(store.state, 'ghost', { role: 'x' }), /unknown bot/)
    store.save()
    store.close()

    const reloaded = openStore(dir)
    const bot = getBot(reloaded.state, 'sales')
    assert.equal(bot.role, 'sales')
    assert.equal(bot.permissionPreset, 'read-only')
    assert.equal(bot.instructions, 'v2')
    reloaded.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('setMainBot toggles the Main flag and persists', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    createBot(store.state, { id: 'a', name: 'A' })
    setMainBot(store.state, 'a', true)
    store.save()
    store.close()

    const reloaded = openStore(dir)
    assert.equal(getBot(reloaded.state, 'a').isMain, true)
    assert.deepEqual(getMainBots(reloaded.state).map((b) => b.id), ['a'])
    setMainBot(reloaded.state, 'a', false)
    assert.deepEqual(getMainBots(reloaded.state), [])
    reloaded.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deleteBot removes the bot, scrubs room membership, and refuses room admins', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    createBot(store.state, { id: 'chief', name: '队长', isMain: true })
    createBot(store.state, { id: 'support', name: '客服' })
    createRoom(store.state, { id: 'room-1', adminBotId: 'chief', memberBotIds: ['chief', 'support'] })

    assert.throws(() => deleteBot(store.state, 'chief'), /administers room/)
    deleteBot(store.state, 'support')
    assert.equal(getBot(store.state, 'support'), null)
    assert.deepEqual(store.state.rooms['room-1'].memberBotIds, ['chief'])
    store.save()
    store.close()

    const reloaded = openStore(dir)
    assert.equal(getBot(reloaded.state, 'support'), null)
    reloaded.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureDefaultMain creates the default chief once and is idempotent', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    const chief = ensureDefaultMain(store.state)
    assert.equal(chief.id, DEFAULT_MAIN_BOT_ID)
    assert.equal(chief.isMain, true)
    assert.equal(chief.permissionPreset, 'workspace-write')
    const again = ensureDefaultMain(store.state)
    assert.equal(again.id, chief.id)
    assert.equal(Object.keys(store.state.bots).length, 1)
    store.save()
    store.close()

    const reloaded = openStore(dir)
    assert.deepEqual(getMainBots(reloaded.state).map((b) => b.id), [DEFAULT_MAIN_BOT_ID])
    reloaded.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ensureDefaultMain promotes a non-Main bot holding the default id', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    createBot(store.state, { id: DEFAULT_MAIN_BOT_ID, name: '队长', isMain: false })
    const chief = ensureDefaultMain(store.state)
    assert.equal(chief.isMain, true)
    assert.equal(Object.keys(store.state.bots).length, 1)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
