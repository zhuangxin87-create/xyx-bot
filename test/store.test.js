import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openStore } from '../src/host/store.js'
import { createBot, createRoom, listBots, logExchange } from '../src/host/roster.js'
import { bindRoomSession, bindRootSession, bindSegmentSession, botIdOfSession, resolveSession } from '../src/host/resolve.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'xyx-bot-team-test-'))
}

test('roster persists to disk and survives a reload', () => {
  const dir = tempDir()
  try {
    const first = openStore(dir)
    createBot(first.state, { id: 'captain', name: '队长', isMain: true })
    createBot(first.state, { id: 'sales', name: '销售' })
    first.save()
    first.close()

    const onDisk = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    assert.equal(onDisk.bots.captain.isMain, true)

    const second = openStore(dir)
    assert.deepEqual(listBots(second.state).map((b) => b.id).sort(), ['captain', 'sales'])
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('session resolution follows a bot across root, segments and rooms', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    createBot(store.state, { id: 'captain', name: '队长', isMain: true })
    createBot(store.state, { id: 'support', name: '客服' })
    createRoom(store.state, { id: 'room-1', adminBotId: 'captain', memberBotIds: ['captain', 'support'] })

    bindRootSession(store.state, 'support', 'sess-root-1')
    bindSegmentSession(store.state, 'support', 'sess-seg-2')
    bindRoomSession(store.state, 'support', 'room-1', 'sess-room-1')
    store.save()
    store.close()

    const reloaded = openStore(dir)
    assert.deepEqual(resolveSession(reloaded.state, 'sess-root-1'), { botId: 'support', via: 'root' })
    assert.deepEqual(resolveSession(reloaded.state, 'sess-seg-2'), { botId: 'support', via: 'segment' })
    assert.deepEqual(resolveSession(reloaded.state, 'sess-room-1'), { botId: 'support', via: 'room', roomId: 'room-1' })
    assert.equal(botIdOfSession(reloaded.state, 'sess-nobody'), null)
    reloaded.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('exchange log appends with sequential ids', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    createBot(store.state, { id: 'a', name: 'A' })
    createBot(store.state, { id: 'b', name: 'B' })
    const one = logExchange(store.state, { fromBotId: 'a', toBotId: 'b', summary: 'first' })
    const two = logExchange(store.state, { fromBotId: 'b', toBotId: 'a', summary: 'second' })
    assert.equal(one.id, 'ex-1')
    assert.equal(two.id, 'ex-2')
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a second writer on the same directory is refused', () => {
  const dir = tempDir()
  try {
    const store = openStore(dir)
    assert.throws(() => openStore(dir), /locked by another instance/)
    store.close()
    const after = openStore(dir)
    after.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a stale lock from a force-killed instance is reclaimed', () => {
  const dir = tempDir()
  try {
    const first = openStore(dir)
    createBot(first.state, { id: 'captain', name: '队长', isMain: true })
    first.save()
    // Simulate taskkill /F: process dies without close(), lock survives
    // pointing at a pid that no longer exists.
    writeFileSync(join(dir, 'state.lock'), '999999\n')
    const second = openStore(dir)
    assert.equal(listBots(second.state).length, 1)
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a garbage lock file is reclaimed', () => {
  const dir = tempDir()
  try {
    const first = openStore(dir)
    first.close()
    writeFileSync(join(dir, 'state.lock'), 'not-a-pid\n')
    const second = openStore(dir)
    second.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
