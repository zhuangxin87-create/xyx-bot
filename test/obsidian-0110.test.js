// 0.11.0：用户 Obsidian 内容体系集成四件——知识库播种、
// 90 天选题库、内容团队四 Agent、内容 Skill 铁律。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import {
  ACCOUNT_POSITIONING, CONTENT_HARD_RULES, CONTENT_KNOWLEDGE_DOCS,
  FOUR_AGENTS, TOPIC_GROUPS, TOPIC_LIBRARY_90, topicByDay,
} from '../src/host/content-system.js'
import { STUDIO_SKILLS, ironRulesFor, isContentSkill, skillPrompt } from '../src/host/skills.js'
import { createStudioService } from '../src/host/studio.js'
import { createApiHandler } from '../src/host/channel.js'
import { loadPreset } from '../src/host/presets.js'

test('obsidian 0.11: positioning + 11 hard rules + four agents mapped to roles', () => {
  assert.equal(ACCOUNT_POSITIONING.name, 'AI幸运鑫')
  assert.match(ACCOUNT_POSITIONING.oneLine, /一个人用 AI 完成一个具体任务/)
  assert.match(ACCOUNT_POSITIONING.slogan, /专注 AI 工具实测和品牌 AI 商业应用/)
  assert.match(ACCOUNT_POSITIONING.base, /20 年线下品牌门店/)
  assert.equal(CONTENT_HARD_RULES.length, 11)
  for (const kw of ['一个具体任务', '要素齐全', '可复制', '演示/待实测', '发布前核实',
    '官方介绍', '去 AI 味', '商业运营视角', '检查清单', '沉淀 SOP']) {
    assert.ok(CONTENT_HARD_RULES.some((r) => r.includes(kw)), kw)
  }
  assert.deepEqual(FOUR_AGENTS.map((a) => a.owners.join('/')),
    ['小媒', '小文', '小设/小媒', '小运/小数'])
  // 岗位预设协作口径带四 Agent
  for (const id of ['media-ops', 'copywriter', 'designer', 'siyu-ops', 'data']) {
    assert.match(loadPreset(id).instructions, /四 Agent 内容生产系统/, id)
  }
})

test('obsidian 0.11: 90-day library six groups, scoring table, gzh angles', () => {
  assert.equal(TOPIC_GROUPS.length, 6)
  assert.equal(TOPIC_LIBRARY_90.length, 90)
  assert.equal(TOPIC_GROUPS[0].name, 'AI工具到底能不能解决问题')
  assert.equal(TOPIC_GROUPS[1].name, '上班族和老板效率')
  for (const g of TOPIC_GROUPS.slice(2)) assert.match(g.origin, /自拟组名·结构/)
  const days = TOPIC_LIBRARY_90.map((t) => t.day)
  assert.deepEqual(days, Array.from({ length: 90 }, (_, i) => i + 1))
  for (const t of TOPIC_LIBRARY_90) {
    assert.ok(t.title && t.groupName && t.gzhAngle.includes('公众号'), `Day${t.day}`)
    assert.equal(t.total, t.scores.demand + t.scores.hook + t.scores.cost + t.scores.money)
    for (const v of Object.values(t.scores)) assert.ok(v > 0 && v <= 25)
    assert.match(t.scoreNote, /待小媒复核/)
  }
  assert.equal(topicByDay(90).groupId, 'g6')
  assert.equal(topicByDay(91), null)
})

