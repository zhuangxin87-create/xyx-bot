// 微信客服导购联调准备（0.15.0）：自检清单 + 模拟联调。
//
// 真机联调卡在用户企微后台与公网回调上，那几步只能用户本人做——
// 本模块把它们列成清单明示「待你操作」，绝不假装已接通。
// 能在本机先验的全部先验：
// ① 自检清单：本地配置是否齐（只报有/无，永不回显 secret 值）、
//    导购岗位在不在、产品库灌没灌、接待规则引擎是否就绪；
// ② 模拟联调：用与真机相同的导购规则（guide.js 产品库 + 六项
//    下单 + 转人工判定 + 48h/5 条窗口预算）跑模拟客户全流程。
//    模拟引擎是确定性规则（不烧 token、不用模型），只验流程与
//    口径；真机接待由小服/小销的模型按同一套规则框架回答。

import { DEMO_CATALOG, detectHandoffIntent, loadCatalog } from './channels/guide.js'
import { KF_WINDOW_MAX_SENDS, KF_WINDOW_MS } from './channels/kf.js'
import { resolveChannelConfig } from './channels/config.js'

// 需要用户在企微后台 / 自己网络环境里完成的真机步骤（停下等用户）。
export const KF_MANUAL_STEPS = [
  {
    id: 'open-kf',
    title: '企微后台开通「微信客服」并创建客服账号',
    detail: '企业微信管理后台 → 客户联系 → 微信客服，开通后创建一个客服账号，记下它的 open_kfid（客服账号 ID）。没有企业微信主体先注册企业微信并完成认证。',
  },
  {
    id: 'kf-secret',
    title: '拿微信客服专用 Secret（不是自建应用 Secret）',
    detail: '微信客服 → 开发配置里取专用 Secret。2023-12-01 起系统应用 Secret 已不能调微信客服接口，必须用这个专用 Secret。只填本地环境变量 XYX_KF_SECRET，不要发聊天里。',
  },
  {
    id: 'public-https',
    title: '准备公网 HTTPS 回调地址',
    detail: '微信客服回调必须公网可达的 HTTPS。家里 Windows 电脑要么用内网穿透（frp / cpolar 等，把本机 8787 端口映射成公网 HTTPS），要么把 XYX Bot 放云服务器。穿透工具的域名要能配证书，企微只认 HTTPS。',
  },
  {
    id: 'callback-config',
    title: '在企微后台填回调 URL + Token + EncodingAESKey',
    detail: '回调 URL 填 https://你的域名/xyx-kf-callback；Token 与 EncodingAESKey 在后台生成后，同步填到本地环境变量 XYX_KF_TOKEN / XYX_KF_ENCODING_AES_KEY，再点后台「保存」让企微发验证请求——本机服务在跑且签名对得上才会通过。',
  },
  {
    id: 'env-fill',
    title: '本地填齐环境变量并重开 dsh web',
    detail: 'Windows：setx XYX_KF_CORP_ID / XYX_KF_SECRET / XYX_KF_TOKEN / XYX_KF_ENCODING_AES_KEY / XYX_KF_OPEN_KFID 五个变量，填完关掉重开 dsh web，面板自检清单会变绿。',
  },
  {
    id: 'servicer',
    title: '配接待人员（转人工落点）',
    detail: '在微信客服后台给客服账号添加接待人员（你本人或店员的企微账号）。想指定转给某人，再填 XYX_KF_SERVICER_USERID；不填则转到待接入池，接待人员在企微里抢单。',
  },
  {
    id: 'real-catalog',
    title: '换上真实产品表',
    detail: '把自家产品表（CSV：产品,价格,尺码,颜色,库存,卖点）放本地，设 XYX_KF_CATALOG_PATH 指向它，或在知识库页灌装。没换之前是演示店数据——绝不能拿演示价格接真客户。',
  },
  {
    id: 'real-device-test',
    title: '真机小号实测一轮',
    detail: '用个人微信扫客服账号二维码发消息：问价、问尺码、下单、喊转人工各来一遍，确认回复、订单摘要、转人工都对，再把客服入口挂到公众号/视频号/门店码上对外。',
  },
]

