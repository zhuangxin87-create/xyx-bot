// 15 岗真并行编排引擎：把一批活按依赖关系同时派给多个岗位跑。
//
// 三件事：
// 1. 任务 DAG：一批任务各带 dependsOn，依赖全成功才开跑；没依赖的
//    任务在并发上限内真并行（不是排队串行）。依赖失败/取消的下游
//    默认跳过（skipped），单个任务失败不拖垮全批——除非显式
//    failFast: true。任务文本里可用 {{上游任务id}} 占位，上游结果
//    会在开跑前填进去；execute 的 ctx.deps 也带上游结果。
// 2. 成员间消息邮箱：岗位之间 send / inbox / ack，消息持久化在
//    state.parallelMailbox 并经 store.save 落盘。任务执行中 ctx.send /
//    ctx.inbox / ctx.ack 已绑定本岗位身份，可边干边给别的岗留言。
// 3. 单任务控制：超时（timeoutMs，超时 abort 并记 TIMEOUT）、重试
//    （retries + 退避延迟）、取消（startBatch 返回的句柄可 cancel
//    单个任务或全批；runBatch 是它的 promise 快捷方式）。
//
// execute(botId, text, ctx) 由集成层注入（真派活走 turns.sendTurn
// 之类）；本模块不认识模型与会话，只管编排。ctx 含 signal（超时/
// 取消时 abort）、attempt、batchId、taskId、deps 与邮箱三件套。
// 进度经 onEvent 回调推送（batch-started / task-started /
// task-retry / task-succeeded / task-failed / task-skipped /
// task-cancelled / batch-finished），回调抛错不会拖垮批次。
// 批次记录持久化在 state.parallelBatches，结果汇总随 promise 返回。

