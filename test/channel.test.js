import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { attachChannel, createApiHandler, statusForError } from '../src/host/channel.js'
import { PermissionDeniedError } from '../src/host/permissions.js'

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-channel-test-'))
  const runtime = createRuntime({}, { dataDir: dir, ensureMainBot: true })
  t.after(() => {
    runtime.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const surface = {
    userSide: runtime.userSide,
    state: () => ({
      bots: runtime.listBots(),
      rooms: runtime.userSide.listRooms(),
      presets: runtime.userSide.presetStatus(),
      wizard: runtime.userSide.wizardStatus(),
      handoffs: runtime.userSide.listHandoffs({}),
    }),
  }
  return { dir, runtime, handle: createApiHandler(surface), surface }
}

test('channel: state snapshot carries bots, presets and wizard status', async (t) => {
  const { handle } = harness(t)
  const { status, body } = await handle({ method: 'GET', path: '/state' })
  assert.equal(status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.result.bots.length, 1)
  assert.equal(body.result.bots[0].id, 'chief')
  assert.equal(body.result.presets.length, 4)
  assert.equal(body.result.wizard, 'pending')
})

test('channel: assemble presets through the API, then state shows the full team', async (t) => {
  const { handle, runtime } = harness(t)
  const assembled = await handle({ method: 'POST', path: '/presets/assemble', body: {} })
  assert.equal(assembled.body.ok, true)
  assert.equal(assembled.body.result.results.length, 4)
  const { body } = await handle({ method: 'GET', path: '/state' })
  assert.equal(body.result.bots.length, 4)
  assert.equal(body.result.wizard, 'complete')
  const support = runtime.getBot('support')
  assert.equal(support.permissionPreset, 'read-only')
})

test('channel: create and delete a Bot through the API', async (t) => {
  const { handle } = harness(t)
  const created = await handle({
    method: 'POST',
    path: '/bots/create',
    body: { def: { id: 'market', name: '小市', role: '市场', instructions: 'test', permissionPreset: 'read-only' } },
  })
  assert.equal(created.body.ok, true)
  assert.equal(created.body.result.id, 'market')
  const deleted = await handle({ method: 'POST', path: '/bots/delete', body: { botId: 'market' } })
  assert.equal(deleted.body.ok, true)
})

test('channel: errors are JSON with status and message, never silent', async (t) => {
  const { handle } = harness(t)
  // Duplicate Bot id -> 400 with the service's own message.
  const dup = await handle({
    method: 'POST',
    path: '/bots/create',
    body: { def: { id: 'chief', name: '撞名' } },
  })
  assert.equal(dup.body.ok, false)
  assert.equal(dup.status, 400)
  assert.match(dup.body.error.message, /already exists/)
  // A customized preset Bot refuses uninstall: a conflict with the
  // service's own message, not a silent failure. (Deleting even the
  // Main Bot is allowed for the user — the delete gate restricts the
  // actor kind, not the target; the panel confirms before calling.)
  await handle({ method: 'POST', path: '/presets/assemble', body: {} })
  await handle({ method: 'POST', path: '/bots/update', body: { botId: 'ops', patch: { instructions: '用户改过的指令' } } })
  const refuse = await handle({ method: 'POST', path: '/presets/uninstall', body: { presetId: 'siyu-ops' } })
  assert.equal(refuse.body.ok, false)
  assert.equal(refuse.status, 400)
  assert.match(refuse.body.error.message, /customized/)
  const delMain = await handle({ method: 'POST', path: '/bots/delete', body: { botId: 'chief' } })
  assert.equal(delMain.body.ok, true)
  // Unknown Bot -> 404.
  const ghost = await handle({ method: 'POST', path: '/bots/delete', body: { botId: 'ghost' } })
  assert.equal(ghost.body.ok, false)
  assert.equal(ghost.status, 404)
  // Unknown route -> 404 with a message.
  const noRoute = await handle({ method: 'GET', path: '/nope' })
  assert.equal(noRoute.status, 404)
  assert.equal(noRoute.body.ok, false)
})

test('channel: rooms and memory through the API', async (t) => {
  const { handle } = harness(t)
  await handle({ method: 'POST', path: '/presets/assemble', body: {} })
  const room = await handle({
    method: 'POST',
    path: '/rooms/create',
    body: { def: { id: 'launch', name: '首发群', adminBotId: 'chief', memberBotIds: ['chief', 'ops'] } },
  })
  assert.equal(room.body.ok, true)
  const log = await handle({ method: 'GET', path: '/rooms/log', query: { roomId: 'launch' } })
  assert.equal(log.body.ok, true)
  assert.ok(log.body.result.length >= 1)
  const remembered = await handle({
    method: 'POST',
    path: '/memory/remember',
    body: { scope: 'team', text: '本月主推新品是运动装' },
  })
  assert.equal(remembered.body.ok, true)
  const recalled = await handle({ method: 'GET', path: '/memory', query: { scope: 'team' } })
  assert.equal(recalled.body.result.entries.length, 1)
  assert.equal(recalled.body.result.entries[0].sourceName, '用户')
  // Posting into a room without conversation services is an explicit
  // error, not a silent no-op.
  const posted = await handle({ method: 'POST', path: '/rooms/post', body: { roomId: 'launch', text: '大家好' } })
  assert.equal(posted.body.ok, false)
  assert.match(posted.body.error.message, /turns|conversation/i)
})

test('channel: statusForError maps the denial class to 403', () => {
  assert.equal(statusForError(new PermissionDeniedError('no')), 403)
  assert.equal(statusForError(new Error('xyx-bot-team: unknown room: x')), 404)
  assert.equal(statusForError(new Error('xyx-bot-team: bot already exists: x')), 400)
})

test('channel: attachChannel registers the page and API routes and disposes them', async (t) => {
  const { surface } = harness(t)
  const routes = new Map()
  const fakeServer = {
    register(route) {
      routes.set(`${route.kind} ${route.path}`, route)
      return () => routes.delete(`${route.kind} ${route.path}`)
    },
  }
  const detach = attachChannel(fakeServer, surface)
  assert.ok(routes.has('exact /xyx-team'))
  assert.ok(routes.has('prefix /api/xyx-team'))
  // The page route serves the real panel HTML.
  let pageText = ''
  const pageRes = {
    writeHead(status) { this.status = status },
    end(text) { pageText = text },
  }
  routes.get('exact /xyx-team').handler({}, pageRes)
  assert.equal(pageRes.status, 200)
  assert.match(pageText, /幸运鑫 Bot 团/)
  assert.equal(pageText, readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8'))
  // The API route answers a state request over the fake transport.
  let apiText = ''
  const apiRes = {
    writeHead(status) { this.status = status },
    end(text) { apiText = text },
  }
  const { EventEmitter } = await import('node:events')
  const apiReq = new EventEmitter()
  apiReq.method = 'GET'
  apiReq.url = '/api/xyx-team/state'
  const answered = routes.get('prefix /api/xyx-team').handler(apiReq, apiRes)
  apiReq.emit('end')
  await answered
  assert.equal(apiRes.status, 200)
  assert.equal(JSON.parse(apiText).ok, true)
  detach()
  assert.equal(routes.size, 0)
})
