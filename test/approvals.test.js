import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createApprovalsService, renderMobilePage, hashApprovalToken,
} from '../src/host/approvals.js'

function harness(startAt = Date.parse('2026-12-31T01:00:00Z')) {
  let clock = startAt
  const state = {}
  let saves = 0
  const store = { save: () => { saves += 1 } }
  const svc = createApprovalsService({ state, store, now: () => clock })
  return { svc, state, store, saves: () => saves, advance: (ms) => { clock += ms } }
}

test('approvals: create mints one-time token, state stores hash only', () => {
  const { svc, state } = harness()
  const { approval, token } = svc.create({
    title: '给客户发报价单', detail: '金额 2980 元，含运费', riskLevel: 'high', source: '小策',
  })
  assert.equal(approval.status, 'pending')
  assert.equal(approval.riskLevel, 'high')
  assert.ok(token.length >= 40)
  assert.equal(approval.tokenHash, undefined)
  const persisted = JSON.stringify(state)
  assert.ok(!persisted.includes(token), 'token 原文绝不能落盘')
  assert.ok(persisted.includes(hashApprovalToken(token)), '只存 hash')
  assert.equal(svc.listPending().length, 1)
})

test('approvals: approve works once, replay of same token fails', () => {
  const { svc } = harness()
  const { approval, token } = svc.create({ title: '发布朋友圈', riskLevel: 'low' })
  const res = svc.decide({ id: approval.id, token, decision: 'approve', comment: '发吧' })
  assert.equal(res.approval.status, 'approved')
  assert.equal(res.approval.decisionComment, '发吧')
  assert.throws(
    () => svc.decide({ id: approval.id, token, decision: 'approve' }),
    /无效或已失效/,
  )
  assert.equal(svc.listPending().length, 0)
  const events = svc.auditLog({ approvalId: approval.id }).map((e) => e.event)
  assert.deepEqual(events, ['created', 'approved'])
})

test('approvals: wrong token fails generically and locks after max attempts', () => {
  const { svc } = harness()
  const { approval, token } = svc.create({ title: '删文件', riskLevel: 'critical' })
  for (let i = 0; i < 5; i++) {
    assert.throws(
      () => svc.decide({ id: approval.id, token: `wrong-${i}`, decision: 'approve' }),
      /无效或已失效/,
    )
  }
  // 令牌已被锁作废：真令牌也进不来，必须宿主重发。
  assert.throws(() => svc.decide({ id: approval.id, token, decision: 'approve' }), /无效或已失效/)
  assert.ok(svc.auditLog({ approvalId: approval.id }).some((e) => e.event === 'token-locked'))
  const reissued = svc.reissueToken(approval.id)
  assert.notEqual(reissued.token, token)
  assert.equal(svc.decide({ id: approval.id, token: reissued.token, decision: 'reject' }).approval.status, 'rejected')
})

test('approvals: expired token fails and approval is marked expired', () => {
  const { svc, advance } = harness()
  const { approval, token } = svc.create({ title: '临时授权', ttlMs: 60_000 })
  advance(61_000)
  assert.throws(() => svc.decide({ id: approval.id, token, decision: 'approve' }), /无效或已失效/)
  assert.equal(svc.get(approval.id).status, 'expired')
  assert.equal(svc.listPending().length, 0)
  assert.ok(svc.auditLog({ approvalId: approval.id }).some((e) => e.event === 'expired'))
})

test('approvals: comment burns token but stays pending until reissue', () => {
  const { svc } = harness()
  const { approval, token } = svc.create({ title: '改价', detail: '298 改 268', riskLevel: 'medium' })
  const res = svc.addComment({ id: approval.id, token, comment: '先问客户要不要礼盒装' })
  assert.equal(res.approval.status, 'pending')
  assert.equal(res.approval.comments[0].comment, '先问客户要不要礼盒装')
  assert.throws(() => svc.decide({ id: approval.id, token, decision: 'approve' }), /无效或已失效/)
  const { token: token2 } = svc.reissueToken(approval.id)
  assert.equal(svc.approve({ id: approval.id, token: token2 }).approval.status, 'approved')
})

test('approvals: input validation (title, risk, ttl cap)', () => {
  const { svc } = harness()
  assert.throws(() => svc.create({ title: '  ' }), /标题不能为空/)
  assert.throws(() => svc.create({ title: 'x', riskLevel: 'whatever' }), /风险级/)
  assert.throws(() => svc.create({ title: 'x', ttlMs: 25 * 3600 * 1000 }), /最长 24 小时/)
  const { approval } = svc.create({ title: '中文风险级', riskLevel: '高' })
  assert.equal(approval.riskLevel, 'high')
})

test('approvals: survives restart (new service over persisted state)', () => {
  const { svc, state, store } = harness()
  const { approval, token } = svc.create({ title: '重启后还能批' })
  const revived = createApprovalsService({
    state: JSON.parse(JSON.stringify(state)), store, now: () => Date.parse('2026-12-31T01:05:00Z'),
  })
  assert.equal(revived.decide({ id: approval.id, token, decision: 'approve' }).approval.status, 'approved')
})

test('approvals: mobile page is self-contained, big buttons, escaped', () => {
  const { svc } = harness()
  const { approval, token } = svc.create({
    title: '<script>alert(1)</script> 发货',
    detail: '详情 <b>加粗</b> & 符号',
    riskLevel: 'critical',
    source: '小仓',
  })
  const html = renderMobilePage({ approval, token, actionUrl: '/api/xyx-team/approvals/decide' })
  assert.match(html, /name="viewport"/)
  assert.match(html, /极高风险/)
  assert.match(html, /id="btnApprove"/)
  assert.match(html, /id="btnReject"/)
  assert.match(html, /id="btnComment"/)
  assert.match(html, /min-height: 60px/)
  assert.match(html, /confirmBox/, '高风险必须先勾核对')
  assert.ok(!html.includes('<script>alert(1)</script>'), '标题必须转义')
  assert.ok(html.includes('&lt;script&gt;'))
  assert.ok(!/src="http|href="http|@import|url\(http/.test(html), '不许引用外部资源')
})

test('approvals: service renderMobilePage hides detail on bad token', () => {
  const { svc } = harness()
  const { approval, token } = svc.create({ title: '机密报价', detail: '底价 200' })
  const bad = svc.renderMobilePage(approval.id, 'wrong-token')
  assert.ok(!bad.includes('机密报价'))
  assert.ok(!bad.includes('底价'))
  assert.match(bad, /失效/)
  const good = svc.renderMobilePage(approval.id, token)
  assert.match(good, /机密报价/)
  // 渲染不烧令牌：看完页面还能提交决定。
  assert.equal(svc.verifyToken(approval.id, token).ok, true)
  assert.equal(svc.decide({ id: approval.id, token, decision: 'approve' }).ok, true)
})
