import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createParallelService, normalizeTasks } from '../src/host/parallel.js'

function mockStore() {
  return { saves: 0, save() { this.saves += 1 } }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('DAG：依赖先跑、无依赖真并行、并发上限生效、占位符填上游结果', async () => {
  const state = {}
  const store = mockStore()
  let active = 0
  let maxActive = 0
  const order = []
  const texts = {}
  const execute = async (botId, text) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    texts[botId] = text
    await sleep(30)
    active -= 1
    order.push(botId)
    return { reply: `${botId} 的产出` }
  }
  const svc = createParallelService({ state, store, execute })
  const events = []
  const batch = await svc.runBatch({
    title: '上新筹备',
    concurrency: 2,
    onEvent: (e) => events.push(e.type),
    tasks: [
      { id: 'pick', botId: 'merch', text: '选品' },
      { id: 'price', botId: 'finance', text: '给 {{pick}} 定价', dependsOn: ['pick'] },
      { id: 'copy', botId: 'writer', text: '写文案', dependsOn: ['pick'] },
      { id: 'live', botId: 'liveops', text: '排直播', dependsOn: ['price', 'copy'] },
    ],
  })
  assert.equal(batch.status, 'succeeded')
  assert.equal(texts.finance, '给 merch 的产出 定价')
  assert.equal(batch.counts.succeeded, 4)
  assert.ok(maxActive >= 2, `应真并行，maxActive=${maxActive}`)
  assert.ok(maxActive <= 2, `并发上限 2，maxActive=${maxActive}`)
  assert.ok(order.indexOf('merch') < order.indexOf('writer'), 'copy 必须等 pick')
  assert.ok(order.indexOf('writer') < order.indexOf('liveops'), 'live 必须等 copy')
  assert.equal(batch.results.pick.reply, 'merch 的产出')
  assert.ok(events.includes('batch-started') && events.includes('batch-finished'))
  assert.equal(events.filter((t) => t === 'task-succeeded').length, 4)
  assert.ok(state.parallelBatches[batch.id], '批次记录应持久化进 state')
  assert.ok(store.saves > 0, '应经 store.save 落盘')
})

test('占位符：写了 dependsOn 时上游结果填进下游文本，ctx.deps 带结果', async () => {
  const seen = {}
  const execute = async (botId, text, ctx) => {
    seen[botId] = { text, deps: ctx.deps }
    return botId === 'a' ? '上游结论X' : 'done'
  }
  const svc = createParallelService({ state: {}, store: mockStore(), execute })
  const batch = await svc.runBatch({
    tasks: [
      { id: 'up', botId: 'a', text: '先调研' },
      { id: 'down', botId: 'b', text: '基于 {{up}} 写方案', dependsOn: ['up'] },
    ],
  })
  assert.equal(batch.status, 'succeeded')
  assert.equal(seen.b.text, '基于 上游结论X 写方案')
  assert.equal(seen.b.deps.up.result, '上游结论X')
})

test('部分失败不拖垮全批：失败记错、下游跳过、无关任务照常成功', async () => {
  const execute = async (botId) => {
    if (botId === 'bad') throw new Error('模型挂了')
    return `${botId} ok`
  }
  const svc = createParallelService({ state: {}, store: mockStore(), execute })
  const batch = await svc.runBatch({
    tasks: [
      { id: 'bad', botId: 'bad', text: '会失败' },
      { id: 'child', botId: 'c', text: '依赖失败者', dependsOn: ['bad'] },
      { id: 'grandchild', botId: 'd', text: '连锁下游', dependsOn: ['child'] },
      { id: 'free', botId: 'e', text: '无关任务' },
      { id: 'tough', botId: 'f', text: '带失败依赖也跑', dependsOn: ['bad'], allowFailedDeps: true },
    ],
  })
  assert.equal(batch.status, 'partial')
  const byId = Object.fromEntries(batch.tasks.map((t) => [t.id, t]))
  assert.equal(byId.bad.status, 'failed')
  assert.match(byId.bad.error.message, /模型挂了/)
  assert.equal(byId.child.status, 'skipped')
  assert.equal(byId.grandchild.status, 'skipped')
  assert.equal(byId.free.status, 'succeeded')
  assert.equal(byId.tough.status, 'succeeded')
})

test('重试：失败后重试成功记 attempts；重试耗尽才 failed', async () => {
  let flakyCalls = 0
  const execute = async (botId) => {
    if (botId === 'flaky') flakyCalls += 1
    if (botId === 'flaky' && flakyCalls < 3) throw new Error('抖动')
    if (botId === 'always') throw new Error('一直挂')
    return 'ok'
  }
  const svc = createParallelService({ state: {}, store: mockStore(), execute })
  const batch = await svc.runBatch({
    retryDelayMs: 1,
    tasks: [
      { id: 'a', botId: 'flaky', text: '重试能好', retries: 2 },
      { id: 'b', botId: 'always', text: '重试没用', retries: 1 },
    ],
  })
  const byId = Object.fromEntries(batch.tasks.map((t) => [t.id, t]))
  assert.equal(byId.a.status, 'succeeded')
  assert.equal(byId.a.attempts, 3)
  assert.equal(byId.b.status, 'failed')
  assert.equal(byId.b.attempts, 2)
})

