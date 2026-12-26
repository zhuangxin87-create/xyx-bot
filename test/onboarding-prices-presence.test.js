// 0.5.0: 开箱播种 / 忙闲状态 / 价格护栏 / 直接派活 API。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntime } from '../index.js'
import { createPresence } from '../src/host/presence.js'
import { createApiHandler } from '../src/host/channel.js'

function freshRuntime(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-050-'))
  const runtime = createRuntime({}, { dataDir: dir, ensureMainBot: true, ...config })
  return { dir, runtime }
}

test('presence counts concurrent turns and snapshots idle/busy', () => {
  const p = createPresence()
  p.begin('chief', '排直播排期')
  p.begin('chief', '第二件')
  p.begin('sales', '跟进客户')
  let snap = p.snapshot(['chief', 'sales', 'support'])
  assert.equal(snap.chief.status, 'busy')
  assert.equal(snap.sales.status, 'busy')
  assert.equal(snap.support.status, 'idle')
  p.end('chief')
  assert.equal(p.snapshot(['chief']).chief.status, 'busy', 'one turn still running')
  p.end('chief')
  p.end('sales')
  snap = p.snapshot(['chief', 'sales'])
  assert.equal(snap.chief.status, 'idle')
  assert.equal(snap.sales.status, 'idle')
})

