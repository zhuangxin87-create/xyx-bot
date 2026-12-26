// 自由组队（0.3.0）：面板新建人物/项目时勾选岗位预设自由组合成队。
//
// 一次组队 = 选队长（预设或现有 Bot）+ 勾成员（预设和/或现有 Bot）
// + 群名 → 缺的预设一键入队（已改过的 Bot 永不覆盖，冲突只报告）
// → 建群、队长任管理员。项目模板把一套组队选择存下来复用：内置
// 一人公司 / 门店 / 直播间三套起步模板，用户自存模板落 state.projects
// （懒初始化，老 state 文件兼容）。

import { assertCanAssemblePresets } from './permissions.js'
import { loadPreset } from './presets.js'

export const BUILTIN_TEMPLATES = Object.freeze([
  {
    id: 'solo-company', name: '一人公司', builtin: true,
    description: '队长带品牌策划、私域、销售、客服、文案、自媒体、设计、数据，老板只做终审',
    leaderPresetId: 'chief',
    memberPresetIds: ['brand-strategy', 'siyu-ops', 'sales', 'support', 'copywriter', 'media-ops', 'designer', 'data'],
    roomName: '一人公司作战室',
  },
  {
    id: 'store', name: '门店', builtin: true,
    description: '队长带品牌策划、私域、销售、客服、巡检、财务、供应链，门店日常闭环',
    leaderPresetId: 'chief',
    memberPresetIds: ['brand-strategy', 'siyu-ops', 'sales', 'support', 'store-inspection', 'finance', 'supply'],
    roomName: '门店运营群',
  },
  {
    id: 'livestream', name: '直播间', builtin: true,
    description: '队长带品牌策划、直播运营、选品、文案、客服、销售、投放、供应链，策划先行播前播中播后一条线',
    leaderPresetId: 'chief',
    memberPresetIds: ['brand-strategy', 'live-ops', 'merchandising', 'copywriter', 'support', 'sales', 'ads', 'supply'],
    roomName: '直播间作战群',
  },
])

function projectsOf(state) {
  if (!state.projects || typeof state.projects !== 'object') state.projects = {}
  return state.projects
}

function slugRoomId(name) {
  const base = String(name ?? 'team').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return base || `team-${Date.now().toString(36)}`
}

export function createTeamsService({ state, store, presets, groups }) {
  const save = () => store.save()

  function listTemplates() {
    const saved = Object.values(projectsOf(state)).map((t) => ({ ...t, builtin: false }))
    return [...BUILTIN_TEMPLATES.map((t) => ({ ...t })), ...saved]
  }

  function saveTemplate(actor, def = {}) {
    assertCanAssemblePresets(state, actor)
    if (typeof def.name !== 'string' || def.name.trim() === '') {
      throw new Error('xyx teams: template name is required')
    }
    const id = def.id && /^[a-z0-9][a-z0-9-]*$/.test(def.id) ? def.id : slugRoomId(def.name)
    if (BUILTIN_TEMPLATES.some((t) => t.id === id)) {
      throw new Error(`xyx teams: template id ${id} is a builtin template; pick another id`)
    }
    const template = {
      id,
      name: def.name.trim(),
      description: def.description ?? '',
      leaderPresetId: def.leaderPresetId ?? null,
      leaderBotId: def.leaderBotId ?? null,
      memberPresetIds: [...(def.memberPresetIds ?? [])],
      memberBotIds: [...(def.memberBotIds ?? [])],
      roomName: def.roomName ?? def.name.trim(),
      updatedAt: new Date().toISOString(),
    }
    for (const pid of [template.leaderPresetId, ...template.memberPresetIds].filter(Boolean)) loadPreset(pid)
    projectsOf(state)[id] = template
    save()
    return { ...template, builtin: false }
  }

  function deleteTemplate(actor, templateId) {
    assertCanAssemblePresets(state, actor)
    if (BUILTIN_TEMPLATES.some((t) => t.id === templateId)) {
      throw new Error('xyx teams: builtin templates cannot be deleted')
    }
    const projects = projectsOf(state)
    if (!projects[templateId]) throw new Error(`xyx teams: unknown template: ${templateId}`)
    const removed = projects[templateId]
    delete projects[templateId]
    save()
    return removed
  }

  // 组队主动作。def: { templateId?, name?, roomId?, roomName?,
  // leaderPresetId?, leaderBotId?, memberPresetIds?, memberBotIds?, model? }
  function assembleTeam(actor, def = {}) {
    assertCanAssemblePresets(state, actor)
    let base = {}
    if (def.templateId) {
      base = listTemplates().find((t) => t.id === def.templateId)
      if (!base) throw new Error(`xyx teams: unknown template: ${def.templateId}`)
    }
    const pick = (key) => (def[key] !== undefined ? def[key] : base[key])
    const leaderPresetId = pick('leaderPresetId') ?? null
    const leaderBotId = pick('leaderBotId') ?? null
    const memberPresetIds = [...new Set(pick('memberPresetIds') ?? [])]
    const memberBotIds = [...new Set(pick('memberBotIds') ?? [])]
    if (!leaderPresetId && !leaderBotId) {
      throw new Error('xyx teams: pick a leader (leaderPresetId or leaderBotId)')
    }
    if (memberPresetIds.length === 0 && memberBotIds.length === 0) {
      throw new Error('xyx teams: pick at least one member')
    }
    // 缺的预设先入队（队长在前）；assemble 内部永不覆盖已改 Bot。
    const presetIds = [...new Set([leaderPresetId, ...memberPresetIds].filter(Boolean))]
    const assembled = presetIds.length > 0
      ? presets.assemble(actor, { presetIds, model: def.model })
      : { results: [], introductions: [] }
    const botIdOfPreset = (pid) => loadPreset(pid).botId
    const leaderId = leaderBotId ?? botIdOfPreset(leaderPresetId)
    if (!state.bots[leaderId]) {
      throw new Error(`xyx teams: leader bot ${leaderId} is not on the roster (preset conflict?)`)
    }
    const memberIds = [...new Set([
      leaderId,
      ...memberPresetIds.map(botIdOfPreset),
      ...memberBotIds,
    ])].filter((id) => state.bots[id])
    const missing = [...memberPresetIds.map(botIdOfPreset), ...memberBotIds]
      .filter((id) => !state.bots[id])
    const roomName = pick('roomName') ?? pick('name') ?? '项目群'
    let roomId = def.roomId ?? slugRoomId(roomName)
    if (state.rooms[roomId]) {
      let n = 2
      while (state.rooms[`${roomId}-${n}`]) n++
      roomId = `${roomId}-${n}`
    }
    const room = groups.createRoom(actor, {
      id: roomId, name: roomName, adminBotId: leaderId, memberBotIds: memberIds,
    })
    return {
      room,
      leaderBotId: leaderId,
      memberBotIds: memberIds,
      presetResults: assembled.results,
      introductions: assembled.introductions,
      missingBotIds: [...new Set(missing)],
    }
  }

  return { listTemplates, saveTemplate, deleteTemplate, assembleTeam }
}
