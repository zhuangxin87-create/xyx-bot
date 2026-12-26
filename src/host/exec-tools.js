// 真执行工具（0.15.0）：对话框里能真干活，不只是聊天。
//
// 三类真产出：
// ① ffmpeg 剪辑任务（裁剪 trim / 拼接 concat / 烧字幕 subtitle），
//    参数化白名单——只接受结构化参数（文件名 + 数字 + 字幕文本），
//    命令以参数数组 spawn、绝不拼 shell 字符串，注入面为零；
// ② 生图提示词交付卡：结构化生成中英提示词 + 负面词 + 尺寸参数，
//    落成 .md 文件可下载（本机没有生图模型，不假装出图，卡片明示
//    拿去即梦/可灵/Midjourney 等工具粘贴使用）；
// ③ 文件产出：文本类产出（md/txt/csv/json/srt）落文件 + 下载链接。
//
// 安全边界（代码强制）：
// - 所有文件只进出工作区 <dataDir>/workspace/{inputs,outputs}，
//   路径解析后必须仍在工作区内（.. / 绝对路径 / 符号链接一律拒）；
// - 输入扩展名白名单，输出名清洗，单文件大小上限；
// - ffmpeg 参数逐个校验类型与范围，未知 op / 未知参数直接拒。

import { spawn } from 'node:child_process'
import {
  existsSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  statSync, writeFileSync,
} from 'node:fs'
import { basename, extname, join, resolve, sep } from 'node:path'

export const INPUT_EXTS = ['.mp4', '.mov', '.mkv', '.webm', '.mp3', '.wav', '.m4a', '.png', '.jpg', '.jpeg']
export const TEXT_OUTPUT_EXTS = ['.md', '.txt', '.csv', '.json', '.srt']
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
export const MAX_TEXT_BYTES = 2 * 1024 * 1024
const FFMPEG_TIMEOUT_MS = 10 * 60 * 1000

let seq = 0
function newId(prefix) {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

// 输出文件名清洗：只留安全字符，拒绝路径分隔与隐藏文件。
export function sanitizeFileName(name, fallbackExt = '.md') {
  const raw = basename(String(name ?? '').trim())
  const ext = extname(raw).toLowerCase()
  const stem = (ext ? raw.slice(0, -ext.length) : raw)
    .replace(/[^\w一-鿿-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'output'
  return `${stem}${ext || fallbackExt}`
}

// 路径限定：解析后必须在 root 内；文件已存在时再查 realpath 防符号链接外跳。
export function resolveWithin(root, name) {
  const clean = String(name ?? '').trim()
  if (!clean) throw new Error('xyx exec: 文件名不能为空')
  if (clean.includes('\0')) throw new Error('xyx exec: 文件名不合法')
  const rootAbs = resolve(root)
  const target = resolve(rootAbs, clean)
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    throw new Error(`xyx exec: 路径超出工作区，已拒绝：${clean}`)
  }
  if (existsSync(target)) {
    const realRoot = realpathSync(rootAbs)
    const realTarget = realpathSync(target)
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      throw new Error(`xyx exec: 路径经符号链接跳出工作区，已拒绝：${clean}`)
    }
  }
  return target
}

function numParam(value, label, { min = 0, max = 86400, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new Error(`xyx exec: 缺参数 ${label}`)
    return null
  }
  const n = Number(value)
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`xyx exec: 参数 ${label} 必须是 ${min}–${max} 之间的数字，收到 ${JSON.stringify(value)}`)
  }
  return n
}

const CONTENT_TYPES = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
}
export function contentTypeFor(name) {
  return CONTENT_TYPES[extname(String(name)).toLowerCase()] ?? 'application/octet-stream'
}

