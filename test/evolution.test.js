// 长期记忆 + 技能自进化：经验沉淀进 team 层、建议只产清单
// 须确认才 apply、记忆健康检查纯本地算法、进化报告。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createMemoryService } from '../src/host/memory.js'
import { userActor } from '../src/host/permissions.js'
import { createEvolutionService, textSimilarity } from '../src/host/evolution.js'

function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-evolution-'))
  const state = { bots: {}, rooms: {} }
  let saves = 0
  const store = { dir, save() { saves += 1 } }
  const memory = createMemoryService({ state, dataDir: dir })
  const evo = createEvolutionService({ state, store, memory })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, state, store, memory, evo, saves: () => saves }
}

const failReview = (n) => ({
  skillId: 'siyu-repurchase',
  scenario: `私域复购提醒第${n}次，给老客发回购消息`,
  approach: '直接群发优惠券文案，没有先分层',
  result: '客户投诉打扰，退订增加',
  lesson: '复购提醒先按最近购买时间分层，不要全量群发',
  outcome: 'failure',
})

test('evolution: 复盘沉淀为结构化经验并写入 memory team 层', (t) => {
  const { evo, memory, state } = harness(t)
  const { experience, duplicate } = evo.recordExperience({
    skillId: 'live-planner',
    scenario: '直播首播冷启动，没人进直播间',
    approach: '开播前在私域发预告并挂预约',
    result: '预约 120 人，开播在线峰值 86',
    lesson: '冷启动先攒预约再开播',
    outcome: 'success',
    tags: ['直播', '冷启动'],
  })
  assert.equal(duplicate, false)
  assert.ok(experience.memoryEntryId)
  const team = memory.recall(userActor(), { scope: 'team' })
  assert.equal(team.entries.length, 1)
  assert.match(team.entries[0].text, /场景：直播首播冷启动/)
  assert.match(team.entries[0].text, /做法：/)
  assert.match(team.entries[0].text, /结果：/)
  assert.match(team.entries[0].text, /教训：冷启动先攒预约/)
  assert.equal(state.evolution.experiences.length, 1)
})

test('evolution: 缺字段/失败无教训/未标成败一律拒绝沉淀', (t) => {
  const { evo } = harness(t)
  assert.throws(() => evo.recordExperience({ scenario: 'x' }), /场景.*做法.*结果/)
  assert.throws(
    () => evo.recordExperience({ scenario: 's', approach: 'a', result: 'r', outcome: 'failure' }),
    /必须写教训/,
  )
  assert.throws(
    () => evo.recordExperience({ scenario: 's', approach: 'a', result: 'r', lesson: 'l' }),
    /success \/ failure \/ partial/,
  )
})

test('evolution: 高度重复经验不重复写 team 层，只记命中', (t) => {
  const { evo, memory } = harness(t)
  evo.recordExperience(failReview(1))
  const again = evo.recordExperience(failReview(1))
  assert.equal(again.duplicate, true)
  assert.ok(again.similarity >= 0.85)
  assert.equal(again.experience.hits, 2)
  assert.equal(memory.recall(userActor(), { scope: 'team' }).entries.length, 1)
  assert.ok(textSimilarity('复购提醒先分层', '复购提醒先分层不要群发') > 0.5)
  assert.ok(textSimilarity('直播预约冷启动', '会计报表对账') < 0.2)
})

test('evolution: 失败率/重复教训产出建议清单，未确认不 apply、不改文件', (t) => {
  const { evo, state } = harness(t)
  // 三次失败（场景措辞不同避免被去重合并，教训相同）
  evo.recordExperience({ ...failReview(1), scenario: '春节前给沉默老客发复购提醒' })
  evo.recordExperience({ ...failReview(2), scenario: '新品上市通知全部老客户回购' })
  evo.recordExperience({ ...failReview(3), scenario: '会员日活动推送给所有加过微信的人' })
  const { suggestions, pending, note } = evo.generateSuggestions()
  assert.match(note, /不自动修改任何 Skill 文件/)
  const types = suggestions.map((s) => s.type)
  assert.ok(types.includes('fix-high-failure'), types.join(','))
  assert.ok(types.includes('codify-lesson'), types.join(','))
  for (const s of suggestions) {
    assert.equal(s.status, 'pending')
    assert.equal(s.requiresConfirmation, true)
    assert.equal(s.autoApply, false)
    assert.equal(s.evidence.failureRate, 1)
  }
  assert.equal(pending.length, suggestions.length)
  // 重复生成不堆重复建议
  assert.equal(evo.generateSuggestions().suggestions.length, 0)

  const target = suggestions[0]
  assert.throws(() => evo.applySuggestion(target.id, {}), /须用户确认/)
  assert.throws(() => evo.applySuggestion(target.id, { confirmed: false }), /须用户确认/)
  assert.equal(state.evolution.applied.length, 0)

  const { applied } = evo.applySuggestion(target.id, { confirmed: true, confirmedBy: 'user' })
  assert.equal(applied.status, 'applied')
  assert.match(applied.appliedNote, /不修改 Skill 文件/)
  assert.equal(state.evolution.applied.length, 1)
  assert.equal(evo.listSuggestions({ status: 'pending' }).length, pending.length - 1)
})

