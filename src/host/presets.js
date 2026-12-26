// Job presets (S7): the four ready-made Bots a fresh team starts from —
// the chief (Main Bot) plus three worker roles from the owner's own
// practice domains: private-domain operations, sales, customer support
// (read-only by default, as fixed back in S2). A preset is pure data
// (src/host/presets/*.json: name, role, self-written Chinese
// instructions, permission preset, model hint, opening line, one
// example task) plus this assembly service.
//
// Assembly is deliberately conservative, because the roster is user
// data, not installer scratch space:
//   - a Bot already carrying the preset's marker is left exactly as
//     it is ('present') — reinstalling never resets a customized Bot;
//   - the bootstrap chief created by ensureDefaultMain is 'adopted':
//     it gains the marker, and its instructions are upgraded to the
//     preset text only while they are still the untouched S2 default
//     (a customized chief keeps its own words);
//   - any other pre-existing Bot squatting on a preset's id is a
//     'conflict' — reported, never overwritten.
// Uninstall mirrors Bot deletion's discipline (user-only, in
// permissions.js): it removes only a pristine Bot that provably came
// from the preset, and leaves the Bot's files (workspace, memory) on
// disk as an archive — the same ruling room deletion uses for group
// memory. Example-task outputs live in each Bot's own workspace folder
// (<dataDir>/bots/<botId>), which assembly creates up front.

import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  attachPreset,
  createBot,
  deleteBot,
  getBot,
  getMainBots,
  updateBot,
  DEFAULT_MAIN_BOT,
} from './roster.js'
import {
  assertCanAssemblePresets,
  assertCanDeleteBot,
  isPermissionPreset,
} from './permissions.js'

const PRESETS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'presets')

// Assembly order matters: the chief goes first so a team assembled by
// a Main Bot always has its dispatcher in place before the workers.
export const PRESET_IDS = Object.freeze(['chief', 'siyu-ops', 'sales', 'support'])
// 0.3.0 扩展岗位库：可浏览、一键入队、自由组队勾选；首装向导与默认
// assemble 仍只装核心四岗，老团队不会被新预设打扰。
export const EXTRA_PRESET_IDS = Object.freeze([
  // 0.10.2 品牌策划单独设岗：自媒体前端，先策划再交小媒输出
  'brand-strategy',
  'live-ops', 'merchandising', 'finance', 'copywriter', 'media-ops', 'store-inspection',
  // 0.10.0 岗位审计补岗：设计/投放/数据/供应链（法务人事不单独设岗，归队长 Skill）
  'designer', 'ads', 'data', 'supply',
])
export const ALL_PRESET_IDS = Object.freeze([...PRESET_IDS, ...EXTRA_PRESET_IDS])

const cache = new Map()

function requireString(preset, field) {
  const value = preset[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`xyx-bot-team: preset ${preset.id ?? '?'} is missing a usable ${field}`)
  }
  return value
}

// Load and validate one preset file. The instructions ship as an array
// of paragraphs in JSON (one string per paragraph) and are joined into
// the single roster text here; a plain string is accepted too.
export function loadPreset(presetId) {
  if (cache.has(presetId)) return cache.get(presetId)
  if (!ALL_PRESET_IDS.includes(presetId)) {
    throw new Error(`xyx-bot-team: unknown preset: ${presetId}`)
  }
  const raw = JSON.parse(readFileSync(join(PRESETS_DIR, `${presetId}.json`), 'utf8'))
  const preset = { ...raw }
  if (preset.id !== presetId) {
    throw new Error(`xyx-bot-team: preset file ${presetId}.json declares id ${JSON.stringify(preset.id)}`)
  }
  requireString(preset, 'botId')
  requireString(preset, 'name')
  requireString(preset, 'role')
  requireString(preset, 'roleLabel')
  requireString(preset, 'openingLine')
  if (!isPermissionPreset(preset.permissionPreset)) {
    throw new Error(`xyx-bot-team: preset ${presetId} has unknown permission preset ${JSON.stringify(preset.permissionPreset)}`)
  }
  const paragraphs = Array.isArray(preset.instructions) ? preset.instructions : [preset.instructions]
  if (paragraphs.length === 0 || paragraphs.some((p) => typeof p !== 'string' || p.trim() === '')) {
    throw new Error(`xyx-bot-team: preset ${presetId} has unusable instructions`)
  }
  preset.instructions = paragraphs.join('\n')
  preset.isMain = preset.isMain === true
  preset.model = typeof preset.model === 'string' && preset.model.trim() !== '' ? preset.model : null
  if (preset.exampleTask !== null && preset.exampleTask !== undefined) {
    const task = preset.exampleTask
    for (const field of ['title', 'task', 'context', 'expected', 'outputFile']) {
      if (typeof task[field] !== 'string' || task[field].trim() === '') {
        throw new Error(`xyx-bot-team: preset ${presetId} example task is missing ${field}`)
      }
    }
  } else {
    preset.exampleTask = null
  }
  cache.set(presetId, preset)
  return preset
}

export function listPresets() {
  return PRESET_IDS.map((id) => loadPreset(id))
}

export function listAllPresets() {
  return ALL_PRESET_IDS.map((id) => loadPreset(id))
}

// The public summary of one preset: everything a status listing or a
// tool result needs, without the full instruction text.
export function presetSummary(preset) {
  return {
    id: preset.id,
    botId: preset.botId,
    name: preset.name,
    role: preset.role,
    roleLabel: preset.roleLabel,
    isMain: preset.isMain,
    permissionPreset: preset.permissionPreset,
    modelHint: preset.modelHint ?? '',
    openingLine: preset.openingLine,
    exampleTaskTitle: preset.exampleTask ? preset.exampleTask.title : null,
  }
}