test('obsidian 0.11: knowledge docs seeded first-run + upgrade once, searchable, delete stays deleted', () => {
  assert.equal(CONTENT_KNOWLEDGE_DOCS.length, 4)
  for (const d of CONTENT_KNOWLEDGE_DOCS) {
    assert.match(d.name, /^AI幸运鑫-/)
    assert.match(d.content, /Obsidian 内容体系/)
    assert.match(d.content, /不是演示数据/)
  }
  const dir = mkdtempSync(join(tmpdir(), 'xyx-0110-'))
  try {
    // 老团队（无播种配置先建队）升级：补灌 4 份内容体系、无演示文档
    const first = createRuntime({}, { dataDir: dir, ensureMainBot: true })
    first.userSide.assemblePresets({})
    first.close()
    const again = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    const docs = again.knowledge.listDocuments()
    assert.equal(docs.filter((d) => d.source === 'obsidian-system').length, 4)
    assert.equal(docs.filter((d) => d.source === 'demo-seed').length, 0)
    // 可检索：硬规则 / 四 Agent / 90 天
    assert.ok(again.knowledge.search('未实测标注').length > 0)
    assert.ok(again.knowledge.search('选题研究 Agent 小媒').length > 0)
    assert.ok(again.knowledge.search('发布安全边界 验证码').length > 0)
    // 删一份重启不回灌
    const victim = docs.find((d) => d.source === 'obsidian-system')
    again.knowledge.removeDocument({ scope: 'team', docId: victim.id })
    again.close()
    const third = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(third.knowledge.listDocuments().filter((d) => d.source === 'obsidian-system').length, 3)
    third.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('obsidian 0.11: studio topic library snapshot, add-to-pool, dispatch to 小媒 API', async () => {
  const state = { bots: {}, rooms: {} }
  const studio = createStudioService({ state, store: { save() {} } })
  const snap = studio.snapshot()
  assert.equal(snap.topicLibrary.groups.length, 6)
  assert.equal(snap.topicLibrary.entries.length, 90)
  assert.equal(snap.topicLibrary.scoreDims.length, 4)
  assert.deepEqual(snap.topicLibrary.publishBoardFields,
    ['天数', '选题', '核验', '实测 SOP', '文章', '配图', '用户审核', '排版', '排期', '发布', '复盘'])
  const card = studio.addTopicCard(16)
  assert.equal(card.topicDay, 16)
  assert.equal(card.topicGroup, '上班族和老板效率')
  assert.equal(card.stage, 'idea')
  assert.ok(card.score > 0 && /待小媒复核/.test(card.scoreNote))
  assert.equal(studio.addTopicCard(16).duplicate, true, '同 Day 不重复入池')
  assert.throws(() => studio.addTopicCard(999), /unknown topic day/)
  assert.match(studio.dispatchText(card.id), /90天选题库：上班族和老板效率 · Day16/)
  // API 路由
  const handle = createApiHandler({
    state: () => ({}),
    userSide: { studioAddTopic: (day) => studio.addTopicCard(day) },
  })
  const res = await handle({ method: 'POST', path: '/studio/topic/add', body: { day: 31 } })
  assert.equal(res.status, 200)
  assert.equal(res.body.result.topicGroup, '门店与私域实操')
})

test('obsidian 0.11: content skills carry hard-rule iron points; pipeline is four-agent', () => {
  const content = STUDIO_SKILLS.filter(isContentSkill)
  assert.ok(content.length >= 20, `内容类 ${content.length}`)
  for (const sk of content) {
    const rules = ironRulesFor(sk).join('\n')
    for (const kw of ['单篇一任务', '要素齐全', '演示/待实测', '价格版本核实', '商业视角', '发布前清单']) {
      assert.ok(rules.includes(kw), `${sk.id} 缺 ${kw}`)
    }
    assert.ok(skillPrompt(sk.id, {}).includes('内容硬规则·单篇一任务'), sk.id)
  }
  const nonContent = STUDIO_SKILLS.find((s) => !isContentSkill(s))
  assert.ok(!ironRulesFor(nonContent).join('').includes('内容硬规则'), '非内容类不注入')
  const pipeline = skillPrompt('content-team-pipeline', { topic: 'Day01' })
  for (const kw of ['选题研究', '小媒', '实测写作', '小文', '视觉视频', '小设', '发布复盘', '小运', '小数', '未确认不发布']) {
    assert.ok(pipeline.includes(kw), `流水线缺 ${kw}`)
  }
  // 面板：六组浏览/入池/派小媒/卡片组别Day/知识库来源标注
  const page = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')
  for (const kw of ['90 天选题库', 'data-topic-group', 'data-topic-add', 'data-topic-dispatch',
    '一键入选题池', '派小媒', 'topicGroup', 'Obsidian 内容体系']) {
    assert.ok(page.includes(kw), `面板缺 ${kw}`)
  }
})
