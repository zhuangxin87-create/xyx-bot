import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openStore } from '../src/host/store.js'
import {
  createPresetsService,
  listPresets,
  loadPreset,
  presetWorkspaceDir,
} from '../src/host/presets.js'
import { createBot, ensureDefaultMain, getBot, setMainBot, updateBot } from '../src/host/roster.js'
import {
  assertPresetAllows,
  botActor,
  PermissionDeniedError,
  unknownActor,
  userActor,
} from '../src/host/permissions.js'

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-presets-test-'))
  const store = openStore(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { dir, store, state: store.state, presets: createPresetsService({ state: store.state, store }) }
}

test('the four presets load, validate, and carry self-consistent identity lines', () => {
  const presets = listPresets()
  assert.deepEqual(presets.map((p) => p.id), ['chief', 'siyu-ops', 'sales', 'support'])
  const byId = Object.fromEntries(presets.map((p) => [p.id, p]))
  assert.equal(byId.chief.isMain, true)
  assert.equal(byId.chief.permissionPreset, 'workspace-write')
  assert.equal(byId.support.permissionPreset, 'read-only')
  assert.equal(byId['siyu-ops'].permissionPreset, 'workspace-write')
  assert.equal(byId.sales.permissionPreset, 'workspace-write')
  for (const preset of presets) {
    // The identity lines the bench mock parses out of the system
    // prompt must agree with the preset's own name and role label.
    assert.ok(preset.instructions.includes('你的名字叫「' + preset.name + '」'), preset.id)
    assert.ok(preset.instructions.includes('岗位是「' + preset.roleLabel + '」'), preset.id)
    assert.ok(preset.instructions.includes('你的工作口径是：'), preset.id)
    assert.ok(preset.openingLine.length > 0, preset.id)
  }
  for (const id of ['siyu-ops', 'sales', 'support']) {
    const task = byId[id].exampleTask
    assert.ok(task && task.outputFile.endsWith('.md'), id)
  }
  assert.equal(byId.chief.exampleTask, null)
  assert.throws(() => loadPreset('nope'), /unknown preset/)
})

test('assembly on an empty roster creates all four Bots with markers and workspaces', (t) => {
  const { dir, state, presets } = harness(t)
  const outcome = presets.assemble(userActor(), { model: 'mock/mock-1' })
  assert.deepEqual(outcome.results.map((r) => r.status), ['created', 'created', 'created', 'created'])
  assert.equal(outcome.introductions.length, 4)
  const chief = getBot(state, 'chief')
  assert.equal(chief.isMain, true)
  assert.equal(chief.presetId, 'chief')
  assert.equal(chief.model, 'mock/mock-1')
  for (const preset of listPresets()) {
    const bot = getBot(state, preset.botId)
    assert.ok(bot, preset.id)
    assert.equal(bot.presetId, preset.id)
    assert.equal(bot.permissionPreset, preset.permissionPreset)
    assert.equal(bot.instructions, preset.instructions)
    assert.equal(bot.workspaceDir, presetWorkspaceDir(dir, preset))
    assert.ok(existsSync(bot.workspaceDir), preset.id)
  }
  assert.equal(getBot(state, 'support').permissionPreset, 'read-only')
  assert.equal(presets.installedCount(), 4)
})

test('assembly is gated: workers and unbound sessions are denied, a Main Bot may assemble', (t) => {
  const { state, presets } = harness(t)
  assert.throws(() => presets.assemble(unknownActor()), PermissionDeniedError)
  createBot(state, { id: 'helper', name: '帮手', role: 'misc' })
  assert.throws(() => presets.assemble(botActor('helper')), PermissionDeniedError)
  // A Main Bot that is not the chief assembles the team; the chief
  // preset then lands as a regular Bot (only the user, or a team with
  // no Main yet, can mint a Main) and says so in its note.
  setMainBot(state, 'helper', true)
  const outcome = presets.assemble(botActor('helper'))
  const chiefResult = outcome.results.find((r) => r.presetId === 'chief')
  assert.equal(chiefResult.status, 'created')
  assert.match(chiefResult.note, /already has a Main Bot/)
  assert.equal(getBot(state, 'chief').isMain, false)
})

