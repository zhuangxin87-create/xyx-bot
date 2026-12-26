// 能力对齐（0.18.0）：把 Muse 式能力里「本地能真做」的补齐。
//
// 本文件真实现（非占位）：
// ① 网页抓取 webFetch：公开 URL → 正文文本（去标签/脚本），SSRF 护栏
//    （拒 localhost/私网 IP/非 http(s)），超时与体积上限，错误人话。
// ② 网页搜索 webSearch：无 Key 的 DuckDuckGo Lite 端点（best-effort，
//    被限流/改版会明说失败，不编造结果）；配了 XYX_SEARCH_URL 可换自有端点。
// ③ 本地搜索 localSearch：记忆文件 + 对话框消息 + 知识库 + 工作区文本
//    文件全文检索，带出处与片段。
// ④ 任务队列：派活入队异步跑（并发上限、状态/重试/取消、重启恢复），
//    产出回对应对话框——「做到一半找得回来」的执行层。
// ⑤ 一次性提醒：指定日期时间提醒（区别于每日定时），到点落对话框。
// ⑥ 文件管理：工作区 inputs/outputs 内读文本/改名/删除（路径限定复用
//    exec-tools 的 resolveWithin，跳不出工作区）。
// ⑦ 记忆归档：全部记忆 .md 打包导出/导入恢复（路径校验，防穿越）。
// ⑧ 能力对照表 CAPABILITY_TABLE：已具备/本地已补/需 Key/做不了及原因，
//    面板与文档同源，诚实标注不夸大。

import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { resolveWithin, sanitizeFileName } from './exec-tools.js'

