// 导购层（微信客服外部客户）：产品库灌装 + 接待规则框架 + 转人工判定。
// 规则来自企微版 AI 导购产品方案与演示店（运动装 16 SKU 演示数据）：
// 只按产品库答、尺码先问身高体重、不编造、不私自降价、下单收集六项
// 生成订单摘要等老板确认（不自动成交）、投诉/团购/找真人立即转人工。
// 客户换自家产品表：JSON / CSV / Markdown 表格三种灌装格式。

import { readFileSync } from 'node:fs'

// 演示店产品库（演示数据，真实交付换客户自己的）。未配置产品表时用它，
// 框架里明示演示口径，避免拿演示价格对真实客户报价而不自知。
export const DEMO_CATALOG = Object.freeze({
  shopName: '跃动运动（演示店）',
  demo: true,
  activity: '满200减20（演示活动）',
  policy: '7天无理由（吊牌未拆、未下水）；48小时内发货（演示口径）',
  products: [
    { name: '男款速干短袖T恤', price: 99, sizes: 'S-3XL', colors: '黑/灰/藏青', stock: '充足', note: '速干面料，跑步训练都能穿' },
    { name: '女款速干短袖T恤', price: 89, sizes: 'S-2XL', colors: '白/粉/黑', stock: '充足', note: '修身不紧身，出汗不贴身' },
    { name: '男款束脚运动长裤', price: 129, sizes: 'M-3XL', colors: '黑/深灰', stock: '充足', note: '束脚不拖沓，口袋带拉链' },
    { name: '女款高腰瑜伽裤', price: 119, sizes: 'S-XL', colors: '黑/雾蓝/豆沙', stock: '黑色L码剩3条', note: '高腰收腹，深蹲不透' },
    { name: '女款运动内衣（中强度）', price: 109, sizes: 'S-XL', colors: '黑/裸粉', stock: '充足', note: '支撑够，跑步不晃' },
    { name: '男款轻量跑步外套', price: 199, sizes: 'M-3XL', colors: '荧光绿/黑', stock: '黑色剩5件', note: '防泼水，可打包收纳' },
    { name: '男女款防风冲锋衣', price: 299, sizes: 'S-3XL', colors: '橙/黑/卡其', stock: '充足', note: '防风防小雨，春秋户外主力' },
    { name: '男款运动短裤', price: 79, sizes: 'M-3XL', colors: '黑/灰', stock: '充足', note: '内衬防走光，带手机仓' },
    { name: '女款速干运动短裙', price: 99, sizes: 'S-XL', colors: '黑/白', stock: '白色缺货', note: '内置打底裤，跑跳不怕' },
    { name: '女款防晒衣UPF50+', price: 139, sizes: 'S-2XL', colors: '白/浅灰/冰蓝', stock: '充足', note: '轻薄透气，夏天户外必备' },
    { name: '男款篮球背心', price: 89, sizes: 'M-3XL', colors: '红/黑/白', stock: '充足', note: '宽松透气' },
    { name: '压缩袜', price: 39, sizes: 'M/L', colors: '黑/白', stock: '充足', note: '长跑减少小腿疲劳感' },
    { name: '训练手套', price: 49, sizes: 'M/L', colors: '黑', stock: '充足', note: '掌心防滑，撸铁护手' },
    { name: '瑜伽垫6mm', price: 89, sizes: '183x61cm', colors: '紫/灰', stock: '充足', note: '6mm缓冲，膝盖友好' },
    { name: '运动水壶750ml', price: 59, sizes: '-', colors: '黑/蓝', stock: '充足', note: '单手开盖' },
    { name: '跑步腰包', price: 69, sizes: '均码', colors: '黑', stock: '剩8个', note: '贴身不晃，装手机钥匙' },
  ],
  sizeGuide: '男装：165-170cm/55-65kg→M，170-175/65-75→L，175-180/75-85→XL，180-185/85-95→2XL，95kg以上→3XL。女装：155-160/45-52→S，160-165/52-60→M，165-170/60-68→L，170以上或68kg以上→XL；瑜伽裤卡码选大一码。',
})

const FIELD_ALIASES = {
  name: ['name', '产品', '产品名', '商品', '品名', 'sku'],
  price: ['price', '价格', '售价'],
  sizes: ['sizes', 'size', '尺码', '规格'],
  colors: ['colors', 'color', '颜色'],
  stock: ['stock', '库存'],
  note: ['note', '卖点', '说明', '一句话卖点', '备注'],
}

function pickField(row, field) {
  for (const alias of FIELD_ALIASES[field]) {
    if (row[alias] !== undefined && row[alias] !== '') return row[alias]
  }
  return undefined
}

function normalizeProduct(row) {
  const name = pickField(row, 'name')
  if (!name) return null
  const priceRaw = pickField(row, 'price')
  const price = priceRaw === undefined ? undefined : Number(String(priceRaw).replace(/[^\d.]/g, ''))
  return {
    name: String(name).trim(),
    price: Number.isFinite(price) ? price : undefined,
    sizes: pickField(row, 'sizes') ? String(pickField(row, 'sizes')).trim() : undefined,
    colors: pickField(row, 'colors') ? String(pickField(row, 'colors')).trim() : undefined,
    stock: pickField(row, 'stock') ? String(pickField(row, 'stock')).trim() : undefined,
    note: pickField(row, 'note') ? String(pickField(row, 'note')).trim() : undefined,
  }
}

function splitCsvLine(line) {
  const cells = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { cells.push(cur); cur = '' }
    else cur += ch
  }
  cells.push(cur)
  return cells.map((c) => c.trim())
}

