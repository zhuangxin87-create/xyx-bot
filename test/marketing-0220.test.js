import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { STUDIO_SKILLS, skillById } from '../src/host/skills.js'
import { createMarketingService, marketingSkillsForTask } from '../src/host/marketing.js'

test('marketing 0.22: 8套营销技能装入挂小策/小媒，总数86', () => {
  assert.equal(STUDIO_SKILLS.length, 86)
  const expect = {
    'mkt-offers': 'brand-strategy', 'mkt-launch': 'brand-strategy',
    'mkt-referral': 'brand-strategy', 'mkt-customer-research': 'brand-strategy',
    'mkt-lead-magnet': 'media-ops', 'mkt-psychology': 'media-ops',
    'mkt-cro': 'media-ops', 'mkt-ab-test': 'media-ops',
  }
  for (const [id, preset] of Object.entries(expect)) {
    const sk = skillById(id)
    assert.ok(sk, id)
    assert.equal(sk.presetId, preset, id)
    assert.equal(sk.category, '营销', id)
    assert.match(sk.source, /marketingskills.*MIT/, id)
    assert.ok(existsSync(new URL(`../skills/${id}/SKILL.md`, import.meta.url)), id)
  }
})

test('marketing 0.22: 派营销活自动带岗，非营销岗/非营销活不带', () => {
  const m = createMarketingService()
  const hit = m.injectionFor({ id: 'brand-strategy', role: 'brand-strategy' }, '帮我包装报价，客户总嫌贵')
  assert.ok(hit.skills.includes('mkt-offers'))
  assert.match(hit.text, /幸运鑫报价包装/)
  assert.equal(m.injectionFor({ id: 'finance', role: 'finance' }, '帮我包装报价'), null)
  assert.equal(m.injectionFor({ id: 'media-ops', role: 'media-ops' }, '整理一下桌面文件'), null)
  assert.equal(marketingSkillsForTask('做一次A/B测试比标题').length, 1)
})
