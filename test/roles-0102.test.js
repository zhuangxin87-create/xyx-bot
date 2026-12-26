// 0.10.2：品牌策划单独设岗（小策，自媒体前端）+ 队长法务行政
// 技能显性展示；老团队（0.10.1 已补墙）升级只补小策上墙。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { ALL_PRESET_IDS, loadPreset } from '../src/host/presets.js'
import { STUDIO_SKILLS, skillPrompt } from '../src/host/skills.js'

test('roles 0.10.2: brand-strategy preset full-duty, >=3 own skills, frontend of media', () => {
  assert.equal(ALL_PRESET_IDS.length, 15)
  const preset = loadPreset('brand-strategy')
  assert.equal(preset.name, '小策')
  assert.equal(preset.roleLabel, '品牌策划')
  for (const part of ['使命', '核心职责', '日常任务', '自带技能', '交付标准', '红线', '协作']) {
    assert.ok(preset.instructions.includes(part), `小策缺 ${part}`)
  }
  assert.match(preset.instructions, /自媒体前端/)
  assert.match(preset.instructions, /定位.*差异化.*信任状|定位、差异化、信任状/)
  const own = STUDIO_SKILLS.filter((s) => s.presetId === 'brand-strategy')
  assert.ok(own.length >= 3, `小策自带 ${own.length} < 3`)
  for (const id of ['brand-positioning', 'brand-hero-product', 'brand-full-plan']) {
    const sk = STUDIO_SKILLS.find((s) => s.id === id)
    assert.ok(sk && sk.module === '品牌策划', id)
    assert.ok(sk.problem && sk.inputs.length && sk.steps.length && sk.output && sk.checklist.length, id)
    assert.match(skillPrompt(id, {}), /验收清单/)
  }
  // 小媒协作口径：策划先行
  assert.match(loadPreset('media-ops').instructions, /小策/)
})

test('roles 0.10.2: chief legal/admin skills explicit on wall card and skill library', () => {
  const html = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')
  assert.ok(html.includes('data-chief-skill="chief-compliance"'), '队长卡合规总审按钮')
  assert.ok(html.includes('data-chief-skill="chief-admin"'), '队长卡行政人事按钮')
  assert.match(html, /合规总审 Skill/)
  assert.match(html, /行政人事 Skill/)
  assert.match(html, /法务行政也归我/)
  assert.ok(html.includes("'brand-strategy':"), 'LOOKS 小策')
  assert.ok(html.includes('MASCOT_SRC'), '吉祥物形象（0.17.0 替换小心配饰）')
  for (const id of ['chief-compliance', 'chief-admin']) {
    const sk = STUDIO_SKILLS.find((s) => s.id === id)
    assert.ok(sk && sk.presetId === 'chief' && sk.button, id)
    assert.ok(sk.problem && sk.inputs.length && sk.steps.length && sk.output && sk.checklist.length, id)
  }
})

test('roles 0.10.2: 0.10.1 team upgrade fills only brand-strategy, deleted stays deleted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-0102-'))
  try {
    const first = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(first.listBots().length, 15)
    // 模拟 0.10.1 老团队：删小策 + wallFilledAt 已记、无 wallFilledIds
    first.userSide.deleteBot('brand-strategy')
    delete first.state.onboarding.wallFilledIds
    first.store.save()
    first.close()
    const again = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(again.listBots().length, 15, '升级补小策回 15 位')
    assert.ok(again.listBots().some((b) => b.id === 'brand-strategy'))
    again.userSide.deleteBot('brand-strategy')
    again.close()
    const third = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(third.listBots().length, 14, '补过后删掉不复活')
    third.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
