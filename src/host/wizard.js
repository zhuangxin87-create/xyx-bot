// First-run wizard (S7): how a brand-new team gets from "only the
// bootstrap chief exists" to a working crew, conversationally — the
// chief offers once, the user says one word (「建队」), the chief
// assembles the preset team. The plan's own real-machine script
// (section 4.6, step 2) is exactly this exchange, so the wizard is a
// state machine plus one prompt section, not a separate UI:
//
// - status is derived, not stored opinion: 'complete' when every
// preset reports installed, 'skipped' when the user dismissed the
// wizard on the user-side surface, 'pending' otherwise. If a
// preset Bot is later uninstalled the wizard goes back to
// 'pending' on its own — the roster is the truth.
// - while pending, the chief's root session carries one extra
// system-prompt section (order 120, after memory and handoffs)
// holding the offer text, rendered once at session setup under
// the same freeze discipline as the S4/S6 sections: a team
// assembled mid-session does not rewrite a running prompt, and
// the offer simply stops appearing in new sessions.
// - handleCue is the deterministic, model-free recognizer for the
// two answers that matter, for surfaces that want to wire the
// words straight to the actions.
//
// There is deliberately no "skip" tool: declining in conversation
// just means the assemble tool is never called, and the persistent
// skip lives on the user-side surface (index.js), where the actor is
// the user by construction.

import { loadPreset} from './presets.js'

export const WIZARD_SECTION_NAME = 'xyx-bot-team:wizard'
export const WIZARD_SECTION_ORDER = 120

// The wizard record is lazily initialized so state files written
// before S7 (which have no wizard field) keep loading — the same
// compat pattern handoffs used in S6.
export function wizardRecord(state) {
if (!state.wizard || typeof state.wizard!== 'object') {
state.wizard = { status: 'pending', skippedAt: null, updatedAt: null}
}
return state.wizard
}

const ASSEMBLE_CUES = ['建队', '组建团队', '把团队建起来', '现在建队']
const SKIP_CUES = ['先不用', '暂时不用', '跳过', '以后再说', '先不建']

// Recognize the user's answer to the wizard offer in plain text.
// Returns 'assemble', 'skip', or null (not wizard business). Skip
// cues are checked first: "先不用建队" contains an assemble cue but
// means the opposite.
export function handleCue(text) {
if (typeof text!== 'string') return null
const trimmed = text.trim()
if (trimmed === '') return null
if (SKIP_CUES.some((cue) => trimmed.includes(cue))) return 'skip'
if (ASSEMBLE_CUES.some((cue) => trimmed.includes(cue))) return 'assemble'
return null
}

export function createWizardService({ state, store, presets}) {
const save = () => store.save()

function status() {
const record = wizardRecord(state)
if (record.status === 'skipped') return 'skipped'
if (presets.status().every((entry) => entry.installed)) return 'complete'
return 'pending'
}

// The offer the chief opens with. While nothing is installed it is
// the chief preset's own opening line; with a partial team it names
// who is still missing, so a resumed wizard never offers to rebuild
// Bots that already exist.
function offerText() {
const entries = presets.status()
const missing = entries.filter((entry) =>!entry.installed && entry.preset.id!== 'chief')
if (missing.length === 0) return ''
const chief = loadPreset('chief')
const roleTotal = entries.filter((entry) => entry.preset.id !== 'chief').length
if (missing.length === roleTotal) {
return chief.openingLine
}
const names = missing.map((entry) => entry.preset.roleLabel + '「' + entry.preset.name + '」').join('、')
return chief.openingLine + '\n（还没入队的预设队员：' + names + '。用户答应后调用 team_assemble_presets 一次补齐。）'
}

// The chief's wizard prompt section, or null when the wizard has
// nothing to say (not a Main Bot, or no longer pending). Called by
// turns.js at session setup; the result is frozen for the session.
function sectionTextFor(bot) {
if (!bot ||!bot.isMain) return null
if (status()!== 'pending') return null
const offer = offerText()
if (offer === '') return null
return (
'【' + '首装向导' + '】' + '团队还没有组建完整，这是你上任后的第一件事。\n' +
offer + '\n' +
'口径：只提这一次，用户答应（比如说「建队」）就调用 team_assemble_presets 装配，装配完把每位新队员的开场白转述给用户，并提一句可以接着跑示例任务；用户说先不用，就顺着聊别的，不要反复提。团队组建完成后不要再主动提起建队。'
)
}

// The user-side dismissal: sticky until the team is complete.
function skip(actor) {
if (actor?.kind!== 'user') {
throw new Error('xyx-bot-team: only the user can dismiss the first-run wizard')
}
const record = wizardRecord(state)
record.status = 'skipped'
record.skippedAt = new Date().toISOString()
record.updatedAt = record.skippedAt
save()
return status()
}

// Undo a dismissal (user-side), e.g. from a settings toggle.
function resume(actor) {
if (actor?.kind!== 'user') {
throw new Error('xyx-bot-team: only the user can resume the first-run wizard')
}
const record = wizardRecord(state)
record.status = 'pending'
record.skippedAt = null
record.updatedAt = new Date().toISOString()
save()
return status()
}

return { status, offerText, sectionTextFor, skip, resume, handleCue}
}
