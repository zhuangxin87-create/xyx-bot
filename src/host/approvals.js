// 手机远程审批：宿主/Bot 发起一件要人拍板的事，机主在手机上点批准/拒绝/留意见。
//
// 安全模型（代码强制，不是提示词约定）：
// - 每张审批单配一枚一次性令牌：crypto 随机 32 字节，原文只在 create() /
//   reissueToken() 的返回值里出现一次；state 里只存 SHA-256 hash，落盘文件
//   泄漏也拿不到可用令牌。
// - 校验走 hash 后 timingSafeEqual（定长比较），未知 id 也做一次假比较，
//   不给时序侧信道留口子；错误令牌只回一句笼统的「链接无效或已失效」，
//   不透露单子是否存在、处于什么状态。
// - 令牌单次使用：批准/拒绝/留意见任一动作都会烧掉它，重放同一令牌必失败。
//   留意见后单子仍待审批，宿主需 reissueToken() 发新令牌（旧令牌同时作废）。
// - 令牌有过期时间（默认 30 分钟，上限 24 小时），过期自动失效并把单子
//   标 expired；连续猜错令牌达上限（默认 5 次）直接作废该令牌，防在线爆破。
// - 每一步（创建/批准/拒绝/留意见/过期/令牌作废/取消）都进审计日志。
//
// 天花板（必须说清）：本模块只生成审批单、令牌与手机页 HTML，不开任何端口，
// 更不自开公网端口。手机要打开页面，前提是宿主把页面暴露到手机可达的地址
// （同一局域网、或机主自备的反向代理/隧道），并由宿主把 decide 请求接进来
// 调用本服务的 decide()。建议链接形如 https://<宿主地址>/approve?id=<id>#token=<令牌>
// ——令牌放 URL fragment（# 后），浏览器不会把它发给服务器、不进服务器日志，
// 页面 JS 读出后立刻从地址栏抹掉，提交时才放进 POST body。宿主发页面时应带
// Cache-Control: no-store、Referrer-Policy: no-referrer，并只走 HTTPS 或可信局域网。

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

export const APPROVAL_RISK_LEVELS = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
  critical: '极高风险',
}
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'expired', 'cancelled']
export const APPROVAL_DEFAULT_TTL_MS = 30 * 60 * 1000
export const APPROVAL_MAX_TTL_MS = 24 * 3600 * 1000

const RISK_ALIASES = {
  low: 'low', '低': 'low', '低风险': 'low',
  medium: 'medium', mid: 'medium', '中': 'medium', '中风险': 'medium',
  high: 'high', '高': 'high', '高风险': 'high',
  critical: 'critical', '极高': 'critical', '极高风险': 'critical', '严重': 'critical',
}
const DECISIONS = {
  approve: 'approved', approved: 'approved', '批准': 'approved', '同意': 'approved',
  reject: 'rejected', rejected: 'rejected', '拒绝': 'rejected', '驳回': 'rejected',
  comment: 'comment', '留意见': 'comment', '意见': 'comment',
}
const MAX_TITLE = 200
const MAX_DETAIL = 8000
const MAX_COMMENT = 2000
const MAX_AUDIT = 1000

export function hashApprovalToken(token) {
  return createHash('sha256').update(String(token ?? ''), 'utf8').digest('hex')
}

function cleanText(value, max) {
  return String(value ?? '').trim().slice(0, max)
}

function approvalError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

// JSON 嵌进 <script> 前转义，防止详情文本里的 </script> 逃逸。
function safeJson(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
}

function publicView(item) {
  if (!item) return null
  const { tokenHash, ...rest } = item
  return { ...rest, comments: item.comments.map((c) => ({ ...c })) }
}

