import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { STUDIO_SKILLS, SKILL_IRON_RULES, skillCatalog, skillMarkdown, skillPrompt, skillsReadme } from '../src/host/skills.js'
import { createStudioService, STUDIO_TASKS } from '../src/host/studio.js'

test('skills 0.8: every button maps to a complete named Skill', () => {
  assert.equal(STUDIO_SKILLS.length, 78) // 0.9.0: 原25 + 扩展17
  const ids = new Set()
  for (const sk of STUDIO_SKILLS) {
    assert.ok(!ids.has(sk.id), `dup ${sk.id}`); ids.add(sk.id)
    assert.match(sk.name, /^幸运鑫/)
    assert.ok(sk.module && sk.button && sk.problem.length > 10, sk.id)
    assert.ok(sk.inputs.length >= 1, sk.id)
    assert.ok(sk.steps.length >= 3, sk.id)
    assert.ok(sk.output.length > 5, sk.id)
    assert.ok(sk.checklist.length >= 2, sk.id)
    assert.ok(sk.presetId, sk.id)
  }
  // 40 个派活 Skill 进任务表（原23+扩展17），2 个动作 Skill（派活/回流）单独标注
  assert.equal(Object.keys(STUDIO_TASKS).length, 76)
  assert.deepEqual(STUDIO_SKILLS.filter((s) => s.action !== 'task').map((s) => s.id),
    ['card-dispatch', 'review-to-idea'])
})

test('skills 0.8: prompt carries problem, workflow, iron rules, template, checklist', () => {
  for (const sk of STUDIO_SKILLS) {
    const prompt = skillPrompt(sk.id, {})
    assert.match(prompt, new RegExp(sk.name))
    assert.ok(prompt.includes(sk.problem), sk.id)
    assert.ok(prompt.includes('工作流：') && prompt.includes('产出模板：') && prompt.includes('验收清单'), sk.id)
    for (const rule of ['不编造', '价格只引用锁定价', '开头 15 秒', '标题封面分开', '合规']) {
      assert.ok(prompt.includes(rule), `${sk.id} 缺铁律 ${rule}`)
    }
  }
  assert.equal(SKILL_IRON_RULES.length, 6)
  assert.throws(() => skillPrompt('nope', {}), /unknown skill/)
})

test('skills 0.8: snapshot exposes catalog; new kinds dispatch with skill name', () => {
  const state = { bots: {}, rooms: {} }
  const studio = createStudioService({ state, store: { save() {} } })
  const snap = studio.snapshot()
  assert.equal(snap.skills.length, 78)
  assert.ok(snap.skills.every((s) => s.ironRules.length >= 6 && !('task' in s)))
  for (const kind of ['daily-report', 'followup-scripts', 'heating-decision', 'funnel-diagnose', 'account-diagnose', 'material-organize']) {
    const t = studio.taskPrompt(kind, {})
    assert.match(t.title, /^幸运鑫/)
    assert.equal(t.skillName, t.title)
  }
  assert.equal(skillCatalog().length, 78)
})

test('skills 0.8: exported SKILL.md files match registry (no drift)', () => {
  for (const sk of STUDIO_SKILLS) {
    const file = readFileSync(new URL(`../skills/${sk.id}/SKILL.md`, import.meta.url), 'utf8')
    assert.equal(file, skillMarkdown(sk), sk.id)
  }
  const readme = readFileSync(new URL('../skills/README.md', import.meta.url), 'utf8')
  assert.equal(readme, skillsReadme())
  for (const sk of STUDIO_SKILLS) assert.ok(readme.includes(sk.name), sk.id)
})

test('skills 0.8: panel buttons annotated and open Skill card', () => {
  const page = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')
  assert.ok(page.includes('skill-card') && page.includes('data-skill-exec'))
  assert.ok(page.includes('解决的问题：'))
  for (const name of ['幸运鑫选题策划 Skill', '幸运鑫分镜提示词', '幸运鑫变现漏斗 Skill', '幸运鑫账号矩阵 Skill', '幸运鑫流水线派活 Skill']) {
    assert.ok(page.includes(name), name)
  }
  for (const id of ['an-daily-go', 'fu-ai', 'ht-decide', 'fn-ai', 'mt-ai', 'sa-ai']) {
    assert.ok(page.includes(`id="${id}"`), id)
  }
})
