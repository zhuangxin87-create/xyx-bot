import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStudioService, STUDIO_TASKS } from '../src/host/studio.js'

function harness() {
  const state = { bots: {}, rooms: {} }
  const studio = createStudioService({ state, store: { save() {} } })
  return { state, studio }
}

test('studio 0.7: collections CRUD for fan/interact/money/toolbox modules', () => {
  const { studio } = harness()
  const seg = studio.upsertItem('fanSegments', { name: '高意向', size: 120, note: '问过价', action: '私聊跟进' })
  assert.equal(seg.size, 120)
  studio.upsertItem('talkScripts', { scene: '新粉欢迎', title: '欢迎语', body: '你好呀' })
  studio.upsertItem('followups', { name: '小王', platform: '抖音', status: '待跟进' })
  studio.upsertItem('incomes', { source: '直播', amount: 990, date: '2026-12-11' })
  studio.upsertItem('incomes', { source: '商单', amount: 2000 })
  studio.upsertItem('products', { name: '黄精茶礼盒', price: 99, note: '拍1发2' })
  studio.upsertItem('heating', { title: '爆款条', platform: '抖音', budget: 100 })
  studio.upsertItem('inspirations', { title: '灵感一' })
  studio.upsertItem('materials', { title: '素材一', body: '链接' })
  const snap = studio.snapshot()
  assert.equal(snap.collections.fanSegments.length, 1)
  assert.equal(snap.collections.talkScripts.length, 1)
  assert.equal(snap.collections.followups.length, 1)
  assert.equal(snap.funnel.incomeTotal, 2990)
  assert.equal(snap.funnel.incomeBySource['直播'], 990)
  assert.equal(snap.collections.products[0].price, 99)
  studio.deleteItem('inspirations', snap.collections.inspirations[0].id)
  assert.equal(studio.snapshot().collections.inspirations.length, 0)
  assert.throws(() => studio.upsertItem('nope', {}), /unknown collection/)
  assert.throws(() => studio.deleteItem('incomes', 'missing'), /unknown item/)
})

test('studio 0.7: artifacts落卡 + funnel rates, no fabrication when unregistered', () => {
  const { studio } = harness()
  assert.equal(studio.snapshot().funnel.registered, false)
  assert.equal(studio.snapshot().funnel.clickRate, null)
  const art = studio.addArtifact({ kind: 'script-full', title: '脚本全文', body: '逐句口播…', botId: 'copywriter' })
  assert.ok(art.id)
  assert.equal(studio.snapshot().collections.artifacts[0].body, '逐句口播…')
  assert.throws(() => studio.addArtifact({ title: ' ' }), /标题不能为空/)
  const funnel = studio.setFunnel({ exposures: 10000, clicks: 500, orders: 50, revenue: 4950 })
  assert.equal(funnel.clickRate, 5)
  assert.equal(funnel.orderRate, 10)
})

test('studio 0.7: task prompts cover ten modules with real structure', () => {
  const { studio } = harness()
  const kinds = Object.keys(STUDIO_TASKS)
  for (const kind of ['topic-generate', 'topic-score', 'viral-teardown', 'viral-search',
    'script-outline', 'script-full', 'title-cover', 'graphic-copy', 'storyboard',
    'video-prompts', 'shoot-list', 'edit-brief', 'analytics-review', 'fan-scripts',
    'comment-reply', 'growth-plan', 'inspiration']) {
    assert.ok(kinds.includes(kind), kind)
  }
  const board = studio.taskPrompt('storyboard', { title: '黄精茶' })
  assert.match(board.prompt, /六段式/)
  assert.match(board.prompt, /安全区/)
  const prompts = studio.taskPrompt('video-prompts', { title: '黄精茶', tool: '即梦' })
  assert.match(prompts.prompt, /中英双版/)
  assert.match(prompts.prompt, /无水印/)
  const gen = studio.taskPrompt('topic-generate', { track: 'AI实测', platform: '抖音', hookType: '反常识' })
  assert.equal(gen.presetId, 'media-ops')
  assert.match(gen.prompt, /开头 15 秒钩子/)
  assert.match(gen.prompt, /不编造/)
  assert.throws(() => studio.taskPrompt('nope', {}), /unknown task/)
})

test('studio 0.7: card carries track/hook/score/script/final fields', () => {
  const { studio } = harness()
  const card = studio.createCard({ title: '选题', track: 'AI实测', hookType: '反常识', score: 86 })
  assert.equal(card.track, 'AI实测')
  assert.equal(card.score, 86)
  const updated = studio.updateCard(card.id, { scriptOutline: '大纲', scriptBody: '全文', finalNote: 'file.mp4', score: null })
  assert.equal(updated.scriptBody, '全文')
  assert.equal(updated.finalNote, 'file.mp4')
  assert.equal(updated.score, null)
})
