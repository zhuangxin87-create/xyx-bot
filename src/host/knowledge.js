// 知识库（0.3.0）：本地文件灌装 + BM25 关键词检索，零成本、零联网。
//
// 取舍说明：向量 embedding 需要模型服务（付费 API 或本地大模型下载），
// 对一人公司/门店场景先用 BM25——中文二元分词 + 英文词，产品名、
// 尺码、政策关键词这类精确词检索反而比向量稳；语义近义检索是它的
// 短板（问「退钱」查不到只写「退款」的段落靠二元词部分缓解）。
// 检索接口 search() 与存储格式与实现解耦，以后换 embedding 只换打分。
//
// 两级隔离：team 级全团可查；bot 级只有该 Bot 自己查得到（检索时
// 按 botId 过滤，别的 Bot 的私库永远不进结果）。文档存插件数据目录
// knowledge/{team,bots/<botId>}/<docId>.json，分块随文档一起落盘。
// 客服导购产品库与知识库打通：importCatalog 把产品表灌成团队文档，
// kf 导购每条客户消息先检索再注入（见 channels/index.js）。

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import { join} from 'node:path'
import { createHash} from 'node:crypto'

const DOC_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const MAX_CHUNK_CHARS = 600

// 中文二元分词 + 英数词：连续汉字切 bigram，单字也保留（短查询），
// 英文/数字按词。查询与文档用同一分词，BM25 才对得上。
export function tokenize(text) {
const tokens = []
const s = String(text?? '').toLowerCase()
for (const m of s.matchAll(/[a-z0-9]+(?:[.\-+][a-z0-9]+)*/g)) tokens.push(m[0])
for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
const run = m[0]
if (run.length === 1) { tokens.push(run); continue}
for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2))
}
return tokens
}

// 分块：Markdown 按标题/段落，CSV 按行（表头拼进每行保语义），
// TXT 按段落；超长段再按句切。块带序号，引用时标 来源#序号。
export function chunkDocument(name, content, format) {
const text = String(content?? '').replace(/\r\n/g, '\n').trim()
if (!text) throw new Error('xyx knowledge: document content is empty')
const fmt = format?? inferFormat(name, text)
let pieces = []
if (fmt === 'csv') {
const lines = text.split('\n').filter((l) => l.trim())
const header = lines[0]?? ''
pieces = lines.slice(1).map((line) => `${header}\n${line}`)
if (pieces.length === 0) pieces = [text]
} else {
pieces = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
if (pieces.length === 1 && pieces[0].length > MAX_CHUNK_CHARS) {
pieces = pieces[0].split(/(?<=[。！？!?；;])\s*/).filter(Boolean)
}
}
const chunks = []
let buf = ''
for (const piece of pieces) {
if (piece.length > MAX_CHUNK_CHARS) {
if (buf) { chunks.push(buf); buf = ''}
for (let i = 0; i < piece.length; i += MAX_CHUNK_CHARS) chunks.push(piece.slice(i, i + MAX_CHUNK_CHARS))
continue
}
if (buf && buf.length + piece.length + 1 > MAX_CHUNK_CHARS) { chunks.push(buf); buf = piece}
else buf = buf? `${buf}\n${piece}`: piece
}
if (buf) chunks.push(buf)
return chunks.map((chunkText, i) => ({ index: i + 1, text: chunkText}))
}

export function inferFormat(name, text) {
const n = String(name?? '').toLowerCase()
if (n.endsWith('.csv')) return 'csv'
if (n.endsWith('.md') || n.endsWith('.markdown')) return 'markdown'
if (n.endsWith('.txt')) return 'txt'
if (n.endsWith('.json')) return 'json'
const first = String(text?? '').trim().split('\n')[0]?? ''
if ((first.match(/,/g)?? []).length >= 2 &&!first.startsWith('#')) return 'csv'
return 'markdown'
}

function slugify(name) {
const base = String(name?? 'doc').toLowerCase().replace(/\.[a-z0-9]+$/, '')
.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
const hash = createHash('sha1').update(String(name?? '')).digest('hex').slice(0, 6)
return `${base || 'doc'}-${hash}`.slice(0, 60)
}

export function createKnowledgeService({ state, dataDir, onImportCatalog}) {
const root = join(dataDir, 'knowledge')

function scopeDir(scope, botId) {
if (scope === 'team') return join(root, 'team')
if (scope === 'bot') {
if (!botId ||!state.bots[botId]) throw new Error(`xyx knowledge: unknown bot: ${botId}`)
return join(root, 'bots', botId)
}
throw new Error(`xyx knowledge: scope must be team or bot, got ${JSON.stringify(scope)}`)
}

function readDocs(scope, botId) {
const dir = scopeDir(scope, botId)
if (!existsSync(dir)) return []
return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
try { return JSON.parse(readFileSync(join(dir, f), 'utf8'))} catch { return null}
}).filter(Boolean)
}