test('first-run seed assembles all 15 roles on the wall + demo knowledge, once only', () => {
  const { dir, runtime } = freshRuntime({ onboarding: { seedOnFirstRun: true } })
  try {
    const ids = runtime.listBots().map((b) => b.id).sort()
    assert.equal(ids.length, 15, '15 岗全上墙')
    for (const id of ['chief', 'ops', 'sales', 'support', 'brand-strategy', 'designer', 'ads', 'data', 'supply']) {
      assert.ok(ids.includes(id), `wall has ${id}`)
    }
    const docs = runtime.knowledge.listDocuments()
    assert.equal(docs.length, 6, '2 演示 + 4 内容体系（0.11.0）')
    assert.equal(docs.filter((d) => d.source === 'demo-seed').length, 2)
    assert.equal(docs.filter((d) => d.source === 'obsidian-system').length, 4)
    assert.ok(docs.some((d) => /演示/.test(d.name)))
    runtime.close()
    // Restart on same dir: no reseed, no duplicate docs, team intact.
    const again = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(again.listBots().length, 15)
    assert.equal(again.knowledge.listDocuments().length, 6, '重启不重复播种')
    again.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('upgrade fills the wall to 15 without touching customized bots or injecting demo docs', () => {
  const { dir, runtime } = freshRuntime()
  try {
    runtime.userSide.assemblePresets({})
    runtime.userSide.createBot({ id: 'mine', name: '我的', role: 'custom', instructions: 'x', permissionPreset: 'read-only' })
    // 用户改过的 Bot：补齐绝不覆盖
    runtime.userSide.updateBot('sales', { instructions: '我自己的销售打法' })
    runtime.close()
    const again = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(again.listBots().length, 16, '15 岗 + 自建 1 位')
    assert.equal(again.listBots().find((b) => b.id === 'sales').instructions, '我自己的销售打法')
    assert.equal(again.knowledge.listDocuments().filter((d) => d.source === 'demo-seed').length, 0, 'no demo docs injected into a real team')
    assert.equal(again.knowledge.listDocuments().filter((d) => d.source === 'obsidian-system').length, 4, '0.11.0 内容体系升级补灌')
    // 补齐后删掉一位，重启不复活（wallFilledAt 单向门）
    again.userSide.deleteBot('designer')
    again.close()
    const third = createRuntime({}, { dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true } })
    assert.equal(third.listBots().length, 15)
    assert.ok(!third.listBots().some((b) => b.id === 'designer'), 'deleted role stays deleted')
    third.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('price locks: CRUD, frame injection, audit catches invented prices', () => {
  const { dir, runtime } = freshRuntime()
  try {
    const prices = runtime.prices
    // No locks: frame still forbids inventing, audit has nothing to compare.
    assert.match(prices.frameFor('写一段直播话术'), /价格待确认/)
    assert.equal(prices.frameFor('今天天气如何'), '')
    assert.deepEqual(prices.auditReply('只要 9.9 元'), { ok: true, violations: [] })

    prices.lock({ name: '期禧礼盒150g', price: 99, note: '双12直播价拍1发2' })
    prices.lock({ name: '期禧袋装100g', price: 99, note: '拍2发3' })
    assert.equal(prices.list().length, 2)
    // Re-lock same product replaces, never duplicates.
    prices.lock({ name: '期禧礼盒150g', price: 99, note: '双12直播价拍1发2' })
    assert.equal(prices.list().length, 2)

    const frame = prices.frameFor('帮我写逼单话术')
    assert.match(frame, /期禧礼盒150g：99 元/)
    assert.match(frame, /只能引用/)

    // The exact failure from the field: invented 9.9 / 268.
    const audit = prices.auditReply('体验装 9.9 元，礼盒 268 一盒，袋装 99 一袋')
    assert.equal(audit.ok, false)
    assert.deepEqual(audit.violations.sort((a, b) => a - b), [9.9, 268])
    assert.equal(prices.auditReply('礼盒 99 元拍1发2').ok, true)
    assert.match(prices.guardFooter(audit.violations), /价格护栏/)

    prices.unlock('期禧袋装100g')
    assert.equal(prices.list().length, 1)
    assert.throws(() => prices.unlock('不存在'), /unknown price lock/)
    assert.throws(() => prices.lock({ name: 'x', price: 'abc' }), /non-negative/)
  } finally {
    runtime.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('catalog import registers locks so guide prices pass audit', () => {
  const { dir, runtime } = freshRuntime()
  try {
    runtime.knowledge.importCatalog({
      shopName: '演示店', demo: true,
      products: [{ name: '演示T恤', price: 89 }, { name: '演示裤', price: 129 }],
    })
    const locks = runtime.prices.list()
    assert.equal(locks.length, 2)
    assert.ok(locks.every((l) => l.source === 'catalog' && l.demo === true))
    assert.equal(runtime.prices.auditReply('T恤 89 元，裤子 129 元').ok, true)
    assert.equal(runtime.prices.auditReply('T恤只要 59 元').ok, false)
    assert.match(runtime.prices.frameFor('报价'), /演示价，非真实售价/)
  } finally {
    runtime.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('channel API: talk + price routes, state carries activity/locks/onboarding', async () => {
  const { dir, runtime } = freshRuntime({ onboarding: { seedOnFirstRun: true } })
  try {
    const surface = {
      userSide: runtime.userSide,
      state: () => ({
        bots: runtime.listBots(),
        activity: runtime.presence.snapshot(runtime.listBots().map((b) => b.id)),
        priceLocks: runtime.prices.list(),
        onboarding: { seededAt: runtime.state.onboarding?.seededAt ?? null },
      }),
    }
    const handle = createApiHandler(surface)
    const state = await handle({ method: 'GET', path: '/state' })
    assert.equal(state.body.ok, true)
    assert.equal(state.body.result.bots.length, 15)
    assert.equal(state.body.result.activity.chief.status, 'idle')
    assert.ok(state.body.result.onboarding.seededAt)

    const locked = await handle({ method: 'POST', path: '/prices/lock', body: { name: '礼盒', price: 99 } })
    assert.equal(locked.body.ok, true)
    const list = await handle({ method: 'GET', path: '/prices' })
    assert.equal(list.body.result.length, 1)
    const unlocked = await handle({ method: 'POST', path: '/prices/unlock', body: { name: '礼盒' } })
    assert.equal(unlocked.body.ok, true)

    // No conversation services in unit context: talk fails loudly, not silently.
    const talk = await handle({ method: 'POST', path: '/bots/talk', body: { botId: 'chief', text: '派活' } })
    assert.equal(talk.body.ok, false)
    assert.match(talk.body.error.message, /没有对话服务/)
  } finally {
    runtime.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
