// 自媒体工作台（0.6.0）：别人可以在 XYX Bot 上打造自己的自媒体工作台。
//
// 按用户内容系统组织：选题研究 → 三层拆解 → 一题多拆发布 →
// 数据复盘回流。落到面板上是四件套：
// 1. 内容流水线看板：选题池 → 脚本 → 拍摄 → 剪辑 → 发布 → 复盘，
// 卡片点选/拖拽流转，每卡可派给 Bot（小媒选题、小文脚本、
// 小播直播、小运分发，阶段有默认推荐岗位）。
// 2. 账号矩阵：抖音/视频号/小红书/B站/YouTube/X/公众号账号卡，
// 粉丝数与更新状态手动登记（不抓平台数据、不编数）。
// 3. 发布日历：一周排期视图，卡片按 dueDate 落日历。
// 4. 数据复盘：发布后手动登记播放/点赞/评论/转发/转化，汇总
// 图表数据由面板渲染；复盘结论可一键回流成新选题卡。
// 模板：一人自媒体 / 直播带货 / 门店号三套起步模板，套用即生成
// 账号卡 + 示例选题卡（明示示例，可删）；用户可把当前工作台存成
// 自己的模板复用。全部数据落 state.studio（懒初始化，老 state 兼容），
// 本地持久，不联网。

import { STUDIO_SKILLS, skillById, skillCatalog, skillPrompt } from './skills.js'
import { promptLibraryMeta, searchPrompts as searchPromptLibrary } from './prompt-library.js'
import { topicByDay, topicLibrarySnapshot } from './content-system.js'

export const STUDIO_STAGES = Object.freeze([
{ id: 'idea', name: '选题池', hint: '选题研究 · 三层拆解', suggestPresetId: 'media-ops'},
{ id: 'script', name: '脚本', hint: '大纲先行 · 钩子前置', suggestPresetId: 'copywriter'},
{ id: 'shoot', name: '拍摄', hint: '真人出镜 · 真实录屏', suggestPresetId: 'media-ops'},
{ id: 'edit', name: '剪辑', hint: '字幕 · 节奏 · 安全区', suggestPresetId: 'copywriter'},
{ id: 'publish', name: '发布', hint: '一题多拆 · 多平台分发', suggestPresetId: 'siyu-ops'},
{ id: 'review', name: '复盘', hint: '数据登记 · 结论回流', suggestPresetId: 'media-ops'},
])

export const STUDIO_PLATFORMS = Object.freeze([
{ id: 'douyin', name: '抖音'},
{ id: 'shipinhao', name: '视频号'},
{ id: 'xiaohongshu', name: '小红书'},
{ id: 'bilibili', name: 'B站'},
{ id: 'youtube', name: 'YouTube'},
{ id: 'x', name: 'X'},
{ id: 'gongzhonghao', name: '公众号'},
{ id: 'kuaishou', name: '快手'},
])

const STAGE_IDS = new Set(STUDIO_STAGES.map((s) => s.id))
const PLATFORM_IDS = new Set(STUDIO_PLATFORMS.map((p) => p.id))
const METRIC_KEYS = ['views', 'likes', 'comments', 'shares', 'conversions']

export const BUILTIN_STUDIO_TEMPLATES = Object.freeze([
{
id: 'solo-media', name: '一人自媒体', builtin: true,
description: '一个人 + 一队 Bot：选题、脚本、分发、复盘全流水线',
accounts: [
{ platform: 'douyin', name: '我的抖音号'},
{ platform: 'xiaohongshu', name: '我的小红书'},
{ platform: 'shipinhao', name: '我的视频号'},
{ platform: 'gongzhonghao', name: '我的公众号'},
],
cards: [
{ title: '示例选题：我用 AI 团队做自媒体的一天', stage: 'idea', platforms: ['douyin', 'xiaohongshu']},
{ title: '示例：一条选题拆三个平台版本', stage: 'idea', platforms: ['douyin', 'shipinhao', 'gongzhonghao']},
{ title: '示例脚本：开头 15 秒钩子打磨', stage: 'script', platforms: ['douyin']},
],
},
{
id: 'livestream-commerce', name: '直播带货', builtin: true,
description: '直播间一条线：选品、话术、排期、复盘，小播小选小文小账配合',
accounts: [
{ platform: 'douyin', name: '直播抖音号'},
{ platform: 'shipinhao', name: '直播视频号'},
{ platform: 'kuaishou', name: '直播快手号'},
],
cards: [
{ title: '示例：本周直播排期与主推品', stage: 'idea', platforms: ['douyin']},
{ title: '示例：开场话术 + 逼单节奏脚本', stage: 'script', platforms: ['douyin', 'shipinhao']},
{ title: '示例：直播切片二创分发', stage: 'publish', platforms: ['douyin', 'xiaohongshu']},
],
},
{
id: 'store-account', name: '门店号', builtin: true,
description: '门店本地号：到店内容、团购、私域承接，小运小销小服配合',
accounts: [
{ platform: 'douyin', name: '门店抖音号'},
{ platform: 'shipinhao', name: '门店视频号'},
{ platform: 'xiaohongshu', name: '门店小红书'},
],
cards: [
{ title: '示例：门店日常一条（真实场景）', stage: 'idea', platforms: ['douyin', 'shipinhao']},
{ title: '示例：新品到店拍摄清单', stage: 'shoot', platforms: ['xiaohongshu']},
{ title: '示例：评论区问题收集 → 下条选题', stage: 'review', platforms: ['douyin']},
],
},
])