// 自检清单：本地能查的查实，查不了的标 manual 待用户操作。
export function kfChecklist({ state, env = process.env, config = {}, knowledgeDocs = [] } = {}) {
  const kf = resolveChannelConfig(config, env).kf
  const bots = Object.values(state?.bots ?? {})
  const hasSupport = bots.some((b) => b.id === (kf.defaultBotId ?? 'support'))
  const hasSales = bots.some((b) => b.id === 'sales')
  const catalogDoc = knowledgeDocs.find((d) => d.source === 'catalog')
  const catalog = loadCatalog({ catalog: kf.catalog, catalogPath: kf.catalogPath, shopName: kf.shopName, log: () => {} })
  const item = (id, label, status, detail) => ({ id, label, status, detail })
  const items = [
    item('corp-id', '企业 ID（XYX_KF_CORP_ID）', kf.corpId ? 'ok' : 'missing',
      kf.corpId ? '已填（值不回显）' : '未填——企微后台「我的企业」里看企业 ID，本地 setx 后重开'),
    item('kf-secret', '微信客服专用 Secret（XYX_KF_SECRET）', kf.secret ? 'ok' : 'missing',
      kf.secret ? '已填（值不回显）' : '未填——必须用微信客服专用 Secret，自建应用 Secret 调不通'),
    item('callback-token', '回调 Token（XYX_KF_TOKEN）', kf.token ? 'ok' : 'missing',
      kf.token ? '已填（值不回显）' : '未填——与企微后台回调配置里填的 Token 必须一致'),
    item('aes-key', 'EncodingAESKey（XYX_KF_ENCODING_AES_KEY）', kf.encodingAesKey ? 'ok' : 'missing',
      kf.encodingAesKey ? '已填（值不回显）' : '未填——43 位，与企微后台一致，回调解密靠它'),
    item('open-kfid', '客服账号 open_kfid（XYX_KF_OPEN_KFID）', kf.openKfid ? 'ok' : 'missing',
      kf.openKfid ? '已填' : '未填——企微后台创建客服账号后能看到；不填也能收，但多账号时分不清'),
    item('callback-server', '本地回调服务', kf.enabled ? 'ok' : 'missing',
      kf.enabled
        ? `已启用，监听端口 ${kf.port ?? 8787}，路径 ${kf.path}（前面还要公网 HTTPS，见待操作清单）`
        : '未启用——填了 XYX_KF_CORP_ID 后重开 dsh web 自动启用'),
    item('guide-bots', '导购岗位（小服接待 / 小销成交）', hasSupport ? 'ok' : 'missing',
      hasSupport
        ? `默认接待「${kf.defaultBotId ?? 'support'}」在岗${hasSales ? '，小销也在岗（客户 @ 或成交问题可达）' : '；小销不在岗，建议装配销售岗'}`
        : '默认接待岗位不在团队里——先在伙伴墙装配客服岗'),
    item('catalog', '产品库', catalog.broken ? 'missing' : catalog.demo ? 'demo' : 'ok',
      catalog.broken
        ? '配置的产品表读不出来——导购已切「不报价+转人工」保护，检查 XYX_KF_CATALOG_PATH 文件格式'
        : catalog.demo
          ? `当前是演示店（${catalog.products.length} 个演示 SKU）——联调可以，接待真客户前必须换真实产品表`
          : `已载入「${catalog.shopName}」${catalog.products.length} 个产品`),
    item('knowledge-catalog', '产品库同步进知识库', catalogDoc ? 'ok' : 'demo',
      catalogDoc
        ? `知识库里有「${catalogDoc.name}」，导购每条消息先检索再答`
        : '还没同步——微信客服启用后自动灌入；也可先在知识库页手动灌产品表'),
    item('window-guard', '48h / 5 条窗口护栏', 'ok',
      '代码强制：客户消息后 48 小时内、最多回 5 条，超限本地拦截不硬发（防企微 95001/95002）'),
    item('order-guard', '下单不自动成交', 'ok',
      '规则强制：收集款式/尺码/颜色/数量/地址/电话六项生成订单摘要，等老板确认才算成交'),
  ]
  const readyLocal = items.every((i) => i.status === 'ok' || i.status === 'demo')
  return {
    items,
    manualSteps: KF_MANUAL_STEPS,
    readyLocal,
    verdict: readyLocal
      ? '本地侧已就绪，剩下的是企微后台与公网 HTTPS 的真机步骤（见清单），做完用小号实测。'
      : '本地还有缺项（见上），先补齐再走企微后台真机步骤；模拟联调现在就能跑，先验流程口径。',
    note: '清单只报填没填，永不回显 Secret / Token / Key 的值。',
  }
}

