import assert from 'node:assert/strict'
import { mkdtempSync, rmSync} from 'node:fs'
import { tmpdir} from 'node:os'
import { join} from 'node:path'
import { test} from 'node:test'
import { createRuntime} from '../index.js'
import { chunkDocument, tokenize} from '../src/host/knowledge.js'
import { EXTRA_PRESET_IDS, listAllPresets, loadPreset} from '../src/host/presets.js'
import { DEMO_CATALOG} from '../src/host/channels/guide.js'

function harness(t) {
const dir = mkdtempSync(join(tmpdir(), 'xyx-kb-test-'))
const runtime = createRuntime({}, { dataDir: dir, ensureMainBot: true})
t.after(() => {
runtime.close()
rmSync(dir, { recursive: true, force: true})
})
return { dir, runtime}
}

test('knowledge: tokenize splits Chinese bigrams and latin words', () => {
const tokens = tokenize('退换政策 UPF50+ 防晒衣')
assert.ok(tokens.includes('退换'))
assert.ok(tokens.includes('政策'))
assert.ok(tokens.includes('upf50'))
assert.ok(tokens.includes('防晒'))
})

test('knowledge: chunking keeps CSV header with each row', () => {
const chunks = chunkDocument('产品库.csv', '产品,价格,尺码\n速干T恤,99,S-3XL\n瑜伽裤,119,S-XL')
assert.equal(chunks.length, 1)
assert.match(chunks[0].text, /产品,价格,尺码/)
assert.match(chunks[0].text, /瑜伽裤/)
})

test('knowledge: team doc is searchable with citation, bot doc stays private', (t) => {
const { runtime} = harness(t)
runtime.userSide.assemblePresets({})
const kb = runtime.knowledge
kb.addDocument({ name: '售后政策.md', content: '# 售后\n\n退换政策：7天无理由退换，吊牌未拆、未下水。\n\n发货：48小时内发货。'})
kb.addDocument({ scope: 'bot', botId: 'sales', name: '销售私记.md', content: '老客户王姐偏好藏青色，暗号蓝莓蛋糕。'})

const hits = kb.search('退换政策是什么', { botId: 'support'})
assert.ok(hits.length > 0)
  assert.ok(hits[0].citation.includes('售后政策.md#'))
assert.match(hits[0].text, /7天无理由/)

// 私库隔离：support 查不到 sales 的私库，sales 自己查得到
assert.equal(kb.search('蓝莓蛋糕', { botId: 'support'}).length, 0)
assert.ok(kb.search('蓝莓蛋糕', { botId: 'sales'}).length > 0)
// 不带 botId 只查团队库
assert.equal(kb.search('蓝莓蛋糕').length, 0)

const frame = kb.frameFor('怎么退换', { botId: 'support'})
assert.match(frame, /知识库检索/)
assert.match(frame, /标注来源/)
assert.equal(kb.frameFor('量子计算机原理', { botId: 'support'}), '')
})

test('knowledge: list/view/remove round-trip via userSide', (t) => {
const { runtime} = harness(t)
const added = runtime.userSide.addKnowledgeDocument({ name: '门店标准.txt', content: '价签齐全，陈列整齐，地面无杂物。'})
assert.equal(runtime.userSide.listKnowledgeDocuments().length, 1)
const doc = runtime.userSide.getKnowledgeDocument({ docId: added.id})
assert.match(doc.chunks[0].text, /价签齐全/)
runtime.userSide.removeKnowledgeDocument({ docId: added.id})
assert.equal(runtime.userSide.listKnowledgeDocuments().length, 0)
assert.throws(() => runtime.userSide.getKnowledgeDocument({ docId: added.id}), /unknown document/)
})