// Parse a catalog from JSON ({shopName,activity,policy,products:[...]}
// or a bare product array), CSV (header row), or a Markdown table.
export function parseCatalog(text, { shopName } = {}) {
  const raw = String(text ?? '').trim()
  if (!raw) throw new Error('xyx kf: catalog is empty')
  if (raw.startsWith('{') || raw.startsWith('[')) {
    const data = JSON.parse(raw)
    const rows = Array.isArray(data) ? data : data.products
    if (!Array.isArray(rows)) throw new Error('xyx kf: catalog JSON needs products array')
    return {
      shopName: shopName ?? data.shopName ?? '本店',
      demo: false,
      activity: data.activity,
      policy: data.policy,
      sizeGuide: data.sizeGuide,
      products: rows.map(normalizeProduct).filter(Boolean),
    }
  }
  const lines = raw.split(/\r?\n/).filter((l) => l.trim())
  const isMd = lines.some((l) => l.trim().startsWith('|'))
  const rows = []
  let header = null
  for (const line of lines) {
    let cells
    if (isMd) {
      if (!line.trim().startsWith('|')) continue
      cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue
    } else {
      cells = splitCsvLine(line)
    }
    if (!header) { header = cells; continue }
    const row = {}
    header.forEach((h, i) => { row[h] = cells[i] })
    rows.push(row)
  }
  const products = rows.map(normalizeProduct).filter(Boolean)
  if (!products.length) throw new Error('xyx kf: no products parsed from catalog (check header: 产品,价格,尺码,颜色,库存,卖点)')
  return { shopName: shopName ?? '本店', demo: false, products }
}

export function loadCatalog({ catalog, catalogPath, shopName, log = () => {} } = {}) {
  if (catalog) return typeof catalog === 'string' ? parseCatalog(catalog, { shopName }) : catalog
  if (catalogPath) {
    try {
      return parseCatalog(readFileSync(catalogPath, 'utf8'), { shopName })
    } catch (err) {
      // A configured-but-broken product table must not silently fall back
      // to demo prices on real customers: guide goes no-quote + handoff.
      log(`xyx kf: catalog load failed (${catalogPath}): ${err.message}`)
      return { shopName: shopName ?? '本店', demo: false, broken: true, products: [] }
    }
  }
  return DEMO_CATALOG
}

export function catalogLines(catalog) {
  return catalog.products.map((p) => {
    const parts = [p.name]
    if (p.price !== undefined) parts.push(`${p.price}元`)
    if (p.sizes) parts.push(`尺码${p.sizes}`)
    if (p.colors) parts.push(p.colors)
    if (p.stock) parts.push(`库存:${p.stock}`)
    if (p.note) parts.push(p.note)
    return `- ${parts.join(' | ')}`
  }).join('\n')
}

// Frame prepended to the customer message inside the internal room.
// Full catalog+rules on the room's first message; a short reminder after
// (room history already carries the catalog, resending burns tokens).
export function guideFrame(catalog, { first = false } = {}) {
  if (catalog.broken) {
    return '[导购系统] 产品库未载入成功：不要报价、不要编造产品信息，礼貌说明帮客户问店里，并回复中带「转人工」标记。'
  }
  if (!first) {
    return '[导购提醒] 只按已给产品库答；不知道就说帮您问下店里并带「转人工」；下单收集款式/尺码/颜色/数量/地址/电话六项，汇总订单摘要等老板确认，不自动成交、不私自降价。'
  }
  return [
    `[导购系统] 你是「${catalog.shopName}」的 AI 导购，在微信客服接待外部客户。${catalog.demo ? '当前是演示店与演示数据。' : ''}`,
    '规则：只回答产品库内的问题（产品/价格/尺码/颜色/库存/活动/发货退换）；库里没有的不要编，回复「这个我帮您问下店里，马上回您」并在回复末尾加「转人工」。',
    '尺码先问身高体重再按尺码表推荐并说明依据。砍价不降价，只讲活动口径与产品价值，再砍转人工。缺货给替代色/替代款，不承诺补货时间。不承诺疗效。',
    '下单：收集齐款式、尺码、颜色、数量、收货地址、电话六项，汇总成「订单摘要」请客户确认，并说明等老板确认后才算成交，绝不自动成交、不承诺价格库存以外的事。',
    '投诉、团购/批量采购、客户明确找真人：安抚一句并在回复末尾加「转人工」。语气像熟练店员，短句，先答问题再补一句有用的。',
    catalog.activity ? `活动：${catalog.activity}` : '',
    catalog.policy ? `政策：${catalog.policy}` : '',
    catalog.sizeGuide ? `尺码表：${catalog.sizeGuide}` : '',
    '产品库：',
    catalogLines(catalog),
    '[客户消息]',
  ].filter(Boolean).join('\n')
}

const HANDOFF_PATTERNS = [
  /投诉|举报|差评|质量问题|坏了|破损|退款|退货纠纷/,
  /找真人|人工客服|转人工|真人接待|不要机器人|不要AI/i,
  /团购|批量|批发|采购\d|订\d+件|要\d+件以上/,
]

// Customer-side handoff intent (checked before the Bot even replies).
export function detectHandoffIntent(text) {
  const t = String(text ?? '')
  return HANDOFF_PATTERNS.some((re) => re.test(t))
}

// Bot-side handoff: guide frame instructs the Bot to append 转人工 when
// it cannot answer / must escalate. Strip the marker before sending.
export function extractHandoffMarker(reply) {
  const t = String(reply ?? '')
  if (!/转人工/.test(t)) return { text: t, handoff: false }
  return { text: t.replace(/[（(]?转人工[）)]?/g, '').trim(), handoff: true }
}

export function isOrderSummary(reply) {
  return /订单摘要/.test(String(reply ?? ''))
}
