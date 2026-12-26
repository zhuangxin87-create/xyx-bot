// Resident conversation: the layer that turns a roster entry into a Bot
// you can actually talk to, turn after turn, without it forgetting who it
// is. Each Bot gets one root session in the host's session store; the
// Bot's instructions ride into every request as a system-prompt section
// registered in that Bot agent's own scope, and the Bot's model route and
// workspace folder come from its roster entry. Conversation history is
// whatever the host session log holds — this module keeps no shadow copy,
// so a rotated or compacted session still resolves back to the same Bot
// through resolve.js.
//
// S5 adds room sessions: inside a group room each member Bot speaks
// through its own per-room session (bot.roomSessions[roomId]), never
// through its root session, so group talk and private talk stay separate
// conversations with separate frozen memory. A room session's agent gets
// one extra section — the room context (who is in the room, who runs it)
// — and its frozen memory section includes that room's group notes (see
// the ruling in memory.js). Its working folder is the room's shared
// folder, so members literally work out of the same directory.
//
// Driving goes through the host's agent registry / agent loop (the same
// driver the host UI uses). When the host exposes no conversation
// services — unit tests, tooling scripts — createTurns returns null and
// the rest of the plugin is unaffected, mirroring how roster tools behave
// when no tools service is present.

import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { getBot, getRoom } from './roster.js'
import { bindRoomSession, bindRootSession } from './resolve.js'
import { WIZARD_SECTION_NAME, WIZARD_SECTION_ORDER } from './wizard.js'
import { providerById } from './models.js'

export const INSTRUCTIONS_SECTION_NAME = 'xyx-bot-team:instructions'
export const INSTRUCTIONS_SECTION_ORDER = 100

// The room context section (S5) sits between the instructions and the
// frozen memory: identity first, then where the Bot is speaking, then
// what it remembers.
export const ROOM_SECTION_NAME = 'xyx-bot-team:room'
export const ROOM_SECTION_ORDER = 105

// The frozen memory section (S4) rides right after the instructions: it
// is rendered once per session by memory.js and then held byte-stable,
// so mid-session remembers never mutate a running prompt.
export const MEMORY_SECTION_NAME = 'xyx-bot-team:memory'
export const MEMORY_SECTION_ORDER = 110

// The frozen handoff section (S6) rides right after memory: the Bot's
// open handoffs in this session's scope, rendered once by handoffs.js
// at session setup and held stable, under the same freeze discipline.
export const HANDOFFS_SECTION_NAME = 'xyx-bot-team:handoffs'
export const HANDOFFS_SECTION_ORDER = 115

// One Bot, one root session, forever. The id is deterministic so a Bot's
// chat can be found again after a restart without scanning the store; the
// binding itself is what resolve.js trusts, this is only the minting rule.
export function mintRootSessionId(botId) {
  return `xyx-${botId}-root`
}

// One Bot, one session per room it belongs to. Deterministic for the
// same reason as the root id.
export function mintRoomSessionId(botId, roomId) {
  return `xyx-${botId}-room-${roomId}`
}

// The room's shared working folder, under the plugin's data directory.
// Members' room agents run with this as their cwd (see createTurns), so
// files one member produces in the room are on disk for the others.
export function roomFolderPath(dataDir, roomId) {
  return join(dataDir, 'rooms', roomId)
}

// A Bot's model route. The roster stores a single free-form `model`
// string; two spellings are accepted: "provider/model" or a bare model id
// (which falls back to the runtime's configured provider). Returns null
// when nothing anywhere names a route — driving such a Bot is refused
// with a clear error rather than silently using a wrong model.
export function parseModelSelection(bot, fallback = {}) {
  const raw = typeof bot?.model === 'string' ? bot.model.trim() : ''
  if (raw) {
    const slash = raw.indexOf('/')
    if (slash > 0) return { provider: raw.slice(0, slash), model: raw.slice(slash + 1) }
    if (fallback.provider) return { provider: fallback.provider, model: raw }
    return null
  }
  if (fallback.provider && fallback.model) {
    return { provider: fallback.provider, model: fallback.model }
  }
  return null
}

// The Bot's identity + instructions as one system-prompt section. The
// framing lines are this plugin's own wording; the instructions body is
// the roster's text, carried verbatim. interpolate is off so a Bot whose
// instructions happen to contain {{placeholders}} keeps them literal.
export function buildInstructionsSection(bot) {
  const role = bot.role && bot.role.trim() !== '' ? bot.role : '队员'
  const body = bot.instructions && bot.instructions.trim() !== ''
    ? bot.instructions
    : '（暂无专门指令，先听从总管与用户的安排。）'
  return {
    name: INSTRUCTIONS_SECTION_NAME,
    order: INSTRUCTIONS_SECTION_ORDER,
    interpolate: false,
    text:
      `你是「${bot.name}」，幸运鑫 Bot 团的成员，岗位标识：${role}，团队内 id：${bot.id}。\n` +
      `以下是你的岗位指令，长期有效，每一轮对话都按它行事：\n${body}`,
  }
}

