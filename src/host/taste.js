// 审美档案（0.20.1）：学 21st Taste 的方法自写实现——把品牌审美
// 规范存一次，设计/内容类岗位派活时自动带上，不用每次重说。
// 数据只存本地 state.json；注入时在对话框留一条可见提示，不黑箱。

import { randomUUID } from 'node:crypto'

// 会自动带审美档案的岗位（设计/内容类）。财务、供应链等非设计
// 岗位不注入，省 token 也不干扰判断类任务。
export const TASTE_ROLES = [
  'designer', // 小设 视觉设计
  'media-ops', // 小媒 自媒体运营
  'brand-strategy', // 小策 品牌策划
  'copywriter', // 小文 文案
  'ads', // 小投 投放
  'live-ops', // 小播 直播运营
]

// 预置示例模板：一键启用后就是自己的档案，随便改。模板本身不
// 自动生效——没启用前派活不带任何审美（空状态引导用户先选）。
export const TASTE_TEMPLATES = [
  {
    id: 'tpl-brand-brown-gold',
    name: '品牌套 · 深棕亮金（示例，可改）',
    primary: '深棕 #3B2A20',
    secondary: '白 #FFFFFF、亮金 #C9A227',
    fonts: '标题思源宋体，正文思源黑体',
    likes: '米白底、深棕大字、亮金点缀；信息密度高但层级清楚；标题与封面文字分开写',
    dislikes: '黑底荧光绿；大红书法标题加一排小金字；人物小、留白大；AI 场景图冒充实拍',
    reference: '对外材料主色系：深棕+白+亮金。封面用短钩子，标题另起角度。',
  },
  {
    id: 'tpl-xyx-purple',
    name: 'XYX 套 · 紫色深灰黑（示例，可改）',
    primary: '紫色 #7C6CF0',
    secondary: '深灰黑基底 #14111D、卡片 #1E1930',
    fonts: '系统黑体（PingFang / 微软雅黑），标题加粗',
    likes: '紫色单主色、深灰黑基底；8px 栅格、16px 间距；线性图标；文案精简不说废话',
    dislikes: '粉色主色；亮金配紫；emoji 当图标；一个页面多个主色抢戏',
    reference: 'XYX 工具界面定版标准，吉祥物奶油毛绒小精灵+紫色幸运星芽不改形象。',
  },
]

const FIELDS = ['name', 'primary', 'secondary', 'fonts', 'likes', 'dislikes', 'reference']
const MAX_LEN = 500

function clean(value) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_LEN) : ''
}

export function ensureTasteState(state) {
  if (!state.taste || typeof state.taste !== 'object') {
    state.taste = { profiles: [], activeId: null }
  }
  if (!Array.isArray(state.taste.profiles)) state.taste.profiles = []
  if (!state.taste.profiles.some((p) => p.id === state.taste.activeId)) {
    state.taste.activeId = null
  }
  return state.taste
}

export function createTasteService({ state, store }) {
  const taste = ensureTasteState(state)

  function snapshot() {
    return {
      profiles: taste.profiles.map((p) => ({ ...p })),
      activeId: taste.activeId,
      active: taste.profiles.find((p) => p.id === taste.activeId) ?? null,
      templates: TASTE_TEMPLATES.map((t) => ({ ...t })),
      roles: [...TASTE_ROLES],
    }
  }

  function save(def = {}) {
    const name = clean(def.name)
    if (!name) {
      throw new Error('审美档案要先起个名字，如「品牌套 · 深棕亮金」，再点保存。')
    }
    const fields = {}
    for (const f of FIELDS) fields[f] = clean(def[f])
    let profile = def.id ? taste.profiles.find((p) => p.id === def.id) : null
    if (def.id && !profile) {
      throw new Error(`找不到要改的审美档案（${def.id}），可能已被删除。刷新页面看最新列表。`)
    }
    if (profile) {
      Object.assign(profile, fields, { updatedAt: new Date().toISOString() })
    } else {
      profile = {
        id: `taste-${randomUUID().slice(0, 8)}`,
        ...fields,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }
      taste.profiles.push(profile)
    }
    // 第一套档案存下即生效，省一步；已有生效套时不抢。
    if (!taste.activeId) taste.activeId = profile.id
    store.save()
    return snapshot()
  }

  function remove(id) {
    const i = taste.profiles.findIndex((p) => p.id === id)
    if (i < 0) throw new Error(`找不到要删的审美档案（${id}），可能已被删除。刷新页面看最新列表。`)
    taste.profiles.splice(i, 1)
    if (taste.activeId === id) taste.activeId = taste.profiles[0]?.id ?? null
    store.save()
    return snapshot()
  }

  function setActive(id) {
    if (id !== null && id !== undefined && id !== ''
      && !taste.profiles.some((p) => p.id === id)) {
      throw new Error(`找不到要启用的审美档案（${id}）。刷新页面看最新列表。`)
    }
    taste.activeId = id || null
    store.save()
    return snapshot()
  }

  function enableTemplate(templateId) {
    const tpl = TASTE_TEMPLATES.find((t) => t.id === templateId)
    if (!tpl) throw new Error(`没有这个审美模板（${templateId}）。刷新页面看最新模板。`)
    // 同名模板已启用过就直接切过去，不重复堆档案。
    const existing = taste.profiles.find((p) => p.fromTemplate === templateId)
    if (existing) {
      taste.activeId = existing.id
      store.save()
      return snapshot()
    }
    const { id: _tplId, ...fields } = tpl
    const profile = {
      id: `taste-${randomUUID().slice(0, 8)}`,
      ...fields,
      fromTemplate: templateId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    taste.profiles.push(profile)
    taste.activeId = profile.id
    store.save()
    return snapshot()
  }

  function activeProfile() {
    return taste.profiles.find((p) => p.id === taste.activeId) ?? null
  }

  // 派活注入：设计/内容类岗位 + 有生效档案才返回注入块，否则 null。
  function injectionFor(bot) {
    if (!bot) return null
    const role = bot.role || bot.id
    if (!TASTE_ROLES.includes(role) && !TASTE_ROLES.includes(bot.id)) return null
    const profile = activeProfile()
    if (!profile) return null
    const lines = [`【审美档案 · ${profile.name}】本次产出请遵守这套审美规范：`]
    if (profile.primary) lines.push(`- 主色：${profile.primary}`)
    if (profile.secondary) lines.push(`- 辅色：${profile.secondary}`)
    if (profile.fonts) lines.push(`- 字体：${profile.fonts}`)
    if (profile.likes) lines.push(`- 喜欢：${profile.likes}`)
    if (profile.dislikes) lines.push(`- 不要：${profile.dislikes}`)
    if (profile.reference) lines.push(`- 参考说明：${profile.reference}`)
    lines.push('与任务要求冲突时，以任务要求为准，并在产出里说明哪处没按审美档案走、为什么。')
    return { profile: { ...profile }, text: lines.join('\n') }
  }

  return { snapshot, save, remove, setActive, enableTemplate, activeProfile, injectionFor }
}
