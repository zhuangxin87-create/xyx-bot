import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBlindService } from '../src/host/blind.js'

function mockStore() {
  return { saves: 0, save() { this.saves += 1 } }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('盲选全流程：匿名编号不露作者、投票、选优揭晓、胜版沉淀、胜率统计', async () => {
  const state = {}
  const store = mockStore()
  const execute = async (botId) => {
    await sleep(10)
    return `${botId} 写的版本`
  }
  // random 钉死为 0：洗牌结果确定，但编号仍与参赛顺序错开。
  const svc = createBlindService({ state, store, execute, random: () => 0 })
  const round = await svc.start({
    title: '朋友圈文案',
    prompt: '写一条黄精礼盒朋友圈',
    botIds: ['writer', 'media', 'siyu'],
  })
  assert.equal(round.status, 'voting')
  assert.equal(round.entries.length, 3)
  assert.deepEqual(round.entries.map((e) => e.label), ['A', 'B', 'C'])
  for (const entry of round.entries) {
    assert.equal(entry.status, 'ready')
    assert.ok(!('botId' in entry), '揭晓前不许带作者')
    assert.ok(!('variantLabel' in entry), '揭晓前不许带打法标签')
  }
  assert.equal(round.winnerLabel, null)

  // 投票：同人重投覆盖
  svc.vote(round.id, { label: 'A', voterId: 'boss' })
  let view = svc.vote(round.id, { label: 'B', voterId: 'boss' })
  assert.equal(view.voteCount, 1)
  assert.equal(view.entries.find((e) => e.label === 'B').votes, 1)
  assert.equal(view.entries.find((e) => e.label === 'A').votes, 0)
  view = svc.vote(round.id, { label: 'B', voterId: 'chief' })
  assert.equal(view.entries.find((e) => e.label === 'B').votes, 2)

  const winnerContent = view.entries.find((e) => e.label === 'B').content
  const revealed = svc.choose(round.id, 'B', { by: 'boss', reason: '开头最抓人' })
  assert.equal(revealed.status, 'revealed')
  assert.equal(revealed.winnerLabel, 'B')
  const winner = revealed.entries.find((e) => e.label === 'B')
  assert.equal(winner.isWinner, true)
  assert.ok(['writer', 'media', 'siyu'].includes(winner.botId))
  assert.equal(winner.content, winnerContent)

  // 胜版沉淀进好稿子库
  const lib = svc.library()
  assert.equal(lib.length, 1)
  assert.equal(lib[0].botId, winner.botId)
  assert.equal(lib[0].content, winnerContent)
  assert.equal(lib[0].reason, '开头最抓人')
  assert.equal(lib[0].votes, 2)
  assert.equal(state.blindLibrary.length, 1)
  assert.ok(store.saves > 0)

  // 胜率：赢家 1/1，其余 0/1
  const stats = svc.stats()
  assert.equal(stats.length, 3)
  assert.equal(stats[0].botId, winner.botId)
  assert.equal(stats[0].wins, 1)
  assert.equal(stats[0].winRate, 1)
  assert.equal(stats[1].winRate, 0)

  // 揭晓后不能再投/改选
  assert.throws(() => svc.vote(round.id, { label: 'A', voterId: 'x' }), /已揭晓/)
  assert.throws(() => svc.choose(round.id, 'A'), /已揭晓/)
})

test('variants：打法拼进题目、现成稿直接参赛、真并行生成', async () => {
  const prompts = {}
  let active = 0
  let maxActive = 0
  const execute = async (botId, text) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    prompts[botId] = text
    await sleep(20)
    active -= 1
    return `${botId} 版`
  }
  const svc = createBlindService({ state: {}, store: mockStore(), execute })
  const round = await svc.start({
    prompt: '写直播开场白',
    variants: [
      { botId: 'writer', label: '故事型', instruction: '用顾客故事开头' },
      { botId: 'writer', label: '数字型', instruction: '用价格数字开头' },
      { botId: 'chief', label: '现成稿', text: '老板自己写的开场白' },
    ],
  })
  assert.equal(round.status, 'voting')
  assert.ok(maxActive >= 2, `应并行生成，maxActive=${maxActive}`)
  assert.match(prompts.writer, /【本版打法】/)
  const contents = round.entries.map((e) => e.content)
  assert.ok(contents.includes('老板自己写的开场白'))
  // 揭晓后能看到打法标签
  const revealed = svc.reveal(round.id)
  assert.ok(revealed.entries.every((e) => 'botId' in e && 'variantLabel' in e))
  assert.equal(svc.library().length, 0, '只揭晓不选优不沉淀')
  assert.equal(svc.stats().length, 0, '没选出胜者不计战绩')
})

test('单版失败不拖垮整轮；失败版不可选；全失败整轮 failed', async () => {
  const execute = async (botId) => {
    if (botId === 'broken') throw new Error('模型挂了')
    if (botId === 'slow') { await sleep(300); return '迟到' }
    return `${botId} 版`
  }
  const svc = createBlindService({ state: {}, store: mockStore(), execute })
  const round = await svc.start({
    prompt: '同题',
    botIds: ['ok1', 'broken', 'slow'],
    timeoutMs: 30,
  })
  assert.equal(round.status, 'voting')
  const ready = round.entries.filter((e) => e.status === 'ready')
  const failed = round.entries.filter((e) => e.status === 'failed')
  assert.equal(ready.length, 1)
  assert.equal(failed.length, 2)
  assert.ok(failed.some((e) => e.error.code === 'TIMEOUT'))
  assert.throws(() => svc.choose(round.id, failed[0].label), /生成失败/)
  assert.throws(() => svc.vote(round.id, { label: 'Z', voterId: 'x' }), /没有编号/)
  const revealed = svc.choose(round.id, ready[0].label)
  assert.equal(revealed.entries.find((e) => e.isWinner).botId, 'ok1')

  const dead = await svc.start({ prompt: '同题', botIds: ['broken', 'broken'] })
  assert.equal(dead.status, 'failed')
  assert.throws(() => svc.vote(dead.id, { label: 'A' }), /还不能投票/)
})

test('校验：一版不许盲选、缺题目/缺参赛者报错、轮次不存在报错', async () => {
  const svc = createBlindService({
    state: {}, store: mockStore(), execute: async () => 'x',
  })
  await assert.rejects(() => svc.start({ prompt: '题', botIds: ['only'] }), /至少两版/)
  await assert.rejects(() => svc.start({ prompt: '', botIds: ['a', 'b'] }), /prompt 不能为空/)
  await assert.rejects(() => svc.start({ prompt: '题' }), /botIds.*variants/)
  assert.throws(() => svc.getRound('blind-nope'), /没有这一轮/)
})

test('多轮胜率累计：同一岗赢两轮胜率排前', async () => {
  const execute = async (botId) => `${botId} 版`
  const svc = createBlindService({ state: {}, store: mockStore(), execute, random: () => 0.5 })
  for (let i = 0; i < 2; i += 1) {
    const round = await svc.start({ prompt: `题${i}`, botIds: ['star', 'other'] })
    const starLabel = round.entries.find((e) => e.content === 'star 版').label
    svc.choose(round.id, starLabel)
  }
  const stats = svc.stats()
  assert.equal(stats[0].botId, 'star')
  assert.equal(stats[0].wins, 2)
  assert.equal(stats[0].rounds, 2)
  assert.equal(stats[0].winRate, 1)
  assert.equal(stats[1].botId, 'other')
  assert.equal(stats[1].winRate, 0)
  assert.equal(svc.listRounds().length, 2)
  assert.equal(svc.library().length, 2)
})
