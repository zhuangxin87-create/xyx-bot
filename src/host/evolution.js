// 长期记忆 + 技能自进化（自写实现）。
//
// 做三件事，边界写死在代码里：
// 1) 经验沉淀：任务复盘 -> 结构化经验（场景/做法/结果/教训），
//    写入 memory 的 team 层（全队可读），同时在 state.evolution
//    里留一份结构化索引供统计。高度重复的经验不重复写，只记命中。
// 2) 技能改进建议：只根据本地复盘统计（失败率/胜率/重复教训）
//    产出「建议清单」。绝不自动修改任何 Skill 文件；只有用户
//    显式确认（confirmed:true）后，建议才记入
//    state.evolution.applied，表示「用户已采纳」，后续改 Skill
//    文件仍是人工/另行派活的事，本模块不碰文件系统里的 Skill。
// 3) 记忆健康检查：纯本地算法（文本相似度、关键词冲突、
//    易变/过期判定），不调用模型、不联网。只报告，不自动删改记忆。
//
// 依赖注入：createEvolutionService({ state, store, memory })。
// memory 用 memory.js 的服务接口：remember(actor,{scope:'team',text})
// / recall(actor,{scope:'team'})。store 只用 save() 落盘 state。

import { randomUUID } from 'node:crypto'
import { userActor } from './permissions.js'

const MAX_FIELD = 800
const MAX_EXPERIENCES = 1000

function clean(value, max = MAX_FIELD) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function nowIso(nowFn) {
  const t = typeof nowFn === 'function' ? nowFn() : Date.now()
  return new Date(t).toISOString()
}

export function ensureEvolutionState(state) {
  if (!state || typeof state !== 'object') {
    throw new Error('xyx-bot-team: evolution 需要 state 对象')
  }
  if (!state.evolution || typeof state.evolution !== 'object') {
    state.evolution = { experiences: [], suggestions: [], applied: [] }
  }
  for (const key of ['experiences', 'suggestions', 'applied']) {
    if (!Array.isArray(state.evolution[key])) state.evolution[key] = []
  }
  return state.evolution
}

// --- 文本相似度（纯本地） -------------------------------------------------
// 分词：拉丁/数字词整词，中文按二元组（bigram）。相似度取
// Jaccard 与包含率的较大者，短文本被长文本完全包含时也算重复。

export function tokenize(text) {
  const s = String(text ?? '').toLowerCase()
  const tokens = new Set()
  for (const m of s.matchAll(/[a-z0-9][a-z0-9._-]*/g)) tokens.add(m[0])
  const cjk = s.replace(/[^一-鿿]/g, '')
  if (cjk.length === 1) tokens.add(cjk)
  for (let i = 0; i + 1 < cjk.length; i += 1) tokens.add(cjk.slice(i, i + 2))
  return tokens
}

export function textSimilarity(a, b) {
  const ta = tokenize(a)
  const tb = tokenize(b)
  if (ta.size === 0 || tb.size === 0) return 0
  let inter = 0
  for (const t of ta) if (tb.has(t)) inter += 1
  const jaccard = inter / (ta.size + tb.size - inter)
  const containment = inter / Math.min(ta.size, tb.size)
  return Math.max(jaccard, containment * 0.95)
}

function normalizeOutcome(input) {
  const raw = input?.outcome ?? input?.resultStatus ?? input?.success
  if (raw === true || raw === 'success' || raw === 'succeeded' || raw === '成功') return 'success'
  if (raw === false || raw === 'failure' || raw === 'failed' || raw === '失败') return 'failure'
  if (raw === 'partial' || raw === '部分成功') return 'partial'
  return null
}

function experienceText(exp) {
  const lines = [
    `【经验${exp.skillId ? `·${exp.skillId}` : ''}·${exp.outcome}】`,
    `场景：${exp.scenario}`,
    `做法：${exp.approach}`,
    `结果：${exp.result}`,
  ]
  if (exp.lesson) lines.push(`教训：${exp.lesson}`)
  if (exp.tags?.length) lines.push(`标签：${exp.tags.join('、')}`)
  return lines.join('\n')
}

// --- 冲突检测（纯本地关键词算法） -----------------------------------------
// 三类：①「键：值 / 键是值」同键不同值；②反义词对出现在主题
// 高度重叠的两条里；③一条肯定、另一条对同一短语加否定词。

const ANTONYM_PAIRS = [
  ['启用', '禁用'], ['开启', '关闭'], ['允许', '禁止'], ['必须', '不要'],
  ['免费', '收费'], ['上线', '下线'], ['保留', '删除'], ['自动', '手动'],
  ['enable', 'disable'], ['allow', 'forbid'], ['always', 'never'],
  ['free', 'paid'], ['online', 'offline'],
]