test('evolution: 高胜率产出模板建议，外部运行量可合并统计', (t) => {
  const { evo } = harness(t)
  for (let i = 0; i < 5; i += 1) {
    evo.recordExperience({
      skillId: 'doc-review',
      scenario: `第${i}份商家方案书审稿，招商手册类`,
      approach: '先查数字口径一致性再查承诺词',
      result: '检出问题并逐条标注',
      lesson: '数字口径先行',
      outcome: 'success',
    })
  }
  const stats = evo.skillStats()
  assert.equal(stats[0].winRate, 1)
  const { suggestions } = evo.generateSuggestions()
  assert.ok(suggestions.some((s) => s.type === 'promote-pattern'))
})

test('evolution: 记忆健康检查查出重复/冲突/易变过期，只报告不删改', (t) => {
  const { evo, memory } = harness(t)
  const actor = userActor()
  memory.remember(actor, { scope: 'team', text: '品牌主色是深棕加亮金，对外材料统一用这套' })
  memory.remember(actor, { scope: 'team', text: '品牌主色是深棕加亮金，对外材料统一用这套' })
  const now = Date.now()
  const health = evo.memoryHealthCheck({
    entries: [
      { id: 'mem-a', text: '私域群发功能启用，每天可以群发一次', createdAt: new Date(now).toISOString() },
      { id: 'mem-b', text: '私域群发功能禁用，每天可以群发一次', createdAt: new Date(now).toISOString() },
      { id: 'mem-c', text: '主色：深棕', createdAt: new Date(now).toISOString() },
      { id: 'mem-d', text: '主色：粉色', createdAt: new Date(now).toISOString() },
      {
        id: 'mem-e', text: '本月活动价 298 元', volatile: true,
        createdAt: new Date(now - 40 * 86400000).toISOString(),
        updatedAt: new Date(now - 40 * 86400000).toISOString(),
      },
      {
        id: 'mem-f', text: '门店地址在泉州', volatile: false,
        createdAt: new Date(now - 200 * 86400000).toISOString(),
        updatedAt: new Date(now - 200 * 86400000).toISOString(),
      },
    ],
  })
  assert.equal(health.checked, 6)
  assert.ok(health.conflicts.length >= 2, JSON.stringify(health.conflicts))
  assert.ok(health.expired.some((e) => e.kind === 'volatile-stale'))
  assert.ok(health.expired.some((e) => e.kind === 'stale'))
  assert.match(health.summary, /只报告，不自动删改/)
  // team 层两条重复被查出，且检查后条数不变（没自动删）
  const teamHealth = evo.memoryHealthCheck()
  assert.equal(teamHealth.duplicates.length, 1)
  assert.equal(memory.recall(actor, { scope: 'team' }).entries.length, 2)
})

test('evolution: 进化报告汇总胜率/建议/健康与边界', (t) => {
  const { evo } = harness(t)
  evo.recordExperience(failReview(1))
  evo.recordExperience({
    skillId: 'siyu-repurchase', scenario: '按购买时间分层后定向提醒',
    approach: '只提醒 30 天内买过的人', result: '回购率提升', lesson: '分层有效',
    outcome: 'success',
  })
  evo.generateSuggestions()
  const report = evo.report()
  assert.equal(report.totals.experiences, 2)
  assert.equal(report.totals.winRate, 0.5)
  assert.equal(report.perSkill[0].skillId, 'siyu-repurchase')
  assert.ok(report.memoryHealth)
  assert.match(report.boundary, /不自动改 Skill 文件/)
})
