import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStudioService, STUDIO_STAGES } from '../src/host/studio.js'

function harness() {
  const state = { bots: {}, rooms: {} }
  let saves = 0
  const store = { save() { saves += 1 } }
  const studio = createStudioService({ state, store })
  return { state, studio, saves: () => saves }
}

test('studio: card lifecycle across the six pipeline stages', () => {
  const { studio } = harness()
  const card = studio.createCard({ title: '选题A', platforms: ['douyin', 'bogus'] })
  assert.equal(card.stage, 'idea')
  assert.deepEqual(card.platforms, ['douyin'])
  for (const stage of STUDIO_STAGES.slice(1)) {
    const moved = studio.moveCard(card.id, stage.id)
    assert.equal(moved.stage, stage.id)
  }
  const snap = studio.snapshot()
  assert.equal(snap.summary.byStage.review, 1)
  assert.ok(snap.cards[0].publishedAt)
  assert.throws(() => studio.moveCard(card.id, 'nope'), /unknown stage/)
  assert.throws(() => studio.createCard({ title: '  ' }), /标题不能为空/)
})

test('studio: metrics, summary and review-to-idea reflux', () => {
  const { studio } = harness()
  const a = studio.createCard({ title: '爆款条', stage: 'review' })
  const b = studio.createCard({ title: '平淡条', stage: 'review' })
  studio.updateCard(a.id, { metrics: { views: 120000, likes: 8000, conversions: 36 }, reviewConclusion: '开头钩子有效，系列化' })
  studio.updateCard(b.id, { metrics: { views: 3000, likes: 90 } })
  const snap = studio.snapshot()
  assert.equal(snap.summary.totals.views, 123000)
  assert.equal(snap.summary.measuredCards, 2)
  assert.equal(snap.summary.topByViews[0].title, '爆款条')
  const idea = studio.reviewToIdea(a.id)
  assert.equal(idea.stage, 'idea')
  assert.match(idea.notes, /爆款条/)
  assert.throws(() => studio.reviewToIdea(b.id), /复盘结论/)
})

test('studio: accounts matrix upsert and delete', () => {
  const { studio } = harness()
  const acct = studio.upsertAccount({ platform: 'xiaohongshu', name: '幸运鑫', followers: 1234, lastPostAt: '2026-12-10' })
  assert.equal(acct.followers, 1234)
  const updated = studio.upsertAccount({ id: acct.id, platform: 'xiaohongshu', name: '幸运鑫', followers: 1500 })
  assert.equal(updated.followers, 1500)
  assert.equal(updated.lastPostAt, '2026-12-10')
  assert.throws(() => studio.upsertAccount({ platform: 'myspace', name: 'x' }), /unknown platform/)
  studio.deleteAccount(acct.id)
  assert.equal(studio.snapshot().accounts.length, 0)
})

test('studio: builtin templates apply without duplicating accounts', () => {
  const { studio } = harness()
  const first = studio.applyTemplate('solo-media')
  assert.equal(first.createdAccounts.length, 4)
  assert.equal(first.createdCards.length, 3)
  const second = studio.applyTemplate('solo-media')
  assert.equal(second.createdAccounts.length, 0)
  const names = studio.listTemplates().map((t) => t.name)
  assert.deepEqual(names.slice(0, 3), ['一人自媒体', '直播带货', '门店号'])
  assert.throws(() => studio.deleteTemplate('solo-media'), /内置模板/)
})

test('studio: save own template and re-apply it', () => {
  const { studio } = harness()
  studio.applyTemplate('store-account')
  const tpl = studio.saveTemplate({ name: '我的门店打法' })
  assert.equal(tpl.accounts.length, 3)
  assert.equal(tpl.cards.length, 3)
  const applied = studio.applyTemplate(tpl.id)
  assert.equal(applied.createdCards.length, 3)
  studio.deleteTemplate(tpl.id)
  assert.ok(!studio.listTemplates().some((t) => t.id === tpl.id))
})