test('超时：单任务超时记 TIMEOUT 并 abort，下游跳过', async () => {
  let aborted = false
  const execute = async (botId, text, ctx) => {
    if (botId === 'slow') {
      ctx.signal.addEventListener('abort', () => { aborted = true })
      await sleep(500)
      return '迟到结果'
    }
    return 'ok'
  }
  const svc = createParallelService({ state: {}, store: mockStore(), execute })
  const started = Date.now()
  const batch = await svc.runBatch({
    tasks: [
      { id: 'slow', botId: 'slow', text: '慢任务', timeoutMs: 30 },
      { id: 'after', botId: 'x', text: '下游', dependsOn: ['slow'] },
    ],
  })
  assert.ok(Date.now() - started < 400, '超时后不应等 execute 跑完')
  const byId = Object.fromEntries(batch.tasks.map((t) => [t.id, t]))
  assert.equal(byId.slow.status, 'failed')
  assert.equal(byId.slow.error.code, 'TIMEOUT')
  assert.equal(byId.after.status, 'skipped')
  assert.equal(aborted, true)
})

test('取消：startBatch 句柄可取消待跑与运行中任务', async () => {
  const execute = async (botId) => {
    await sleep(botId === 'slow' ? 500 : 10)
    return 'ok'
  }
  const svc = createParallelService({ state: {}, store: mockStore(), execute })
  const handle = svc.startBatch({
    concurrency: 1,
    tasks: [
      { id: 'slow', botId: 'slow', text: '运行中被取消' },
      { id: 'queued', botId: 'q', text: '排队中被取消' },
    ],
  })
  await sleep(20)
  assert.equal(handle.cancel('queued', '不用了'), true)
  assert.equal(handle.cancel('slow', '停'), true)
  const batch = await handle.promise
  assert.equal(batch.status, 'cancelled')
  assert.deepEqual(batch.tasks.map((t) => t.status), ['cancelled', 'cancelled'])
  assert.equal(handle.cancel('slow'), false, '已终结任务取消返回 false')
  assert.throws(() => handle.cancel('nope'), /没有这个任务/)
})

test('邮箱：send/inbox/ack 持久化，ack 只认收件人，任务中 ctx 可发可收', async () => {
  const state = {}
  const store = mockStore()
  const execute = async (botId, text, ctx) => {
    if (botId === 'sender') {
      ctx.send('receiver', '价格表好了')
      return 'sent'
    }
    const msgs = ctx.inbox({ unreadOnly: true })
    if (msgs.length > 0) ctx.ack(msgs[0].id)
    return `收到 ${msgs.length} 条`
  }
  const svc = createParallelService({ state, store, execute })
  const batch = await svc.runBatch({
    tasks: [
      { id: 's', botId: 'sender', text: '发消息' },
      { id: 'r', botId: 'receiver', text: '收消息', dependsOn: ['s'] },
    ],
  })
  assert.equal(batch.results.r, '收到 1 条')
  assert.equal(state.parallelMailbox.length, 1)
  assert.equal(state.parallelMailbox[0].fromBotId, 'sender')
  assert.ok(state.parallelMailbox[0].ackAt, '应已 ack')
  assert.equal(svc.unreadCount('receiver'), 0)

  const msg = svc.mailbox.send({ fromBotId: 'a', toBotId: 'b', text: '在吗' })
  assert.equal(svc.mailbox.inbox('b', { unreadOnly: true }).length, 1)
  assert.equal(svc.unreadCount('b'), 1)
  assert.throws(() => svc.mailbox.ack('c', msg.id), /不能代 ack/)
  assert.throws(() => svc.mailbox.ack('b', 'pm-nope'), /消息不存在/)
  svc.mailbox.ack('b', msg.id)
  svc.mailbox.ack('b', msg.id) // 重复 ack 幂等
  assert.equal(svc.unreadCount('b'), 0)
  assert.ok(store.saves >= 4)
})

test('校验：成环、依赖不存在、id 重复、缺 botId 都在开跑前报错', () => {
  assert.throws(() => normalizeTasks([
    { id: 'a', botId: 'x', text: '1', dependsOn: ['b'] },
    { id: 'b', botId: 'y', text: '2', dependsOn: ['a'] },
  ]), /成环/)
  assert.throws(() => normalizeTasks([
    { id: 'a', botId: 'x', text: '1', dependsOn: ['ghost'] },
  ]), /依赖不存在/)
  assert.throws(() => normalizeTasks([
    { id: 'a', botId: 'x', text: '1' },
    { id: 'a', botId: 'y', text: '2' },
  ]), /id 重复/)
  assert.throws(() => normalizeTasks([{ id: 'a', text: '1' }]), /缺 botId/)
})

test('空批次立刻收尾；getBatch/listBatches 可查历史', async () => {
  const svc = createParallelService({
    state: {}, store: mockStore(), execute: async () => 'ok',
  })
  const empty = await svc.runBatch({ title: '空', tasks: [] })
  assert.equal(empty.status, 'succeeded')
  assert.equal(empty.counts.total, 0)
  const one = await svc.runBatch({ tasks: [{ botId: 'a', text: '活' }] })
  assert.equal(one.tasks[0].id, 't1', '缺 id 自动编号')
  assert.equal(svc.getBatch(one.id).status, 'succeeded')
  assert.equal(svc.listBatches().length, 2)
  assert.equal(svc.getBatch('pb-nope'), null)
})
