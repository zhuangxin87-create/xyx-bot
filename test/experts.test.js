import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BUILTIN_EXPERTS, createExpertsService } from '../src/host/experts.js'

function mockStore() {
  return { saves: 0, save() { this.saves += 1 } }
}

test('内置 12 位专家齐全，每位四件套完整', () => {
  assert.equal(BUILTIN_EXPERTS.length, 12)
  const domains = BUILTIN_EXPERTS.map((e) => e.domain)
  assert.deepEqual(domains, [
    '财务', '法务', '品牌', '私域', '直播', '选品',
    '客服', '数据', '文案', '设计', '外贸', '门店运营',
  ])
  const ids = new Set()
  for (const expert of BUILTIN_EXPERTS) {
    assert.ok(!ids.has(expert.id), `id 重复 ${expert.id}`)
    ids.add(expert.id)
    assert.ok(expert.summonWords.length >= 2, `${expert.name} 召唤词太少`)
    assert.ok(expert.systemPoints.length >= 3, `${expert.name} 系统提示要点太少`)
    assert.ok(expert.scenarios.length >= 3, `${expert.name} 适用场景太少`)
    assert.ok(expert.deliverable.format, `${expert.name} 缺交付格式`)
    assert.ok(expert.deliverable.sections.length >= 3, `${expert.name} 交付章节太少`)
  }
  // 财务/法务自带专业边界
  const finance = BUILTIN_EXPERTS.find((e) => e.id === 'finance')
  const legal = BUILTIN_EXPERTS.find((e) => e.id === 'legal')
  assert.match(finance.systemPoints.join(''), /不替代会计师/)
  assert.match(legal.systemPoints.join(''), /不替代律师/)
})

test('list/get/search：召唤词与场景都能命中', () => {
  const svc = createExpertsService({ state: {}, store: mockStore() })
  assert.equal(svc.list().length, 12)
  assert.equal(svc.get('finance').name, '财务专家')
  assert.equal(svc.get('nope'), null)
  assert.equal(svc.search('算账')[0].id, 'finance')
  assert.equal(svc.search('审合同')[0].id, 'legal')
  assert.equal(svc.search('朋友圈')[0].id, 'siyu')
  assert.equal(svc.search('巡店')[0].id, 'store-ops')
  assert.equal(svc.search('询盘')[0].id, 'trade')
  assert.equal(svc.search('不存在的东西xyz').length, 0)
  assert.equal(svc.search('').length, 12)
})

test('summon：派活文本含要点、交付格式与具体任务', () => {
  const svc = createExpertsService({ state: {}, store: mockStore() })
  const { expert, text } = svc.summon('财务专家', {
    task: '测算黄精礼盒 298 元定价毛利',
    context: '进货 120 元/盒，运费 8 元',
    constraints: '只用给定数据',
  })
  assert.equal(expert.id, 'finance')
  assert.match(text, /【专家召唤：财务专家】/)
  assert.match(text, /盈亏平衡点/)
  assert.match(text, /交付格式：/)
  assert.match(text, /【任务】测算黄精礼盒 298 元定价毛利/)
  assert.match(text, /【背景】进货 120 元\/盒/)
  assert.match(text, /【约束】只用给定数据/)
  assert.match(text, /不要编造/)
  // 按召唤词召唤
  assert.equal(svc.summon('算账').expert.id, 'finance')
  assert.equal(svc.summon('live').expert.id, 'live')
  assert.throws(() => svc.summon('不存在的专家'), /没找到这位专家/)
})

test('自定义专家：增、搜、召唤、改、删全流程并落盘', () => {
  const state = {}
  const store = mockStore()
  const svc = createExpertsService({ state, store })
  const added = svc.addCustom({
    name: '泉州茶叶专家',
    domain: '茶叶',
    summonWords: ['茶叶专家', '品茶'],
    systemPoints: ['先问产地、季节、工艺再谈价格', '品鉴结论写清香气、滋味、回甘三项'],
    scenarios: ['茶叶选品', '礼盒搭配'],
    deliverable: { format: '品鉴卡', sections: ['外观', '香气滋味', '定价建议'] },
  })
  assert.equal(added.custom, true)
  assert.ok(state.customExperts[added.id], '应持久化进 state.customExperts')
  assert.equal(svc.list().length, 13)
  assert.equal(svc.search('品茶')[0].id, added.id)
  const { text } = svc.summon('茶叶专家', { task: '给这款铁观音定价' })
  assert.match(text, /品鉴卡/)
  assert.match(text, /给这款铁观音定价/)

  const updated = svc.updateCustom(added.id, { tagline: '只说喝得出来的话' })
  assert.equal(updated.tagline, '只说喝得出来的话')
  assert.equal(svc.get(added.id).tagline, '只说喝得出来的话')

  const removed = svc.removeCustom(added.id)
  assert.equal(removed.id, added.id)
  assert.equal(svc.list().length, 12)
  assert.equal(svc.get(added.id), null)
  assert.ok(store.saves >= 3, '增改删都应落盘')
})

test('自定义专家边界：内置不可删改、id 不可影子覆盖、缺要点报错', () => {
  const svc = createExpertsService({ state: {}, store: mockStore() })
  assert.throws(() => svc.removeCustom('finance'), /内置专家.*不可删/)
  assert.throws(() => svc.updateCustom('finance', { name: '改名' }), /内置专家.*不可改/)
  assert.throws(() => svc.addCustom({
    id: 'finance', name: '假财务', systemPoints: ['随便'],
  }), /已存在/)
  assert.throws(() => svc.addCustom({ name: '空专家' }), /systemPoints/)
  assert.throws(() => svc.addCustom({ systemPoints: ['有要点没名字'] }), /要有名字/)
  assert.throws(() => svc.removeCustom('expert-nope'), /没有这位自定义专家/)
  // 同 id 自定义重复添加也拦
  svc.addCustom({ id: 'my-expert', name: '我的专家', systemPoints: ['要点一'] })
  assert.throws(() => svc.addCustom({
    id: 'my-expert', name: '又一个', systemPoints: ['要点'],
  }), /已存在/)
})
