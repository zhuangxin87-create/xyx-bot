// 0.10.0 岗位审计：14 岗全满级——每岗职责写满（使命/日常/
// 自带技能/交付标准/红线/协作）且自带 Skill ≥3 套；新增四岗
// 设计/投放/数据/供应链；法务人事不单独设岗（队长 Skill 覆盖）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ALL_PRESET_IDS, listAllPresets, loadPreset } from '../src/host/presets.js'
import { STUDIO_SKILLS, skillPrompt } from '../src/host/skills.js'
import { BUILTIN_TEMPLATES } from '../src/host/teams.js'

test('roles 0.10: 15 presets, every role carries >=3 own skills', () => {
  assert.equal(ALL_PRESET_IDS.length, 15)
  for (const id of ['designer', 'ads', 'data', 'supply']) {
    assert.ok(ALL_PRESET_IDS.includes(id), id)
  }
  const counts = {}
  for (const sk of STUDIO_SKILLS) counts[sk.presetId] = (counts[sk.presetId] ?? 0) + 1
  for (const preset of listAllPresets()) {
    assert.ok((counts[preset.id] ?? 0) >= 3, `${preset.id} 自带技能 ${counts[preset.id] ?? 0} < 3`)
  }
  // 原零技能三岗已补满
  for (const id of ['merchandising', 'finance', 'store-inspection']) {
    assert.ok(counts[id] >= 3, id)
  }
})

test('roles 0.10: every preset instructions carry full-duty block', () => {
  for (const preset of listAllPresets()) {
    const text = preset.instructions
    assert.ok(text.includes(`你的名字叫「${preset.name}」`), preset.id)
    for (const part of ['使命', '自带技能', '交付标准', '红线', '协作']) {
      assert.ok(text.includes(part), `${preset.id} 缺 ${part}`)
    }
    if (preset.id !== 'chief') assert.ok(preset.exampleTask?.outputFile.endsWith('.md'), preset.id)
  }
  // 法务/人事不设岗、队长 Skill 覆盖
  const chiefSkills = STUDIO_SKILLS.filter((s) => s.presetId === 'chief').map((s) => s.id)
  assert.ok(chiefSkills.includes('chief-compliance') && chiefSkills.includes('chief-admin'))
  assert.equal(loadPreset('finance').permissionPreset, 'read-only')
})

test('roles 0.10: new-role skills prompt with iron rules; templates valid', () => {
  for (const id of ['design-cover', 'ads-plan', 'data-metrics', 'supply-stock', 'merch-margin', 'finance-monthly', 'inspection-score', 'support-tickets']) {
    const prompt = skillPrompt(id, {})
    assert.ok(prompt.includes('不编造') && prompt.includes('验收清单'), id)
  }
  for (const tpl of BUILTIN_TEMPLATES) {
    for (const pid of [tpl.leaderPresetId, ...tpl.memberPresetIds]) loadPreset(pid)
  }
  const solo = BUILTIN_TEMPLATES.find((t) => t.id === 'solo-company')
  assert.ok(solo.memberPresetIds.includes('designer') && solo.memberPresetIds.includes('data'))
  const live = BUILTIN_TEMPLATES.find((t) => t.id === 'livestream')
  assert.ok(live.memberPresetIds.includes('ads') && live.memberPresetIds.includes('supply'))
})

test('roles 0.10: panel looks cover all 15 roles', () => {
  const html = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')
  for (const id of ALL_PRESET_IDS) {
    assert.ok(html.includes(`${id}:`) || html.includes(`'${id}':`), `LOOKS 缺 ${id}`)
  }
  // 0.17.0 起 15 岗统一吉祥物形象，岗位靠 role/tags 标签区分（不再用小心配饰）
  assert.ok(html.includes('MASCOT_SRC'), '吉祥物形象')
  assert.ok(html.includes("class=\"tags\""), '岗位标签')
})