function studioOf(state) {
if (!state.studio || typeof state.studio!== 'object') {
state.studio = { cards: {}, accounts: {}, templates: {}, daily: {}, profile: null }
}
const s = state.studio
if (!s.cards || typeof s.cards!== 'object') s.cards = {}
if (!s.accounts || typeof s.accounts!== 'object') s.accounts = {}
if (!s.templates || typeof s.templates!== 'object') s.templates = {}
if (!s.daily || typeof s.daily!== 'object') s.daily = {}
for (const key of STUDIO_COLLECTIONS) {
if (!s[key] || typeof s[key] !== 'object') s[key] = {}
}
if (!s.funnel || typeof s.funnel !== 'object') s.funnel = null
return s
}

let seq = 0
function newId(prefix) {
seq += 1
return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`
}

function cleanPlatforms(list) {
const out = [...new Set(Array.isArray(list)? list: [])].filter((p) => PLATFORM_IDS.has(p))
return out
}

function cleanDate(value) {
if (value == null || value === '') return null
const text = String(value).slice(0, 10)
if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`xyx studio: 日期格式应为 YYYY-MM-DD，收到 ${value}`)
return text
}

function cleanMetrics(metrics = {}) {
const out = {}
for (const key of METRIC_KEYS) {
const n = Number(metrics?.[key])
out[key] = Number.isFinite(n) && n > 0? Math.round(n): 0
}
return out
}


// ---------- 0.7.0 一站式补全：十模块真功能 ----------
// 产出物（artifacts）：Bot 派活回复与手动产出全部落卡，可查看/复制/删除。
// 其余集合为各模块本地登记数据（手动登记，不编造）。
export const STUDIO_COLLECTIONS = Object.freeze([
'artifacts', 'fanSegments', 'talkScripts', 'followups',
'incomes', 'products', 'heating', 'inspirations', 'materials',
])

const COLLECTION_FIELDS = {
artifacts: ['kind', 'title', 'body', 'cardId', 'botId'],
fanSegments: ['name', 'size', 'note', 'action'],
talkScripts: ['scene', 'title', 'body'],
followups: ['name', 'platform', 'note', 'status', 'dueDate'],
incomes: ['date', 'source', 'amount', 'note'],
products: ['name', 'price', 'note', 'link'],
heating: ['title', 'platform', 'date', 'budget', 'done', 'note'],
inspirations: ['title', 'body', 'source'],
materials: ['title', 'body', 'source'],
}

// 派活任务 = Skill 注册表（0.8.0）：每个按钮一套完整 Skill，
// 提示词由 skills.js 拼装（问题/步骤/铁律/产出模板/验收清单）。
export const STUDIO_TASKS = Object.freeze(Object.fromEntries(
STUDIO_SKILLS.filter((sk) => sk.action === 'task').map((sk) => [sk.id, {
presetId: sk.presetId, title: sk.name, skillName: sk.name,
build: (p) => skillPrompt(sk.id, p ?? {}),
}]),
))

export function createStudioService({ state, store}) {
const save = () => store.save()
const studio = () => studioOf(state)

function cardOrThrow(cardId) {
const card = studio().cards[cardId]
if (!card) throw new Error(`xyx studio: unknown card: ${cardId}`)
return card
}

function snapshot() {
const s = studio()
const cards = Object.values(s.cards).sort((a, b) =>
(a.order - b.order) || String(a.createdAt).localeCompare(String(b.createdAt)))
return {
stages: STUDIO_STAGES.map((x) => ({...x})),
platforms: STUDIO_PLATFORMS.map((x) => ({...x})),
cards: cards.map((c) => ({...c, platforms: [...c.platforms], metrics: {...c.metrics}})),
accounts: Object.values(s.accounts).map((a) => ({...a})),
templates: listTemplates(),
summary: summarize(cards),
overview: overview(),
calendar: weekCalendar(),
collections: Object.fromEntries(STUDIO_COLLECTIONS.map((k) => [k,
Object.values(s[k]).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((x) => ({ ...x }))])),
funnel: funnelSummary(),
tasks: Object.entries(STUDIO_TASKS).map(([kind, t]) => ({ kind, presetId: t.presetId, title: t.title, skillName: t.skillName })),
skills: skillCatalog(),
// 提示词库只带元数据（总数/分类计数），全量条目走检索 API。
promptLibrary: promptLibraryMeta(),
// 90 天选题库（0.11.0）：六组分类 + 四维评分 + 发布看板口径。
topicLibrary: topicLibrarySnapshot(),
}
}

// 复盘汇总：只算登记过数据的卡，没登记的不编数。
function summarize(cards) {
const byStage = {}
for (const stage of STUDIO_STAGES) byStage[stage.id] = 0
const totals = cleanMetrics()
let measured = 0
for (const card of cards) {
byStage[card.stage] = (byStage[card.stage]?? 0) + 1
if (METRIC_KEYS.some((k) => card.metrics[k] > 0)) {
measured += 1
for (const k of METRIC_KEYS) totals[k] += card.metrics[k]
}
}
const top = [...cards]
.filter((c) => c.metrics.views > 0)
.sort((a, b) => b.metrics.views - a.metrics.views)
.slice(0, 5)
.map((c) => ({ id: c.id, title: c.title, views: c.metrics.views, likes: c.metrics.likes, conversions: c.metrics.conversions}))
return { byStage, totals, measuredCards: measured, totalCards: cards.length, topByViews: top}
}

function createCard(def = {}) {
const title = String(def.title?? '').trim()
if (!title) throw new Error('xyx studio: 卡片标题不能为空')
const stage = def.stage?? 'idea'
if (!STAGE_IDS.has(stage)) throw new Error(`xyx studio: unknown stage: ${stage}`)
const now = new Date().toISOString()
const siblings = Object.values(studio().cards).filter((c) => c.stage === stage)
const card = {
id: newId('card'),
title,
stage,
platforms: cleanPlatforms(def.platforms),
assigneeBotId: def.assigneeBotId?? null,
dueDate: cleanDate(def.dueDate),
notes: String(def.notes?? ''),
contentType: String(def.contentType?? ''),
track: String(def.track ?? ''), hookType: String(def.hookType ?? ''),
topicGroup: String(def.topicGroup ?? ''),
topicDay: Number.isFinite(Number(def.topicDay)) && def.topicDay != null && def.topicDay !== '' ? Number(def.topicDay) : null,
score: Number.isFinite(Number(def.score)) && def.score != null && def.score !== '' ? Number(def.score) : null,
scoreNote: String(def.scoreNote ?? ''),
scriptOutline: String(def.scriptOutline ?? ''), scriptBody: String(def.scriptBody ?? ''),
finalNote: String(def.finalNote ?? ''),
metrics: cleanMetrics(def.metrics),
reviewConclusion: String(def.reviewConclusion?? ''),
order: siblings.length? Math.max(...siblings.map((c) => c.order)) + 1: 0,
createdAt: now,
updatedAt: now,
publishedAt: stage === 'publish' || stage === 'review'? now: null,
}
studio().cards[card.id] = card
save()
return {...card}
}

function updateCard(cardId, patch = {}) {
const card = cardOrThrow(cardId)
if (patch.title!== undefined) {
const title = String(patch.title).trim()
if (!title) throw new Error('xyx studio: 卡片标题不能为空')
card.title = title
}
if (patch.platforms!== undefined) card.platforms = cleanPlatforms(patch.platforms)
if (patch.assigneeBotId!== undefined) card.assigneeBotId = patch.assigneeBotId || null
if (patch.dueDate!== undefined) card.dueDate = cleanDate(patch.dueDate)
if (patch.notes!== undefined) card.notes = String(patch.notes)
if (patch.contentType!== undefined) card.contentType = String(patch.contentType)
if (patch.metrics!== undefined) card.metrics = cleanMetrics({...card.metrics,...patch.metrics})
if (patch.reviewConclusion!== undefined) card.reviewConclusion = String(patch.reviewConclusion)
for (const k of ['track', 'hookType', 'scoreNote', 'scriptOutline', 'scriptBody', 'finalNote', 'topicGroup']) {
if (patch[k] !== undefined) card[k] = String(patch[k])
}
if (patch.score !== undefined) card.score = patch.score === null || patch.score === '' ? null : Number(patch.score)
if (patch.topicDay !== undefined) card.topicDay = patch.topicDay === null || patch.topicDay === '' ? null : Number(patch.topicDay)
card.updatedAt = new Date().toISOString()
save()
return {...card}
}

// 流转：拖拽落列或点选「下一步/退回」都走这里。order 可选（落点排序）。
function moveCard(cardId, stage, order) {
const card = cardOrThrow(cardId)
if (!STAGE_IDS.has(stage)) throw new Error(`xyx studio: unknown stage: ${stage}`)
card.stage = stage
if (Number.isFinite(order)) card.order = order
if ((stage === 'publish' || stage === 'review') &&!card.publishedAt) {
card.publishedAt = new Date().toISOString()
}
card.updatedAt = new Date().toISOString()
save()
return {...card}
}

function deleteCard(cardId) {
const card = cardOrThrow(cardId)
delete studio().cards[cardId]
save()
return {...card}
}

// 90 天选题库一键入选题池（0.11.0）：带组别/Day/预评分/公众号角度，
// 同 Day 已在池里不重复建（返回已有卡并标 duplicate）。
function addTopicCard(day) {
const topic = topicByDay(day)
if (!topic) throw new Error(`xyx studio: unknown topic day: ${day}`)
const existing = Object.values(studio().cards).find((c) => c.topicDay === topic.day)
if (existing) return { ...existing, duplicate: true }
const card = createCard({
title: topic.title, stage: 'idea', platforms: topic.platforms,
track: topic.groupName, topicGroup: topic.groupName, topicDay: topic.day,
score: topic.total,
scoreNote: `预评分 需求${topic.scores.demand}/钩子${topic.scores.hook}/成本${topic.scores.cost}/变现${topic.scores.money}（${topic.verdict}，待小媒复核）`,
notes: `${topic.gzhAngle}。候选未实测，动手前走 AI 工具实测 SOP 15 步；未实测标「演示/待实测」。`,
})
return { ...card, duplicate: false }
}

// 复盘回流：把复盘结论变成新选题卡，结论写进备注，来源可追溯。
function reviewToIdea(cardId) {
const card = cardOrThrow(cardId)
const conclusion = card.reviewConclusion.trim()
if (!conclusion) throw new Error('xyx studio: 先填写复盘结论，才能回流成选题')
return createCard({
title: `复盘回流：${conclusion.slice(0, 40)}`,
stage: 'idea',
platforms: card.platforms,
notes: `来自《${card.title}》复盘结论：${conclusion}`,
})
}

// 派活文本：面板点「派给 Bot」时拼好发给指定 Bot 的任务说明。
// 阶段决定活的类型，卡片信息全带上，Bot 不用再问背景。
function dispatchText(cardId) {
const card = cardOrThrow(cardId)
const stage = STUDIO_STAGES.find((s) => s.id === card.stage)
const platformNames = card.platforms
.map((id) => STUDIO_PLATFORMS.find((p) => p.id === id)?.name?? id)
.join('、') || '未定平台'
const lines = [
`${card.title}`,
`目标平台：${platformNames}`,
]
if (card.topicGroup || card.topicDay) lines.push(`90天选题库：${card.topicGroup || ''}${card.topicDay ? ` · Day${String(card.topicDay).padStart(2, '0')}` : ''}`)
if (card.dueDate) lines.push(`排期日期：${card.dueDate}`)
if (card.notes) lines.push(`备注：${card.notes}`)
const dispatchSkill = skillById('card-dispatch')
lines.push(`【${dispatchSkill.name} Skill】请按「${stage.name}」阶段交付（${stage.hint}），做完把产出和待确认项列清楚，不要编造数据。价格只引用锁定价，开头15秒抓人，标题封面分开。`)
return lines.join('\n')
}

function upsertAccount(def = {}) {
if (!PLATFORM_IDS.has(def.platform)) throw new Error(`xyx studio: unknown platform: ${def.platform}`)
const name = String(def.name?? '').trim()
if (!name) throw new Error('xyx studio: 账号名不能为空')
const s = studio()
const existing = def.id? s.accounts[def.id]: null
if (def.id &&!existing) throw new Error(`xyx studio: unknown account: ${def.id}`)
const account = existing?? { id: newId('acct'), createdAt: new Date().toISOString()}
account.platform = def.platform
account.name = name
const followers = Number(def.followers)
account.followers = Number.isFinite(followers) && followers > 0? Math.round(followers): (existing?.followers?? 0)
account.lastPostAt = def.lastPostAt!== undefined? cleanDate(def.lastPostAt): (existing?.lastPostAt?? null)
account.note = def.note!== undefined? String(def.note): (existing?.note?? '')
account.updatedAt = new Date().toISOString()
s.accounts[account.id] = account
save()
return {...account}
}

function deleteAccount(accountId) {
const s = studio()
const account = s.accounts[accountId]
if (!account) throw new Error(`xyx studio: unknown account: ${accountId}`)
delete s.accounts[accountId]
save()
return {...account}
}

function listTemplates() {
const saved = Object.values(studio().templates).map((t) => ({...t, builtin: false}))
return [...BUILTIN_STUDIO_TEMPLATES.map((t) => ({...t})),...saved]
}

// 把当前工作台存成自己的模板：账号矩阵 + 卡片骨架（标题/阶段/平台）。
function saveTemplate(def = {}) {
const name = String(def.name?? '').trim()
if (!name) throw new Error('xyx studio: 模板名不能为空')
const s = studio()
const template = {
id: newId('studio-tpl'),
name,
description: String(def.description?? ''),
accounts: Object.values(s.accounts).map((a) => ({ platform: a.platform, name: a.name})),
cards: Object.values(s.cards).map((c) => ({ title: c.title, stage: c.stage, platforms: [...c.platforms]})),
updatedAt: new Date().toISOString(),
}
s.templates[template.id] = template
save()
return {...template, builtin: false}
}

function deleteTemplate(templateId) {
if (BUILTIN_STUDIO_TEMPLATES.some((t) => t.id === templateId)) {
throw new Error('xyx studio: 内置模板不能删除')
}
const s = studio()
const template = s.templates[templateId]
if (!template) throw new Error(`xyx studio: unknown template: ${templateId}`)
delete s.templates[templateId]
save()
return {...template}
}

// 套用模板：生成账号卡与示例选题卡。已有的同平台同名账号不重复建，
// 卡片照单生成（示例明示，用户可删），不覆盖任何现有数据。
function applyTemplate(templateId) {
const template = listTemplates().find((t) => t.id === templateId)
if (!template) throw new Error(`xyx studio: unknown template: ${templateId}`)
const s = studio()
const createdAccounts = []
for (const def of template.accounts?? []) {
const dup = Object.values(s.accounts).some((a) => a.platform === def.platform && a.name === def.name)
if (!dup) createdAccounts.push(upsertAccount(def))
}
const createdCards = (template.cards?? []).map((def) => createCard(def))
return { template: { id: template.id, name: template.name}, createdAccounts, createdCards}
}

// 每日数据登记（手动）：一天一条。没登记的日子就是没有，
// 趋势图留空不补数。
function logDaily(def = {}) {
const date = cleanDate(def.date) ?? new Date().toISOString().slice(0, 10)
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0 }
const entry = {
date,
views: num(def.views), likes: num(def.likes),
newFollowers: num(def.newFollowers), interactions: num(def.interactions),
revenue: num(def.revenue),
updatedAt: new Date().toISOString(),
}
studio().daily[date] = entry
save()
return { ...entry }
}

// 粉丝画像 / 流量来源：用户从平台后台抄录登记，未登记返回 null，
// 面板显示「未登记」而不是编一组数。
function setProfile(def = {}) {
const pct = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null }
const group = (obj) => {
if (!obj || typeof obj !== 'object') return null
const out = {}
for (const [k, v] of Object.entries(obj)) { const p = pct(v); if (p !== null) out[String(k)] = p }
return Object.keys(out).length ? out : null
}
studio().profile = {
fansGender: group(def.fansGender),
fansAge: group(def.fansAge),
trafficSources: group(def.trafficSources),
updatedAt: new Date().toISOString(),
}
save()
return studio().profile
}

// 数据概览（学参考图信息架构，只算登记过的数据）：大数字卡
// （近7日合计+较上周环比）、7日趋势、热门内容类型、爆款TOP5、
// 创作效率、变现数据、运营建议（规则生成，依据真实登记）。
function overview(anchorDate) {
const s = studio()
const anchor = anchorDate ? cleanDate(anchorDate) : new Date().toISOString().slice(0, 10)
const dayMs = 86400000
const at = (offset) => new Date(Date.parse(`${anchor}T00:00:00Z`) + offset * dayMs).toISOString().slice(0, 10)
const sumRange = (from, to) => {
const acc = { views: 0, likes: 0, newFollowers: 0, interactions: 0, revenue: 0, loggedDays: 0 }
for (let i = from; i <= to; i += 1) {
const e = s.daily[at(i)]
if (!e) continue
acc.loggedDays += 1
for (const k of ['views', 'likes', 'newFollowers', 'interactions', 'revenue']) acc[k] += e[k]
}
return acc
}
const cur = sumRange(-6, 0)
const prev = sumRange(-13, -7)
const wow = (k) => (prev[k] > 0 ? Math.round(((cur[k] - prev[k]) / prev[k]) * 1000) / 10 : null)
const trend = []
for (let i = -6; i <= 0; i += 1) {
const date = at(i)
const e = s.daily[date]
trend.push({ date, views: e?.views ?? null, likes: e?.likes ?? null, newFollowers: e?.newFollowers ?? null, interactions: e?.interactions ?? null, revenue: e?.revenue ?? null })
}
const cards = Object.values(s.cards)
const typeViews = {}
let typedViews = 0
for (const c of cards) {
if (!c.contentType || c.metrics.views <= 0) continue
typeViews[c.contentType] = (typeViews[c.contentType] ?? 0) + c.metrics.views
typedViews += c.metrics.views
}
const contentTypes = Object.entries(typeViews)
.map(([name, views]) => ({ name, views, share: typedViews ? Math.round((views / typedViews) * 1000) / 10 : 0 }))
.sort((a, b) => b.views - a.views)
const weekAgo = at(-6)
const publishedThisWeek = cards.filter((c) => c.publishedAt && c.publishedAt.slice(0, 10) >= weekAgo).length
const suggestions = []
if (cur.loggedDays === 0) suggestions.push('先登记每日数据（阅读/点赞/新增粉丝），概览和趋势才会亮起来')
if (contentTypes.length) suggestions.push(`「${contentTypes[0].name}」是当前阅读最高的内容类型（占 ${contentTypes[0].share}%），可优先排期`)
const stuck = cards.filter((c) => c.stage === 'idea').length
if (stuck >= 5) suggestions.push(`选题池积压 ${stuck} 条，挑 2 条推进到脚本，别只囤选题`)
const noReview = cards.filter((c) => c.stage === 'publish').length
if (noReview) suggestions.push(`${noReview} 条已发布未复盘，登记数据并写结论回流选题池`)
if (wow('views') !== null && wow('views') < 0) suggestions.push('近7日阅读较上周下滑，复盘 TOP 内容的钩子与发布时间')
return {
anchorDate: anchor,
totals: {
views: { value: cur.views, wow: wow('views') },
likes: { value: cur.likes, wow: wow('likes') },
newFollowers: { value: cur.newFollowers, wow: wow('newFollowers') },
interactions: { value: cur.interactions, wow: wow('interactions') },
},
loggedDays: cur.loggedDays,
trend,
contentTypes,
top5: summarize(cards).topByViews,
efficiency: { publishedThisWeek, inPipeline: cards.filter((c) => !['publish', 'review'].includes(c.stage)).length },
monetization: { revenue7d: cur.revenue, wow: wow('revenue'), conversions: summarize(cards).totals.conversions },
profile: s.profile ?? null,
suggestions,
}
}

// 一周排期：给定周一日期（或任意日期自动对齐周一），返回 7 天格子。
function weekCalendar(anchorDate) {
const anchor = anchorDate? new Date(`${cleanDate(anchorDate)}T00:00:00Z`): new Date()
const day = anchor.getUTCDay() // 0=周日
const monday = new Date(anchor)
monday.setUTCDate(anchor.getUTCDate() - ((day + 6) % 7))
const cards = Object.values(studio().cards)
const days = []
for (let i = 0; i < 7; i += 1) {
const date = new Date(monday)
date.setUTCDate(monday.getUTCDate() + i)
const key = date.toISOString().slice(0, 10)
days.push({
date: key,
weekday: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][i],
cards: cards.filter((c) => c.dueDate === key)
.map((c) => ({ id: c.id, title: c.title, stage: c.stage, platforms: [...c.platforms]})),
})
}
return { weekStart: days[0].date, days}
}

// 通用集合登记（粉丝分层/话术/跟进/收入/货架/加热/灵感/素材/产出物）
function upsertItem(collection, def = {}) {
if (!STUDIO_COLLECTIONS.includes(collection)) throw new Error(`xyx studio: unknown collection: ${collection}`)
const s = studio()
const existing = def.id ? s[collection][def.id] : null
if (def.id && !existing) throw new Error(`xyx studio: unknown item: ${def.id}`)
const item = existing ?? { id: newId(collection.slice(0, 4)), createdAt: new Date().toISOString() }
for (const field of COLLECTION_FIELDS[collection]) {
if (def[field] === undefined) continue
if (['amount', 'price', 'budget', 'size'].includes(field)) {
const n = Number(def[field]); item[field] = Number.isFinite(n) ? n : 0
} else if (field === 'done') item[field] = Boolean(def[field])
else if (field === 'date' || field === 'dueDate') item[field] = cleanDate(def[field])
else item[field] = String(def[field])
}
if (collection === 'artifacts' && !String(item.title ?? '').trim()) throw new Error('xyx studio: 产出物标题不能为空')
item.updatedAt = new Date().toISOString()
s[collection][item.id] = item
save()
return { ...item }
}

function deleteItem(collection, itemId) {
if (!STUDIO_COLLECTIONS.includes(collection)) throw new Error(`xyx studio: unknown collection: ${collection}`)
const s = studio()
const item = s[collection][itemId]
if (!item) throw new Error(`xyx studio: unknown item: ${itemId}`)
delete s[collection][itemId]
save()
return { ...item }
}

function addArtifact(def = {}) {
return upsertItem('artifacts', { kind: 'note', ...def })
}

// 转化漏斗：手动登记四级数，转化率代码算，没登记不编。
function setFunnel(def = {}) {
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0 }
studio().funnel = {
exposures: num(def.exposures), clicks: num(def.clicks),
orders: num(def.orders), revenue: num(def.revenue),
updatedAt: new Date().toISOString(),
}
save()
return funnelSummary()
}

function funnelSummary() {
const f = studio().funnel
const incomes = Object.values(studio().incomes)
const incomeTotal = incomes.reduce((a, x) => a + (Number(x.amount) || 0), 0)
const bySource = {}
for (const x of incomes) bySource[x.source || '未分类'] = (bySource[x.source || '未分类'] ?? 0) + (Number(x.amount) || 0)
const rate = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null)
return {
registered: Boolean(f),
exposures: f?.exposures ?? 0, clicks: f?.clicks ?? 0,
orders: f?.orders ?? 0, revenue: f?.revenue ?? 0,
clickRate: f ? rate(f.clicks, f.exposures) : null,
orderRate: f ? rate(f.orders, f.clicks) : null,
incomeTotal, incomeBySource: bySource,
}
}

// 派活提示词拼装（面板选模块动作 -> 这里拼 -> talk API -> 回复落产出物）
function taskPrompt(kind, params = {}) {
const task = STUDIO_TASKS[kind]
if (!task) throw new Error(`xyx studio: unknown task kind: ${kind}`)
return { kind, presetId: task.presetId, title: task.title, skillName: task.skillName, prompt: task.build(params ?? {}) }
}


// 视频提示词库检索（0.9.0）：{ q, category, limit } -> { total, results }
function searchPrompts(params = {}) {
return searchPromptLibrary(params ?? {})
}

return {
snapshot, searchPrompts, createCard, updateCard, moveCard, deleteCard, addTopicCard,
reviewToIdea, dispatchText,
upsertAccount, deleteAccount,
listTemplates, saveTemplate, deleteTemplate, applyTemplate,
weekCalendar, logDaily, setProfile, overview,
upsertItem, deleteItem, addArtifact, setFunnel, funnelSummary, taskPrompt,
}
}