test('knowledge: catalog import makes products searchable for support', (t) => {
const { runtime} = harness(t)
runtime.userSide.assemblePresets({})
const doc = runtime.knowledge.importCatalog(DEMO_CATALOG)
assert.match(doc.name, /产品库/)
const hits = runtime.knowledge.search('女款高腰瑜伽裤多少钱', { botId: 'support'})
assert.ok(hits.length > 0)
assert.match(hits[0].text, /瑜伽裤/)
assert.match(hits[0].text, /119/)
})

test('presets: six extra roles load with identity lines and sane permissions', () => {
assert.deepEqual(EXTRA_PRESET_IDS, ['brand-strategy', 'live-ops', 'merchandising', 'finance', 'copywriter', 'media-ops', 'store-inspection', 'designer', 'ads', 'data', 'supply'])
assert.equal(listAllPresets().length, 15)
for (const id of EXTRA_PRESET_IDS) {
const preset = loadPreset(id)
assert.ok(preset.instructions.includes(`你的名字叫「${preset.name}」`), id)
assert.ok(preset.instructions.includes(`岗位是「${preset.roleLabel}」`), id)
assert.ok(preset.exampleTask?.outputFile.endsWith('.md'), id)
}
assert.equal(loadPreset('finance').permissionPreset, 'read-only')
})

test('presets: subset assemble installs only the picked extras', (t) => {
const { runtime} = harness(t)
const outcome = runtime.userSide.assemblePresets({ presetIds: ['finance', 'live-ops']})
assert.deepEqual(outcome.results.map((r) => r.status), ['created', 'created'])
assert.ok(runtime.getBot('finance'))
assert.ok(runtime.getBot('live-ops'))
assert.equal(runtime.getBot('sales'), null)
assert.equal(runtime.userSide.presetCatalog().length, 15)
// 默认 assemble 仍只装核心四岗
const core = runtime.userSide.assemblePresets({})
assert.equal(core.results.length, 4)
})

test('teams: free assembly picks leader + members, creates room, never overwrites customized bot', (t) => {
const { runtime} = harness(t)
runtime.userSide.assemblePresets({ presetIds: ['copywriter']})
runtime.userSide.updateBot('copywriter', { instructions: '我自己改过的文案指令'})
const outcome = runtime.userSide.assembleTeam({
leaderPresetId: 'chief',
memberPresetIds: ['copywriter', 'media-ops', 'support'],
roomName: '内容作战群',
})
assert.equal(outcome.room.name, '内容作战群')
assert.equal(outcome.room.adminBotId, 'chief')
assert.deepEqual(new Set(outcome.memberBotIds), new Set(['chief', 'copywriter', 'media-ops', 'support']))
assert.equal(runtime.getBot('copywriter').instructions, '我自己改过的文案指令')
assert.equal(outcome.presetResults.find((r) => r.presetId === 'copywriter').status, 'present')
})

test('teams: builtin templates assemble and user templates save/reuse/delete', (t) => {
const { runtime} = harness(t)
const templates = runtime.userSide.listTeamTemplates()
assert.deepEqual(templates.slice(0, 3).map((x) => x.id), ['solo-company', 'store', 'livestream'])
const outcome = runtime.userSide.assembleTeam({ templateId: 'livestream'})
assert.equal(outcome.room.name, '直播间作战群')
assert.ok(outcome.memberBotIds.includes('live-ops'))
assert.ok(outcome.memberBotIds.includes('merchandising'))

const saved = runtime.userSide.saveTeamTemplate({
name: '我的小队', leaderPresetId: 'chief', memberPresetIds: ['finance', 'support'], roomName: '账房群',
})
assert.equal(saved.builtin, false)
const again = runtime.userSide.assembleTeam({ templateId: saved.id})
assert.equal(again.room.name, '账房群')
assert.ok(again.memberBotIds.includes('finance'))
runtime.userSide.deleteTeamTemplate(saved.id)
assert.throws(() => runtime.userSide.deleteTeamTemplate('store'), /builtin/)
assert.throws(() => runtime.userSide.assembleTeam({ memberPresetIds: ['sales']}), /pick a leader/)
})
