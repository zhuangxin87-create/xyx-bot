import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openStore } from '../src/host/store.js'
import { createBot, getBot } from '../src/host/roster.js'
import { bindRootSession } from '../src/host/resolve.js'
import {
  actorOfSession,
  assertCanCreateBot,
  assertCanDeleteBot,
  assertCanUpdateBot,
  assertPresetAllows,
  botActor,
  unknownActor,
  userActor,
  PermissionDeniedError,
} from '../src/host/permissions.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'xyx-bot-team-test-'))
}

function seededState(dir) {
  const store = openStore(dir)
  createBot(store.state, { id: 'chief', name: '队长', isMain: true, permissionPreset: 'workspace-write' })
  createBot(store.state, { id: 'chief-2', name: '副队长', isMain: true, permissionPreset: 'workspace-write' })
  createBot(store.state, { id: 'sales', name: '销售', permissionPreset: 'workspace-write' })
  createBot(store.state, { id: 'support', name: '客服', permissionPreset: 'read-only' })
  return store
}

test('create: user and Main Bots pass, worker Bots and unknown actors are denied', () => {
  const dir = tempDir()
  try {
    const store = seededState(dir)
    const state = store.state
    assert.doesNotThrow(() => assertCanCreateBot(state, userActor(), { id: 'n1' }))
    assert.doesNotThrow(() => assertCanCreateBot(state, botActor('chief'), { id: 'n2' }))
    assert.throws(() => assertCanCreateBot(state, botActor('sales'), { id: 'n3' }), PermissionDeniedError)
    assert.throws(() => assertCanCreateBot(state, unknownActor(), { id: 'n4' }), PermissionDeniedError)
    // Minting another Main Bot is user-only, even for a Main Bot.
    assert.throws(() => assertCanCreateBot(state, botActor('chief'), { id: 'n5', isMain: true }), /only the user/)
    assert.doesNotThrow(() => assertCanCreateBot(state, userActor(), { id: 'n5', isMain: true }))
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('update: Main edits workers and itself, never another Main; isMain is user-only', () => {
  const dir = tempDir()
  try {
    const store = seededState(dir)
    const state = store.state
    const sales = getBot(state, 'sales')
    const chief = getBot(state, 'chief')
    const chief2 = getBot(state, 'chief-2')
    assert.doesNotThrow(() => assertCanUpdateBot(state, botActor('chief'), sales, { role: 'sales' }))
    assert.doesNotThrow(() => assertCanUpdateBot(state, botActor('chief'), chief, { instructions: 'new' }))
    assert.throws(() => assertCanUpdateBot(state, botActor('chief'), chief2, { role: 'x' }), /may not edit another Main Bot/)
    assert.throws(() => assertCanUpdateBot(state, botActor('sales'), sales, { role: 'x' }), PermissionDeniedError)
    assert.throws(() => assertCanUpdateBot(state, botActor('chief'), sales, { isMain: true }), /only the user/)
    assert.doesNotThrow(() => assertCanUpdateBot(state, userActor(), sales, { isMain: true }))
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('delete: only the user, not even a Main Bot', () => {
  const dir = tempDir()
  try {
    const store = seededState(dir)
    const state = store.state
    assert.doesNotThrow(() => assertCanDeleteBot(state, userActor()))
    assert.throws(() => assertCanDeleteBot(state, botActor('chief')), PermissionDeniedError)
    assert.throws(() => assertCanDeleteBot(state, botActor('support')), PermissionDeniedError)
    assert.throws(() => assertCanDeleteBot(state, unknownActor()), PermissionDeniedError)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('preset gate: read-only Bots are kept out of write-level actions', () => {
  const dir = tempDir()
  try {
    const store = seededState(dir)
    const state = store.state
    assert.throws(
      () => assertPresetAllows(state, botActor('support'), 'workspace-write', 'writing files'),
      /requires the workspace-write/,
    )
    assert.doesNotThrow(() => assertPresetAllows(state, botActor('support'), 'read-only', 'reading files'))
    assert.doesNotThrow(() => assertPresetAllows(state, botActor('sales'), 'workspace-write', 'writing files'))
    assert.doesNotThrow(() => assertPresetAllows(state, userActor(), 'workspace-write', 'writing files'))
    assert.throws(() => assertPresetAllows(state, unknownActor(), 'read-only', 'reading files'), PermissionDeniedError)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('actorOfSession resolves bound sessions to their Bot and nothing else', () => {
  const dir = tempDir()
  try {
    const store = seededState(dir)
    bindRootSession(store.state, 'chief', 'sess-chief')
    assert.deepEqual(actorOfSession(store.state, 'sess-chief'), { kind: 'bot', botId: 'chief' })
    assert.deepEqual(actorOfSession(store.state, 'sess-stranger'), { kind: 'unknown' })
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