let seq = 0
function newId(prefix) {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

// ---------- ⑧ 能力对照表（与 docs/capabilities-0.18.0.md 同源） ----------
export const CAPABILITY_TABLE = [
  { area: '界面', muse: '对话为中心：左侧对话列表、消息流、底部输入、任务状态卡、附件、选项按钮', xyx: '0.18.0 新增对话式主界面 /xyx-team/chat：左列表带状态徽标、消息流、底部输入、任务卡、附件下载、选项按钮；保留紫色+自家吉祥物，不搬 Muse 品牌资产', status: 'done' },
  { area: '对话框与进度', muse: '一件事一个对话，列表看状态，断点续做', xyx: '一项目/一事件一对话框（0.12.0）+ 0.18.0 进度状态（进行中/做到一半/等你确认/已完成）、置顶、做到哪一步、断点续做入口', status: 'done' },
  { area: '长期记忆', muse: '跨会话记忆文件、人物/主题页、记忆搜索', xyx: '三层记忆（私记/群/团队，0.4.0）+ 0.18.0 本地全文搜索与记忆归档导出/导入；无向量语义检索（关键词检索）', status: 'done' },
  { area: '子任务派活', muse: '子代理并行干活、后台跑、结果回主对话', xyx: '15 岗派活/@交接（既有）+ 0.18.0 任务队列：入队异步跑、并发2、状态/重试/取消、重启恢复、产出回对话框', status: 'done' },
  { area: '定时/提醒', muse: 'cron 定时、一次性提醒、事件钩子', xyx: '每日定时派活/日报/提醒（0.15.0）+ 0.18.0 一次性日期时间提醒；电脑关机/程序没开时不跑（本地插件固有限制），无事件钩子', status: 'done' },
  { area: '文件读写', muse: '云电脑全盘文件读写、文档生成', xyx: '工作区 inputs/outputs 内读写/改名/删除/下载（0.15.0+0.18.0 文件管理）；出于安全不开放全盘任意路径，素材拷进 inputs', status: 'done' },
  { area: '代码执行', muse: '云端 shell 任意命令、装包、跑脚本', xyx: 'ffmpeg 真剪辑（白名单参数）；任意 shell 不开放——本地电脑上给模型任意命令权限风险过高，且宿主 DSH 本身有代码工具给岗位用', status: 'host' },
  { area: '网页抓取', muse: '抓公开网页正文', xyx: '0.18.0 webFetch 真抓取去噪；需登录/JS 渲染的页面抓不到（无浏览器内核）', status: 'done' },
  { area: '网页搜索', muse: '联网搜索（带来源）', xyx: '0.18.0 无 Key 搜索（DuckDuckGo Lite，best-effort，可能被限流）；稳定搜索需用户配搜索 API Key（XYX_SEARCH_URL）', status: 'key' },
  { area: '真浏览器操作', muse: '登录网站、点击、填表、购买', xyx: '做不了：插件无浏览器内核，宿主未开放浏览器控制；登录态操作请用户本人浏览器完成', status: 'host' },
  { area: '图片生成', muse: '直接生图/改图', xyx: '生图提示词交付卡（0.15.0，粘贴到即梦/可灵）；直接出图需用户配生图 API Key 后另接，未接前不假装出图', status: 'key' },
  { area: '视频生成/剪辑', muse: 'AI 视频生成 + 剪辑', xyx: 'ffmpeg 真剪辑（裁剪/拼接/烧字幕，需本机 ffmpeg）；AI 生成镜头需用户配视频模型 Key，未接', status: 'key' },
  { area: '语音转写/合成', muse: '录音转文字、语音播报', xyx: '做不了（本机无模型）：需用户配语音 API Key 或本机装 whisper 后另接；当前只有字幕文本产出', status: 'key' },
  { area: '数据看板', muse: '经营数据看板', xyx: '0.15.0 看板（任务/产出/token 估算）；外部平台数据（闲鱼/视频号等）无官方接口接不进来，不编造', status: 'done' },
  { area: '备份导出', muse: '云端持久化', xyx: '0.15.0 一键备份/导入（剔密钥）+ 0.18.0 记忆归档；数据在用户自己电脑，换机靠备份文件迁移', status: 'done' },
  { area: '多模型', muse: 'Muse 系列模型', xyx: 'DeepSeek 默认 + GPT/Gemini 可选（0.14.0，用户在 DSH 设置填 Key）；模型能力上限由所选模型决定', status: 'key' },
  { area: '工作台', muse: '目标/空间/Feed 等', xyx: '自媒体工作台（流水线/账号/日历/复盘）+ 知识库 + 企微/飞书渠道 + 微信客服模拟联调；无 Feed/目标系统', status: 'done' },
  { area: '账号连接器', muse: 'Gmail/日历/电商等官方连接器', xyx: '做不了：无第三方账号授权通道；只有飞书/企微渠道（用户配凭证）', status: 'host' },
  { area: '云端常驻', muse: '关机也跑、手机随时聊', xyx: '做不了：本地插件，电脑关机/DSH 没开就不跑；这是「数据不出本地」卖点的另一面', status: 'host' },
]
export const CAPABILITY_STATUS_LABEL = {
  done: '已具备（本地真跑通）',
  key: '需用户 Key / 外部服务',
  host: '宿主不支持 / 做不了',
}

// ---------- ① 网页抓取 ----------
const PRIVATE_HOST_RE = /^(localhost|.*\.local|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)$/i

export function assertPublicUrl(raw) {
  let url
  try { url = new URL(String(raw ?? '').trim()) } catch {
    throw new Error(`xyx web: 网址不合法：${JSON.stringify(raw)}`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`xyx web: 只抓 http/https 网页，收到 ${url.protocol}`)
  }
  if (PRIVATE_HOST_RE.test(url.hostname)) {
    throw new Error(`xyx web: 拒绝抓取本机/内网地址（${url.hostname}），防 SSRF`)
  }
  return url
}

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
}

export function extractTitle(html) {
  const m = String(html ?? '').match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  return m ? htmlToText(m[1]).slice(0, 200) : ''
}

const MAX_FETCH_BYTES = 2 * 1024 * 1024
export async function webFetch(rawUrl, { fetchImpl = fetch, timeoutMs = 20000, maxChars = 20000 } = {}) {
  const url = assertPublicUrl(rawUrl)
  let res
  try {
    res = await fetchImpl(url.toString(), {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'XYX-Bot/0.18 (+local plugin; public page fetch)' },
    })
  } catch (err) {
    throw new Error(`xyx web: 抓取失败（${url.hostname}）：${err?.name === 'TimeoutError' ? `超时 ${timeoutMs / 1000}s` : String(err?.message ?? err)}。页面可能需登录、被墙或不存在。`)
  }
  if (!res.ok) throw new Error(`xyx web: 抓取失败，HTTP ${res.status}（${url.toString()}）`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_FETCH_BYTES) throw new Error(`xyx web: 页面 ${(buf.length / 1048576).toFixed(1)}MB 超过 2MB 上限，已拒绝`)
  const html = buf.toString('utf8')
  const text = htmlToText(html)
  return {
    url: url.toString(),
    title: extractTitle(html),
    text: text.slice(0, maxChars),
    truncated: text.length > maxChars,
    chars: text.length,
    fetchedAt: new Date().toISOString(),
  }
}