// 生图提示词交付卡：确定性结构化拼装，不烧模型、不假装出图。
export const IMAGE_ASPECTS = {
  '1:1': { size: '1024×1024', note: '头像/商品主图' },
  '3:4': { size: '1080×1440', note: '小红书图文' },
  '9:16': { size: '1080×1920', note: '竖版短视频封面' },
  '16:9': { size: '1920×1080', note: '横版封面/横幅' },
  '4:3': { size: '1440×1080', note: '横版配图' },
}
export function buildImagePromptCard(def = {}) {
  const subject = String(def.subject ?? '').trim()
  if (!subject) throw new Error('xyx exec: 生图提示词卡要写清画面主体（subject）')
  const aspect = IMAGE_ASPECTS[def.aspect] ? def.aspect : '3:4'
  const style = String(def.style ?? '').trim()
  const scene = String(def.scene ?? '').trim()
  const mood = String(def.mood ?? '').trim()
  const textInImage = String(def.textInImage ?? '').trim()
  const zhParts = [subject, scene, style, mood].filter(Boolean)
  const zh = `${zhParts.join('，')}。构图干净、主体突出、光线自然、高清细节${textInImage ? `；画面文字「${textInImage}」逐字准确、字形完整` : '；画面不出现文字'}。`
  const enParts = [
    String(def.subjectEn ?? '').trim() || subject,
    String(def.sceneEn ?? '').trim(),
    String(def.styleEn ?? '').trim() || style,
    mood,
  ].filter(Boolean)
  const en = `${enParts.join(', ')}, clean composition, clear focal subject, natural lighting, high detail${textInImage ? `, exact text "${textInImage}"` : ', no text, no watermark'}`
  const negative = '模糊, 低清, 变形, 多余手指, 乱码文字, 水印, logo, 过曝, 噪点'
  const negativeEn = 'blurry, low-res, deformed, extra fingers, garbled text, watermark, logo, overexposed, noisy'
  const card = {
    kind: 'image-prompt',
    title: String(def.title ?? '').trim() || `生图提示词 · ${subject.slice(0, 24)}`,
    subject, scene, style, mood, textInImage,
    aspect, size: IMAGE_ASPECTS[aspect].size, aspectNote: IMAGE_ASPECTS[aspect].note,
    promptZh: zh, promptEn: en, negative, negativeEn,
    usage: '复制中文或英文提示词到即梦 / 可灵 / Midjourney / DALL·E 等生图工具粘贴生成；比例选 ' + aspect + '（' + IMAGE_ASPECTS[aspect].size + '）。本卡是提示词交付，本机未直接生成图片。',
  }
  card.markdown = [
    `# ${card.title}`, '',
    `- 比例：${aspect}（${card.size}，${card.aspectNote}）`,
    `- 主体：${subject}`,
    scene ? `- 场景：${scene}` : '',
    style ? `- 风格：${style}` : '',
    mood ? `- 氛围：${mood}` : '',
    textInImage ? `- 画面文字：${textInImage}` : '- 画面文字：无',
    '', '## 中文提示词（即梦/可灵直接粘贴）', '', zh,
    '', '## English Prompt (Midjourney / DALL·E)', '', en,
    '', '## 负面词', '', negative, '', negativeEn,
    '', '## 用法', '', card.usage, '',
    '— XYX Bot 生图提示词交付卡（提示词交付，未在本机生成图片）',
  ].filter((l) => l !== '').join('\n')
  return card
}