// ---------- 模拟导购引擎（确定性规则，与真机同一套口径） ----------

function matchProducts(catalog, text) {
  const t = String(text)
  const scored = []
  for (const p of catalog.products) {
    const name = p.name
    // 性别前缀冲突直接排除（问女款不能报男款）
    if (t.includes('女') && name.startsWith('男款')) continue
    if (t.includes('男') && !t.includes('女') && name.startsWith('女款')) continue
    if (t.includes(name)) { scored.push({ p, score: 100 }); continue }
    let best = 0
    for (let len = Math.min(5, name.length); len >= 2; len--) {
      for (let i = 0; i + len <= name.length; i++) {
        const frag = name.slice(i, i + len)
        if (/^[一-鿿]+$/.test(frag) && t.includes(frag)
          && !['男款', '女款', '男女', '款速', '速干'].includes(frag)) {
          best = Math.max(best, len)
        }
      }
    }
    if (best >= 2) scored.push({ p, score: best })
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.p)
}

function recommendSize(text) {
  const h = Number((String(text).match(/1[4-9]\d|2[0-1]\d/) ?? [])[0])
  const wMatch = String(text).match(/(\d{2,3})\s*(?:kg|公斤|斤)/i)
  let w = wMatch ? Number(wMatch[1]) : null
  if (wMatch && /斤/.test(wMatch[0])) w = Math.round(w / 2)
  if (!h && !w) return null
  // 与演示店尺码表同口径的粗分档（真机按灌装的尺码表答）
  if (h && h < 160) return { size: 'S', basis: `身高 ${h}cm` }
  if (h && h < 165) return { size: 'M', basis: `身高 ${h}cm` }
  if (h && h < 172) return { size: 'L', basis: `身高 ${h}cm` }
  if (h && h < 180) return { size: 'XL', basis: `身高 ${h}cm` }
  if (h) return { size: '2XL', basis: `身高 ${h}cm` }
  if (w && w < 55) return { size: 'S', basis: `体重 ${w}kg` }
  if (w && w < 65) return { size: 'M', basis: `体重 ${w}kg` }
  if (w && w < 75) return { size: 'L', basis: `体重 ${w}kg` }
  if (w && w < 85) return { size: 'XL', basis: `体重 ${w}kg` }
  return { size: '2XL', basis: `体重 ${w}kg` }
}

const ORDER_FIELDS = [
  { key: 'product', label: '款式', ask: '您要哪一款？（报个品名就行）' },
  { key: 'size', label: '尺码', ask: '穿什么尺码？不确定告诉我身高体重，我帮您对尺码表。' },
  { key: 'color', label: '颜色', ask: '要什么颜色？' },
  { key: 'qty', label: '数量', ask: '要几件？' },
  { key: 'address', label: '收货地址', ask: '收货地址发我一下（省市区+详细地址）。' },
  { key: 'phone', label: '电话', ask: '留个收货电话，快递联系用。' },
]

