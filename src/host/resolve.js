// Session -> Bot resolution layer.
//
// One Bot lives across many sessions: its root chat, the continuation
// segments that replace that chat as context rotates, background task
// sessions, and one hidden member session per group room. Anything keyed
// on a raw sessionId therefore breaks the moment a Bot rotates or joins a
// room. All session-keyed lookups in this plugin go through here and come
// back as a botId; plugin state itself is only ever keyed by botId.

export function bindRootSession(state, botId, sessionId) {
  const bot = requireBot(state, botId)
  bot.rootSessionId = sessionId
  bot.updatedAt = new Date().toISOString()
}

export function bindSegmentSession(state, botId, sessionId) {
  const bot = requireBot(state, botId)
  if (!bot.segments.includes(sessionId)) bot.segments.push(sessionId)
  bot.updatedAt = new Date().toISOString()
}

export function bindRoomSession(state, botId, roomId, sessionId) {
  const bot = requireBot(state, botId)
  if (!state.rooms[roomId]) {
    throw new Error(`xyx-bot-team: cannot bind a session for unknown room: ${roomId}`)
  }
  bot.roomSessions[roomId] = sessionId
  bot.updatedAt = new Date().toISOString()
}

// Returns { botId, via } where via is 'root' | 'segment' | 'room', plus
// roomId when via is 'room'. Returns null for a session no Bot owns.
export function resolveSession(state, sessionId) {
  if (!sessionId) return null
  for (const bot of Object.values(state.bots)) {
    if (bot.rootSessionId === sessionId) return { botId: bot.id, via: 'root' }
    if (bot.segments.includes(sessionId)) return { botId: bot.id, via: 'segment' }
    for (const [roomId, boundId] of Object.entries(bot.roomSessions)) {
      if (boundId === sessionId) return { botId: bot.id, via: 'room', roomId }
    }
  }
  return null
}

export function botIdOfSession(state, sessionId) {
  return resolveSession(state, sessionId)?.botId ?? null
}

function requireBot(state, botId) {
  const bot = state.bots[botId]
  if (!bot) throw new Error(`xyx-bot-team: unknown bot: ${botId}`)
  return bot
}
