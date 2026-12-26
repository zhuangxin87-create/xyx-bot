// 备份导出 / 导入恢复（0.15.0）：团队 + 知识库 + 对话框一键打包。
//
// 导出是单个 JSON 文件（面板下载保存）：成员/群/对话框/交接/
// 工作台/价格锁/定时任务/项目模板 + 知识库文档全文。
// 不含任何密钥：状态里本来就不存 Key，导出时再防御性剔除
// 疑似密钥字段（secret/token/key/password 命名）。
//
// 导入校验（代码强制）：格式标记 + 版本 + 结构逐项检查 + 大小
// 上限；两种模式——replace 整体恢复（导入前自动把当前状态
// 备份成文件落工作区 outputs，可回滚）、merge 合并（同 id 跳过
// 不覆盖）。校验不过整包拒绝，不写一半。

export const BACKUP_FORMAT = 'xyx-bot-backup'
export const BACKUP_VERSION = 1
const MAX_BACKUP_BYTES = 50 * 1024 * 1024
const STATE_KEYS = [
  'bots', 'rooms', 'dialogs', 'handoffs', 'roomLog', 'exchanges',
  'studio', 'priceLocks', 'schedules', 'scheduleRuns', 'projects',
  'wizard', 'onboarding', 'settings', 'execLog', 'taskQueue', 'reminders',
]
const SECRET_KEY_RE = /(secret|token|password|api[_-]?key|aes|credential)/i

function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k) && typeof v === 'string' && v.length > 0) continue
      out[k] = stripSecrets(v)
    }
    return out
  }
  return value
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function validateBackup(data) {
  const errors = []
  if (!isPlainObject(data)) return ['备份内容不是 JSON 对象']
  if (data.format !== BACKUP_FORMAT) errors.push(`格式标记不对（应为 ${BACKUP_FORMAT}，收到 ${JSON.stringify(data.format)}）`)
  if (data.version !== BACKUP_VERSION) errors.push(`备份版本不支持（应为 ${BACKUP_VERSION}，收到 ${JSON.stringify(data.version)}）`)
  if (!isPlainObject(data.state)) {
    errors.push('备份里没有 state（团队状态）')
    return errors
  }
  const s = data.state
  if (!isPlainObject(s.bots)) errors.push('state.bots 不是对象')
  else {
    for (const [id, bot] of Object.entries(s.bots)) {
      if (!isPlainObject(bot) || typeof bot.name !== 'string' || !bot.name.trim()) {
        errors.push(`成员 ${id} 结构不完整（缺 name）`)
        break
      }
    }
  }
  if (s.dialogs !== undefined && !isPlainObject(s.dialogs)) errors.push('state.dialogs 不是对象')
  if (isPlainObject(s.dialogs)) {
    for (const [id, d] of Object.entries(s.dialogs)) {
      if (!isPlainObject(d) || !Array.isArray(d.messages)) {
        errors.push(`对话框 ${id} 结构不完整（缺 messages 数组）`)
        break
      }
    }
  }
  if (s.rooms !== undefined && !isPlainObject(s.rooms)) errors.push('state.rooms 不是对象')
  if (data.knowledge !== undefined && !Array.isArray(data.knowledge)) errors.push('knowledge 不是数组')
  if (Array.isArray(data.knowledge)) {
    for (const doc of data.knowledge) {
      if (!isPlainObject(doc) || typeof doc.name !== 'string' || !Array.isArray(doc.chunks)) {
        errors.push('知识库文档结构不完整（缺 name/chunks）')
        break
      }
    }
  }
  return errors
}