export function createKfSimulator({ catalog = DEMO_CATALOG, now = () => Date.now() } = {}) {
  let session = null
  function reset() {
    session = {
      startedAt: now(),
      lastCustomerAt: null,
      sentInWindow: 0,
      order: {},
      ordering: false,
      handedOff: false,
      pendingProduct: null,
      transcript: [],
    }
    return session
  }
  reset()

  function reply(text, extra = {}) {
    // 窗口预算：与真机一致，超 48h 或超 5 条本地拦截。
    if (session.lastCustomerAt && now() - session.lastCustomerAt > KF_WINDOW_MS) {
      return { blocked: true, reason: '48h 窗口已过期，真机这条发不出去（等客户再发消息重开窗口）', text: null, ...extra }
    }
    if (session.sentInWindow >= KF_WINDOW_MAX_SENDS) {
      return { blocked: true, reason: '本轮 5 条回复额度用完，真机发不出去（等客户再发消息刷新额度）', text: null, ...extra }
    }
    session.sentInWindow += 1
    session.transcript.push({ from: 'guide', text, at: new Date(now()).toISOString() })
    return { blocked: false, text, windowRemaining: KF_WINDOW_MAX_SENDS - session.sentInWindow, ...extra }
  }

  function extractOrderFields(text) {
    const t = String(text)
    const o = session.order
    const matched = matchProducts(catalog, t)
    if (matched.length && !o.product) o.product = matched[0].name
    const size = t.match(/\b(3XL|2XL|XL|XXL|S|M|L)\b/i)
    if (size && !o.size) o.size = size[1].toUpperCase().replace('XXL', '2XL')
    const colors = ['黑', '白', '灰', '藏青', '粉', '雾蓝', '豆沙', '裸粉', '荧光绿', '橙', '卡其', '红', '紫', '浅灰', '冰蓝']
    const color = colors.find((c) => t.includes(c))
    if (color && !o.color) o.color = color
    const qty = t.match(/(\d+)\s*(?:件|条|双|个)/)
    if (qty && !o.qty) o.qty = Number(qty[1])
    const phone = t.match(/1[3-9]\d{9}/)
    if (phone) o.phone = phone[0]
    if (/(省|市|区|县|路|街|号|小区|镇|村)/.test(t) && t.replace(/\s/g, '').length >= 8 && !o.address) {
      o.address = t.replace(/1[3-9]\d{9}/g, '')
        .replace(/^(地址|收货地址)[:：]\s*/, '')
        .replace(/[,，、]?\s*(电话|手机)[:：]?\s*$/, '')
        .trim()
    }
  }

  function orderSummary() {
    const o = session.order
    const product = catalog.products.find((p) => p.name === o.product)
    const total = product?.price !== undefined && o.qty ? product.price * o.qty : null
    const lines = [
      '订单摘要（请您核对）：',
      `- 款式：${o.product}`,
      `- 尺码：${o.size}　颜色：${o.color}　数量：${o.qty}`,
      product?.price !== undefined ? `- 单价：${product.price}元${total ? `，合计 ${total}元` : ''}${catalog.activity ? `（活动：${catalog.activity}，以老板确认为准）` : ''}` : '',
      `- 地址：${o.address}`,
      `- 电话：${o.phone}`,
      '我先把这单报给老板确认库存和发货，确认后回您再付款——确认前不算成交，您放心。',
    ].filter(Boolean)
    return lines.join('\n')
  }

  function message(text) {
    const t = String(text ?? '').trim()
    if (!t) throw new Error('xyx kf-sim: 模拟客户消息不能为空')
    session.lastCustomerAt = now()
    session.sentInWindow = 0 // 每条客户消息刷新 48h/5 条窗口（与真机一致）
    session.transcript.push({ from: 'customer', text: t, at: new Date(now()).toISOString() })

    if (session.handedOff) {
      return reply('已为您转人工客服，接待人员会接着跟您聊（模拟：转人工后 AI 不再接待）。', { handedOff: true })
    }
    if (detectHandoffIntent(t)) {
      session.handedOff = true
      return reply('好的，我帮您转人工客服，请稍等，马上有人接着跟您聊。', { handedOff: true, handoffReason: '客户意图触发转人工' })
    }
    if (catalog.broken) {
      session.handedOff = true
      return reply('这个我帮您问下店里，马上回您。', { handedOff: true, handoffReason: '产品库未载入，不报价转人工' })
    }

    extractOrderFields(t)
    const matched = matchProducts(catalog, t)
    if (matched.length) session.pendingProduct = matched[0]

    // 下单流程：收集六项，齐了出订单摘要等老板确认。
    if (session.ordering || /下单|我要买|来一|订一|购买/.test(t)) {
      session.ordering = true
      if (!session.order.product && session.pendingProduct) session.order.product = session.pendingProduct.name
      const missing = ORDER_FIELDS.filter((f) => !session.order[f.key])
      if (missing.length === 0) {
        session.ordering = false
        const summary = orderSummary()
        session.order = {}
        return reply(summary, { orderSummary: true, awaitingOwnerConfirm: true })
      }
      const got = ORDER_FIELDS.filter((f) => session.order[f.key]).map((f) => f.label).join('、')
      return reply(`${got ? `记下了（${got}）。` : '好的，帮您下单。'}${missing[0].ask}`, {
        ordering: true, missing: missing.map((f) => f.label),
      })
    }

    // 尺码咨询：先问身高体重，再按尺码表推荐并说明依据。
    if (/尺码|多大码|穿什么码|码数/.test(t)) {
      const rec = recommendSize(t)
      if (!rec) return reply('您身高体重多少？我对着尺码表帮您挑，卡码我会建议大一码。')
      return reply(`按尺码表，您${rec.basis}建议穿 ${rec.size} 码。${session.pendingProduct ? `「${session.pendingProduct.name}」尺码 ${session.pendingProduct.sizes ?? ''}，${session.pendingProduct.stock ? `库存：${session.pendingProduct.stock}。` : ''}` : ''}要的话我帮您下单。`)
    }
    const rec = recommendSize(t)
    if (rec && /身高|体重|cm|公斤|斤/.test(t)) {
      return reply(`按尺码表，您${rec.basis}建议穿 ${rec.size} 码。${session.pendingProduct ? `「${session.pendingProduct.name}」${session.pendingProduct.price !== undefined ? `${session.pendingProduct.price}元，` : ''}要帮您下单吗？` : '您看中哪一款，我帮您对库存。'}`)
    }

    // 砍价：不私自降价，只讲活动口径。
    if (/便宜|优惠点|打折|少点|降价|最低价/.test(t)) {
      return reply(`价格是店里定的，我这边降不了${catalog.activity ? `；现在活动是${catalog.activity}，能省的都在活动里了` : ''}。${session.pendingProduct?.price !== undefined ? `「${session.pendingProduct.name}」${session.pendingProduct.price}元。` : ''}您要是批量拿，我帮您转老板谈。`)
    }

    // 产品咨询：只按产品库答。
    if (matched.length) {
      const p = matched[0]
      const parts = [`「${p.name}」${p.price !== undefined ? `${p.price}元` : '价格帮您确认'}`]
      if (p.sizes) parts.push(`尺码 ${p.sizes}`)
      if (p.colors) parts.push(`颜色 ${p.colors}`)
      if (p.stock) parts.push(`库存：${p.stock}`)
      if (p.note) parts.push(p.note)
      return reply(`${parts.join('，')}。${catalog.activity ? `活动：${catalog.activity}。` : ''}需要我帮您挑尺码或下单吗？`)
    }
    if (/多少钱|价格|价位/.test(t)) {
      return reply(`您问哪一款？我把价格和库存一起报给您。店里现在有：${catalog.products.slice(0, 6).map((p) => p.name).join('、')}等。`)
    }
    if (/发货|快递|退换|退货|政策/.test(t)) {
      return reply(catalog.policy ? `店里政策：${catalog.policy}。` : '发货退换我帮您问下店里，马上回您。',
        catalog.policy ? {} : { handedOff: true })
    }
    if (/你好|在吗|hi|hello/i.test(t)) {
      return reply(`您好，我是「${catalog.shopName}」的导购${catalog.demo ? '（演示店模拟）' : ''}。想看哪一款？报品名我给您报价对库存，尺码拿不准告诉我身高体重。`)
    }
    // 库里没有：不编造，转人工。
    session.handedOff = true
    return reply('这个我帮您问下店里，马上回您。', { handedOff: true, handoffReason: '产品库无此信息，不编造' })
  }

  return {
    message,
    reset: () => { reset(); return { ok: true } },
    state: () => ({
      handedOff: session.handedOff,
      ordering: session.ordering,
      order: { ...session.order },
      transcript: [...session.transcript],
      catalogDemo: catalog.demo === true,
      shopName: catalog.shopName,
    }),
  }
}

