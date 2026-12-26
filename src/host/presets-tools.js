// Model-facing preset tools (S7): the conversational surface of the
// job presets and the first-run wizard. Two tools only —
//
//   team_preset_status      any roster member (or the user): which
//                           presets exist, which are installed, and
//                           where the wizard stands.
//   team_assemble_presets   Main Bot or user (asserted in the service
//                           layer): install every preset not yet in
//                           place. This is the tool the chief calls
//                           when the user answers the wizard's offer
//                           with 「建队」.
//
// There is deliberately no uninstall tool: removing a Bot is
// user-only in this plugin (see tools.js on deletion), and preset
// uninstall follows the same rule on the user-side surface.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { actorOfExec } from './permissions.js'

const PRESET_STATUS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    botId: { type: 'string' },
    name: { type: 'string' },
    roleLabel: { type: 'string' },
    permissionPreset: { type: 'string' },
    installed: { type: 'boolean' },
  },
}

export function createPresetTools(runtime) {
  const { state, presets, wizard } = runtime

  const statusTool = defineTool({
    name: 'team_preset_status',
    description:
      'Show the XYX Bot job presets (chief, private-domain ops, sales, support): which are installed on the roster, each one\'s permission preset, and the first-run wizard status (pending / complete / skipped). Any team member may call this.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          wizardStatus: { type: 'string' },
          presets: { type: 'array', items: PRESET_STATUS_SCHEMA },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text:
          `First-run wizard: ${value.wizardStatus}. Presets:\n` +
          value.presets.map((p) => `- ${p.id} (${p.name}, ${p.roleLabel}) — ${p.installed ? 'installed' : 'not installed'}, permission preset: ${p.permissionPreset}`).join('\n'),
      }],
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      if (actor.kind === 'unknown') {
        throw new Error('xyx-bot-team: permission denied: the calling session belongs to no Bot on the roster')
      }
      return {
        wizardStatus: wizard.status(),
        presets: presets.status().map((entry) => ({
          id: entry.preset.id,
          botId: entry.preset.botId,
          name: entry.preset.name,
          roleLabel: entry.preset.roleLabel,
          permissionPreset: entry.preset.permissionPreset,
          installed: entry.installed,
        })),
      }
    },
  })

  const assembleTool = defineTool({
    name: 'team_assemble_presets',
    description:
      'Install the XYX Bot job presets that are not on the roster yet (chief, private-domain ops, sales, support — support starts read-only). Restricted: only a Main Bot or the user may assemble the team, and the call is denied in code for anyone else. Already-installed or customized Bots are never overwritten; a pre-existing Bot that happens to hold a preset\'s id is reported as a conflict and left alone. Call this when the user agrees to build the team (e.g. answers 「建队」 to the first-run offer), then introduce each new member with the opening lines it returns.',
    parameters: {
      model: { type: 'string', description: 'Optional model route ("provider/model") to stamp on the Bots created by this call. Omit to leave them on the team default route.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          results: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                presetId: { type: 'string' },
                botId: { type: 'string' },
                status: { type: 'string' },
                note: { type: 'string' },
              },
            },
          },
          introductions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                botId: { type: 'string' },
                name: { type: 'string' },
                openingLine: { type: 'string' },
              },
            },
          },
        },
      },
      render: (args, value) => {
        const lines = value.results.map((r) => `- ${r.presetId} (${r.botId}): ${r.status}${r.note ? ` — ${r.note}` : ''}`)
        const intros = value.introductions.map((i) => `${i.name}：${i.openingLine}`)
        return [{
          type: 'text',
          text: 'Preset assembly:\n' + lines.join('\n') + (intros.length > 0 ? '\nNew members introduce themselves:\n' + intros.join('\n') : ''),
        }]
      },
    },
    async execute(args, exec) {
      const actor = actorOfExec(state, exec)
      const outcome = presets.assemble(actor, { model: args.model ?? undefined })
      return {
        results: outcome.results.map((r) => ({ presetId: r.presetId, botId: r.botId, status: r.status, note: r.note ?? '' })),
        introductions: outcome.introductions,
      }
    },
  })

  return [statusTool, assembleTool]
}

// Register the preset tools on the host's tools service. Returns a
// disposer that unregisters all of them, or null when the host
// context has no tools service (unit tests, tooling scripts).
export function registerPresetTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createPresetTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) {
    ctx.logger.info(`xyx-bot-team: registered ${disposers.length} preset tool(s)`)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
