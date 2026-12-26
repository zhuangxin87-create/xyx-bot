import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openStore } from '../src/host/store.js'
import { createPresetsService } from '../src/host/presets.js'
import { createWizardService, handleCue, wizardRecord } from '../src/host/wizard.js'
import { ensureDefaultMain, getBot } from '../src/host/roster.js'
import { botActor, userActor } from '../src/host/permissions.js'

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-wizard-test-'))
  const store = openStore(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const presets = createPresetsService({ state: store.state, store })
  const wizard = createWizardService({ state: store.state, store, presets })
  return { dir, store, state: store.state, presets, wizard }
}

test('a fresh team is pending and the chief carries the offer section', (t) => {
  const { state, wizard } = harness(t)
  ensureDefaultMain(state)
  assert.equal(wizard.status(), 'pending')
  const chief = getBot(state, 'chief')
  const section = wizard.sectionTextFor(chief)
  assert.ok(section.includes('首装向导'))
  assert.ok(section.includes('建队'))
  assert.ok(section.includes('我是队长'))
  // Worker Bots never carry the wizard section.
  assert.equal(wizard.sectionTextFor({ id: 'ops', isMain: false }), null)
  assert.equal(wizard.sectionTextFor(null), null)
})

test('assembly completes the wizard and silences the section', (t) => {
  const { state, presets, wizard } = harness(t)
  ensureDefaultMain(state)
  presets.assemble(userActor())
  assert.equal(wizard.status(), 'complete')
  assert.equal(wizard.sectionTextFor(getBot(state, 'chief')), null)
  // Uninstalling one preset reopens the wizard on its own, and the
  // offer names only who is missing.
  presets.uninstall(userActor(), 'sales')
  assert.equal(wizard.status(), 'pending')
  const offer = wizard.offerText()
  assert.ok(offer.includes('销售'))
  assert.ok(!offer.includes('还没入队的预设队员：私域运营'))
})

test('skip is sticky, user-only, and reversible', (t) => {
  const { state, wizard } = harness(t)
  ensureDefaultMain(state)
  assert.throws(() => wizard.skip(botActor('chief')), /only the user/)
  assert.equal(wizard.skip(userActor()), 'skipped')
  assert.equal(wizard.sectionTextFor(getBot(state, 'chief')), null)
  assert.equal(wizard.resume(userActor()), 'pending')
  assert.ok(wizard.sectionTextFor(getBot(state, 'chief')).includes('建队'))
})

test('the wizard record lazily initializes on pre-S7 state shapes', (t) => {
  const { state, wizard } = harness(t)
  state.wizard = undefined
  assert.equal(wizard.status(), 'pending')
  const record = wizardRecord(state)
  assert.equal(record.status, 'pending')
})

test('handleCue recognizes the two answers, skip before assemble', () => {
  assert.equal(handleCue('建队'), 'assemble')
  assert.equal(handleCue('好，把团队建起来吧'), 'assemble')
  assert.equal(handleCue('先不用了'), 'skip')
  assert.equal(handleCue('先不用建队'), 'skip')
  assert.equal(handleCue('以后再说'), 'skip')
  assert.equal(handleCue('今天先聊聊私域怎么做'), null)
  assert.equal(handleCue(''), null)
  assert.equal(handleCue(null), null)
})