test('reassembly is a no-op and never resets a customized Bot', (t) => {
  const { state, presets } = harness(t)
  presets.assemble(userActor())
  updateBot(state, 'ops', { instructions: '用户自己改过的私域运营指令' })
  const again = presets.assemble(userActor())
  assert.deepEqual(again.results.map((r) => r.status), ['present', 'present', 'present', 'present'])
  assert.equal(again.introductions.length, 0)
  assert.equal(getBot(state, 'ops').instructions, '用户自己改过的私域运营指令')
})

test('the bootstrap chief is adopted: untouched instructions upgrade, customized ones are kept', (t) => {
  const first = harness(t)
  ensureDefaultMain(first.state)
  const adopted = first.presets.assemble(userActor())
  assert.equal(adopted.results[0].status, 'adopted')
  assert.match(adopted.results[0].note, /upgraded/)
  assert.equal(getBot(first.state, 'chief').instructions, loadPreset('chief').instructions)
  assert.equal(getBot(first.state, 'chief').presetId, 'chief')

  const second = harness(t)
  ensureDefaultMain(second.state)
  updateBot(second.state, 'chief', { instructions: '用户自己写的总管指令' })
  const adoptedCustom = second.presets.assemble(userActor())
  assert.equal(adoptedCustom.results[0].status, 'adopted')
  assert.match(adoptedCustom.results[0].note, /customized/)
  assert.equal(getBot(second.state, 'chief').instructions, '用户自己写的总管指令')
  assert.equal(getBot(second.state, 'chief').presetId, 'chief')
})

test('a hand-made Bot squatting on a preset id is a conflict, never overwritten', (t) => {
  const { state, presets } = harness(t)
  createBot(state, { id: 'sales', name: '我自己的销售号', role: 'mine', instructions: '用户自建 Bot 的指令' })
  const outcome = presets.assemble(userActor())
  const sales = outcome.results.find((r) => r.presetId === 'sales')
  assert.equal(sales.status, 'conflict')
  const bot = getBot(state, 'sales')
  assert.equal(bot.name, '我自己的销售号')
  assert.equal(bot.instructions, '用户自建 Bot 的指令')
  assert.equal(bot.presetId, null)
  assert.equal(presets.installedCount(), 3)
})

test('the support preset lands read-only and the preset gate refuses it write-level actions', (t) => {
  const { state, presets } = harness(t)
  presets.assemble(userActor())
  assert.throws(
    () => assertPresetAllows(state, botActor('support'), 'workspace-write', 'writing files'),
    PermissionDeniedError,
  )
  assert.doesNotThrow(() => assertPresetAllows(state, botActor('support'), 'read-only', 'reading'))
  assert.doesNotThrow(() => assertPresetAllows(state, botActor('ops'), 'workspace-write', 'writing files'))
})

test('uninstall removes only a pristine preset Bot and leaves its files on disk', (t) => {
  const { state, presets } = harness(t)
  presets.assemble(userActor())
  const salesDir = getBot(state, 'sales').workspaceDir
  const removed = presets.uninstall(userActor(), 'sales')
  assert.equal(removed.bot.id, 'sales')
  assert.equal(getBot(state, 'sales'), null)
  assert.ok(existsSync(salesDir))
  // Reinstall over the archive works and starts from the preset text.
  const again = presets.assemble(userActor())
  assert.equal(again.results.find((r) => r.presetId === 'sales').status, 'created')
  // A customized Bot is the user's data: uninstall refuses.
  updateBot(state, 'ops', { instructions: '改过了' })
  assert.throws(() => presets.uninstall(userActor(), 'siyu-ops'), /customized/)
  // The chief leads the team: uninstall refuses while it is Main.
  assert.throws(() => presets.uninstall(userActor(), 'chief'), /Main Bot/)
  // Not installed any more / never the actor's to remove.
  assert.throws(() => presets.uninstall(botActor('chief'), 'support'), PermissionDeniedError)
})

test('assembly survives a store restart with markers intact', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-presets-restart-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(dir)
  createPresetsService({ state: store.state, store }).assemble(userActor())
  store.close()
  const reopened = openStore(dir)
  const presets = createPresetsService({ state: reopened.state, store: reopened })
  assert.equal(presets.installedCount(), 4)
  assert.equal(getBot(reopened.state, 'support').presetId, 'support')
  reopened.close()
})