export function createBackupService({ state, store, knowledge, exec, appVersion } = {}) {
  function exportBackup() {
    const statePart = {}
    for (const key of STATE_KEYS) {
      if (state[key] !== undefined) statePart[key] = structuredClone(state[key])
    }
    const docs = knowledge
      ? knowledge.listDocuments().map((summary) => {
          try {
            return knowledge.getDocument({ scope: summary.scope, botId: summary.botId ?? undefined, docId: summary.id })
          } catch {
            return null
          }
        }).filter(Boolean)
      : []
    const backup = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      appVersion: appVersion ?? null,
      exportedAt: new Date().toISOString(),
      note: 'XYX Bot 备份：团队+知识库+对话框。不含任何密钥（Key 只在本地环境变量/DSH 设置里，换机后需重新填）。',
      counts: {
        bots: Object.keys(statePart.bots ?? {}).length,
        dialogs: Object.keys(statePart.dialogs ?? {}).length,
        rooms: Object.keys(statePart.rooms ?? {}).length,
        knowledgeDocs: docs.length,
        schedules: Object.keys(statePart.schedules ?? {}).length,
      },
      state: stripSecrets(statePart),
      knowledge: stripSecrets(docs),
    }
    return backup
  }

  function importBackup(data, { mode = 'merge' } = {}) {
    if (!['merge', 'replace'].includes(mode)) {
      throw new Error(`xyx backup: 导入模式只支持 merge 合并 / replace 整体恢复，收到 ${JSON.stringify(mode)}`)
    }
    const raw = typeof data === 'string' ? data : JSON.stringify(data ?? null)
    if (Buffer.byteLength(raw, 'utf8') > MAX_BACKUP_BYTES) {
      throw new Error('xyx backup: 备份文件超过 50MB 上限，已拒绝')
    }
    let parsed = data
    if (typeof data === 'string') {
      try { parsed = JSON.parse(data) } catch { throw new Error('xyx backup: 备份文件不是合法 JSON') }
    }
    const errors = validateBackup(parsed)
    if (errors.length) {
      throw new Error(`xyx backup: 备份校验未通过，整包拒绝（未写入任何数据）：${errors.join('；')}`)
    }

    const report = { mode, imported: {}, skipped: {}, knowledgeImported: 0, knowledgeSkipped: 0, preImportBackupFile: null }

    if (mode === 'replace' && exec) {
      // 整体恢复前先把当前状态备份落文件，后悔了能导回来。
      const current = exportBackup()
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const file = exec.writeTextOutput({
        name: `导入前自动备份-${stamp}.json`,
        content: JSON.stringify(current, null, 2),
      })
      report.preImportBackupFile = file.name
    }

    const incoming = parsed.state
    for (const key of STATE_KEYS) {
      if (incoming[key] === undefined) continue
      const value = structuredClone(incoming[key])
      if (mode === 'replace') {
        state[key] = value
        report.imported[key] = isPlainObject(value) ? Object.keys(value).length : Array.isArray(value) ? value.length : 1
        continue
      }
      // merge：对象型按 id 合并、同 id 跳过；数组型整体跳过（日志类不合并防重复）；
      // 单例型（工作台/设置/向导）本机已有就不动，避免半合并出怪状态。
      if (['studio', 'settings', 'wizard', 'onboarding'].includes(key)) {
        if (state[key] === undefined || state[key] === null) {
          state[key] = value
          report.imported[key] = 1
        } else {
          report.skipped[key] = 1
        }
      } else if (isPlainObject(value)) {
        if (!isPlainObject(state[key])) state[key] = {}
        let added = 0
        let skipped = 0
        for (const [id, entry] of Object.entries(value)) {
          if (state[key][id] !== undefined) skipped += 1
          else { state[key][id] = entry; added += 1 }
        }
        report.imported[key] = added
        if (skipped) report.skipped[key] = skipped
      } else {
        report.skipped[key] = Array.isArray(value) ? value.length : 1
      }
    }
    store.save()

    // 知识库：逐篇灌回（同名同范围会覆盖为备份版，这是恢复语义）；
    // bot 私库的 Bot 不存在则跳过并计数，不硬塞。
    if (knowledge && Array.isArray(parsed.knowledge)) {
      for (const doc of parsed.knowledge) {
        const scope = doc.scope === 'bot' ? 'bot' : 'team'
        if (scope === 'bot' && !state.bots?.[doc.botId]) {
          report.knowledgeSkipped += 1
          continue
        }
        const content = doc.chunks.map((c) => c.text).join('\n\n')
        if (!content.trim()) { report.knowledgeSkipped += 1; continue }
        knowledge.addDocument({
          scope, botId: scope === 'bot' ? doc.botId : undefined,
          name: doc.name, content, format: doc.format, source: doc.source ?? 'backup-import',
        })
        report.knowledgeImported += 1
      }
    }
    return report
  }

  return { exportBackup, importBackup }
}