function addDocument({ scope = 'team', botId, name, content, format, source} = {}) {
if (typeof name!== 'string' || name.trim() === '') throw new Error('xyx knowledge: document name is required')
const dir = scopeDir(scope, botId)
mkdirSync(dir, { recursive: true})
const id = slugify(name)
const chunks = chunkDocument(name, content, format)
const doc = {
id, name: name.trim(), scope, botId: scope === 'bot'? botId: null,
format: format?? inferFormat(name, content),
source: source?? 'panel',
chunks,
chunkCount: chunks.length,
charCount: String(content).length,
updatedAt: new Date().toISOString(),
}
writeFileSync(join(dir, `${id}.json`), `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
return summarize(doc)
}

function summarize(doc) {
const { chunks,...rest} = doc
return {...rest, preview: chunks[0]?.text.slice(0, 120)?? ''}
}

function listDocuments({ scope, botId} = {}) {
if (scope) return readDocs(scope, botId).map(summarize)
const team = readDocs('team').map(summarize)
const bots = Object.keys(state.bots).flatMap((id) => {
try { return readDocs('bot', id).map(summarize)} catch { return []}
})
return [...team,...bots]
}

function getDocument({ scope = 'team', botId, docId} = {}) {
if (!DOC_ID_PATTERN.test(docId?? '')) throw new Error(`xyx knowledge: bad doc id: ${docId}`)
const file = join(scopeDir(scope, botId), `${docId}.json`)
if (!existsSync(file)) throw new Error(`xyx knowledge: unknown document: ${docId}`)
return JSON.parse(readFileSync(file, 'utf8'))
}

function removeDocument({ scope = 'team', botId, docId} = {}) {
const doc = getDocument({ scope, botId, docId})
rmSync(join(scopeDir(scope, botId), `${docId}.json`), { force: true})
return summarize(doc)
}

// BM25 over visible chunks: team docs + (only) the asking Bot's docs.
function search(query, { botId, limit = 4} = {}) {
const qTokens = [...new Set(tokenize(query))]
if (qTokens.length === 0) return []
const docs = [...readDocs('team')]
if (botId && state.bots[botId]) docs.push(...readDocs('bot', botId))
const corpus = []
for (const doc of docs) {
for (const chunk of doc.chunks) {
corpus.push({ doc, chunk, tokens: tokenize(`${doc.name} ${chunk.text}`)})
}
}
if (corpus.length === 0) return []
const avgLen = corpus.reduce((s, c) => s + c.tokens.length, 0) / corpus.length || 1
const df = new Map()
for (const c of corpus) for (const t of new Set(c.tokens)) df.set(t, (df.get(t)?? 0) + 1)
const N = corpus.length
const k1 = 1.5
const b = 0.75
const scored = []
for (const c of corpus) {
const tf = new Map()
for (const t of c.tokens) tf.set(t, (tf.get(t)?? 0) + 1)
let score = 0
for (const t of qTokens) {
const f = tf.get(t)?? 0
if (!f) continue
const idf = Math.log(1 + (N - (df.get(t)?? 0) + 0.5) / ((df.get(t)?? 0) + 0.5))
score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.tokens.length / avgLen))
}
if (score > 0) scored.push({ c, score})
}
scored.sort((a, b2) => b2.score - a.score)
return scored.slice(0, limit).map(({ c, score}) => ({
docId: c.doc.id,
docName: c.doc.name,
scope: c.doc.scope,
botId: c.doc.botId,
chunkIndex: c.chunk.index,
text: c.chunk.text,
score: Number(score.toFixed(3)),
citation: '【' + '来源：' + c.doc.name + '#' + c.chunk.index + '】',
}))
}

// Retrieval frame prepended to a Bot turn: hits + cite-or-say-unknown rule.
function frameFor(query, { botId, limit = 4} = {}) {
const hits = search(query, { botId, limit})
if (hits.length === 0) return ''
const lines = hits.map((h) => `${h.citation}\n${h.text}`)
return [
'[知识库检索] 以下是与本条消息相关的团队知识片段。回答涉及这些内容时以片段为准并在句末标注来源（如【来源：文件名#序号】）；片段里没有的不要编造，明确说知识库里没查到。',
...lines,
'[用户消息]',
].join('\n')
}

// 导购产品库打通：产品表灌成团队知识文档，客服 Bot 与 kf 导购共用。
function importCatalog(catalog, { scope = 'team', botId} = {}) {
if (!catalog ||!Array.isArray(catalog.products)) throw new Error('xyx knowledge: catalog needs products array')
const rows = catalog.products.map((p) => [
p.name,
p.price!== undefined? `价格${p.price}元`: '',
p.sizes? `尺码${p.sizes}`: '',
p.colors? `颜色${p.colors}`: '',
p.stock? `库存${p.stock}`: '',
p.note?? '',
].filter(Boolean).join(' | '))
const head = [
`# ${catalog.shopName?? '本店'}产品库${catalog.demo? '（演示数据）': ''}`,
catalog.activity? `活动：${catalog.activity}`: '',
catalog.policy? `政策：${catalog.policy}`: '',
catalog.sizeGuide? `尺码表：${catalog.sizeGuide}`: '',
].filter(Boolean).join('\n')
const doc = addDocument({
scope, botId,
name: `${catalog.shopName?? '本店'}-产品库.md`,
content: `${head}\n\n${rows.join('\n\n')}`,
format: 'markdown',
source: 'catalog',
})
// 价格护栏（0.5.0）：产品库价自动登记为锁定价（见 prices.js）。
if (typeof onImportCatalog === 'function') onImportCatalog(catalog)
return doc
}

return { addDocument, listDocuments, getDocument, removeDocument, search, frameFor, importCatalog}
}