// The room context section for a member's room session: which room this
// is, who runs it, who else is in it, and the house rules for speaking
// in a group. Wording is this plugin's own.
export function buildRoomSection(bot, room, state) {
  const admin = state.bots[room.adminBotId]
  const memberLine = room.memberBotIds
    .map((id) => state.bots[id])
    .filter(Boolean)
    .map((member) => `${member.name}（${member.id}${member.id === room.adminBotId ? '，管理员' : ''}）`)
    .join('、')
  return {
    name: ROOM_SECTION_NAME,
    order: ROOM_SECTION_ORDER,
    interpolate: false,
    text:
      `你现在在群聊「${room.name || room.id}」里（群 id：${room.id}），以「${bot.name}」的身份发言，你说的话全群都看得见。\n` +
      `本群管理员：${admin ? `${admin.name}（${admin.id}）` : room.adminBotId}。管理员负责拆活、派活与验收；被派到活时先确认收到，做完把结果回报到群里，不要只回一句「好的」。\n` +
      `群成员：${memberLine}。\n` +
      `发言口径：面向全群，先说结论再说细节；不确定的事标明不确定；不要替其他成员发言，也不要把别的群或私聊里的内容带进这个群。`,
  }
}

// Plain text of a message: its text blocks joined in order. Non-text
// blocks (tool calls, images) contribute nothing here.
export function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

// The model-visible conversation of a session, oldest first, read off the
// event log. Only user and assistant message events carry conversation
// text; everything else in the log is bookkeeping.
export function sessionMessages(session) {
  if (!session || typeof session.snapshotEvents !== 'function') return []
  const out = []
  for (const event of session.snapshotEvents()) {
    if (event.type === 'user/message') {
      out.push({ role: 'user', text: messageText(event.data), seq: event.seq })
    } else if (event.type === 'assistant/message') {
      out.push({ role: 'assistant', text: messageText(event.data?.message), seq: event.seq })
    }
  }
  return out
}