test('studio: week calendar aligns to Monday and lands due cards', () => {
  const { studio } = harness()
  // 2026-12-11 是周五，所在周周一为 2026-12-07
  studio.createCard({ title: '周五发', dueDate: '2026-12-11' })
  studio.createCard({ title: '下周一发', dueDate: '2026-12-14' })
  const cal = studio.weekCalendar('2026-12-11')
  assert.equal(cal.weekStart, '2026-12-07')
  assert.equal(cal.days.length, 7)
  assert.equal(cal.days[4].weekday, '周五')
  assert.equal(cal.days[4].cards[0].title, '周五发')
  assert.ok(!cal.days.some((d) => d.cards.some((c) => c.title === '下周一发')))
  assert.throws(() => studio.createCard({ title: 'x', dueDate: '12/11' }), /YYYY-MM-DD/)
})

test('studio: dispatch text carries stage, platforms and no-fabrication rule', () => {
  const { studio } = harness()
  const card = studio.createCard({
    title: '黄精茶开场话术', stage: 'script',
    platforms: ['douyin', 'shipinhao'], dueDate: '2026-12-12', notes: '价格按锁定价',
  })
  const text = studio.dispatchText(card.id)
  assert.match(text, /脚本/)
  assert.match(text, /抖音、视频号/)
  assert.match(text, /2026-12-12/)
  assert.match(text, /不要编造数据/)
})

test('studio: state persists under state.studio and survives re-open', () => {
  const { state, studio, saves } = harness()
  studio.createCard({ title: '持久化选题' })
  assert.ok(saves() > 0)
  assert.ok(state.studio.cards)
  const reopened = createStudioService({ state, store: { save() {} } })
  assert.equal(reopened.snapshot().cards.length, 1)
})

test('studio overview: 7d totals, WoW, trend gaps stay null, no fabrication', () => {
  const { studio } = harness()
  // 上周（11-28..12-04）与本周（12-05..12-11）各登记两天
  studio.logDaily({ date: '2026-12-03', views: 1000, likes: 100, newFollowers: 10, interactions: 50, revenue: 100 })
  studio.logDaily({ date: '2026-12-04', views: 1000, likes: 100, newFollowers: 10, interactions: 50, revenue: 100 })
  studio.logDaily({ date: '2026-12-10', views: 2000, likes: 300, newFollowers: 40, interactions: 120, revenue: 500 })
  studio.logDaily({ date: '2026-12-11', views: 2000, likes: 300, newFollowers: 40, interactions: 120, revenue: 500 })
  const ov = studio.overview('2026-12-11')
  assert.equal(ov.totals.views.value, 4000)
  assert.equal(ov.totals.views.wow, 100)
  assert.equal(ov.loggedDays, 2)
  assert.equal(ov.trend.length, 7)
  assert.equal(ov.trend[0].views, null) // 未登记不补数
  assert.equal(ov.trend[6].views, 2000)
  assert.equal(ov.trend[6].interactions, 120) // 0.7.1 迷你柱图用真实登记
  assert.equal(ov.trend[6].revenue, 500)
  assert.equal(ov.trend[0].revenue, null)
  assert.equal(ov.monetization.revenue7d, 1000)
})

test('studio overview: content types, profile manual entry, suggestions from real data', () => {
  const { studio } = harness()
  const a = studio.createCard({ title: '干货条', stage: 'review', contentType: '实用干货' })
  const b = studio.createCard({ title: '日常条', stage: 'review', contentType: '生活日常' })
  studio.updateCard(a.id, { metrics: { views: 9000 } })
  studio.updateCard(b.id, { metrics: { views: 1000 } })
  assert.equal(studio.overview().profile, null)
  studio.setProfile({ fansGender: { 女性: 72, 男性: 28 }, trafficSources: { 推荐: 58, 搜索: 24 } })
  const ov = studio.overview()
  assert.equal(ov.contentTypes[0].name, '实用干货')
  assert.equal(ov.contentTypes[0].share, 90)
  assert.equal(ov.profile.fansGender['女性'], 72)
  assert.ok(ov.suggestions.some((x) => x.includes('实用干货')))
  assert.equal(ov.top5[0].title, '干货条')
})
