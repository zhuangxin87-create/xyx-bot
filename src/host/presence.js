// 忙闲状态（0.5.0）：谁正在干活、干什么，面板一眼看清。
//
// 纯内存、不落盘：忙闲是「此刻」的事实，进程重启后所有 Bot 本来
// 就都空闲，落盘只会留下假忙。turns.js 每轮对话 begin/end 打点，
// 群派活/群聊/私聊/渠道回复都走 turns，所以一处打点全覆盖。
// 同一 Bot 可被多个房间并发驱动，计数而非布尔，最后一个结束才空闲。

export function createPresence() {
  const busy = new Map() // botId -> { count, task, since }

  function begin(botId, task) {
    if (!botId) return
    const cur = busy.get(botId)
    if (cur) {
      cur.count += 1
      if (task) cur.task = String(task).slice(0, 60)
    } else {
      busy.set(botId, { count: 1, task: String(task ?? '').slice(0, 60), since: new Date().toISOString() })
    }
  }

  function end(botId) {
    const cur = busy.get(botId)
    if (!cur) return
    cur.count -= 1
    if (cur.count <= 0) busy.delete(botId)
  }

  // Snapshot for the panel state: every roster Bot gets an entry so the
  // UI never has to guess; unknown ids in the map are dropped.
  function snapshot(botIds = []) {
    const out = {}
    for (const id of botIds) {
      const cur = busy.get(id)
      out[id] = cur
        ? { status: 'busy', task: cur.task, since: cur.since }
        : { status: 'idle', task: '', since: null }
    }
    return out
  }

  function isBusy(botId) {
    return busy.has(botId)
  }

  return { begin, end, snapshot, isBusy }
}
