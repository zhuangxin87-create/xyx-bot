// 同题多版盲选：同一道题让多个岗（或同一岗的不同打法）各出一版，
// 匿名编号、打乱顺序摆出来投票选优，选完才揭晓作者。
//
// 为什么盲：先看作者容易先入为主（队长写的就默认好）。盲选只看
// 内容本身，揭晓后再对账——哪个岗在什么题上真赢，靠胜率说话。
//
// 流程：start({ prompt, botIds }) 或 start({ prompt, variants })
// 并行生成 → 返回匿名视图（只有 A/B/C 编号与内容，不带作者）→
// vote(roundId, { label, voterId }) 多人投票（同人重投覆盖旧票）
// 或直接 choose(roundId, label) 选优 → 揭晓作者、胜版沉淀进
// state.blindLibrary（好稿子库，后续可复用/当范文）→ stats()
// 统计各岗出场、得票、胜场与胜率。
//
// variants 形态：[{ botId, label?, instruction?, text? }]。
// instruction 是这一版的打法（如「走故事型开头」），会拼到题目后
// 一起派活；text 是现成稿子（不烧模型，直接参赛）。
// execute(botId, text, ctx) 由集成层注入；单版生成失败/超时只废
// 这一版，不拖垮整轮（全军覆没则整轮 failed）。
// 轮次记录持久化在 state.blindRounds，经 store.save 落盘；
// random 可注入，方便测试把洗牌钉死。