let seq = 0
function newId(prefix) {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export const PARALLEL_TASK_STATUSES = Object.freeze([
  'pending', 'running', 'succeeded', 'failed', 'skipped', 'cancelled',
])
const TERMINAL = new Set(['succeeded', 'failed', 'skipped', 'cancelled'])
export const DEFAULT_PARALLEL_CONCURRENCY = 4
export const DEFAULT_TASK_TIMEOUT_MS = 10 * 60 * 1000

function resultText(result) {
  if (result === null || result === undefined) return ''
  if (typeof result === 'string') return result
  for (const key of ['reply', 'text', 'content', 'output']) {
    if (typeof result[key] === 'string') return result[key]
  }
  try { return JSON.stringify(result) } catch { return String(result) }
}

function errorInfo(err) {
  return {
    message: err instanceof Error ? err.message : String(err),
    code: err?.code ?? null,
  }
}

// 校验任务表并补齐默认值；有环、依赖不存在、id 重复都在开跑前报错，
// 不让半批活跑出去才发现图是坏的。
export function normalizeTasks(tasks) {
  if (!Array.isArray(tasks)) throw new Error('xyx parallel: tasks 必须是数组')
  const seen = new Set()
  const normalized = tasks.map((task, i) => {
    if (!task || typeof task !== 'object') throw new Error(`xyx parallel: 第 ${i + 1} 个任务不是对象`)
    const id = task.id === undefined || task.id === null || task.id === '' ? `t${i + 1}` : String(task.id)
    if (seen.has(id)) throw new Error(`xyx parallel: 任务 id 重复：${id}`)
    seen.add(id)
    if (typeof task.botId !== 'string' || task.botId.trim() === '') {
      throw new Error(`xyx parallel: 任务 ${id} 缺 botId（派给哪个岗）`)
    }
    if (typeof task.text !== 'string' || task.text.trim() === '') {
      throw new Error(`xyx parallel: 任务 ${id} 缺 text（要干什么）`)
    }
    const dependsOn = [...new Set((task.dependsOn ?? []).map(String))]
    if (dependsOn.includes(id)) throw new Error(`xyx parallel: 任务 ${id} 不能依赖自己`)
    return {
      id,
      botId: task.botId,
      text: task.text,
      dependsOn,
      timeoutMs: task.timeoutMs,
      retries: task.retries,
      retryDelayMs: task.retryDelayMs,
      allowFailedDeps: task.allowFailedDeps === true,
      meta: task.meta ?? null,
    }
  })
  for (const task of normalized) {
    for (const dep of task.dependsOn) {
      if (!seen.has(dep)) throw new Error(`xyx parallel: 任务 ${task.id} 依赖不存在的任务：${dep}`)
    }
  }
  // 环检测（DFS 三色标记），报出环路方便改图。
  const byId = new Map(normalized.map((t) => [t.id, t]))
  const mark = new Map() // 1=在栈上 2=已完成
  const stack = []
  const visit = (id) => {
    mark.set(id, 1)
    stack.push(id)
    for (const dep of byId.get(id).dependsOn) {
      if (mark.get(dep) === 1) {
        const cycle = [...stack.slice(stack.indexOf(dep)), dep].join(' -> ')
        throw new Error(`xyx parallel: 任务依赖成环：${cycle}`)
      }
      if (!mark.has(dep)) visit(dep)
    }
    stack.pop()
    mark.set(id, 2)
  }
  for (const task of normalized) if (!mark.has(task.id)) visit(task.id)
  return normalized
}

export function createParallelService({ state, store, execute, now = () => new Date(), onEvent } = {}) {
  if (!state || typeof state !== 'object') throw new Error('xyx parallel: 需要 state')
  if (typeof execute !== 'function') throw new Error('xyx parallel: 需要注入 execute(botId, text, ctx)')
  if (!state.parallelBatches || typeof state.parallelBatches !== 'object') state.parallelBatches = {}
  if (!Array.isArray(state.parallelMailbox)) state.parallelMailbox = []

  function persist(record) {
    try {
      store?.save()
    } catch (err) {
      // 落盘失败不拖垮正在跑的活，但记在批次上不静默。
      if (record) record.persistError = errorInfo(err).message
    }
  }

  // --- 成员间消息邮箱 -------------------------------------------------
  function sendMessage({ fromBotId, toBotId, text, batchId = null, taskId = null } = {}) {
    if (typeof fromBotId !== 'string' || fromBotId.trim() === '') throw new Error('xyx parallel: 发消息要写 fromBotId')
    if (typeof toBotId !== 'string' || toBotId.trim() === '') throw new Error('xyx parallel: 发消息要写 toBotId')
    if (typeof text !== 'string' || text.trim() === '') throw new Error('xyx parallel: 消息内容不能为空')
    const message = {
      id: newId('pm'),
      fromBotId,
      toBotId,
      text,
      batchId,
      taskId,
      createdAt: now().toISOString(),
      ackAt: null,
    }
    state.parallelMailbox.push(message)
    store?.save()
    return { ...message }
  }

  function inbox(botId, { unreadOnly = false, limit = 100 } = {}) {
    return state.parallelMailbox
      .filter((m) => m.toBotId === botId && (!unreadOnly || m.ackAt === null))
      .slice(-Math.max(0, limit))
      .map((m) => ({ ...m }))
  }

  function unreadCount(botId) {
    return state.parallelMailbox.filter((m) => m.toBotId === botId && m.ackAt === null).length
  }

  // ack 只认收件人本人；重复 ack 幂等，ack 不存在的 id 报错不装成功。
  function ackMessage(botId, messageIds) {
    const ids = (Array.isArray(messageIds) ? messageIds : [messageIds]).map(String)
    const acked = []
    for (const id of ids) {
      const message = state.parallelMailbox.find((m) => m.id === id)
      if (!message) throw new Error(`xyx parallel: 消息不存在：${id}`)
      if (message.toBotId !== botId) throw new Error(`xyx parallel: 消息 ${id} 不是发给 ${botId} 的，不能代 ack`)
      if (message.ackAt === null) message.ackAt = now().toISOString()
      acked.push({ ...message })
    }
    store?.save()
    return acked
  }

  const mailbox = { send: sendMessage, inbox, ack: ackMessage, unreadCount }

  // --- 批次编排 -------------------------------------------------------
  function startBatch({
    title = '',
    tasks,
    concurrency = DEFAULT_PARALLEL_CONCURRENCY,
    timeoutMs = DEFAULT_TASK_TIMEOUT_MS,
    retries = 0,
    retryDelayMs = 1000,
    failFast = false,
    onEvent: batchOnEvent,
  } = {}) {
    const defs = normalizeTasks(tasks)
    const cap = Math.max(1, Math.floor(Number(concurrency)) || DEFAULT_PARALLEL_CONCURRENCY)
    const batchId = newId('pb')
    const startedAt = now()
    const record = {
      id: batchId,
      title: String(title ?? ''),
      status: 'running',
      concurrency: cap,
      failFast: failFast === true,
      createdAt: startedAt.toISOString(),
      finishedAt: null,
      tasks: defs.map((d) => ({
        id: d.id, botId: d.botId, text: d.text, dependsOn: [...d.dependsOn],
        status: 'pending', attempts: 0, result: null, error: null,
        startedAt: null, finishedAt: null, durationMs: null,
      })),
    }
    state.parallelBatches[batchId] = record
    persist(record)

    const runtime = new Map(defs.map((d, i) => [d.id, {
      def: d,
      rec: record.tasks[i],
      controller: null,
      cancelRequested: false,
      cancelResolve: null,
      cancelPromise: null,
    }]))
    let active = 0
    let finished = false
    let resolveBatch
    const promise = new Promise((resolve) => { resolveBatch = resolve })

    function counts() {
      const c = { total: record.tasks.length, pending: 0, running: 0, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 }
      for (const t of record.tasks) c[t.status] += 1
      return c
    }

    function emit(type, extra = {}) {
      const event = { type, batchId, title: record.title, counts: counts(), at: now().toISOString(), ...extra }
      for (const cb of [onEvent, batchOnEvent]) {
        try { cb?.(event) } catch { /* 进度回调抛错不拖垮批次 */ }
      }
    }

    function summary() {
      const c = counts()
      const allTerminal = c.pending === 0 && c.running === 0
      const status = !allTerminal
        ? 'running'
        : c.failed === 0 && c.skipped === 0 && c.cancelled === 0
          ? 'succeeded'
          : c.succeeded > 0
            ? 'partial'
            : c.cancelled === c.total && c.total > 0
              ? 'cancelled'
              : 'failed'
      const results = {}
      for (const t of record.tasks) if (t.status === 'succeeded') results[t.id] = t.result
      return {
        id: batchId,
        title: record.title,
        status,
        counts: c,
        tasks: record.tasks.map((t) => ({ ...t, dependsOn: [...t.dependsOn] })),
        results,
        createdAt: record.createdAt,
        finishedAt: record.finishedAt,
        durationMs: record.finishedAt
          ? Date.parse(record.finishedAt) - Date.parse(record.createdAt)
          : null,
      }
    }

    function finishIfDone() {
      if (finished) return
      if (!record.tasks.every((t) => TERMINAL.has(t.status))) return
      finished = true
      record.finishedAt = now().toISOString()
      record.status = summary().status
      persist(record)
      emit('batch-finished', { status: record.status })
      resolveBatch(summary())
    }

    function settle(rt, status, { result = null, error = null } = {}) {
      rt.rec.status = status
      rt.rec.result = result
      rt.rec.error = error
      rt.rec.finishedAt = now().toISOString()
      rt.rec.durationMs = rt.rec.startedAt
        ? Date.parse(rt.rec.finishedAt) - Date.parse(rt.rec.startedAt)
        : 0
      persist(record)
      emit(`task-${status}`, { taskId: rt.def.id, botId: rt.def.botId, attempts: rt.rec.attempts, error })
    }

    function cancelTask(taskId, reason = '已取消') {
      const rt = runtime.get(String(taskId))
      if (!rt) throw new Error(`xyx parallel: 本批没有这个任务：${taskId}`)
      if (TERMINAL.has(rt.rec.status)) return false
      rt.cancelRequested = true
      rt.cancelReason = reason
      if (rt.rec.status === 'pending') {
        settle(rt, 'cancelled', { error: { message: reason, code: 'CANCELLED' } })
        pump()
        finishIfDone()
      } else {
        rt.controller?.abort(new Error(reason))
        rt.cancelResolve?.()
      }
      return true
    }

    function cancelAll(reason = '整批已取消') {
      let n = 0
      for (const rt of runtime.values()) {
        if (!TERMINAL.has(rt.rec.status) && cancelTask(rt.def.id, reason)) n += 1
      }
      return n
    }

    function fillPlaceholders(rt) {
      return rt.def.text.replace(/\{\{\s*([\w-]+)(?:\.result)?\s*\}\}/g, (whole, depId) => {
        const dep = runtime.get(depId)
        return dep && dep.rec.status === 'succeeded' ? resultText(dep.rec.result) : whole
      })
    }

    async function runTask(rt) {
      const maxAttempts = 1 + Math.max(0, Math.floor(Number(rt.def.retries ?? retries)) || 0)
      const taskTimeout = rt.def.timeoutMs ?? timeoutMs
      const baseDelay = Math.max(0, Number(rt.def.retryDelayMs ?? retryDelayMs) || 0)
      rt.rec.status = 'running'
      rt.rec.startedAt = now().toISOString()
      rt.cancelPromise = new Promise((resolve) => { rt.cancelResolve = resolve })
      persist(record)
      emit('task-started', { taskId: rt.def.id, botId: rt.def.botId })

      const deps = {}
      for (const depId of rt.def.dependsOn) {
        const dep = runtime.get(depId)
        deps[depId] = { botId: dep.def.botId, status: dep.rec.status, result: dep.rec.result, error: dep.rec.error }
      }
      const text = fillPlaceholders(rt)

      let lastError = null
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (rt.cancelRequested) break
        rt.rec.attempts = attempt
        const controller = new AbortController()
        rt.controller = controller
        let timer = null
        try {
          const execPromise = Promise.resolve().then(() => execute(rt.def.botId, text, {
            signal: controller.signal,
            attempt,
            batchId,
            taskId: rt.def.id,
            title: record.title,
            deps,
            meta: rt.def.meta,
            send: (toBotId, msgText) => sendMessage({
              fromBotId: rt.def.botId, toBotId, text: msgText, batchId, taskId: rt.def.id,
            }),
            inbox: (opts) => inbox(rt.def.botId, opts),
            ack: (ids) => ackMessage(rt.def.botId, ids),
          }))
          execPromise.catch(() => {}) // 超时/取消后迟到的拒绝不许变成 unhandled
          const racers = [execPromise, rt.cancelPromise.then(() => {
            const err = new Error(rt.cancelReason ?? '已取消')
            err.code = 'CANCELLED'
            throw err
          })]
          if (taskTimeout !== null && taskTimeout !== undefined && Number(taskTimeout) > 0) {
            racers.push(new Promise((_, reject) => {
              timer = setTimeout(() => {
                const err = new Error(`任务 ${rt.def.id} 超时（${taskTimeout}ms）`)
                err.code = 'TIMEOUT'
                controller.abort(err)
                reject(err)
              }, Number(taskTimeout))
            }))
          }
          const result = await Promise.race(racers)
          if (rt.cancelRequested) break
          settle(rt, 'succeeded', { result: result ?? null })
          return
        } catch (err) {
          lastError = err
          if (rt.cancelRequested || err?.code === 'CANCELLED') break
          if (attempt < maxAttempts) {
            emit('task-retry', {
              taskId: rt.def.id, botId: rt.def.botId, attempt, error: errorInfo(err),
            })
            const delay = baseDelay * 2 ** (attempt - 1)
            if (delay > 0) {
              await Promise.race([
                new Promise((resolve) => setTimeout(resolve, delay)),
                rt.cancelPromise,
              ])
            }
          }
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
      if (rt.cancelRequested) {
        settle(rt, 'cancelled', { error: { message: rt.cancelReason ?? '已取消', code: 'CANCELLED' } })
      } else {
        settle(rt, 'failed', { error: errorInfo(lastError ?? new Error('任务失败')) })
        if (failFast) cancelAll('failFast：已有任务失败，整批取消')
      }
    }

    function pump() {
      // 先传播跳过：依赖已终结但没全成功、且不允许带失败依赖跑的，
      // 直接 skipped（连锁传播到下游的下游）。
      let changed = true
      while (changed) {
        changed = false
        for (const rt of runtime.values()) {
          if (rt.rec.status !== 'pending' || rt.def.allowFailedDeps) continue
          const depStates = rt.def.dependsOn.map((d) => runtime.get(d).rec.status)
          if (depStates.some((s) => TERMINAL.has(s) && s !== 'succeeded')
            && depStates.every((s) => TERMINAL.has(s))) {
            settle(rt, 'skipped', {
              error: { message: '上游任务未成功，本任务跳过', code: 'DEP_FAILED' },
            })
            changed = true
          }
        }
      }
      for (const rt of runtime.values()) {
        if (active >= cap) break
        if (rt.rec.status !== 'pending') continue
        const ready = rt.def.dependsOn.every((d) => {
          const s = runtime.get(d).rec.status
          return s === 'succeeded' || (rt.def.allowFailedDeps && TERMINAL.has(s))
        })
        if (!ready) continue
        active += 1
        runTask(rt)
          .catch((err) => { // runTask 内部已兜底，这里只防编排层自身意外
            if (!TERMINAL.has(rt.rec.status)) settle(rt, 'failed', { error: errorInfo(err) })
          })
          .finally(() => {
            active -= 1
            pump()
            finishIfDone()
          })
      }
    }

    emit('batch-started', { total: defs.length, concurrency: cap })
    pump()
    finishIfDone() // 空批次立刻收尾

    return {
      id: batchId,
      promise,
      cancel: cancelTask,
      cancelAll,
      get: summary,
    }
  }

  async function runBatch(options) {
    return startBatch(options).promise
  }

  function getBatch(batchId) {
    const record = state.parallelBatches[batchId]
    return record ? JSON.parse(JSON.stringify(record)) : null
  }

  function listBatches({ limit = 20 } = {}) {
    return Object.values(state.parallelBatches)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, Math.max(0, limit))
      .map((r) => JSON.parse(JSON.stringify(r)))
  }

  return {
    startBatch,
    runBatch,
    getBatch,
    listBatches,
    mailbox,
    sendMessage,
    inbox,
    ackMessage,
    unreadCount,
  }
}