// 自包含手机页：无任何外部资源（不引 CDN/字体/图片），移动端 viewport、
// 大按钮、风险徽标、详情全文。approval 应为已通过令牌校验后取到的公开视图
// （或 create 的返回值）；token 可由宿主注入，也可留空让页面从 URL fragment
// 的 #token= 读取（推荐，令牌不进服务器日志）。actionUrl 是宿主接 decide
// 请求的地址，页面以 POST JSON {id, token, decision, comment} 提交。
export function renderMobilePage({ approval, token = '', actionUrl = 'decide' } = {}) {
  if (!approval || typeof approval !== 'object') {
    throw new Error('xyx approvals: renderMobilePage 需要 approval 对象')
  }
  const risk = APPROVAL_RISK_LEVELS[approval.riskLevel] ? approval.riskLevel : 'medium'
  const riskLabel = APPROVAL_RISK_LEVELS[risk]
  const pending = approval.status === 'pending'
  const statusLabel = {
    pending: '待审批', approved: '已批准', rejected: '已拒绝',
    expired: '已过期', cancelled: '已取消',
  }[approval.status] ?? approval.status
  const expiresText = approval.expiresAt
    ? new Date(approval.expiresAt).toLocaleString('zh-CN', { hour12: false })
    : ''
  const needConfirm = risk === 'high' || risk === 'critical'
  const boot = safeJson({ id: approval.id, token: String(token ?? ''), actionUrl: String(actionUrl) })

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>待审批：${escapeHtml(approval.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #17131f; color: #f3eefc; padding: 20px 16px 40px; }
  .card { max-width: 560px; margin: 0 auto; background: #221b33; border: 1px solid #3a2f57;
    border-radius: 16px; padding: 20px 18px; }
  .badges { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .badge { font-size: 13px; padding: 4px 10px; border-radius: 999px; border: 1px solid #55487d; }
  .risk-low { color: #8fe3b0; border-color: #2e6b47; }
  .risk-medium { color: #ffd479; border-color: #8a6d1f; }
  .risk-high { color: #ffb08a; border-color: #9a5326; }
  .risk-critical { color: #ff9a9a; border-color: #9a3434; font-weight: 700; }
  h1 { font-size: 22px; line-height: 1.4; margin: 0 0 12px; word-break: break-word; }
  .detail { white-space: pre-wrap; word-break: break-word; font-size: 16px; line-height: 1.65;
    background: #1a1428; border-radius: 12px; padding: 14px; margin: 0 0 14px; }
  .meta { font-size: 14px; color: #b9aede; line-height: 1.8; margin-bottom: 16px; word-break: break-all; }
  textarea { width: 100%; min-height: 84px; font-size: 16px; border-radius: 12px; padding: 12px;
    border: 1px solid #55487d; background: #1a1428; color: #f3eefc; margin-bottom: 14px; }
  .confirm { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; line-height: 1.5;
    margin-bottom: 16px; }
  .confirm input { width: 22px; height: 22px; flex: none; margin-top: 1px; }
  button { display: block; width: 100%; min-height: 60px; font-size: 19px; font-weight: 700;
    border: 0; border-radius: 14px; margin-bottom: 12px; cursor: pointer; }
  button:disabled { opacity: .45; }
  .approve { background: #7c5cff; color: #fff; }
  .reject { background: #3a2f57; color: #ff9a9a; }
  .comment { background: transparent; color: #cfc4f5; border: 1px solid #55487d; font-weight: 400; }
  #result { font-size: 17px; line-height: 1.6; text-align: center; padding: 10px 0 2px; }
  .hint { font-size: 13px; color: #8d7fc0; text-align: center; line-height: 1.6; }
</style>
</head>
<body>
<main class="card">
  <div class="badges">
    <span class="badge risk-${risk}">${escapeHtml(riskLabel)}</span>
    <span class="badge">${escapeHtml(statusLabel)}</span>
  </div>
  <h1>${escapeHtml(approval.title)}</h1>
  <p class="detail">${escapeHtml(approval.detail || '（无详情）')}</p>
  <div class="meta">
    ${approval.source ? `来源：${escapeHtml(approval.source)}<br>` : ''}
    ${expiresText ? `链接有效期至：${escapeHtml(expiresText)}<br>` : ''}
    编号：${escapeHtml(approval.id)}
  </div>
  ${pending ? `
  <textarea id="comment" maxlength="${MAX_COMMENT}" placeholder="意见（拒绝/留意见时填写，批准也可附一句）"></textarea>
  ${needConfirm ? '<label class="confirm"><input type="checkbox" id="confirmBox"><span>这是高风险操作，我已逐字核对上面的详情，确认无误。</span></label>' : ''}
  <button class="approve" id="btnApprove" type="button">批准</button>
  <button class="reject" id="btnReject" type="button">拒绝</button>
  <button class="comment" id="btnComment" type="button">只留意见（稍后再定）</button>
  <div id="result" role="status"></div>
  <p class="hint">链接只能用一次，点完即失效。请勿把链接转发给任何人。</p>` : `
  <div id="result">这张审批单${escapeHtml(statusLabel)}，链接已失效，无需再操作。</div>`}
</main>
<script>
(function () {
  var boot = ${boot};
  var token = boot.token;
  if (!token && location.hash) {
    var m = location.hash.match(/token=([^&]+)/);
    if (m) token = decodeURIComponent(m[1]);
  }
  // 令牌读出后立刻抹掉地址栏，避免截图/分享时泄漏。
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  var result = document.getElementById('result');
  function submit(decision) {
    var commentEl = document.getElementById('comment');
    var comment = commentEl ? commentEl.value.trim() : '';
    if (decision === 'comment' && !comment) { result.textContent = '请先写下意见。'; return; }
    var confirmBox = document.getElementById('confirmBox');
    if (decision === 'approve' && confirmBox && !confirmBox.checked) {
      result.textContent = '高风险操作：请先勾选「已核对详情」。'; return;
    }
    if (!token) { result.textContent = '链接缺少令牌，已失效。请回电脑端重新发起审批。'; return; }
    var buttons = document.querySelectorAll('button');
    buttons.forEach(function (b) { b.disabled = true; });
    result.textContent = '提交中…';
    fetch(boot.actionUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: boot.id, token: token, decision: decision, comment: comment })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok && data.ok !== false) {
          result.textContent = decision === 'approve' ? '已批准，电脑端会继续执行。'
            : decision === 'reject' ? '已拒绝，电脑端不会执行。'
            : '意见已记录，电脑端会重新发链接给你定夺。';
        } else {
          result.textContent = (data.error && data.error.message) || data.message || '提交失败，链接可能已失效。';
          buttons.forEach(function (b) { b.disabled = false; });
        }
      });
    }).catch(function () {
      result.textContent = '网络不通，没提交上。请确认手机能连到电脑端地址后重试。';
      buttons.forEach(function (b) { b.disabled = false; });
    });
  }
  var a = document.getElementById('btnApprove');
  if (a) {
    a.addEventListener('click', function () { submit('approve'); });
    document.getElementById('btnReject').addEventListener('click', function () { submit('reject'); });
    document.getElementById('btnComment').addEventListener('click', function () { submit('comment'); });
  }
})();
</script>
</body>
</html>`
}

// 令牌无效/页面不可用时的通用页：不带任何审批单信息，不泄漏单子是否存在。
export function renderMobileErrorPage(message = '链接无效或已失效。') {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>审批链接失效</title>
<style>body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
background:#17131f;color:#f3eefc;padding:48px 20px;text-align:center;font-size:18px;line-height:1.7}</style>
</head>
<body><p>${escapeHtml(message)}</p><p>请回电脑端重新发起审批，不要转发旧链接。</p></body>
</html>`
}

export function createApprovalsService({
  state, store,
  now = () => Date.now(),
  defaultTtlMs = APPROVAL_DEFAULT_TTL_MS,
  maxTtlMs = APPROVAL_MAX_TTL_MS,
  maxTokenAttempts = 5,
} = {}) {
  if (!state || typeof state !== 'object') throw new Error('xyx approvals: 需要 state 对象')
  if (!state.approvals || typeof state.approvals !== 'object') state.approvals = {}
  if (!state.approvals.items || typeof state.approvals.items !== 'object') state.approvals.items = {}
  if (!Array.isArray(state.approvals.audit)) state.approvals.audit = []
  const save = () => { if (store && typeof store.save === 'function') store.save() }
  const items = () => state.approvals.items

  function audit(event, item, fields = {}) {
    state.approvals.audit.push({
      id: randomUUID(),
      approvalId: item?.id ?? null,
      event,
      actor: cleanText(fields.actor ?? 'host', 80),
      comment: fields.comment ? cleanText(fields.comment, MAX_COMMENT) : undefined,
      riskLevel: item?.riskLevel,
      source: item?.source,
      at: new Date(now()).toISOString(),
    })
    if (state.approvals.audit.length > MAX_AUDIT) {
      state.approvals.audit.splice(0, state.approvals.audit.length - MAX_AUDIT)
    }
  }

  function resolveTtl(ttlMs, expiresAt) {
    if (expiresAt !== undefined && expiresAt !== null) {
      const at = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt)
      if (!Number.isFinite(at) || at <= now()) {
        throw approvalError('approval_bad_expiry', 'xyx approvals: 过期时间必须是未来时间')
      }
      if (at - now() > maxTtlMs) {
        throw approvalError('approval_bad_expiry', `xyx approvals: 有效期最长 ${Math.round(maxTtlMs / 3600000)} 小时`)
      }
      return at
    }
    const ttl = ttlMs === undefined || ttlMs === null ? defaultTtlMs : Number(ttlMs)
    if (!Number.isFinite(ttl) || ttl <= 0) {
      throw approvalError('approval_bad_expiry', 'xyx approvals: 有效期（ttlMs）必须是正数毫秒')
    }
    if (ttl > maxTtlMs) {
      throw approvalError('approval_bad_expiry', `xyx approvals: 有效期最长 ${Math.round(maxTtlMs / 3600000)} 小时，收到 ${ttl}ms`)
    }
    return now() + ttl
  }

  function mintToken(item) {
    const token = randomBytes(32).toString('base64url')
    item.tokenHash = hashApprovalToken(token)
    item.tokenUsedAt = null
    item.failedAttempts = 0
    return token
  }

  // 过期清扫：待审批且已过 expiresAt 的单子标 expired 并烧令牌。惰性执行，
  // 每次读/决前先扫，不依赖定时器（电脑关机期间过期，醒来第一次读就生效）。
  function sweepExpired() {
    let changed = 0
    for (const item of Object.values(items())) {
      if (item.status === 'pending' && now() >= Date.parse(item.expiresAt)) {
        item.status = 'expired'
        item.tokenHash = null
        item.decidedAt = new Date(now()).toISOString()
        audit('expired', item, { actor: 'system' })
        changed += 1
      }
    }
    if (changed) save()
    return changed
  }

  function create({ title, detail = '', riskLevel, risk, source = '', ttlMs, expiresAt, actor } = {}) {
    const cleanTitle = cleanText(title, MAX_TITLE)
    if (!cleanTitle) throw approvalError('approval_bad_input', 'xyx approvals: 标题不能为空')
    const level = RISK_ALIASES[String(riskLevel ?? risk ?? 'medium').trim().toLowerCase()]
      ?? RISK_ALIASES[String(riskLevel ?? risk ?? '').trim()]
    if (!level) {
      throw approvalError('approval_bad_input',
        `xyx approvals: 风险级只能是 low/medium/high/critical，收到 ${JSON.stringify(riskLevel ?? risk)}`)
    }
    const item = {
      id: `appr-${randomBytes(9).toString('base64url')}`,
      title: cleanTitle,
      detail: cleanText(detail, MAX_DETAIL),
      riskLevel: level,
      source: cleanText(source, 200),
      status: 'pending',
      comments: [],
      decisionComment: '',
      decidedBy: '',
      decidedAt: null,
      createdAt: new Date(now()).toISOString(),
      expiresAt: new Date(resolveTtl(ttlMs, expiresAt)).toISOString(),
      tokenHash: null,
      tokenUsedAt: null,
      failedAttempts: 0,
    }
    const token = mintToken(item)
    items()[item.id] = item
    audit('created', item, { actor })
    save()
    // token 原文只在这里出现一次，宿主负责把它拼进链接发给机主手机。
    return { approval: publicView(item), token }
  }

  function get(id) {
    sweepExpired()
    const item = items()[String(id ?? '')]
    return item ? publicView(item) : null
  }

  function list({ status } = {}) {
    sweepExpired()
    return Object.values(items())
      .filter((item) => !status || item.status === status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(publicView)
  }

  function listPending() {
    return list({ status: 'pending' })
  }

  // 定长比较校验。未知 id / 无令牌时与全零假 hash 比较，走同样的计算路径。
  function tokenMatches(item, token) {
    const presented = Buffer.from(hashApprovalToken(token), 'hex')
    const expected = item?.tokenHash
      ? Buffer.from(item.tokenHash, 'hex')
      : Buffer.alloc(presented.length)
    return timingSafeEqual(presented, expected) && Boolean(item?.tokenHash)
  }

  // 只验不烧：宿主渲染手机页前确认令牌有效。失败计入猜测次数（防拿页面
  // 渲染接口当令牌预言机反复试），达上限同样作废令牌。
  function verifyToken(id, token) {
    sweepExpired()
    const item = items()[String(id ?? '')]
    if (!item || item.status !== 'pending' || !tokenMatches(item, token)) {
      if (item && item.status === 'pending') registerFailedAttempt(item)
      return { ok: false }
    }
    return { ok: true, approval: publicView(item) }
  }

  function registerFailedAttempt(item) {
    item.failedAttempts = (item.failedAttempts ?? 0) + 1
    if (item.failedAttempts >= maxTokenAttempts && item.tokenHash) {
      item.tokenHash = null
      audit('token-locked', item, { actor: 'system' })
    } else {
      audit('token-rejected', item, { actor: 'mobile' })
    }
    save()
  }

  function decide({ id, approvalId, token, decision, comment = '', actor = 'mobile' } = {}) {
    sweepExpired()
    const item = items()[String(id ?? approvalId ?? '')]
    const action = DECISIONS[String(decision ?? '').trim().toLowerCase()]
      ?? DECISIONS[String(decision ?? '').trim()]
    if (!action) {
      throw approvalError('approval_bad_input', 'xyx approvals: 决定只能是 approve / reject / comment')
    }
    const cleanComment = cleanText(comment, MAX_COMMENT)
    if (action === 'comment' && !cleanComment) {
      throw approvalError('approval_bad_input', 'xyx approvals: 留意见必须写意见内容')
    }
    // 先验令牌再谈状态：令牌不对一律笼统失败，不透露单子状态。
    if (!item || !tokenMatches(item, token)) {
      if (item && item.status === 'pending') registerFailedAttempt(item)
      throw approvalError('approval_token_invalid', '审批链接无效或已失效，请回电脑端重新发起。')
    }
    if (item.status !== 'pending') {
      throw approvalError('approval_not_pending', `这张审批单已${{ approved: '批准', rejected: '拒绝', expired: '过期', cancelled: '取消' }[item.status] ?? item.status}，不能重复操作。`)
    }
    // 烧令牌：任何一种决定都让这枚令牌作废，重放必失败。
    item.tokenHash = null
    item.tokenUsedAt = new Date(now()).toISOString()
    if (action === 'comment') {
      item.comments.push({ comment: cleanComment, actor: cleanText(actor, 80), at: item.tokenUsedAt })
      audit('commented', item, { actor, comment: cleanComment })
      save()
      return { ok: true, decision: 'comment', approval: publicView(item) }
    }
    item.status = action
    item.decisionComment = cleanComment
    item.decidedBy = cleanText(actor, 80)
    item.decidedAt = item.tokenUsedAt
    audit(action, item, { actor, comment: cleanComment })
    save()
    return { ok: true, decision: action, approval: publicView(item) }
  }

  // 宿主侧（可信本地调用）重发令牌：旧令牌立即作废。留意见后、令牌被锁后、
  // 链接丢了都走这里；可顺带延长有效期（仍受上限约束）。
  function reissueToken(id, { ttlMs, expiresAt, actor } = {}) {
    sweepExpired()
    const item = items()[String(id ?? '')]
    if (!item) throw approvalError('approval_unknown', `xyx approvals: 未知审批单 ${id}`)
    if (item.status !== 'pending') {
      throw approvalError('approval_not_pending', `xyx approvals: 审批单已${item.status}，不能重发令牌`)
    }
    if (ttlMs !== undefined || expiresAt !== undefined) {
      item.expiresAt = new Date(resolveTtl(ttlMs, expiresAt)).toISOString()
    } else if (now() >= Date.parse(item.expiresAt)) {
      item.expiresAt = new Date(resolveTtl(undefined, undefined)).toISOString()
    }
    const token = mintToken(item)
    audit('token-reissued', item, { actor })
    save()
    return { approval: publicView(item), token }
  }

  function cancel(id, { actor } = {}) {
    sweepExpired()
    const item = items()[String(id ?? '')]
    if (!item) throw approvalError('approval_unknown', `xyx approvals: 未知审批单 ${id}`)
    if (item.status !== 'pending') {
      throw approvalError('approval_not_pending', `xyx approvals: 审批单已${item.status}，不能取消`)
    }
    item.status = 'cancelled'
    item.tokenHash = null
    item.decidedAt = new Date(now()).toISOString()
    audit('cancelled', item, { actor })
    save()
    return { ok: true, approval: publicView(item) }
  }

  function auditLog({ approvalId, limit = 100 } = {}) {
    return state.approvals.audit
      .filter((entry) => !approvalId || entry.approvalId === approvalId)
      .slice(-Math.max(1, Math.min(Number(limit) || 100, MAX_AUDIT)))
      .map((entry) => ({ ...entry }))
  }

  // 宿主发手机页的入口：先验令牌（不烧），有效才渲染带详情的页面；
  // 无效只回通用失效页，绝不把标题/详情泄漏给拿错链接的人。
  // token 留空时页面从 URL fragment 读取，此时宿主无法预验——页面照常渲染
  // 详情，真正的把关在 decide() 提交时。宿主若走 fragment 路线，应改用
  // 纯函数 renderMobilePage 并自行决定是否先展示详情。
  function renderPage(id, token, { actionUrl } = {}) {
    if (token !== undefined && token !== null && token !== '') {
      const check = verifyToken(id, token)
      if (!check.ok) return renderMobileErrorPage()
      return renderMobilePage({ approval: check.approval, token, actionUrl })
    }
    const approval = get(id)
    if (!approval) return renderMobileErrorPage()
    return renderMobilePage({ approval, token: '', actionUrl })
  }

  return {
    create,
    get,
    list,
    listPending,
    decide,
    approve: (args) => decide({ ...args, decision: 'approve' }),
    reject: (args) => decide({ ...args, decision: 'reject' }),
    addComment: (args) => decide({ ...args, decision: 'comment' }),
    verifyToken,
    reissueToken,
    cancel,
    sweepExpired,
    auditLog,
    renderMobilePage: renderPage,
  }
}