function assignments(text) {
  const out = []
  for (const m of String(text).matchAll(/([一-鿿a-zA-Z0-9]{2,12})\s*(?:是|为|:|：|=)\s*([^\s，。；;、]{1,24})/g)) {
    out.push({ key: m[1], value: m[2] })
  }
  return out
}

function conflictBetween(a, b) {
  const reasons = []
  for (const x of assignments(a.text)) {
    for (const y of assignments(b.text)) {
      if (x.key === y.key && x.value !== y.value) {
        reasons.push(`同键不同值：「${x.key}」一处为「${x.value}」、另一处为「${y.value}」`)
      }
    }
  }
  const sim = textSimilarity(a.text, b.text)
  if (sim >= 0.25) {
    for (const [p, q] of ANTONYM_PAIRS) {
      const aHas = a.text.includes(p) ? p : a.text.includes(q) ? q : null
      const bHas = b.text.includes(p) ? p : b.text.includes(q) ? q : null
      if (aHas && bHas && aHas !== bHas) {
        reasons.push(`反义词冲突：一处说「${aHas}」、另一处说「${bHas}」，且主题重叠（相似度 ${sim.toFixed(2)}）`)
      }
    }
  }
  return reasons
}

export function createEvolutionService({ state, store, memory, now } = {}) {
  const evo = ensureEvolutionState(state)
  const save = () => { try { store?.save?.() } catch { /* 落盘失败不吞经验本身 */ } }
  const actor = userActor()

  function requireMemory() {
    if (!memory || typeof memory.remember !== 'function' || typeof memory.recall !== 'function') {
      throw new Error('xyx-bot-team: evolution 需要 memory 服务（remember/recall），未注入不能沉淀到 team 层')
    }
  }

  // 1) 经验沉淀 -----------------------------------------------------------
  function recordExperience(input = {}) {
    requireMemory()
    const scenario = clean(input.scenario ?? input.scene ?? input.context)
    const approach = clean(input.approach ?? input.method ?? input.action)
    const result = clean(input.result ?? input.outcomeText)
    const lesson = clean(input.lesson)
    const outcome = normalizeOutcome(input)
    if (!scenario || !approach || !result) {
      throw new Error('复盘要写清三件事：场景（scenario）、做法（approach）、结果（result），缺一不沉淀，免得记成流水账。')
    }
    if (!outcome) {
      throw new Error('复盘要标结果成败：outcome 取 success / failure / partial（或 success 布尔值）。')
    }
    if (outcome === 'failure' && !lesson) {
      throw new Error('失败复盘必须写教训（lesson）：错在哪、下次怎么避。没教训的失败不沉淀。')
    }
    const draft = {
      skillId: clean(input.skillId, 80) || null,
      botId: clean(input.botId, 80) || null,
      taskId: clean(input.taskId, 80) || null,
      title: clean(input.title, 120),
      scenario, approach, result, lesson, outcome,
      tags: Array.isArray(input.tags)
        ? input.tags.map((t) => clean(t, 30)).filter(Boolean).slice(0, 8)
        : [],
    }
    const text = experienceText(draft)

    // 重复沉淀防护：与已有经验高度相似则只记命中，不再写 team 层。
    let best = null
    let bestSim = 0
    for (const exp of evo.experiences) {
      const sim = textSimilarity(text, experienceText(exp))
      if (sim > bestSim) { bestSim = sim; best = exp }
    }
    if (best && bestSim >= 0.85) {
      best.hits = (best.hits ?? 1) + 1
      best.lastSeenAt = nowIso(now)
      save()
      return { experience: { ...best }, duplicate: true, similarity: Number(bestSim.toFixed(3)) }
    }

    const entry = memory.remember(actor, { scope: 'team', text, volatile: false })
    const experience = {
      id: `exp-${randomUUID().slice(0, 8)}`,
      ...draft,
      memoryEntryId: entry?.id ?? null,
      hits: 1,
      createdAt: nowIso(now),
      lastSeenAt: nowIso(now),
    }
    evo.experiences.push(experience)
    if (evo.experiences.length > MAX_EXPERIENCES) {
      evo.experiences.splice(0, evo.experiences.length - MAX_EXPERIENCES)
    }
    save()
    return { experience: { ...experience }, duplicate: false }
  }

  function listExperiences({ skillId, outcome, limit = 100 } = {}) {
    return evo.experiences
      .filter((e) => (!skillId || e.skillId === skillId) && (!outcome || e.outcome === outcome))
      .slice(-Math.max(1, limit))
      .map((e) => ({ ...e }))
  }

  // 按技能汇总胜率：复盘经验 + 外部传入的运行统计（可选合并）。
  function skillStats(external = []) {
    const bySkill = new Map()
    const bucket = (skillId) => {
      if (!bySkill.has(skillId)) {
        bySkill.set(skillId, {
          skillId, runs: 0, successes: 0, failures: 0, partials: 0,
          reviews: 0, lessons: [], experienceIds: [],
        })
      }
      return bySkill.get(skillId)
    }
    for (const exp of evo.experiences) {
      const b = bucket(exp.skillId ?? '(未标注技能)')
      // 重复经验不重复写 team 层，但每次复盘都是一次真实发生，
      // 按 hits 计入运行量，否则反复栽同一跟头在胜率里看不见。
      const n = Math.max(1, exp.hits ?? 1)
      b.runs += n
      b.reviews += n
      if (exp.outcome === 'success') b.successes += n
      else if (exp.outcome === 'failure') b.failures += n
      else b.partials += n
      if (exp.lesson) for (let i = 0; i < n; i += 1) b.lessons.push(exp.lesson)
      b.experienceIds.push(exp.id)
    }
    for (const row of Array.isArray(external) ? external : []) {
      if (!row?.skillId) continue
      const b = bucket(String(row.skillId))
      const runs = Number(row.runs) || 0
      const successes = Number(row.successes) || 0
      const failures = Number(row.failures) || Math.max(0, runs - successes)
      // 外部统计与复盘可能重叠计数，调用方传的是「复盘之外的运行量」
      // 才合并；这里如实相加并在建议证据里标注来源口径。
      b.runs += runs
      b.successes += successes
      b.failures += failures
      b.externalRuns = (b.externalRuns ?? 0) + runs
    }
    return [...bySkill.values()].map((b) => ({
      ...b,
      winRate: b.runs > 0 ? Number((b.successes / b.runs).toFixed(3)) : null,
      failureRate: b.runs > 0 ? Number((b.failures / b.runs).toFixed(3)) : null,
    })).sort((a, b) => b.runs - a.runs)
  }

  // 2) 技能改进建议（只建议，不改文件） ------------------------------------
  function generateSuggestions({ skillStats: externalStats } = {}) {
    const stats = skillStats(externalStats)
    const fresh = []
    const push = (s) => {
      const fingerprint = `${s.skillId}|${s.type}|${s.evidence.runs}|${s.evidence.failures}|${s.evidence.successes}`
      const exists = evo.suggestions.some(
        (x) => x.fingerprint === fingerprint && x.status !== 'dismissed',
      ) || evo.applied.some((x) => x.fingerprint === fingerprint)
      if (exists) return
      const suggestion = {
        id: `sug-${randomUUID().slice(0, 8)}`,
        fingerprint,
        status: 'pending',
        requiresConfirmation: true,
        autoApply: false,
        createdAt: nowIso(now),
        ...s,
      }
      evo.suggestions.push(suggestion)
      fresh.push(suggestion)
    }

    for (const b of stats) {
      const evidence = {
        runs: b.runs, successes: b.successes, failures: b.failures,
        partials: b.partials, reviews: b.reviews,
        winRate: b.winRate, failureRate: b.failureRate,
        experienceIds: b.experienceIds.slice(-10),
        note: b.externalRuns
          ? `含外部传入运行量 ${b.externalRuns} 次（复盘 ${b.reviews} 条）；外部量若与复盘重叠，胜率会被稀释，以复盘条数为准复核。`
          : '仅按本地复盘经验统计，样本小的时候结论只作参考。',
      }
      if (b.runs >= 3 && b.failureRate >= 0.4) {
        push({
          skillId: b.skillId, type: 'fix-high-failure', priority: 'high',
          title: `「${b.skillId}」失败率 ${(b.failureRate * 100).toFixed(0)}%，先修再扩用`,
          rationale: `${b.runs} 次记录里失败 ${b.failures} 次。重复教训：${[...new Set(b.lessons)].slice(0, 3).join('；') || '（复盘未写教训）'}`,
          proposedChange: '把上述教训写进该 Skill 的开工前检查清单，并在失败场景加一道人工确认；改完用同一场景复跑验证。',
          evidence,
        })
      }
      // 重复教训：同一教训出现 >=2 次，说明没固化进流程。
      const lessonCount = new Map()
      for (const l of b.lessons) lessonCount.set(l, (lessonCount.get(l) ?? 0) + 1)
      for (const [lesson, count] of lessonCount) {
        if (count >= 2) {
          push({
            skillId: b.skillId, type: 'codify-lesson', priority: 'medium',
            title: `「${b.skillId}」同一教训出现 ${count} 次，固化进 Skill`,
            rationale: `教训「${lesson}」反复出现，靠记忆提醒不住。`,
            proposedChange: `在该 Skill 里把「${lesson}」写成硬性步骤或验收项，而不是注意事项。`,
            evidence,
          })
        }
      }
      if (b.runs >= 5 && b.winRate >= 0.8) {
        push({
          skillId: b.skillId, type: 'promote-pattern', priority: 'low',
          title: `「${b.skillId}」胜率 ${(b.winRate * 100).toFixed(0)}%，沉淀为模板`,
          rationale: `${b.runs} 次记录成功 ${b.successes} 次，打法已稳定。`,
          proposedChange: '把成功做法整理成可复用模板/示例，推广到同类任务；同时保留失败教训段。',
          evidence,
        })
      }
      if (b.partials >= 2) {
        push({
          skillId: b.skillId, type: 'clarify-acceptance', priority: 'medium',
          title: `「${b.skillId}」部分成功 ${b.partials} 次，验收口径不清`,
          rationale: '多次做到一半，常见原因是交付标准没写死。',
          proposedChange: '在该 Skill 里写明完成定义（交付物、验收人、不过关怎么办），派活时逐项核对。',
          evidence,
        })
      }
      if (b.runs >= 5 && b.reviews === 0) {
        push({
          skillId: b.skillId, type: 'add-review-step', priority: 'medium',
          title: `「${b.skillId}」跑了 ${b.runs} 次却零复盘`,
          rationale: '没有复盘就没有经验沉淀，胜率数字也无从解释。',
          proposedChange: '每次任务结束补一条结构化复盘（场景/做法/结果/教训）再算完成。',
          evidence,
        })
      }
    }
    if (fresh.length > 0) save()
    return {
      suggestions: fresh.map((s) => ({ ...s })),
      pending: evo.suggestions.filter((s) => s.status === 'pending').map((s) => ({ ...s })),
      note: '建议只产清单，不自动修改任何 Skill 文件；采纳须用户确认后 applySuggestion。',
    }
  }

  function listSuggestions({ status } = {}) {
    return evo.suggestions
      .filter((s) => !status || s.status === status)
      .map((s) => ({ ...s }))
  }

  // 用户确认才 apply：只记入 applied 台账，不改 Skill 文件。
  function applySuggestion(id, { confirmed, confirmedBy } = {}) {
    if (confirmed !== true) {
      throw new Error('技能改进建议须用户确认才能采纳：传 { confirmed: true }。未确认前不会记入 applied，更不会改 Skill 文件。')
    }
    const idx = evo.suggestions.findIndex((s) => s.id === id)
    if (idx < 0) throw new Error(`找不到改进建议 ${JSON.stringify(id)}，可能已采纳或已忽略。刷新列表再看。`)
    const [suggestion] = evo.suggestions.splice(idx, 1)
    const applied = {
      ...suggestion,
      status: 'applied',
      appliedAt: nowIso(now),
      confirmedBy: clean(confirmedBy, 80) || 'user',
      appliedNote: '用户已确认采纳。本模块不修改 Skill 文件；请按 proposedChange 人工改或另行派活，改完复跑验证。',
    }
    evo.applied.push(applied)
    save()
    return { applied: { ...applied } }
  }

  function dismissSuggestion(id, { confirmed } = {}) {
    if (confirmed !== true) {
      throw new Error('忽略建议也须用户确认：传 { confirmed: true }。')
    }
    const s = evo.suggestions.find((x) => x.id === id)
    if (!s) throw new Error(`找不到改进建议 ${JSON.stringify(id)}。`)
    s.status = 'dismissed'
    s.dismissedAt = nowIso(now)
    save()
    return { suggestion: { ...s } }
  }

  // 3) 记忆健康检查（纯本地，只报告） --------------------------------------
  function memoryHealthCheck({
    entries,
    staleDays = 90,
    volatileStaleDays = 14,
    similarityThreshold = 0.8,
  } = {}) {
    let list = entries
    if (!Array.isArray(list)) {
      requireMemory()
      list = memory.recall(actor, { scope: 'team' }).entries ?? []
    }
    const norm = list.map((e) => ({
      id: e.id ?? null,
      text: String(e.text ?? ''),
      volatile: e.volatile === true,
      createdAt: e.createdAt ?? null,
      updatedAt: e.updatedAt ?? e.createdAt ?? null,
    })).filter((e) => e.text.trim() !== '')

    const duplicates = []
    const conflicts = []
    for (let i = 0; i < norm.length; i += 1) {
      for (let j = i + 1; j < norm.length; j += 1) {
        const sim = textSimilarity(norm[i].text, norm[j].text)
        // 先查冲突再查重复：只差一个反义词的两条相似度极高，
        // 若先判重复，冲突会被吞掉——那正是最危险的一类。
        const reasons = conflictBetween(norm[i], norm[j])
        if (reasons.length === 0 && sim >= similarityThreshold) {
          duplicates.push({
            aId: norm[i].id, bId: norm[j].id,
            similarity: Number(sim.toFixed(3)),
            aPreview: norm[i].text.slice(0, 60),
            bPreview: norm[j].text.slice(0, 60),
            advice: '两条高度重复，建议保留较新/较全的一条，另一条人工确认后删除。',
          })
          continue
        }
        if (reasons.length > 0) {
          conflicts.push({
            aId: norm[i].id, bId: norm[j].id,
            similarity: Number(sim.toFixed(3)),
            reasons,
            aPreview: norm[i].text.slice(0, 60),
            bPreview: norm[j].text.slice(0, 60),
            advice: '两条说法冲突，引用前回源核对哪条是现行口径，旧的改掉或删掉。',
          })
        }
      }
    }

    const nowMs = typeof now === 'function' ? now() : Date.now()
    const expired = []
    for (const e of norm) {
      const ts = Date.parse(e.updatedAt ?? '')
      if (!Number.isFinite(ts)) continue
      const ageDays = Math.floor((nowMs - ts) / 86400000)
      if (e.volatile && ageDays > volatileStaleDays) {
        expired.push({
          id: e.id, kind: 'volatile-stale', ageDays,
          preview: e.text.slice(0, 60),
          advice: `易变信息已 ${ageDays} 天未更新（阈值 ${volatileStaleDays} 天），引用前必须回源核对，或更新/删除。`,
        })
      } else if (!e.volatile && ageDays > staleDays) {
        expired.push({
          id: e.id, kind: 'stale', ageDays,
          preview: e.text.slice(0, 60),
          advice: `已 ${ageDays} 天未更新（阈值 ${staleDays} 天），确认是否仍成立，不成立就改掉。`,
        })
      }
    }

    const issues = duplicates.length + conflicts.length + expired.length
    const score = norm.length === 0
      ? 100
      : Math.max(0, Math.round(100 - (issues / norm.length) * 50))
    return {
      checked: norm.length,
      duplicates, conflicts, expired,
      score,
      summary: norm.length === 0
        ? 'team 层暂无记忆，无可检查。'
        : `共查 ${norm.length} 条：重复 ${duplicates.length} 对、冲突 ${conflicts.length} 对、过期/易变待核 ${expired.length} 条，健康分 ${score}。本检查只报告，不自动删改。`,
      method: '纯本地算法：中文二元组+拉丁词相似度、同键不同值与反义词冲突、易变/过期天数判定；不调用模型。',
    }
  }

  // 4) 进化报告 -------------------------------------------------------------
  function report({ includeHealth = true } = {}) {
    const stats = skillStats()
    const totals = {
      experiences: evo.experiences.length,
      successes: evo.experiences.filter((e) => e.outcome === 'success').length,
      failures: evo.experiences.filter((e) => e.outcome === 'failure').length,
      partials: evo.experiences.filter((e) => e.outcome === 'partial').length,
      pendingSuggestions: evo.suggestions.filter((s) => s.status === 'pending').length,
      appliedSuggestions: evo.applied.length,
    }
    totals.winRate = totals.experiences > 0
      ? Number((totals.successes / totals.experiences).toFixed(3))
      : null
    const out = {
      generatedAt: nowIso(now),
      totals,
      perSkill: stats.map(({ lessons, ...rest }) => rest),
      recentExperiences: listExperiences({ limit: 10 }).reverse(),
      pendingSuggestions: listSuggestions({ status: 'pending' }),
      appliedSuggestions: evo.applied.map((s) => ({ ...s })),
      boundary: '自进化到「建议清单」为止：不自动改 Skill 文件、不自动删改记忆；采纳与清理都须用户确认。',
    }
    if (includeHealth && memory) {
      try { out.memoryHealth = memoryHealthCheck() } catch { out.memoryHealth = null }
    }
    return out
  }

  return {
    recordExperience,
    reviewTask: recordExperience,
    listExperiences,
    skillStats,
    generateSuggestions,
    listSuggestions,
    applySuggestion,
    dismissSuggestion,
    memoryHealthCheck,
    report,
    evolutionReport: report,
  }
}