export function createTurns(ctx, runtime, config = {}) {
  const { state, store } = runtime
  const hasRegistry = typeof ctx?.agents?.create === 'function'
  const hasLoop = typeof ctx?.agentLoop?.create === 'function'
  if (!hasRegistry && !hasLoop) return null

  const live = new Map()
  const roomKey = (botId, roomId) => `${botId}@${roomId}`

  // Build one live agent entry for (bot, session). registerSections is
  // given the session's system-prompt handle and registers every section
  // that belongs to this session kind (root vs room).
  // 宿主默认模型（0.10.3 实跑修复）：预设 Bot 的 model 为 null、插件
  // 配置也没写 turns 路由时，旧版直接抛 "has no model route"，工作台
  // 每个按钮都跑不出结果。改走宿主的 agentDefaultModel 服务（用户在
  // DSH 设置里选的那个模型），经 ctx.reflect 查找、不声明 inject，
  // 无此服务的 profile 不受影响。
  function hostDefaultSelection() {
    try {
      const svc = typeof ctx?.reflect?.get === 'function'
        ? ctx.reflect.get('agentDefaultModel', false)
        : ctx?.agentDefaultModel
      const sel = svc?.currentSelection?.()
      if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model }
    } catch { /* 服务不在就当没有，继续走下面的兜底 */ }
    return null
  }

  async function buildEntry(botId, sessionId, meta, registerSections, forceDefault = false) {
    const bot = getBot(state, botId)
    let selection = forceDefault ? hostDefaultSelection()
      : parseModelSelection(bot, config) ?? hostDefaultSelection()
    // 多模型回退（0.14.0）：选了 GPT/Gemini 但本地没填 Key 时不硬闯，
    // 直接回退宿主默认（DeepSeek），派活不断。
    if (!forceDefault && selection && selection.provider !== 'deepseek') {
      const prov = providerById(selection.provider)
      if (prov?.envKey && !process.env[prov.envKey]?.trim()) {
        selection = hostDefaultSelection()
      }
    }
    // 仍无路由时不拒绝：agentOptions 不带 provider/model 交给宿主，
    // 宿主入口会套自己的默认模型；真套不上，create 会报错，下面翻成
    // 用户看得懂的话。
    const agentOptions = selection ? { provider: selection.provider, model: selection.model } : {}
    if (Number.isFinite(config.maxTokens)) agentOptions.maxTokens = config.maxTokens
    const setup = (agentCtx) => {
      registerSections(agentCtx?.systemPrompt)
    }

    let entry = null
    let createError = null
    if (hasRegistry) {
      try {
        const handle = await ctx.agents.create({ sessionId, meta, agentOptions, setup })
        const agent = handle?.agent
        if (agent && typeof agent.send === 'function' && typeof agent.whenIdle === 'function') {
          entry = { botId, sessionId, agent, handle, sectionDisposer: null }
        } else if (handle) {
          // The registry handed back a bare agent without the driver's
          // surface; release it and fall through to the loop's own create.
          await handle.dispose().catch(() => {})
        }
      } catch (err) { createError = err }
    }
    if (!entry && hasLoop) {
      let agent
      try {
        agent = await ctx.agentLoop.create(sessionId, agentOptions, meta)
      } catch (err) {
        throw new Error(
          `「${bot.name}」启动失败：${String(err?.message ?? err)}。`
          + '多半是模型没配好——去 DSH 设置 → Models 确认已填 API Key 并选了默认模型，再回来点执行。',
        )
      }
      let sectionDisposer = null
      if (typeof agent?.ctx?.systemPrompt?.section === 'function') {
        const disposers = []
        const trackingPrompt = {
          section: (def) => {
            const dispose = agent.ctx.systemPrompt.section(def)
            disposers.push(dispose)
            return dispose
          },
        }
        registerSections(trackingPrompt)
        sectionDisposer = () => {
          for (const dispose of disposers.splice(0)) {
            try { dispose() } catch { /* already gone */ }
          }
        }
      }
      entry = { botId, sessionId, agent, handle: null, sectionDisposer }
    }
    if (!entry && !forceDefault && selection && selection.provider !== 'deepseek') {
      // 外部供应商在宿主里没配好/建 agent 失败：回退宿主默认再试一次。
      return buildEntry(botId, sessionId, meta, registerSections, true)
    }
    if (!entry) {
      throw new Error(
        `「${bot.name}」启动失败：${createError ? String(createError.message ?? createError) : '宿主没有可用的对话驱动'}。`
        + '去 DSH 设置 → Models 确认已填 API Key 并选了默认模型，再回来点执行。',
      )
    }
    return entry
  }

  function sectionRegistrar(bot, sessionId, room) {
    return (systemPrompt) => {
      if (typeof systemPrompt?.section !== 'function') return null
      systemPrompt.section(buildInstructionsSection(bot))
      if (room) systemPrompt.section(buildRoomSection(bot, room, state))
      if (runtime.memory) {
        const snapshot = runtime.memory.frozenSectionFor(sessionId, bot.id, room ? room.id : null)
        if (snapshot && snapshot.text.trim() !== '') {
          systemPrompt.section({
            name: MEMORY_SECTION_NAME,
            order: MEMORY_SECTION_ORDER,
            interpolate: false,
            text: snapshot.text,
          })
        }
      }
      if (runtime.handoffs) {
        const snapshot = runtime.handoffs.frozenSectionFor(sessionId, bot.id, room ? room.id : null)
        if (snapshot && snapshot.text.trim() !== '') {
          systemPrompt.section({
            name: HANDOFFS_SECTION_NAME,
            order: HANDOFFS_SECTION_ORDER,
            interpolate: false,
            text: snapshot.text,
          })
        }
      }
      if (runtime.wizard && !room && bot.isMain) {
        // The first-run wizard (S7) speaks only to a Main Bot's root
        // session, and only while the team is incomplete. Like the
        // sections above it is rendered once at session setup: a team
        // assembled mid-session does not rewrite a running prompt.
        const text = runtime.wizard.sectionTextFor(bot)
        if (text && text.trim() !== '') {
          systemPrompt.section({
            name: WIZARD_SECTION_NAME,
            order: WIZARD_SECTION_ORDER,
            interpolate: false,
            text,
          })
        }
      }
      return null
    }
  }

  async function ensureAgent(botId) {
    const bot = getBot(state, botId)
    if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
    const existing = live.get(botId)
    if (existing) return existing

    let sessionId = bot.rootSessionId
    if (!sessionId) {
      sessionId = mintRootSessionId(botId)
      bindRootSession(state, botId, sessionId)
      store.save()
    }
    const meta = bot.workspaceDir && isAbsolute(bot.workspaceDir) ? { cwd: bot.workspaceDir } : undefined
    const entry = await buildEntry(botId, sessionId, meta, sectionRegistrar(bot, sessionId, null))
    live.set(botId, entry)
    return entry
  }

  async function ensureRoomAgent(botId, roomId) {
    const bot = getBot(state, botId)
    if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
    const room = getRoom(state, roomId)
    if (!room) throw new Error(`xyx-bot-team: unknown room: ${roomId}`)
    if (!room.memberBotIds.includes(botId)) {
      throw new Error(`xyx-bot-team: bot ${botId} is not a member of room ${roomId}; it has no session there`)
    }
    const key = roomKey(botId, roomId)
    const existing = live.get(key)
    if (existing) return existing

    let sessionId = bot.roomSessions[roomId]
    if (!sessionId) {
      sessionId = mintRoomSessionId(botId, roomId)
      bindRoomSession(state, botId, roomId, sessionId)
      store.save()
    }
    const folder = roomFolderPath(store.dir, roomId)
    mkdirSync(folder, { recursive: true })
    const entry = await buildEntry(botId, sessionId, { cwd: folder }, sectionRegistrar(bot, sessionId, room))
    live.set(key, entry)
    return entry
  }

  async function runTurn(entry, botId, text, label) {
    // 忙闲打点（0.5.0）：面板据此显示干活中/空闲与正在干什么。
    runtime.presence?.begin(botId, text)
    try {
      return await runTurnInner(entry, botId, text, label)
    } finally {
      runtime.presence?.end(botId)
    }
  }

  async function runTurnInner(entry, botId, text, label) {
    // 价格护栏提示层（0.5.0）：涉及价格/话术先注入锁定价与铁律。
    if (runtime.prices) {
      const priceFrame = runtime.prices.frameFor(text)
      if (priceFrame) text = `${priceFrame}\n${text}`
    }
    // 知识库检索注入（0.3.0）：每轮按本条消息检索团队库+该 Bot 私库，
    // 命中才注入并要求标注来源；无命中原文发送，不烧 token。
    if (runtime.knowledge) {
      const frame = runtime.knowledge.frameFor(text, { botId })
      if (frame) text = `${frame}\n${text}`
    }
    const session = entry.agent.session
    if (!session) {
      throw new Error(`xyx-bot-team: agent for bot ${botId} exposes no session to read replies from`)
    }
    const before = sessionMessages(session).filter((m) => m.role === 'assistant').length
    entry.agent.send(
      createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
      'next-turn',
      true,
    )
    await entry.agent.whenIdle()
    const messages = sessionMessages(session)
    const assistants = messages.filter((m) => m.role === 'assistant')
    if (assistants.length <= before) {
      const recentTypes = session.snapshotEvents().slice(-6).map((e) => e.type).join(', ')
      throw new Error(
        `「${getBot(state, botId)?.name ?? botId}」这一轮没有产出（状态 ${JSON.stringify(entry.agent.status ?? null)}；最近事件 ${recentTypes}）。`
        + '常见原因：API Key 余额不足或模型不可用。去 DSH 设置 → Models 检查后重试。',
      )
    }
    let reply = assistants[assistants.length - 1].text
    // 价格护栏代码层（0.5.0）：回复出现未锁定价格时追加警告，
    // 提醒核对后再用——自创价格不再悄悄溜进话术。
    if (runtime.prices) {
      const audit = runtime.prices.auditReply(reply)
      if (!audit.ok) reply += runtime.prices.guardFooter(audit.violations)
    }
    return {
      reply,
      turn: messages.filter((m) => m.role === 'user').length,
      sessionId: entry.sessionId,
    }
  }

  function requireText(botId, text, what) {
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error(`xyx-bot-team: ${what} for bot ${botId} needs a non-empty string, got ${JSON.stringify(text)}`)
    }
  }

  async function sendTurn(botId, text) {
    requireText(botId, text, 'sendTurn')
    const entry = await ensureAgent(botId)
    return runTurn(entry, botId, text, 'turn')
  }

  async function sendRoomTurn(botId, roomId, text) {
    requireText(botId, text, 'sendRoomTurn')
    const entry = await ensureRoomAgent(botId, roomId)
    return runTurn(entry, botId, text, `room turn in ${roomId}`)
  }

  function history(botId) {
    const entry = live.get(botId)
    if (!entry?.agent?.session) return []
    return sessionMessages(entry.agent.session)
  }

  function roomHistory(botId, roomId) {
    const entry = live.get(roomKey(botId, roomId))
    if (!entry?.agent?.session) return []
    return sessionMessages(entry.agent.session)
  }

  async function dispose() {
    const entries = [...live.values()]
    live.clear()
    for (const entry of entries) {
      if (entry.sectionDisposer) {
        try { entry.sectionDisposer() } catch { /* already gone */ }
      }
      if (entry.handle) await entry.handle.dispose().catch(() => {})
    }
  }

  async function invalidate(botId) {
    for (const [key, entry] of [...live.entries()]) {
      if (entry.botId !== botId) continue
      live.delete(key)
      if (entry.sectionDisposer) { try { entry.sectionDisposer() } catch {} }
      if (entry.handle) await entry.handle.dispose().catch(() => {})
    }
  }

  return { ensureAgent, ensureRoomAgent, sendTurn, sendRoomTurn, history, roomHistory, dispose, invalidate }
}
