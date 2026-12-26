// 价格护栏（0.5.0）：定版价格锁定，Bot 不许自创价格。
//
// 教训来源：队长写直播话术时自创「体验装 9 块 9、礼盒 268」,
// 与定版价对不上。两层防线：
// 提示层——消息涉及价格/话术/带货时，turns.js 注入锁定价清单
// 与铁律：只能引用锁定价；没有锁定价就写「价格待确认」，
// 不许编。无锁定价时同样注入（明说未锁定），不留空子。
// 代码层——回复回来后 auditReply 抽取文中价格，与锁定价比对；
// 出现未锁定价格时在回复末尾追加护栏警告，提醒核对后再用。
// 只在已有锁定价时追加警告：产品库灌装会自动登记锁定价
// （registerCatalog），客服导购引用库内价不会误报；完全没设
// 锁定时靠提示层 + 面板引导设锁，不往客户面回复里塞警告。
//
// 锁定价存 state.priceLocks（懒初始化，老 state 文件兼容），
// 面板知识库页可增删；每条带来源（manual/catalog/demo）。

const PRICE_INTENT = /价格|多少钱|报价|售价|定价|话术|脚本|直播|带货|促销|优惠|活动价|下单|拍\d|元|块钱|折扣|满减|赠品|套餐/

export function priceLocksRecord(state) {
if (!Array.isArray(state.priceLocks)) state.priceLocks = []
return state.priceLocks
}

function lockId(name) {
return `lock-${Buffer.from(String(name), 'utf8').toString('hex').slice(0, 24)}`
}

export function createPricesService({ state, store}) {
const save = () => store.save()

function list() {
return priceLocksRecord(state).map((l) => ({...l}))
}

// Upsert by product name: re-locking the same product replaces its
// price (the panel's edit path), never duplicates.
function lock({ name, price, note, source = 'manual', demo = false} = {}) {
const cleanName = String(name?? '').trim()
if (!cleanName) throw new Error('xyx prices: product name is required')
const value = Number(price)
if (!Number.isFinite(value) || value < 0) {
throw new Error(`xyx prices: price must be a non-negative number, got ${JSON.stringify(price)}`)
}
const locks = priceLocksRecord(state)
const entry = {
id: lockId(cleanName),
name: cleanName,
price: value,
note: String(note?? '').trim(),
source,
demo: demo === true,
lockedAt: new Date().toISOString(),
}
const at = locks.findIndex((l) => l.name === cleanName)
if (at >= 0) locks[at] = entry
else locks.push(entry)
save()
return {...entry}
}

function unlock(idOrName) {
const locks = priceLocksRecord(state)
const at = locks.findIndex((l) => l.id === idOrName || l.name === idOrName)
if (at < 0) throw new Error(`xyx prices: unknown price lock: ${idOrName}`)
const [removed] = locks.splice(at, 1)
save()
return {...removed}
}

// 产品库灌装时整表登记：库内价即锁定价，导购引用不误报，
// 自创价会被代码层抓住。演示店登记为 demo 锁，面板明示。
function registerCatalog(catalog) {
if (!catalog ||!Array.isArray(catalog.products)) return []
const out = []
for (const p of catalog.products) {
if (!p?.name || p.price === undefined) continue
out.push(lock({
name: p.name,
price: p.price,
note: catalog.shopName? `${catalog.shopName}${catalog.demo? '（演示数据）': ''}`: '',
source: 'catalog',
demo: catalog.demo === true,
}))
}
return out
}

function hasPriceIntent(text) {
return PRICE_INTENT.test(String(text?? ''))
}

// Prompt frame for price-bearing turns. Empty string when the
// message has nothing to do with prices (no token burn).
function frameFor(text) {
if (!hasPriceIntent(text)) return ''
const locks = list()
if (locks.length === 0) {
return [
'[价格护栏] 本团队尚未锁定任何定版价格。涉及价格、优惠、赠品、套餐时一律写「价格待确认」，',
'绝不自创数字（包括体验装价、礼盒价、拍几发几）；知识库里标「演示数据」的价格只能当示例口径引用并注明演示。',
'[用户消息]',
].join('\n')
}
const lines = locks.map((l) =>
`- ${l.name}：${l.price} 元${l.note? `（${l.note}）`: ''}${l.demo? '【' + '演示价，非真实售价' + '】': ''}`)
return [
'[价格护栏] 以下是锁定的定版价格，写话术/报价/带货内容时只能引用这些数字，一字不改、不加码、不自创：',
...lines,
'清单里没有的产品或价格写「价格待确认」，不要估算、不要四舍五入出新价；演示价不得当真实售价对客户报。',
'[用户消息]',
].join('\n')
}

// Extract price mentions from a reply: "99元" / "99 块" / "¥99" /
// "拍2发3" style bundle claims are returned as raw strings.
function extractPrices(text) {
const t = String(text?? '')
const found = []
for (const m of t.matchAll(/(?:¥|￥)\s*(\d+(?:\.\d+)?)/g)) found.push(Number(m[1]))
for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*(?:元|块钱|块|一盒|一袋|一份|一瓶|一罐|一箱|一条|一件|一双)/g)) found.push(Number(m[1]))
return [...new Set(found)]
}

// Code-layer audit. Returns { ok, violations:[numbers]}. With no
// locks set there is nothing to compare against — ok:true and the
// prompt layer carries the rule (see header).
function auditReply(text) {
const locks = list()
if (locks.length === 0) return { ok: true, violations: []}
const allowed = new Set(locks.map((l) => l.price))
const violations = extractPrices(text).filter((v) =>!allowed.has(v))
return { ok: violations.length === 0, violations}
}

function guardFooter(violations) {
return `\n\n⚠️ 价格护栏：上文出现未锁定价格（${violations.map((v) => `${v} 元`).join('、')}），与定版锁定价对不上，请核对后再使用，不要直接照念/发送。`
}

return { list, lock, unlock, registerCatalog, hasPriceIntent, frameFor, extractPrices, auditReply, guardFooter}
}