// A preset Bot's working folder, under the plugin's data directory.
// Assembly creates it; the Bot's agents run with it as their cwd (see
// turns.js), and example-task outputs land here.
export function presetWorkspaceDir(dataDir, preset) {
  return join(dataDir, 'bots', preset.botId)
}

export function createPresetsService({ state, store }) {
  const dataDir = store.dir
  const save = () => store.save()

  function status(ids = PRESET_IDS) {
    return ids.map((id) => loadPreset(id)).map((preset) => {
      const bot = getBot(state, preset.botId)
      return {
        preset: presetSummary(preset),
        installed: Boolean(bot) && bot.presetId === preset.id,
        bot: bot ? { id: bot.id, name: bot.name, isMain: bot.isMain, permissionPreset: bot.permissionPreset } : null,
      }
    })
  }

  function catalogStatus() {
    return status(ALL_PRESET_IDS)
  }

  function installedCount() {
    return status().filter((entry) => entry.installed).length
  }

  // Install every preset that is not already in place. One pass,
  // per-preset outcomes, no partial rollback: a conflict on one id
  // never blocks the rest of the team. The actor gate is Main-or-user
  // (permissions.js); minting a Main Bot through assembly follows the
  // roster rule — user, or a team that has no Main Bot yet.
  function assemble(actor, options = {}) {
    assertCanAssemblePresets(state, actor)
    const results = []
    const introductions = []
    const wanted = Array.isArray(options.presetIds) && options.presetIds.length > 0
      ? options.presetIds
      : PRESET_IDS
    for (const preset of wanted.map((id) => loadPreset(id))) {
      const existing = getBot(state, preset.botId)
      if (existing && existing.presetId === preset.id) {
        results.push({ presetId: preset.id, botId: preset.botId, status: 'present' })
        continue
      }
      if (existing && preset.id === 'chief' && existing.isMain) {
        // Adoption: the bootstrap chief (or any Main Bot the user
        // already runs under the chief id) joins the preset system.
        // Its words are upgraded only while they are still the
        // untouched bootstrap default.
        let note = ''
        if (existing.instructions === DEFAULT_MAIN_BOT.instructions) {
          updateBot(state, existing.id, { instructions: preset.instructions })
          note = 'instructions upgraded to the preset text'
        } else if (existing.instructions !== preset.instructions) {
          note = 'existing instructions kept (customized)'
        }
        if (!existing.workspaceDir) {
          const dir = presetWorkspaceDir(dataDir, preset)
          mkdirSync(dir, { recursive: true })
          updateBot(state, existing.id, { workspaceDir: dir })
        }
        attachPreset(state, existing.id, preset.id)
        results.push({ presetId: preset.id, botId: preset.botId, status: 'adopted', note })
        introductions.push({ botId: preset.botId, name: existing.name, openingLine: preset.openingLine })
        continue
      }
      if (existing) {
        results.push({
          presetId: preset.id,
          botId: preset.botId,
          status: 'conflict',
          note: `a Bot with id ${preset.botId} already exists and was not installed from this preset; left untouched`,
        })
        continue
      }
      const workspaceDir = presetWorkspaceDir(dataDir, preset)
      mkdirSync(workspaceDir, { recursive: true })
      let isMain = false
      let note = ''
      if (preset.isMain) {
        if (actor.kind === 'user' || getMainBots(state).length === 0) {
          isMain = true
        } else {
          note = 'installed as a regular Bot because the team already has a Main Bot; the user can promote it'
        }
      }
      const bot = createBot(state, {
        id: preset.botId,
        name: preset.name,
        role: preset.role,
        instructions: preset.instructions,
        model: options.model ?? preset.model,
        workspaceDir,
        permissionPreset: preset.permissionPreset,
        presetId: preset.id,
        isMain,
      })
      results.push({ presetId: preset.id, botId: bot.id, status: 'created', note })
      introductions.push({ botId: bot.id, name: bot.name, openingLine: preset.openingLine })
    }
    save()
    return { results, introductions }
  }

  // Remove one preset Bot. User-only (same assertion as Bot
  // deletion), and only when the Bot provably came from this preset
  // and is still pristine — a customized Bot is the user's own data
  // and uninstall will not touch it. The workspace and memory files
  // stay on disk as an archive; reinstalling the preset later creates
  // a fresh roster entry over them.
  function uninstall(actor, presetId) {
    assertCanDeleteBot(state, actor)
    const preset = loadPreset(presetId)
    const bot = getBot(state, preset.botId)
    if (!bot) throw new Error(`xyx-bot-team: preset ${presetId} is not installed (no Bot ${preset.botId})`)
    if (bot.presetId !== preset.id) {
      throw new Error(`xyx-bot-team: Bot ${bot.id} was not installed from preset ${presetId}; refusing to uninstall`)
    }
    if (bot.isMain) {
      throw new Error(`xyx-bot-team: Bot ${bot.id} is a Main Bot; the chief preset cannot be uninstalled while it leads the team`)
    }
    if (bot.instructions !== preset.instructions || bot.name !== preset.name) {
      throw new Error(`xyx-bot-team: Bot ${bot.id} has been customized since install; refusing to uninstall (delete it as a regular Bot if you really mean it)`)
    }
    const deleted = deleteBot(state, bot.id)
    save()
    return { preset: presetSummary(preset), bot: { id: deleted.id, name: deleted.name }, archivedWorkspaceDir: presetWorkspaceDir(dataDir, preset) }
  }

  return { status, catalogStatus, installedCount, assemble, uninstall }
}
