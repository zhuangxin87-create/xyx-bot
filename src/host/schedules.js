// 定时任务（0.15.0）：每日自动派活 / 日报 / 提醒。
//
// 三种任务：
// - dispatch 自动派活：到点把任务文本派给指定小伙伴，产出落对话框；
// - report 日报：到点让指定小伙伴（默认队长）汇总当日情况，落对话框；
// - reminder 提醒：到点在对话框里落一条提醒（不烧模型 token）。
//
// 调度口径（本机本地时间）：每天 HH:MM，可选只在某些星期几跑。
// 进程内 30 秒轮询检查；电脑关机/程序没开时不跑，开机后 2 小时
// 宽限内补跑当天这一轮，超宽限跳过（不堆积补跑）。执行结果与
// 失败都记进运行历史并落对话框，绝不静默吞掉。

let seq = 0
function newId(prefix) {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export const SCHEDULE_KINDS = {
  dispatch: '自动派活',
  report: '日报',
  reminder: '提醒',
}
const GRACE_MS = 2 * 3600 * 1000

export function parseTimeOfDay(value) {
  const m = String(value ?? '').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/)
  if (!m) throw new Error(`xyx schedule: 时间要写成 HH:MM（如 08:30），收到 ${JSON.stringify(value)}`)
  return { hour: Number(m[1]), minute: Number(m[2]), label: `${String(m[1]).padStart(2, '0')}:${m[2]}` }
}