// ---------- ② 网页搜索（无 Key best-effort） ----------
export function parseSearchHtml(html) {
  const out = []
  const re = /<a[^>]+class="result-link"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td[^>]+class="result-snippet"[^>]*>([\s\S]*?)<\/td>/gi
  let m
  while ((m = re.exec(String(html ?? ''))) && out.length < 10) {
    let link = m[1].replace(/&amp;/g, '&')
    const uddg = link.match(/[?&]uddg=([^&]+)/)
    if (uddg) { try { link = decodeURIComponent(uddg[1]) } catch { /* keep raw */ } }
    out.push({ title: htmlToText(m[2]), url: link, snippet: htmlToText(m[3]).slice(0, 300) })
  }
  return out
}

export async function webSearch(query, { fetchImpl = fetch, env = process.env, timeoutMs = 20000 } = {}) {
  const q = String(query ?? '').trim()
  if (!q) throw new Error('xyx web: 搜索词不能为空')
  const endpoint = env.XYX_SEARCH_URL || 'https://lite.duckduckgo.com/lite/'
  let res
  try {
    res = await fetchImpl(`${endpoint}?q=${encodeURIComponent(q)}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) XYX-Bot/0.18' },
    })
  } catch (err) {
    throw new Error(`xyx web: 搜索失败：${String(err?.message ?? err)}。无 Key 搜索是 best-effort，稳定搜索请配 XYX_SEARCH_URL 指向自有搜索端点。`)
  }
  if (!res.ok) throw new Error(`xyx web: 搜索失败，HTTP ${res.status}（可能被限流）。稍后再试，或配 XYX_SEARCH_URL。`)
  const results = parseSearchHtml(await res.text())
  if (results.length === 0) {
    throw new Error('xyx web: 搜索没解析到结果（端点改版或被拦截），不编造结果。配 XYX_SEARCH_URL 可换端点。')
  }
  return { query: q, results, source: endpoint, searchedAt: new Date().toISOString() }
}

// ---------- ③ 本地搜索 ----------
function snippetAround(text, needle, radius = 60) {
  const idx = text.toLowerCase().indexOf(needle.toLowerCase())
  if (idx < 0) return text.slice(0, radius * 2)
  return (idx > radius ? '…' : '') + text.slice(Math.max(0, idx - radius), idx + needle.length + radius).replace(/\s+/g, ' ')
}

function walkFiles(dir, exts, out = [], depth = 0) {
  if (depth > 4 || !existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue
    const p = join(dir, name)
    try {
      const st = statSync(p)
      if (st.isDirectory()) walkFiles(p, exts, out, depth + 1)
      else if (exts.includes(extname(name).toLowerCase()) && st.size <= 2 * 1024 * 1024) out.push(p)
    } catch { /* skip unreadable */ }
  }
  return out
}

export function createLocalSearch({ state, dataDir, knowledge } = {}) {
  function search(query, { limit = 20 } = {}) {
    const q = String(query ?? '').trim()
    if (!q) throw new Error('xyx search: 搜索词不能为空')
    const hits = []
    // 记忆文件
    for (const p of walkFiles(join(dataDir, 'memory'), ['.md'])) {
      const text = readFileSync(p, 'utf8')
      if (text.toLowerCase().includes(q.toLowerCase())) {
        hits.push({ source: '记忆', ref: relative(dataDir, p), title: basename(p), snippet: snippetAround(text, q) })
      }
    }
    // 对话框消息
    for (const d of Object.values(state.dialogs ?? {})) {
      for (const m of d.messages ?? []) {
        if (String(m.text ?? '').toLowerCase().includes(q.toLowerCase())) {
          hits.push({
            source: '对话框', ref: d.id, title: d.title,
            snippet: snippetAround(String(m.text), q), at: m.at,
          })
          break
        }
      }
    }
    // 知识库
    if (knowledge?.search) {
      try {
        for (const h of knowledge.search(q, { limit: 5 })) {
          hits.push({ source: '知识库', ref: h.docId ?? h.id ?? '', title: h.title ?? '知识库文档', snippet: snippetAround(String(h.text ?? h.snippet ?? ''), q) })
        }
      } catch { /* knowledge search optional */ }
    }
    // 工作区文本文件
    for (const p of walkFiles(join(dataDir, 'workspace'), ['.md', '.txt', '.csv', '.json', '.srt'])) {
      const text = readFileSync(p, 'utf8')
      if (text.toLowerCase().includes(q.toLowerCase())) {
        hits.push({ source: '工作区文件', ref: relative(dataDir, p), title: basename(p), snippet: snippetAround(text, q) })
      }
    }
    return { query: q, total: hits.length, hits: hits.slice(0, limit) }
  }
  return { search }
}

// ---------- ④ 任务队列 + ⑤ 一次性提醒 ----------
export const TASK_STATUSES = { queued: '排队中', running: '进行中', done: '已完成', failed: '失败（可重试）', cancelled: '已取消' }

export function createTaskQueue({ state, store, execute, concurrency = 2 } = {}) {
  if (!Array.isArray(state.taskQueue)) state.taskQueue = []
  if (!Array.isArray(state.reminders)) state.reminders = []
  let running = 0
  let timer = null
  // 重启恢复：上次 running 的任务进程已死，标回排队并注明，不假装还在跑。
  let recovered = false
  for (const t of state.taskQueue) {
    if (t.status === 'running') {
      t.status = 'queued'
      t.note = '上次执行被重启打断，已重新排队'
      recovered = true
    }
  }
  if (recovered) store.save()

  function list() {
    return [...state.taskQueue].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
  }
  function enqueue(def = {}) {
    const text = String(def.text ?? '').trim()
    if (!text) throw new Error('xyx queue: 任务内容不能为空')
    if (!def.botId || !state.bots?.[def.botId]) throw new Error(`xyx queue: unknown bot: ${def.botId}`)
    const task = {
      id: newId('task'), botId: def.botId, text,
      title: String(def.title ?? text.split('\n')[0]).slice(0, 60),
      dialogId: def.dialogId ?? null,
      status: 'queued', attempts: 0, note: null, error: null,
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null,
    }
    state.taskQueue.push(task)
    if (state.taskQueue.length > 200) state.taskQueue = state.taskQueue.slice(-200)
    store.save()
    void pump()
    return task
  }
  async function pump() {
    while (running < concurrency) {
      const next = state.taskQueue.find((t) => t.status === 'queued')
      if (!next) return
      running += 1
      next.status = 'running'
      next.attempts += 1
      next.startedAt = new Date().toISOString()
      next.error = null
      store.save()
      try {
        const result = await execute(next)
        if (next.status === 'running') {
          next.status = 'done'
          next.dialogId = result?.dialogId ?? next.dialogId
          next.finishedAt = new Date().toISOString()
        }
      } catch (err) {
        if (next.status === 'running') {
          next.status = 'failed'
          next.error = String(err?.message ?? err)
          next.finishedAt = new Date().toISOString()
        }
      } finally {
        running -= 1
        store.save()
        void pump()
      }
    }
  }
  function retry(taskId) {
    const t = state.taskQueue.find((x) => x.id === taskId)
    if (!t) throw new Error(`xyx queue: unknown task: ${taskId}`)
    if (!['failed', 'cancelled'].includes(t.status)) throw new Error(`xyx queue: 任务当前状态「${TASK_STATUSES[t.status]}」，只有失败/取消的能重试`)
    t.status = 'queued'; t.error = null
    store.save()
    void pump()
    return t
  }
  function cancel(taskId) {
    const t = state.taskQueue.find((x) => x.id === taskId)
    if (!t) throw new Error(`xyx queue: unknown task: ${taskId}`)
    if (t.status === 'done') throw new Error('xyx queue: 已完成的任务不能取消')
    t.status = 'cancelled'
    store.save()
    return t
  }
  // 一次性提醒
  function addReminder(def = {}) {
    const text = String(def.text ?? '').trim()
    if (!text) throw new Error('xyx reminder: 提醒内容不能为空')
    const at = new Date(def.at)
    if (Number.isNaN(at.getTime())) throw new Error(`xyx reminder: 时间不合法：${JSON.stringify(def.at)}（用如 2026-12-24T09:00）`)
    const r = {
      id: newId('rem'), text, at: at.toISOString(),
      botId: def.botId ?? null, dialogId: def.dialogId ?? null,
      done: false, createdAt: new Date().toISOString(), firedAt: null,
    }
    state.reminders.push(r)
    store.save()
    return r
  }
  function listReminders() {
    return [...state.reminders].sort((a, b) => String(a.at).localeCompare(String(b.at)))
  }
  function deleteReminder(id) {
    const i = state.reminders.findIndex((r) => r.id === id)
    if (i < 0) throw new Error(`xyx reminder: unknown reminder: ${id}`)
    const [gone] = state.reminders.splice(i, 1)
    store.save()
    return gone
  }
  async function fireDueReminders(now = new Date(), onFire) {
    const due = state.reminders.filter((r) => !r.done && new Date(r.at).getTime() <= now.getTime())
    for (const r of due) {
      r.done = true
      r.firedAt = now.toISOString()
      store.save()
      if (onFire) await onFire(r)
    }
    return due
  }
  function startTimer(onFire) {
    if (timer) return
    timer = setInterval(() => { void fireDueReminders(new Date(), onFire) }, 30000)
    timer.unref?.()
  }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null } }
  return { list, enqueue, retry, cancel, pump, addReminder, listReminders, deleteReminder, fireDueReminders, startTimer, stopTimer }
}

// ---------- ⑥ 文件管理 + ⑦ 记忆归档 ----------
export function createFileManager({ dataDir } = {}) {
  const dirs = { inputs: join(dataDir, 'workspace', 'inputs'), outputs: join(dataDir, 'workspace', 'outputs') }
  function dirOf(kind) {
    if (!dirs[kind]) throw new Error(`xyx files: unknown file kind: ${kind}（只管 inputs/outputs）`)
    mkdirSync(dirs[kind], { recursive: true })
    return dirs[kind]
  }
  function readText({ kind = 'outputs', name } = {}) {
    const target = resolveWithin(dirOf(kind), basename(String(name ?? '')))
    if (!existsSync(target)) throw new Error(`xyx files: unknown file: ${name}`)
    if (!['.md', '.txt', '.csv', '.json', '.srt'].includes(extname(target).toLowerCase())) {
      throw new Error('xyx files: 只读文本类文件（md/txt/csv/json/srt），二进制请下载')
    }
    const text = readFileSync(target, 'utf8')
    return { name: basename(target), kind, chars: text.length, text: text.slice(0, 50000), truncated: text.length > 50000 }
  }
  function rename({ kind = 'outputs', name, newName } = {}) {
    const dir = dirOf(kind)
    const from = resolveWithin(dir, basename(String(name ?? '')))
    if (!existsSync(from)) throw new Error(`xyx files: unknown file: ${name}`)
    const clean = sanitizeFileName(newName, extname(from) || '.md')
    const to = resolveWithin(dir, clean)
    if (existsSync(to)) throw new Error(`xyx files: 目标文件已存在：${clean}`)
    renameSync(from, to)
    return { kind, name: clean, renamedFrom: basename(from) }
  }
  function remove({ kind = 'outputs', name } = {}) {
    const target = resolveWithin(dirOf(kind), basename(String(name ?? '')))
    if (!existsSync(target)) throw new Error(`xyx files: unknown file: ${name}`)
    rmSync(target)
    return { kind, name: basename(target), deleted: true }
  }
  function exportMemoryArchive() {
    const root = join(dataDir, 'memory')
    const files = walkFiles(root, ['.md']).map((p) => ({
      path: relative(root, p).split(sep).join('/'),
      content: readFileSync(p, 'utf8'),
    }))
    return { format: 'xyx-memory-archive', version: 1, exportedAt: new Date().toISOString(), files }
  }
  function importMemoryArchive(archive, { overwrite = false } = {}) {
    if (!archive || archive.format !== 'xyx-memory-archive' || !Array.isArray(archive.files)) {
      throw new Error('xyx files: 不是 XYX 记忆归档（format 应为 xyx-memory-archive）')
    }
    const root = join(dataDir, 'memory')
    let written = 0; let skipped = 0
    for (const f of archive.files) {
      const target = resolveWithin(root, String(f.path ?? ''))
      if (!target.endsWith('.md')) { skipped += 1; continue }
      if (existsSync(target) && !overwrite) { skipped += 1; continue }
      mkdirSync(resolve(target, '..'), { recursive: true })
      writeFileSync(target, String(f.content ?? ''), 'utf8')
      written += 1
    }
    return { written, skipped }
  }
  return { readText, rename, remove, exportMemoryArchive, importMemoryArchive }
}
