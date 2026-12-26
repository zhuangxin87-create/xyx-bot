// 数据看板（0.15.0）：成员产出数 / 任务统计 / token 估算与成本提示。
//
// 口径明示：
// - 产出数 = 对话框里该成员的回复 + 产出卡 + 群派活回报，数的是
//   本机记录里真实落盘的条目，不是估算；
// - token 是估算：宿主不回传每轮真实 usage 时，按文本长度估
//   （中文约 1.6 字/token、英文约 4 字符/token，含上下文注入的
//   历史摘要会让真实值更高）。估算只用于看量级与趋势，账单以
//   各供应商官方控制台为准——DeepSeek / GPT / Gemini 各自扣费，
//   XYX 不代收不转卖。用户可在看板填各家单价（元/百万 token，
//   以官方价格页为准）后看估算金额，不填只显示 token 量。

import { botRoute } from './models.js'

export function estimateTokens(text) {
  const s = String(text ?? '')
  let cjk = 0
  let other = 0
  for (const ch of s) {
    if (/[一-鿿　-〿＀-￯]/.test(ch)) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk / 1.6 + other / 4)
}

function dayKey(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function createDashboardService({ state, store } = {}) {
  if (!state.settings || typeof state.settings !== 'object') state.settings = {}
  if (!state.settings.tokenPrices || typeof state.settings.tokenPrices !== 'object') {
    state.settings.tokenPrices = {}
  }

  function setTokenPrice(provider, yuanPerMillion) {
    const p = String(provider ?? '').trim()
    if (!['deepseek', 'openai', 'google', 'default'].includes(p)) {
      throw new Error(`xyx dashboard: 未知供应商 ${JSON.stringify(provider)}`)
    }
    if (yuanPerMillion === null || yuanPerMillion === '' || yuanPerMillion === undefined) {
      delete state.settings.tokenPrices[p]
    } else {
      const n = Number(yuanPerMillion)
      if (!Number.isFinite(n) || n < 0 || n > 100000) {
        throw new Error('xyx dashboard: 单价要是 0–100000 之间的数字（元/百万 token，以官方价格页为准）')
      }
      state.settings.tokenPrices[p] = n
    }
    store.save()
    return { ...state.settings.tokenPrices }
  }

  function snapshot({ now = new Date() } = {}) {
    const bots = Object.values(state.bots ?? {})
    const perBot = new Map(bots.map((b) => [b.id, {
      botId: b.id, name: b.name, role: b.role ?? '',
      provider: botRoute(b).provider, modelLabel: botRoute(b).label,
      replies: 0, artifacts: 0, outputs: 0, chars: 0, estTokens: 0, lastActiveAt: null,
    }]))
    const daily = new Map()
    const bumpDay = (iso, field) => {
      const k = dayKey(iso)
      if (!k) return
      if (!daily.has(k)) daily.set(k, { date: k, userMessages: 0, botOutputs: 0, estTokens: 0 })
      daily.get(k)[field] += 1
    }
    let totalUserMessages = 0
    let totalBotOutputs = 0
    let totalEstTokens = 0
    const perProvider = new Map()

    for (const dlg of Object.values(state.dialogs ?? {})) {
      for (const m of dlg.messages ?? []) {
        if (m.role === 'user') {
          totalUserMessages += 1
          bumpDay(m.at, 'userMessages')
          const t = estimateTokens(m.text)
          totalEstTokens += t
          const k = dayKey(m.at)
          if (k && daily.has(k)) daily.get(k).estTokens += t
        }
        if ((m.role === 'bot' || m.role === 'artifact') && m.botId) {
          const row = perBot.get(m.botId)
          const t = estimateTokens(m.text)
          totalBotOutputs += 1
          totalEstTokens += t
          bumpDay(m.at, 'botOutputs')
          const k = dayKey(m.at)
          if (k && daily.has(k)) daily.get(k).estTokens += t
          if (row) {
            if (m.role === 'artifact') row.artifacts += 1
            else row.replies += 1
            row.outputs += 1
            row.chars += String(m.text ?? '').length
            row.estTokens += t
            if (!row.lastActiveAt || String(m.at) > row.lastActiveAt) row.lastActiveAt = m.at
            const prov = row.provider
            if (!perProvider.has(prov)) perProvider.set(prov, { provider: prov, estTokens: 0, outputs: 0 })
            perProvider.get(prov).estTokens += t
            perProvider.get(prov).outputs += 1
          }
        }
      }
    }

    // 近 7 天（含今天）补齐空日，趋势不断档。
    const last7 = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now)
      d.setDate(d.getDate() - i)
      const k = dayKey(d.toISOString())
      last7.push(daily.get(k) ?? { date: k, userMessages: 0, botOutputs: 0, estTokens: 0 })
    }

    const handoffs = Object.values(state.handoffs ?? {})
    const execLog = Array.isArray(state.execLog) ? state.execLog : []
    const scheduleRuns = Array.isArray(state.scheduleRuns) ? state.scheduleRuns : []
    const studio = state.studio ?? {}
    const prices = state.settings.tokenPrices

    const providers = [...perProvider.values()].map((p) => {
      const price = prices[p.provider] ?? (p.provider === 'default' ? prices.deepseek : undefined)
      return {
        ...p,
        yuanPerMillion: price ?? null,
        estCostYuan: price !== undefined && price !== null
          ? Math.round((p.estTokens / 1e6) * price * 100) / 100
          : null,
      }
    })

    return {
      generatedAt: now.toISOString(),
      totals: {
        bots: bots.length,
        dialogs: Object.keys(state.dialogs ?? {}).length,
        rooms: Object.keys(state.rooms ?? {}).length,
        userMessages: totalUserMessages,
        botOutputs: totalBotOutputs,
        estTokens: totalEstTokens,
        handoffs: handoffs.length,
        handoffsOpen: handoffs.filter((h) => !['returned', 'declined', 'stalled'].includes(h.status)).length,
        studioCards: Object.keys(studio.cards ?? {}).length,
        execRuns: execLog.length,
        execOk: execLog.filter((e) => e.ok).length,
        scheduleRuns: scheduleRuns.length,
        scheduleOk: scheduleRuns.filter((r) => r.status === 'ok').length,
        schedulesEnabled: Object.values(state.schedules ?? {}).filter((s) => s.enabled).length,
      },
      perBot: [...perBot.values()].sort((a, b) => b.outputs - a.outputs),
      perProvider: providers.sort((a, b) => b.estTokens - a.estTokens),
      last7Days: last7,
      tokenPrices: { ...prices },
      costNote: 'token 为按文本长度的估算（中文约1.6字/token、英文约4字符/token，上下文注入会让真实值更高），不是账单。DeepSeek / GPT / Gemini 各自按量扣费、各自充值，XYX 不代收不转卖；真实用量与金额以各供应商官方控制台为准。填单价（元/百万 token，以官方价格页为准）后显示估算金额。',
    }
  }

  return { snapshot, setTokenPrice }
}