function normalizeDays(days) {
  if (days === undefined || days === null || days === 'daily') return [0, 1, 2, 3, 4, 5, 6]
  if (!Array.isArray(days) || days.length === 0) {
    throw new Error('xyx schedule: 星期几要选至少一天（0=周日 … 6=周六，或 daily 每天）')
  }
  const clean = [...new Set(days.map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
  if (clean.length === 0) throw new Error('xyx schedule: 星期几不合法（0=周日 … 6=周六）')
  return clean.sort()
}

// 下一次运行时间（本地时间）。from 之后第一个命中日+时刻。
export function nextRunAt(schedule, from = new Date()) {
  if (!schedule.enabled) return null
  const { hour, minute } = parseTimeOfDay(schedule.time)
  const days = normalizeDays(schedule.days)
  for (let offset = 0; offset < 8; offset++) {
    const d = new Date(from)
    d.setDate(d.getDate() + offset)
    d.setHours(hour, minute, 0, 0)
    if (d.getTime() > from.getTime() && days.includes(d.getDay())) return d.toISOString()
  }
  return null
}

function runKeyFor(schedule, date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${schedule.time}`
}

// 到点判定：今天是命中日、时刻已过、在宽限内、今天这轮没跑过。
export function isDue(schedule, now = new Date(), graceMs = GRACE_MS) {
  if (!schedule.enabled) return false
  const { hour, minute } = parseTimeOfDay(schedule.time)
  if (!normalizeDays(schedule.days).includes(now.getDay())) return false
  const scheduled = new Date(now)
  scheduled.setHours(hour, minute, 0, 0)
  const delta = now.getTime() - scheduled.getTime()
  if (delta < 0 || delta > graceMs) return false
  if (schedule.lastRunKey === runKeyFor(schedule, now)) return false
  // 刚建的任务若建在时刻之后，不立刻补跑（避免新建 08:00 任务晚上突然执行）；
  // 手动「立即跑一次」随时可用。
  if (schedule.createdAt && new Date(schedule.createdAt).getTime() > scheduled.getTime()
    && schedule.lastRunKey === null) return false
  return true
}

export function createSchedulesService({ state, store, execute, now = () => new Date() } = {}) {
  if (!state.schedules || typeof state.schedules !== 'object') state.schedules = {}
  if (!Array.isArray(state.scheduleRuns)) state.scheduleRuns = []
  let timer = null
  const running = new Set()

  function view(s) {
    return { ...s, kindLabel: SCHEDULE_KINDS[s.kind], nextRunAt: nextRunAt(s, now()) }
  }
  function list() {
    return Object.values(state.schedules)
      .map(view)
      .sort((a, b) => String(a.time).localeCompare(String(b.time)))
  }
  function requireSchedule(id) {
    const s = state.schedules[id]
    if (!s) throw new Error(`xyx schedule: unknown schedule: ${id}`)
    return s
  }
  function validate(def, existing = {}) {
    const kind = def.kind ?? existing.kind ?? 'dispatch'
    if (!SCHEDULE_KINDS[kind]) throw new Error(`xyx schedule: 未知任务类型 ${JSON.stringify(kind)}（dispatch 派活 / report 日报 / reminder 提醒）`)
    const title = String(def.title ?? existing.title ?? '').trim()
    if (!title) throw new Error('xyx schedule: 定时任务要起个名字')
    const text = String(def.text ?? existing.text ?? '').trim()
    if (!text) throw new Error('xyx schedule: 定时任务内容不能为空（派什么活 / 提醒什么）')
    const time = parseTimeOfDay(def.time ?? existing.time).label
    const days = normalizeDays(def.days ?? existing.days)
    const botId = def.botId ?? existing.botId ?? null
    if (kind !== 'reminder' && !botId) throw new Error('xyx schedule: 派活/日报要指定一位小伙伴执行')
    if (botId && !state.bots?.[botId]) throw new Error(`xyx schedule: unknown bot: ${botId}`)
    return { kind, title: title.slice(0, 60), text: text.slice(0, 4000), time, days, botId }
  }

  function create(def = {}) {
    const fields = validate(def)
    const s = {
      id: newId('sch'),
      ...fields,
      dialogId: def.dialogId ?? null,
      enabled: def.enabled !== false,
      lastRunAt: null,
      lastRunKey: null,
      lastStatus: null,
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    }
    state.schedules[s.id] = s
    store.save()
    return view(s)
  }

  function update(id, patch = {}) {
    const s = requireSchedule(id)
    Object.assign(s, validate(patch, s))
    if (patch.dialogId !== undefined) s.dialogId = patch.dialogId
    if (patch.enabled !== undefined) s.enabled = patch.enabled === true
    s.updatedAt = now().toISOString()
    store.save()
    return view(s)
  }

  function toggle(id, enabled) {
    const s = requireSchedule(id)
    s.enabled = enabled === undefined ? !s.enabled : enabled === true
    s.updatedAt = now().toISOString()
    store.save()
    return view(s)
  }

  function remove(id) {
    const s = requireSchedule(id)
    delete state.schedules[id]
    store.save()
    return view(s)
  }

  async function runOne(id, { manual = false, at = now() } = {}) {
    const s = requireSchedule(id)
    if (running.has(id)) return { skipped: 'already-running', schedule: view(s) }
    running.add(id)
    const startedAt = at.toISOString()
    try {
      if (typeof execute !== 'function') throw new Error('xyx schedule: 执行器未接线')
      const result = await execute({ ...s }, { manual, at })
      s.lastRunAt = startedAt
      s.lastRunKey = runKeyFor(s, at)
      s.lastStatus = 'ok'
      s.updatedAt = now().toISOString()
      state.scheduleRuns.push({
        id: newId('run'), scheduleId: id, title: s.title, kind: s.kind,
        at: startedAt, manual, status: 'ok',
        dialogId: result?.dialogId ?? s.dialogId ?? null,
        detail: String(result?.detail ?? '已执行，产出在对话框').slice(0, 300),
      })
      if (state.scheduleRuns.length > 200) state.scheduleRuns = state.scheduleRuns.slice(-200)
      store.save()
      return { ok: true, schedule: view(s), result }
    } catch (err) {
      s.lastRunAt = startedAt
      s.lastRunKey = runKeyFor(s, at)
      s.lastStatus = 'error'
      s.updatedAt = now().toISOString()
      state.scheduleRuns.push({
        id: newId('run'), scheduleId: id, title: s.title, kind: s.kind,
        at: startedAt, manual, status: 'error',
        dialogId: s.dialogId ?? null,
        detail: String(err?.message ?? err).slice(0, 300),
      })
      if (state.scheduleRuns.length > 200) state.scheduleRuns = state.scheduleRuns.slice(-200)
      store.save()
      if (manual) throw err
      return { ok: false, schedule: view(s), error: String(err?.message ?? err) }
    } finally {
      running.delete(id)
    }
  }

  // 轮询一轮：跑所有到点的。测试直接调 tick(固定时间)。
  async function tick(at = now()) {
    const due = Object.values(state.schedules).filter((s) => isDue(s, at))
    const results = []
    for (const s of due) results.push(await runOne(s.id, { at }))
    return results
  }

  function startTimer(intervalMs = 30000) {
    if (timer) return
    timer = setInterval(() => { void tick().catch(() => {}) }, intervalMs)
    if (typeof timer.unref === 'function') timer.unref()
  }
  function stopTimer() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return {
    list, create, update, toggle, remove,
    runNow: (id) => runOne(id, { manual: true }),
    tick, startTimer, stopTimer,
    runs: () => [...state.scheduleRuns].slice(-50).reverse(),
  }
}
