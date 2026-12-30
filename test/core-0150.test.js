// 0.15.0 核心能力：真执行 / 微信客服联调 / 定时任务 / 看板 / 备份。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntime } from '../index.js'
import { createApiHandler } from '../src/host/channel.js'
import {
  buildImagePromptCard, resolveWithin, sanitizeFileName,
} from '../src/host/exec-tools.js'
import { kfChecklist, createKfSimulator, runKfScenario, KF_MANUAL_STEPS } from '../src/host/kf-sim.js'
import { isDue, nextRunAt, parseTimeOfDay } from '../src/host/schedules.js'
import { estimateTokens } from '../src/host/dashboard.js'
import { validateBackup } from '../src/host/backup.js'

function makeRuntime(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-0150-'))
  const runtime = createRuntime(
    { logger: { info() {} } },
    { dataDir: dir, ensureMainBot: true, schedules: { timer: false }, ...config },
  )
  return { runtime, dir }
}
function ffmpegOk() {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false }
}
function makeSampleVideo(path, seconds = 3) {
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=320x240:rate=10`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path,
  ], { stdio: 'ignore' })
}

// ---------- ① 真执行工具 ----------

test('路径限定：.. / 绝对路径 / 符号链接外跳一律拒', () => {
  const { runtime, dir } = makeRuntime()
  const root = runtime.execTools.outputsDir
  assert.throws(() => resolveWithin(root, '../state.json'), /超出工作区/)
  assert.throws(() => resolveWithin(root, '/etc/passwd'), /超出工作区/)
  assert.throws(() => runtime.execTools.readForDownload({ kind: 'outputs', name: '../../state.json' }), /unknown file|超出/)
  const outside = join(dir, 'outside.txt')
  writeFileSync(outside, 'secret')
  try {
    symlinkSync(outside, join(root, 'link.txt'))
    assert.throws(() => resolveWithin(root, 'link.txt'), /符号链接/)
  } catch (err) {
    if (!/符号链接/.test(err.message) && err.code !== 'EPERM') throw err
  }
  assert.equal(sanitizeFileName('../../evil name!.mp4'), 'evil-name.mp4')
  runtime.close()
})

test('文件产出：落 outputs + 下载内容一致；坏扩展名/空内容拒', () => {
  const { runtime } = makeRuntime()
  const file = runtime.userSide.execWriteFile({ name: '选题表.csv', content: '标题,钩子\n测试,钩子1\n' })
  assert.equal(file.name, '选题表.csv')
  assert.ok(existsSync(join(runtime.execTools.outputsDir, file.name)))
  const dl = runtime.userSide.downloadFile({ kind: 'outputs', name: file.name })
  assert.match(dl.buffer.toString('utf8'), /钩子1/)
  assert.match(file.downloadPath, /\/api\/xyx-team\/files\/download/)
  assert.throws(() => runtime.userSide.execWriteFile({ name: 'x.exe', content: 'hi' }), /只收文本类/)
  assert.throws(() => runtime.userSide.execWriteFile({ name: 'x.md', content: '  ' }), /不能为空/)
  runtime.close()
})

test('生图提示词卡：结构化中英卡 + 落文件；缺主体拒', () => {
  const card = buildImagePromptCard({ subject: '黄精茶礼盒在木桌上', style: '国风摄影', aspect: '9:16' })
  assert.equal(card.size, '1080×1920')
  assert.match(card.promptZh, /黄精茶礼盒/)
  assert.match(card.promptEn, /no text/)
  assert.match(card.usage, /未直接生成图片/)
  assert.throws(() => buildImagePromptCard({}), /画面主体/)
  const { runtime } = makeRuntime()
  const dlg = runtime.userSide.createDialog({ title: '封面图', botId: runtime.listBots()[0].id })
  const { file } = runtime.userSide.execImagePrompt({ subject: '幸运心队长', dialogId: dlg.id })
  assert.ok(existsSync(join(runtime.execTools.outputsDir, file.name)))
  const msg = runtime.userSide.getDialog(dlg.id).messages.at(-1)
  assert.equal(msg.attachment.kind, 'image-prompt')
  assert.match(msg.attachment.downloadPath, /download/)
  runtime.close()
})

test('ffmpeg 参数白名单：注入式参数/未知 op/坏类型全拒', async () => {
  const { runtime } = makeRuntime()
  await assert.rejects(runtime.userSide.execFfmpeg({ op: 'trim; rm -rf /', input: 'a.mp4' }), /未知剪辑任务/)
  await assert.rejects(runtime.userSide.execFfmpeg({ op: 'trim', input: 'a.mp4;id' }), /只收/)
  await assert.rejects(runtime.userSide.execFfmpeg({ op: 'trim', input: '../state.json' }), /只收/)
  await assert.rejects(runtime.userSide.execFfmpeg({ op: 'concat', inputs: ['only.mp4'] }), /2–20/)
  await assert.rejects(runtime.userSide.execFfmpeg({ op: 'subtitle', input: 'a.mp4', text: '' }), /没有|字幕文本/)
  runtime.close()
})

test('ffmpeg 真剪辑：裁剪/拼接/烧字幕产出落文件进对话框', { skip: !ffmpegOk() && '本机无 ffmpeg' }, async () => {
  const { runtime } = makeRuntime()
  const inputs = runtime.execTools.inputsDir
  makeSampleVideo(join(inputs, 'a.mp4'), 3)
  makeSampleVideo(join(inputs, 'b.mp4'), 2)
  const botId = runtime.listBots()[0].id
  const dlg = runtime.userSide.createDialog({ title: '剪辑活', botId })

  const trimmed = await runtime.userSide.execFfmpeg({
    op: 'trim', input: 'a.mp4', start: 0.5, duration: 1.5, output: '裁剪版.mp4', dialogId: dlg.id, botId,
  })
  assert.ok(trimmed.size > 0)
  assert.ok(Math.abs(trimmed.durationSec - 1.5) < 0.6, `duration=${trimmed.durationSec}`)
  const msg = runtime.userSide.getDialog(dlg.id).messages.at(-1)
  assert.equal(msg.attachment.kind, 'video')
  assert.equal(msg.attachment.name, trimmed.name)

  const joined = await runtime.userSide.execFfmpeg({ op: 'concat', inputs: ['a.mp4', 'b.mp4'], output: '拼接版.mp4' })
  assert.ok(joined.durationSec > 4, `concat duration=${joined.durationSec}`)

  const subbed = await runtime.userSide.execFfmpeg({
    op: 'subtitle', input: 'a.mp4', text: '第一句字幕\n第二句字幕', lineSeconds: 1, output: '字幕版.mp4',
  })
  assert.equal(subbed.subtitleLines, 2)
  assert.ok(subbed.size > 0)

  // 同名不覆盖
  const again = await runtime.userSide.execFfmpeg({ op: 'trim', input: 'b.mp4', duration: 1, output: '裁剪版.mp4' })
  assert.notEqual(again.name, trimmed.name)
  runtime.close()
})

test('上传素材：类型白名单 + 落 inputs', () => {
  const { runtime } = makeRuntime()
  const up = runtime.userSide.execUpload({ name: '素材.mp4', dataBase64: Buffer.from('fake-video').toString('base64') })
  assert.ok(existsSync(join(runtime.execTools.inputsDir, up.name)))
  assert.throws(() => runtime.userSide.execUpload({ name: 'x.sh', dataBase64: 'aGk=' }), /只收/)
  runtime.close()
})

// ---------- ② 微信客服联调 ----------

test('自检清单：缺项明示、secret 不回显、真机步骤齐全', () => {
  const { runtime } = makeRuntime()
  const list = runtime.userSide.kfChecklist()
  assert.ok(list.items.some((i) => i.id === 'kf-secret' && i.status === 'missing'))
  assert.ok(list.items.some((i) => i.id === 'catalog' && i.status === 'demo'))
  assert.equal(list.manualSteps.length, KF_MANUAL_STEPS.length)
  assert.ok(list.manualSteps.some((m) => /公网 HTTPS/.test(m.title)))
  assert.match(list.verdict, /模拟联调现在就能跑/)
  const withSecret = kfChecklist({
    state: runtime.state,
    env: { XYX_KF_CORP_ID: 'corp-x', XYX_KF_SECRET: 'super-secret-value' },
  })
  assert.ok(!JSON.stringify(withSecret).includes('super-secret-value'))
  assert.equal(withSecret.items.find((i) => i.id === 'kf-secret').status, 'ok')
  runtime.close()
})

test('模拟联调全流程：一键剧本全过', () => {
  const r = runKfScenario()
  assert.equal(r.allPass, true, JSON.stringify(r.steps.filter((s) => !s.pass)))
  assert.equal(r.passed, r.total)
})

test('模拟导购：窗口预算与转人工后停接待', () => {
  const sim = createKfSimulator()
  const r1 = sim.message('我要找真人')
  assert.equal(r1.handedOff, true)
  const r2 = sim.message('还在吗')
  assert.match(r2.text, /转人工/)
  const sim2 = createKfSimulator()
  const ok = sim2.message('女款速干短袖T恤多少钱')
  assert.match(ok.text, /89元/)
  assert.equal(ok.windowRemaining, 4)
})

// ---------- ③ 定时任务 ----------

test('定时任务 CRUD + 校验 + 下次运行计算', () => {
  const { runtime } = makeRuntime()
  const botId = runtime.listBots()[0].id
  const s = runtime.userSide.createSchedule({ title: '每日派活', kind: 'dispatch', botId, time: '08:30', text: '出今天选题' })
  assert.equal(s.enabled, true)
  assert.ok(s.nextRunAt)
  const updated = runtime.userSide.updateSchedule(s.id, { time: '09:00' })
  assert.equal(updated.time, '09:00')
  assert.equal(runtime.userSide.toggleSchedule(s.id).enabled, false)
  assert.equal(runtime.userSide.toggleSchedule(s.id, true).enabled, true)
  assert.throws(() => runtime.userSide.createSchedule({ title: 'x', kind: 'dispatch', time: '25:99', text: 'y', botId }), /HH:MM/)
  assert.throws(() => runtime.userSide.createSchedule({ title: 'x', kind: 'dispatch', time: '08:00', text: 'y' }), /指定一位/)
  runtime.userSide.deleteSchedule(s.id)
  assert.equal(runtime.userSide.listSchedules().length, 0)
  assert.deepEqual(parseTimeOfDay('8:05'), { hour: 8, minute: 5, label: '08:05' })
  const monday = new Date('2026-12-14T07:00:00') // 周一
  const next = nextRunAt({ enabled: true, time: '08:30', days: [1, 2, 3, 4, 5] }, monday)
  assert.match(next, /2026-12-14/)
  runtime.close()
})

test('到点判定：宽限内补跑、超宽限跳过、刚建不误跑、跑过不重跑', () => {
  const base = { enabled: true, time: '08:30', days: [0, 1, 2, 3, 4, 5, 6], lastRunKey: null, createdAt: '2026-12-13T00:00:00' }
  assert.equal(isDue(base, new Date('2026-12-14T08:31:00')), true)
  assert.equal(isDue(base, new Date('2026-12-14T08:29:00')), false)
  assert.equal(isDue(base, new Date('2026-12-14T12:00:00')), false) // 超 2h 宽限
  assert.equal(isDue({ ...base, lastRunKey: '2026-12-14 08:30' }, new Date('2026-12-14T08:31:00')), false)
  assert.equal(isDue({ ...base, createdAt: '2026-12-14T09:00:00' }, new Date('2026-12-14T09:05:00')), false)
  assert.equal(isDue({ ...base, enabled: false }, new Date('2026-12-14T08:31:00')), false)
})

test('定时提醒到点执行落对话框 + 运行历史；手动立即跑', async () => {
  const { runtime } = makeRuntime()
  const botId = runtime.listBots()[0].id
  const s = runtime.userSide.createSchedule({ title: '喝水提醒', kind: 'reminder', botId, time: '08:30', text: '起来活动一下' })
  // 把创建时间拨到昨天，模拟到点
  runtime.state.schedules[s.id].createdAt = '2026-12-13T00:00:00.000Z'
  const results = await runtime.schedules.tick(new Date('2026-12-14T08:31:00'))
  assert.equal(results.length, 1)
  assert.equal(results[0].ok, true)
  const dlg = runtime.userSide.listDialogs().find((d) => d.sourceKey === `schedule:${s.id}`)
  assert.ok(dlg)
  const msgs = runtime.userSide.getDialog(dlg.id).messages
  assert.ok(msgs.some((m) => /起来活动一下/.test(m.text)))
  assert.equal(runtime.userSide.scheduleRuns()[0].status, 'ok')
  const manual = await runtime.userSide.runScheduleNow(s.id)
  assert.equal(manual.ok, true)
  runtime.close()
})

// ---------- ④ 数据看板 ----------

test('看板聚合：产出数/token 估算/单价估算金额/成本口径', () => {
  const { runtime } = makeRuntime()
  const botId = runtime.listBots()[0].id
  const dlg = runtime.userSide.createDialog({ title: '看板活', botId })
  runtime.dialogs.append(dlg.id, { role: 'user', text: '帮我写一篇公众号长文' })
  runtime.dialogs.append(dlg.id, { role: 'bot', botId, text: '好的，这是初稿内容，包含完整的结构与案例。' })
  runtime.dialogs.append(dlg.id, { role: 'artifact', botId, title: '产出', text: '最终稿全文' })
  const dash = runtime.userSide.dashboard()
  assert.equal(dash.totals.userMessages, 1)
  assert.equal(dash.totals.botOutputs, 2)
  const row = dash.perBot.find((b) => b.botId === botId)
  assert.equal(row.outputs, 2)
  assert.ok(row.estTokens > 0)
  assert.match(dash.costNote, /各供应商|自扣|官方控制台/)
  assert.equal(dash.last7Days.length, 7)
  runtime.userSide.setTokenPrice('default', 2)
  const dash2 = runtime.userSide.dashboard()
  const prov = dash2.perProvider[0]
  assert.equal(prov.yuanPerMillion, 2)
  assert.ok(prov.estCostYuan !== null)
  assert.throws(() => runtime.userSide.setTokenPrice('nope', 1), /未知供应商/)
  assert.ok(estimateTokens('你好世界') > 0)
  runtime.close()
})

// ---------- ⑤ 备份导出/导入 ----------

test('备份往返：导出→新机合并导入，团队/知识库/对话框齐全且无密钥', () => {
  const a = makeRuntime()
  const botId = a.runtime.listBots()[0].id
  const dlg = a.runtime.userSide.createDialog({ title: '重要项目', botId })
  a.runtime.dialogs.append(dlg.id, { role: 'user', text: '记住这个口径' })
  a.runtime.userSide.addKnowledgeDocument({ name: '产品库.md', content: '# 产品\n黄精茶 99 元' })
  a.runtime.userSide.createSchedule({ title: '日报', kind: 'reminder', botId, time: '21:00', text: '复盘' })
  const backup = a.runtime.userSide.exportBackup()
  assert.equal(backup.format, 'xyx-bot-backup')
  assert.equal(backup.counts.dialogs, 1)
  assert.equal(backup.counts.knowledgeDocs, 1)
  assert.ok(!/secret|api[_-]?key/i.test(JSON.stringify(backup.state)))

  const b = makeRuntime()
  const report = b.runtime.userSide.importBackup(JSON.stringify(backup), 'merge')
  assert.ok(report.imported.dialogs >= 1)
  assert.equal(report.knowledgeImported, 1)
  const restored = b.runtime.userSide.listDialogs().find((d) => d.title === '重要项目')
  assert.ok(restored)
  assert.ok(b.runtime.userSide.searchKnowledge('黄精茶').length > 0)
  // 再导一遍 merge：同 id 跳过不重复
  const again = b.runtime.userSide.importBackup(backup, 'merge')
  assert.equal(again.imported.dialogs, 0)
  a.runtime.close(); b.runtime.close()
})

test('导入校验：坏格式整包拒绝不写入；replace 前自动备份当前', () => {
  const { runtime } = makeRuntime()
  assert.throws(() => runtime.userSide.importBackup('{"format":"nope"}', 'merge'), /校验未通过/)
  assert.throws(() => runtime.userSide.importBackup('not json', 'merge'), /不是合法 JSON/)
  assert.ok(validateBackup({ format: 'xyx-bot-backup', version: 1, state: { bots: { x: {} } } }).length > 0)
  const backup = runtime.userSide.exportBackup()
  const report = runtime.userSide.importBackup(backup, 'replace')
  assert.ok(report.preImportBackupFile)
  assert.ok(existsSync(join(runtime.execTools.outputsDir, report.preImportBackupFile)))
  assert.throws(() => runtime.userSide.importBackup(backup, 'overwrite'), /导入模式/)
  runtime.close()
})

// ---------- API 路由集成 ----------

test('channel API：新路由全通，下载返回二进制', async () => {
  const { runtime } = makeRuntime()
  const api = createApiHandler({ userSide: runtime.userSide, state: runtime.panelState })
  const state = await api({ method: 'GET', path: '/state' })
  assert.equal(state.body.result.appVersion, '0.23.0')
  assert.ok(state.body.result.dashboard)
  assert.ok(state.body.result.kfChecklist)
  const file = await api({ method: 'POST', path: '/exec/file', body: { name: 'api产出.md', content: '# hi' } })
  assert.equal(file.body.ok, true)
  const dl = await api({ method: 'GET', path: '/files/download', query: { kind: 'outputs', name: 'api产出.md' } })
  assert.equal(dl.raw.toString('utf8'), '# hi')
  const sim = await api({ method: 'POST', path: '/kf/sim/scenario', body: {} })
  assert.equal(sim.body.result.allPass, true)
  const sch = await api({
    method: 'POST', path: '/schedules/create',
    body: { title: '提醒', kind: 'reminder', botId: runtime.listBots()[0].id, time: '09:00', text: '开会' },
  })
  assert.equal(sch.body.ok, true)
  const exp = await api({ method: 'GET', path: '/backup/export' })
  assert.equal(exp.body.result.format, 'xyx-bot-backup')
  const traversal = await api({ method: 'GET', path: '/files/download', query: { kind: 'outputs', name: '../state.json' } })
  assert.equal(traversal.body.ok, false)
  runtime.close()
})

test('面板 HTML：工具与运营页签 + 成本提示 + 附件下载渲染在位', () => {
  const html = readFileSync(new URL('../src/host/ui-page.html', import.meta.url), 'utf8')
  assert.match(html, /data-tab="ops">工具与运营/)
  assert.match(html, /id="pane-ops"/)
  assert.match(html, /token 成本提示/)
  assert.match(html, /各供应商自扣|各自充值各自扣/)
  assert.match(html, /attachment\.downloadPath/)
  assert.match(html, /ffmpeg 剪辑/)
  assert.match(html, /一键全流程模拟/)
  assert.match(html, /备份导出/)
})