let seq = 0
function newId(prefix) {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export const BLIND_ROUND_STATUSES = Object.freeze(['generating', 'voting', 'revealed', 'failed'])
export const DEFAULT_BLIND_CONCURRENCY = 4
export const DEFAULT_BLIND_TIMEOUT_MS = 10 * 60 * 1000

function labelFor(index) {
  // A..Z, AA..AZ… 版数再多也不撞号。
  let n = index
  let label = ''
  do {
    label = String.fromCharCode(65 + (n % 26)) + label
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return label
}

function contentText(result) {
  if (result === null || result === undefined) return ''
  if (typeof result === 'string') return result
  for (const key of ['reply', 'text', 'content', 'output']) {
    if (typeof result[key] === 'string') return result[key]
  }
  try { return JSON.stringify(result) } catch { return String(result) }
}

export function createBlindService({
  state, store, execute, now = () => new Date(), random = Math.random,
} = {}) {
  if (!state || typeof state !== 'object') throw new Error('xyx blind: 需要 state')
  if (typeof execute !== 'function') throw new Error('xyx blind: 需要注入 execute(botId, text, ctx)')
  if (!state.blindRounds || typeof state.blindRounds !== 'object') state.blindRounds = {}
  if (!Array.isArray(state.blindLibrary)) state.blindLibrary = []

  function persist() {
    try { store?.save() } catch { /* 落盘失败不拖垮生成；记录仍在内存 state 里 */ }
  }

  function getRecord(roundId) {
    const record = state.blindRounds[roundId]
    if (!record) throw new Error(`xyx blind: 没有这一轮盲选：${roundId}`)
    return record
  }

  // 匿名视图：揭晓前绝不带 botId / 打法标签；揭晓后全量给。
  function view(record) {
    const revealed = record.status === 'revealed'
    const tally = {}
    for (const entry of record.entries) tally[entry.label] = 0
    for (const vote of record.votes) tally[vote.label] = (tally[vote.label] ?? 0) + 1
    return {
      id: record.id,
      title: record.title,
      prompt: record.prompt,
      status: record.status,
      createdAt: record.createdAt,
      revealedAt: record.revealedAt,
      winnerLabel: revealed ? record.winnerLabel : null,
      entries: record.entries.map((entry) => ({
        label: entry.label,
        status: entry.status,
        content: entry.status === 'ready' ? entry.content : null,
        error: entry.error,
        votes: tally[entry.label] ?? 0,
        ...(revealed
          ? { botId: entry.botId, variantLabel: entry.variantLabel, isWinner: entry.label === record.winnerLabel }
          : {}),
      })),
      voteCount: record.votes.length,
    }
  }

  function normalizeVariants({ botIds, variants }) {
    let list = null
    if (Array.isArray(variants) && variants.length > 0) {
      list = variants.map((v, i) => {
        if (!v || typeof v !== 'object') throw new Error(`xyx blind: 第 ${i + 1} 个 variant 不是对象`)
        if (typeof v.botId !== 'string' || v.botId.trim() === '') {
          throw new Error(`xyx blind: 第 ${i + 1} 个 variant 缺 botId`)
        }
        return {
          botId: v.botId,
          variantLabel: v.label ?? null,
          instruction: v.instruction ?? null,
          text: typeof v.text === 'string' && v.text.trim() !== '' ? v.text : null,
        }
      })
    } else if (Array.isArray(botIds) && botIds.length > 0) {
      list = botIds.map((botId) => {
        if (typeof botId !== 'string' || botId.trim() === '') throw new Error('xyx blind: botIds 里有空岗')
        return { botId, variantLabel: null, instruction: null, text: null }
      })
    }
    if (!list) throw new Error('xyx blind: 要给 botIds（哪几个岗参赛）或 variants（各版打法）')
    if (list.length < 2) throw new Error('xyx blind: 盲选至少两版，一版没得选')
    return list
  }

  async function generateOne(record, entry, prompt, timeoutMs) {
    if (entry.presetText !== null) {
      entry.content = entry.presetText
      entry.status = 'ready'
      return
    }
    const controller = new AbortController()
    let timer = null
    try {
      const text = entry.instruction ? `${prompt}\n\n【本版打法】${entry.instruction}` : prompt
      const execPromise = Promise.resolve().then(() => execute(entry.botId, text, {
        signal: controller.signal,
        roundId: record.id,
        blind: true, // 提醒集成层：别把「你在盲选」写进稿子
      }))
      execPromise.catch(() => {})
      const racers = [execPromise]
      if (timeoutMs !== null && timeoutMs !== undefined && Number(timeoutMs) > 0) {
        racers.push(new Promise((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`生成超时（${timeoutMs}ms）`)
            err.code = 'TIMEOUT'
            controller.abort(err)
            reject(err)
          }, Number(timeoutMs))
        }))
      }
      const result = await Promise.race(racers)
      const content = contentText(result).trim()
      if (content === '') throw new Error('生成结果为空')
      entry.content = content
      entry.status = 'ready'
    } catch (err) {
      entry.status = 'failed'
      entry.error = {
        message: err instanceof Error ? err.message : String(err),
        code: err?.code ?? null,
      }
    } finally {
      if (timer) clearTimeout(timer)
      delete entry.presetText
      delete entry.instruction
    }
  }

  async function start({
    prompt,
    title = '',
    botIds,
    variants,
    concurrency = DEFAULT_BLIND_CONCURRENCY,
    timeoutMs = DEFAULT_BLIND_TIMEOUT_MS,
  } = {}) {
    if (typeof prompt !== 'string' || prompt.trim() === '') throw new Error('xyx blind: 题目 prompt 不能为空')
    const list = normalizeVariants({ botIds, variants })
    const cap = Math.max(1, Math.floor(Number(concurrency)) || DEFAULT_BLIND_CONCURRENCY)

    // 先洗牌再编号：编号顺序与参赛顺序无关，A 不等于第一个岗。
    const shuffled = [...list]
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1))
      ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
    }

    const record = {
      id: newId('blind'),
      title: String(title ?? ''),
      prompt,
      status: 'generating',
      createdAt: now().toISOString(),
      revealedAt: null,
      winnerLabel: null,
      winnerBotId: null,
      chooseReason: null,
      entries: shuffled.map((v, i) => ({
        label: labelFor(i),
        botId: v.botId,
        variantLabel: v.variantLabel,
        instruction: v.instruction,
        presetText: v.text,
        status: 'generating',
        content: null,
        error: null,
      })),
      votes: [],
    }
    state.blindRounds[record.id] = record
    persist()

    // 并发上限内的真并行生成。
    let cursor = 0
    async function worker() {
      while (cursor < record.entries.length) {
        const entry = record.entries[cursor]
        cursor += 1
        await generateOne(record, entry, prompt, timeoutMs)
        persist()
      }
    }
    await Promise.all(Array.from({ length: Math.min(cap, record.entries.length) }, worker))

    const ready = record.entries.filter((e) => e.status === 'ready').length
    record.status = ready === 0 ? 'failed' : 'voting'
    persist()
    return view(record)
  }

  function getRound(roundId) {
    return view(getRecord(roundId))
  }

  function listRounds({ limit = 20 } = {}) {
    return Object.values(state.blindRounds)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, Math.max(0, limit))
      .map(view)
  }

  function assertVotable(record, label) {
    if (record.status === 'revealed') throw new Error('xyx blind: 这一轮已揭晓，不能再投票/改选')
    if (record.status !== 'voting') throw new Error(`xyx blind: 这一轮状态是 ${record.status}，还不能投票`)
    const entry = record.entries.find((e) => e.label === label)
    if (!entry) throw new Error(`xyx blind: 没有编号 ${label} 这一版`)
    if (entry.status !== 'ready') throw new Error(`xyx blind: ${label} 版生成失败，不能选`)
    return entry
  }

  // 投票：同一 voterId 重投覆盖旧票；不给 voterId 按匿名新票计。
  function vote(roundId, { label, voterId = null, reason = null } = {}) {
    const record = getRecord(roundId)
    assertVotable(record, label)
    const voter = voterId === null || voterId === undefined ? newId('voter') : String(voterId)
    const existing = record.votes.find((v) => v.voterId === voter)
    if (existing) {
      existing.label = label
      existing.reason = reason
      existing.at = now().toISOString()
    } else {
      record.votes.push({ voterId: voter, label, reason, at: now().toISOString() })
    }
    persist()
    return view(record)
  }

  // 选优并揭晓：胜版沉淀进好稿子库，作者与胜率从此可对账。
  function choose(roundId, label, { by = null, reason = null } = {}) {
    const record = getRecord(roundId)
    const entry = assertVotable(record, label)
    record.status = 'revealed'
    record.winnerLabel = label
    record.winnerBotId = entry.botId
    record.chooseReason = reason
    record.revealedAt = now().toISOString()
    const deposited = {
      id: newId('win'),
      roundId: record.id,
      title: record.title,
      prompt: record.prompt,
      label,
      botId: entry.botId,
      variantLabel: entry.variantLabel,
      content: entry.content,
      reason,
      chosenBy: by,
      votes: record.votes.filter((v) => v.label === label).length,
      totalVotes: record.votes.length,
      chosenAt: record.revealedAt,
    }
    state.blindLibrary.push(deposited)
    persist()
    return { ...view(record), deposited: { ...deposited } }
  }

  // 只揭晓不选优（看完作者就散场）：不沉淀、不计胜场，但投票关闭。
  function reveal(roundId) {
    const record = getRecord(roundId)
    if (record.status === 'voting') {
      record.status = 'revealed'
      record.revealedAt = now().toISOString()
      persist()
    }
    return view(record)
  }

  function library({ limit = 50 } = {}) {
    return state.blindLibrary.slice(-Math.max(0, limit)).reverse().map((d) => ({ ...d }))
  }

  // 各岗战绩：只统计已揭晓且选出胜者的轮次；生成失败不算出场。
  function stats() {
    const byBot = new Map()
    const ensure = (botId) => {
      if (!byBot.has(botId)) byBot.set(botId, { botId, entries: 0, wins: 0, votes: 0, rounds: 0 })
      return byBot.get(botId)
    }
    for (const record of Object.values(state.blindRounds)) {
      if (record.status !== 'revealed' || !record.winnerLabel) continue
      const inRound = new Set()
      for (const entry of record.entries) {
        if (entry.status !== 'ready') continue
        const s = ensure(entry.botId)
        s.entries += 1
        s.votes += record.votes.filter((v) => v.label === entry.label).length
        if (entry.label === record.winnerLabel) s.wins += 1
        inRound.add(entry.botId)
      }
      for (const botId of inRound) ensure(botId).rounds += 1
    }
    return [...byBot.values()]
      .map((s) => ({ ...s, winRate: s.entries === 0 ? 0 : Math.round((s.wins / s.entries) * 1000) / 1000 }))
      .sort((a, b) => b.winRate - a.winRate || b.wins - a.wins || b.votes - a.votes)
  }

  return { start, getRound, listRounds, vote, choose, reveal, library, stats }
}