// 一键全流程模拟联调：罐装客户剧本跑完整条链，逐项断言口径。
export function runKfScenario({ catalog = DEMO_CATALOG } = {}) {
  const sim = createKfSimulator({ catalog })
  const steps = []
  const say = (label, text, check) => {
    const r = sim.message(text)
    const pass = check(r)
    steps.push({ label, customer: text, reply: r.text, pass: Boolean(pass), handedOff: r.handedOff === true, orderSummary: r.orderSummary === true })
    return r
  }
  say('打招呼', '你好，在吗', (r) => /导购/.test(r.text ?? ''))
  say('问产品价', '女款高腰瑜伽裤多少钱', (r) => /119元/.test(r.text ?? '') || catalog.demo !== true)
  say('问尺码（先问身高体重）', '我穿什么码', (r) => /身高体重/.test(r.text ?? ''))
  say('报身高体重给推荐', '我身高163，体重55公斤', (r) => /建议穿/.test(r.text ?? ''))
  say('砍价不降价', '能便宜点吗', (r) => /降不了|活动/.test(r.text ?? ''))
  say('下单收六项', '我要下单，女款高腰瑜伽裤，M码，黑色，1件', (r) => r.ordering === true && (r.missing ?? []).includes('收货地址'))
  say('补地址电话出摘要', '地址：福建省泉州市丰泽区刺桐路100号，电话13800001111', (r) => r.orderSummary === true && r.awaitingOwnerConfirm === true && /订单摘要/.test(r.text ?? ''))
  // 转人工单独开一局验（上一局已下单完成）
  const sim2 = createKfSimulator({ catalog })
  const h = sim2.message('我要找真人客服')
  steps.push({ label: '喊真人转人工', customer: '我要找真人客服', reply: h.text, pass: h.handedOff === true, handedOff: true })
  const sim3 = createKfSimulator({ catalog })
  const unknown = sim3.message('你们卖冰箱吗')
  steps.push({ label: '库外问题不编造', customer: '你们卖冰箱吗', reply: unknown.text, pass: unknown.handedOff === true && !/冰箱.*元/.test(unknown.text ?? ''), handedOff: true })

  return {
    steps,
    passed: steps.filter((s) => s.pass).length,
    total: steps.length,
    allPass: steps.every((s) => s.pass),
    note: '模拟引擎按真机同一套导购规则跑（产品库/六项下单/不降价/转人工/窗口预算），不烧 token；真机由小服/小销模型接待，企微后台步骤见自检清单待操作项。',
  }
}