export function createExecService({ state, store, dataDir, ffmpegPath, ffprobePath, runImpl } = {}) {
  const workspaceDir = join(dataDir, 'workspace')
  const inputsDir = join(workspaceDir, 'inputs')
  const outputsDir = join(workspaceDir, 'outputs')
  mkdirSync(inputsDir, { recursive: true })
  mkdirSync(outputsDir, { recursive: true })
  if (!Array.isArray(state.execLog)) state.execLog = []
  const ffmpegBin = ffmpegPath ?? process.env.XYX_FFMPEG_PATH ?? 'ffmpeg'
  const ffprobeBin = ffprobePath ?? process.env.XYX_FFPROBE_PATH ?? 'ffprobe'

  function logRun(entry) {
    state.execLog.push({ id: newId('exec'), at: new Date().toISOString(), ...entry })
    if (state.execLog.length > 200) state.execLog = state.execLog.slice(-200)
    store.save()
  }

  function run(bin, args, { timeoutMs = FFMPEG_TIMEOUT_MS } = {}) {
    if (runImpl) return runImpl(bin, args)
    return new Promise((resolvePromise, reject) => {
      const child = spawn(bin, args, { shell: false, windowsHide: true })
      let stderr = ''
      let stdout = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error(`xyx exec: ${bin} 超时（${Math.round(timeoutMs / 1000)}s）已终止`))
      }, timeoutMs)
      child.stderr.on('data', (c) => { stderr = (stderr + c.toString()).slice(-4000) })
      child.stdout.on('data', (c) => { stdout = (stdout + c.toString()).slice(-4000) })
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(new Error(err.code === 'ENOENT'
          ? `xyx exec: 本机没找到 ${bin}。Windows 请安装 ffmpeg 并加入 PATH，或设环境变量 XYX_FFMPEG_PATH 指向 ffmpeg.exe 后重开。`
          : `xyx exec: ${bin} 启动失败：${err.message}`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolvePromise({ stderr, stdout })
        else reject(new Error(`xyx exec: ${bin} 执行失败（退出码 ${code}）：${stderr.split('\n').filter(Boolean).slice(-3).join(' | ')}`))
      })
    })
  }

  async function ffmpegAvailable() {
    try {
      await run(ffmpegBin, ['-version'], { timeoutMs: 10000 })
      return { available: true, bin: ffmpegBin }
    } catch (err) {
      return { available: false, bin: ffmpegBin, message: String(err?.message ?? err) }
    }
  }

  function listDir(dir, kind) {
    return readdirSync(dir)
      .filter((f) => !f.startsWith('.'))
      .map((name) => {
        try {
          const st = statSync(join(dir, name))
          if (!st.isFile()) return null
          return {
            name, kind, size: st.size,
            modifiedAt: st.mtime.toISOString(),
            downloadPath: `/api/xyx-team/files/download?kind=${kind}&name=${encodeURIComponent(name)}`,
          }
        } catch { return null }
      })
      .filter(Boolean)
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
  }

  function listFiles() {
    return {
      workspaceDir, inputsDir, outputsDir,
      inputs: listDir(inputsDir, 'inputs'),
      outputs: listDir(outputsDir, 'outputs'),
    }
  }

  // 上传素材进 inputs（面板选文件 base64 传入；大文件直接拷进 inputs 文件夹）。
  function uploadInput({ name, dataBase64 } = {}) {
    const clean = sanitizeFileName(name, '.mp4')
    if (!INPUT_EXTS.includes(extname(clean).toLowerCase())) {
      throw new Error(`xyx exec: 素材类型只收 ${INPUT_EXTS.join(' ')}，收到 ${clean}`)
    }
    if (typeof dataBase64 !== 'string' || !dataBase64) throw new Error('xyx exec: 上传内容为空')
    const buf = Buffer.from(dataBase64, 'base64')
    if (buf.length === 0) throw new Error('xyx exec: 上传内容解码后为空')
    if (buf.length > MAX_UPLOAD_BYTES) {
      throw new Error(`xyx exec: 文件 ${(buf.length / 1048576).toFixed(1)}MB 超过面板上传上限 100MB；大文件请直接拷进工作区 inputs 文件夹：${inputsDir}`)
    }
    const target = resolveWithin(inputsDir, clean)
    writeFileSync(target, buf)
    logRun({ kind: 'upload', ok: true, outputName: clean, size: buf.length })
    return { name: clean, kind: 'inputs', size: buf.length, downloadPath: `/api/xyx-team/files/download?kind=inputs&name=${encodeURIComponent(clean)}` }
  }

  // 文本类文件产出：落 outputs + 下载链接。
  function writeTextOutput({ name, content } = {}) {
    const clean = sanitizeFileName(name, '.md')
    if (!TEXT_OUTPUT_EXTS.includes(extname(clean).toLowerCase())) {
      throw new Error(`xyx exec: 文件产出只收文本类 ${TEXT_OUTPUT_EXTS.join(' ')}，收到 ${clean}（视频产出走 ffmpeg 剪辑）`)
    }
    const text = String(content ?? '')
    if (!text.trim()) throw new Error('xyx exec: 文件产出内容不能为空')
    if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) throw new Error('xyx exec: 文件产出超过 2MB 上限')
    const target = resolveWithin(outputsDir, clean)
    writeFileSync(target, text, 'utf8')
    const size = statSync(target).size
    logRun({ kind: 'file', ok: true, outputName: clean, size })
    return {
      name: clean, kind: 'outputs', size,
      downloadPath: `/api/xyx-team/files/download?kind=outputs&name=${encodeURIComponent(clean)}`,
    }
  }

  function readForDownload({ kind = 'outputs', name } = {}) {
    if (!['inputs', 'outputs'].includes(kind)) throw new Error(`xyx exec: unknown file kind: ${kind}`)
    const dir = kind === 'inputs' ? inputsDir : outputsDir
    const target = resolveWithin(dir, basename(String(name ?? '')))
    if (!existsSync(target) || !statSync(target).isFile()) {
      throw new Error(`xyx exec: unknown file: ${name}`)
    }
    return {
      name: basename(target),
      contentType: contentTypeFor(target),
      size: statSync(target).size,
      buffer: readFileSync(target),
    }
  }

  function requireInput(name) {
    const clean = basename(String(name ?? '').trim())
    if (!INPUT_EXTS.includes(extname(clean).toLowerCase())) {
      throw new Error(`xyx exec: 输入素材类型只收 ${INPUT_EXTS.join(' ')}，收到 ${clean || '(空)'}`)
    }
    const target = resolveWithin(inputsDir, clean)
    if (!existsSync(target)) {
      throw new Error(`xyx exec: 工作区 inputs 里没有「${clean}」。先在工具页上传，或把文件拷进 ${inputsDir}`)
    }
    return { name: clean, path: target }
  }

  function outputTarget(name, ext) {
    let clean = sanitizeFileName(name || `out-${Date.now().toString(36)}${ext}`, ext)
    if (extname(clean).toLowerCase() !== ext) clean = clean.replace(/\.[^.]*$/, '') + ext
    // 同名不覆盖：自动加序号，旧产出不丢。
    let candidate = clean
    let n = 2
    while (existsSync(join(outputsDir, candidate))) {
      candidate = clean.replace(/(\.[^.]*)$/, `-${n}$1`)
      n += 1
    }
    return { name: candidate, path: resolveWithin(outputsDir, candidate) }
  }

  async function probeDuration(path) {
    try {
      const { stdout } = await run(ffprobeBin, [
        '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', path,
      ], { timeoutMs: 30000 })
      const sec = Number.parseFloat(String(stdout).trim())
      return Number.isFinite(sec) ? Math.round(sec * 10) / 10 : null
    } catch {
      return null // ffprobe 缺失不挡剪辑，时长未知就明说未知
    }
  }

  // ffmpeg 白名单任务。params 只认下面列出的字段，其余一律忽略/拒绝。
  async function runFfmpeg(def = {}) {
    const op = String(def.op ?? '')
    const started = Date.now()
    try {
      let result
      if (op === 'trim') {
        const input = requireInput(def.input)
        const start = numParam(def.start, 'start（起始秒）', { min: 0, max: 86400 }) ?? 0
        const duration = numParam(def.duration, 'duration（时长秒）', { min: 0.1, max: 86400 })
        const isAudio = ['.mp3', '.wav', '.m4a'].includes(extname(input.name).toLowerCase())
        const out = outputTarget(def.output, isAudio ? '.mp3' : '.mp4')
        const args = ['-y', '-ss', String(start), '-i', input.path]
        if (duration !== null) args.push('-t', String(duration))
        if (isAudio) args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2')
        else args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac', '-movflags', '+faststart')
        args.push(out.path)
        await run(ffmpegBin, args)
        result = { op, input: input.name, start, duration, ...outMeta(out) }
      } else if (op === 'concat') {
        const names = Array.isArray(def.inputs) ? def.inputs : []
        if (names.length < 2 || names.length > 20) throw new Error('xyx exec: 拼接要 2–20 个输入素材')
        const inputs = names.map(requireInput)
        const out = outputTarget(def.output, '.mp4')
        const args = ['-y']
        for (const i of inputs) args.push('-i', i.path)
        const streams = inputs.map((_, i) => `[${i}:v][${i}:a]`).join('')
        args.push(
          '-filter_complex', `${streams}concat=n=${inputs.length}:v=1:a=1[v][a]`,
          '-map', '[v]', '-map', '[a]',
          '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'aac',
          '-movflags', '+faststart', out.path,
        )
        await run(ffmpegBin, args)
        result = { op, inputs: inputs.map((i) => i.name), ...outMeta(out) }
      } else if (op === 'subtitle') {
        const input = requireInput(def.input)
        const lines = normalizeSubtitleLines(def)
        const out = outputTarget(def.output, '.mp4')
        // 字幕文本落临时文件走 drawtext textfile，避免转义注入；
        // 时间窗 enable 表达式只由校验过的数字拼成。
        const filters = []
        const tmpFiles = []
        lines.forEach((line, i) => {
          const tmpName = `.sub-${Date.now().toString(36)}-${i}.txt`
          const tmpPath = join(outputsDir, tmpName)
          writeFileSync(tmpPath, line.text, 'utf8')
          tmpFiles.push(tmpPath)
          const fontSize = numParam(def.fontSize, 'fontSize', { min: 12, max: 96 }) ?? 36
          // Windows 路径进 filter 需转义冒号与反斜杠；只转义我们自己的路径。
          const escPath = tmpPath.replace(/\\/g, '/').replace(/:/g, '\\:')
          filters.push(
            `drawtext=textfile='${escPath}':fontsize=${fontSize}:fontcolor=white`
            + `:borderw=2:bordercolor=black:x=(w-text_w)/2:y=h-text_h-48`
            + `:enable='between(t,${line.start},${line.end})'`,
          )
        })
        try {
          await run(ffmpegBin, [
            '-y', '-i', input.path, '-vf', filters.join(','),
            '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-c:a', 'copy',
            '-movflags', '+faststart', out.path,
          ])
        } finally {
          const { rmSync } = await import('node:fs')
          for (const f of tmpFiles) rmSync(f, { force: true })
        }
        result = { op, input: input.name, subtitleLines: lines.length, ...outMeta(out) }
      } else {
        throw new Error(`xyx exec: 未知剪辑任务 ${JSON.stringify(op)}（只支持 trim 裁剪 / concat 拼接 / subtitle 烧字幕）`)
      }
      result.durationSec = await probeDuration(join(outputsDir, result.name))
      result.elapsedMs = Date.now() - started
      logRun({ kind: `ffmpeg:${op}`, ok: true, outputName: result.name, size: result.size, botId: def.botId ?? null, dialogId: def.dialogId ?? null })
      return result
    } catch (err) {
      logRun({ kind: `ffmpeg:${op || 'unknown'}`, ok: false, error: String(err?.message ?? err), botId: def.botId ?? null, dialogId: def.dialogId ?? null })
      throw err
    }
  }

  function outMeta(out) {
    const size = existsSync(out.path) ? statSync(out.path).size : 0
    if (size === 0) throw new Error('xyx exec: ffmpeg 跑完但产出为空文件，已判失败')
    return {
      name: out.name, kind: 'outputs', size,
      downloadPath: `/api/xyx-team/files/download?kind=outputs&name=${encodeURIComponent(out.name)}`,
    }
  }

  function normalizeSubtitleLines(def) {
    let raw = []
    if (Array.isArray(def.lines) && def.lines.length) {
      raw = def.lines.map((l) => ({
        text: String(l?.text ?? '').trim(),
        start: numParam(l?.start, '字幕 start', { min: 0, max: 86400, required: true }),
        end: numParam(l?.end, '字幕 end', { min: 0, max: 86400, required: true }),
      }))
    } else if (typeof def.text === 'string' && def.text.trim()) {
      // 纯文本多行：每行默认停留 lineSeconds 秒，顺序排。
      const per = numParam(def.lineSeconds, 'lineSeconds', { min: 0.5, max: 60 }) ?? 3
      const offset = numParam(def.start, 'start（起始秒）', { min: 0, max: 86400 }) ?? 0
      raw = def.text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
        .map((text, i) => ({ text, start: offset + i * per, end: offset + (i + 1) * per }))
    }
    if (!raw.length) throw new Error('xyx exec: 烧字幕要给字幕文本（text 多行，或 lines 带起止秒）')
    if (raw.length > 200) throw new Error('xyx exec: 单次烧字幕最多 200 行')
    for (const l of raw) {
      if (!l.text || l.text.length > 200) throw new Error('xyx exec: 每行字幕 1–200 字')
      if (l.end <= l.start) throw new Error(`xyx exec: 字幕「${l.text.slice(0, 12)}」结束秒必须大于起始秒`)
    }
    return raw
  }

  // 生图提示词卡：生成 + 落文件，一步交付。
  function imagePromptCard(def = {}) {
    const card = buildImagePromptCard(def)
    const file = writeTextOutput({
      name: def.fileName || `${card.title}.md`,
      content: card.markdown,
    })
    logRun({ kind: 'image-prompt', ok: true, outputName: file.name, botId: def.botId ?? null, dialogId: def.dialogId ?? null })
    return { card, file }
  }

  return {
    workspaceDir, inputsDir, outputsDir,
    listFiles, uploadInput, writeTextOutput, readForDownload,
    runFfmpeg, imagePromptCard, ffmpegAvailable,
    log: () => [...state.execLog].slice(-50).reverse(),
  }
}
