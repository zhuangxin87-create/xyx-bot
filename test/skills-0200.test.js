import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { STUDIO_SKILLS, skillById } from '../src/host/skills.js'

test('skills 0.20: GitHub 已公开 Skill 全装入挂岗，总数 78', () => {
  assert.equal(STUDIO_SKILLS.length, 86)
  const expect = {
    'brand-matrix-geo': 'brand-strategy',
    'motion-studio': 'designer',
    'xingyunxin-koubo-cujian': 'media-ops',
    'xingyunxin-kuaiji': 'finance',
    'xingyunxin-lvshi': 'chief',
    'xingyunxin-wendang-shengao': 'chief',
    'year-end-report-deck': 'data',
  }
  for (const [id, preset] of Object.entries(expect)) {
    const sk = skillById(id)
    assert.ok(sk, id)
    assert.equal(sk.presetId, preset, id)
    assert.ok(existsSync(new URL(`../skills/${id}/SKILL-full.md`, import.meta.url)), `${id} 完整资产`)
  }
  // 装前体检用户明确否掉，不装；整包不重复装
  assert.equal(skillById('skill-preflight-check'), null)
  assert.equal(skillById('xingyunxin-siyu'), null)
  assert.equal(skillById('xingyunxin-zhibo'), null)
  // 长视频提示词与 GitHub local-video-prompt 同套合并，只留一套
  assert.ok(skillById('long-video-prompt-workflow'))
  assert.equal(skillById('local-video-prompt'), null)
})
