import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STUDIO_SKILLS, EXTRA_SKILLS, skillCatalog, skillPrompt } from '../src/host/skills.js'
import { PROMPT_ENTRIES, promptLibraryMeta, searchPrompts } from '../src/host/prompt-library.js'
import { createStudioService, STUDIO_TASKS } from '../src/host/studio.js'
import { createApiHandler } from '../src/host/channel.js'

const VALID_PRESETS = new Set([
  'chief', 'siyu-ops', 'sales', 'support', 'live-ops',
  'merchandising', 'finance', 'copywriter', 'media-ops', 'store-inspection',
  'designer', 'ads', 'data', 'supply', 'brand-strategy', // 0.10.0 补岗 + 0.10.2 品牌策划
])

test('skills 0.9: extra registry integrates 17 asset skills, ids unique', () => {
  assert.equal(EXTRA_SKILLS.length, 24)
  assert.equal(STUDIO_SKILLS.length, 86)
  const ids = STUDIO_SKILLS.map((s) => s.id)
  assert.equal(new Set(ids).size, ids.length, 'id 不冲突')
  for (const id of [
    'live-competitor-teardown', 'live-compliance-check', 'live-planner-script',
    'live-weekly-review', 'siyu-customer-tags', 'siyu-deal-closer',
    'siyu-moments-community', 'siyu-ops-sop', 'siyu-repurchase',
    'siyu-qipan-diagnosis', 'long-video-prompt-workflow', 'seecut-edit',
    'qiuzhi-style-edit', 'content-team-pipeline', 'tuwen-pipeline',
    'ffmpeg-local-edit', 'free-gen-resources',
  ]) assert.ok(ids.includes(id), id)
  // 17 套扩展全部可派活进任务表（原 23 + 17）
  assert.equal(Object.keys(STUDIO_TASKS).length, 84)
})

test('skills 0.9: every extra skill is complete with category and source', () => {
  for (const sk of EXTRA_SKILLS) {
    assert.match(sk.id, /^[a-z0-9-]+$/, sk.id)
    assert.match(sk.name, /^幸运鑫/, sk.id)
    assert.ok(sk.module && sk.button && sk.problem.length > 20, sk.id)
    assert.ok(sk.inputs.length >= 2, sk.id)
    assert.ok(sk.steps.length >= 4, sk.id)
    assert.ok(sk.output.length > 10, sk.id)
    assert.ok(sk.checklist.length >= 3, sk.id)
    assert.ok(['直播', '私域', '视频', '内容', '工具'].includes(sk.category), sk.id)
    assert.ok(sk.source && sk.source.length > 5, sk.id)
    assert.ok(VALID_PRESETS.has(sk.presetId), `${sk.id} presetId ${sk.presetId}`)
    const prompt = skillPrompt(sk.id, {})
    assert.ok(prompt.includes('铁律：') && prompt.includes('不编造'), sk.id)
  }
  for (const sk of STUDIO_SKILLS) {
    assert.ok(VALID_PRESETS.has(sk.presetId), `${sk.id} presetId ${sk.presetId}`)
  }
})

test('skills 0.9: catalog fills category and source for all 42', () => {
  const catalog = skillCatalog()
  assert.equal(catalog.length, 86)
  for (const sk of catalog) {
    assert.ok(sk.category, sk.id)
    assert.ok(sk.source, sk.id)
    assert.ok(!('task' in sk), sk.id)
  }
  const byCategory = {}
  for (const sk of catalog) byCategory[sk.category] = (byCategory[sk.category] ?? 0) + 1
  assert.deepEqual(byCategory, { 内容: 24, 视频: 10, 私域: 10, 直播: 4, 工具: 3, 经营: 23, 品牌: 4, 营销: 8 })
})

test('prompt library 0.9: entries parsed from all sources, meta sums to total', () => {
  assert.ok(PROMPT_ENTRIES.length > 0)
  const meta = promptLibraryMeta()
  assert.equal(meta.total, PROMPT_ENTRIES.length)
  assert.ok(Array.isArray(meta.categories) && meta.categories.every((c) => c.name && c.count > 0), 'categories 为 [{name,count}] 数组（面板契约）')
  const catSum = meta.categories.reduce((a, c) => a + c.count, 0)
  assert.equal(catSum, meta.total, 'categories 合计 = total')
  const srcSum = meta.sources.reduce((a, c) => a + c.count, 0)
  const srcCount = (name) => meta.sources.find((c) => c.name === name)?.count
  assert.equal(srcSum, meta.total)
  // 大全 359 全量、玩法 50 全量（源文件实际条数）
  assert.equal(srcCount('大全条目库-359条.csv'), 359)
  assert.equal(srcCount('玩法库-外部吸收.md'), 50)
  assert.ok(srcCount('提示词模板库.md') > 200)
  assert.ok(srcCount('模型速查-2026.md') >= 11)
  const ids = PROMPT_ENTRIES.map((e) => e.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const e of PROMPT_ENTRIES) {
    assert.ok(e.source && e.category && e.title, e.id)
    assert.ok(e.zh || e.en, `${e.id} 中英至少一版有全文`)
  }
  // 大全条目中英全文都在
  const daquan = PROMPT_ENTRIES.filter((e) => e.source === '大全条目库-359条.csv')
  assert.ok(daquan.every((e) => e.zh && e.en))
})

test('prompt library 0.9: search hits known terms and respects category/limit', () => {
  const daihuo = searchPrompts({ q: '带货' })
  assert.ok(daihuo.total > 0, '搜「带货」有命中')
  assert.ok(daihuo.results.length <= 20)
  assert.ok(daihuo.results.every((e) => JSON.stringify(e).includes('带货')))
  const camera = searchPrompts({ q: '固定镜头' })
  assert.ok(camera.results.some((e) => e.id === 'tpl-5.01'))
  const models = searchPrompts({ category: '模型速查', limit: 100 })
  assert.equal(models.total, promptLibraryMeta().categories.find((c) => c.name === '模型速查').count)
  assert.ok(models.results.every((e) => e.category === '模型速查'))
  const capped = searchPrompts({ q: '镜头', limit: 3 })
  assert.equal(capped.results.length, 3)
  assert.ok(capped.total > 3)
  assert.equal(searchPrompts({ q: '不存在的词xyzzy' }).total, 0)
})

test('studio 0.9: snapshot carries promptLibrary meta only; search API wired', async () => {
  const state = { bots: {}, rooms: {} }
  const studio = createStudioService({ state, store: { save() {} } })
  const snap = studio.snapshot()
  assert.equal(snap.skills.length, 86)
  assert.equal(snap.promptLibrary.total, PROMPT_ENTRIES.length)
  assert.ok(!('results' in snap.promptLibrary), 'snapshot 不塞全量条目')
  const found = studio.searchPrompts({ q: '带货', limit: 5 })
  assert.ok(found.total > 0 && found.results.length <= 5)

  const handle = createApiHandler({
    state: () => ({}),
    userSide: { studioSearchPrompts: (body) => studio.searchPrompts(body) },
  })
  const res = await handle({
    method: 'POST', path: '/studio/prompts/search',
    body: { q: '运镜', limit: 2 },
  })
  assert.equal(res.status, 200)
  assert.equal(res.body.ok, true)
  assert.equal(res.body.result.results.length, 2)
})
