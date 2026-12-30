// S8: the user-side channel — the bridge between the DSH web surface
// and the runtime's user-side operations.
//
// Two routes are registered on the host's web server when one is
// present:
//   GET  /xyx-team            the team panel page (ui-page.html)
//   *    /api/xyx-team/...    a small JSON API over runtime.userSide
//
// The channel holds no business logic of its own: every action lands
// on the same userSide surface the bench scripts use, so the panel can
// never drift looser than the tool layer, and every permission denial
// or conflict the services raise is returned to the page as a JSON
// error with its message intact — nothing fails silently here.
//
// The web server is deliberately NOT a declared inject of this
// plugin: in the pinned Cordis build every declared inject gates
// activation, and profiles without a web composition (headless CLI,
// base profile) must keep activating the team runtime. Instead the
// channel looks the service up through ctx.reflect (which needs no
// inject declaration) and subscribes to the internal/service event so
// a web server that arrives after this plugin still gets its routes.

import { readFileSync } from 'node:fs'

export const PAGE_PATH = '/xyx-team'
export const CHAT_PATH = '/xyx-team/chat'
export const API_PREFIX = '/api/xyx-team'

let cachedChatPage = null
function loadChatPage() {
  if (cachedChatPage !== null) return cachedChatPage
  try {
    cachedChatPage = readFileSync(new URL('./chat-page.html', import.meta.url), 'utf8')
  } catch {
    cachedChatPage = '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><title>幸运鑫 Bot 团 · 对话</title><p>对话页面文件缺失（chat-page.html 未随包发布）。</p></html>'
  }
  return cachedChatPage
}
let cachedMascot = null
function loadMascot() {
  if (cachedMascot !== null) return cachedMascot
  try { cachedMascot = readFileSync(new URL('./mascot.png', import.meta.url)) } catch { cachedMascot = Buffer.alloc(0) }
  return cachedMascot
}
let cachedPage = null
function loadPage() {
  if (cachedPage !== null) return cachedPage
  try {
    cachedPage = readFileSync(new URL('./ui-page.html', import.meta.url), 'utf8')
  } catch {
    cachedPage = '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">'
      + '<title>幸运鑫 Bot 团</title><p>团队面板页面文件缺失（ui-page.html 未随包发布）。'
      + '接口仍可用：/api/xyx-team/state</p></html>'
  }
  return cachedPage
}

// HTTP status for one service error. Permission denials are a distinct
// error class in permissions.js; the rest is matched on the services'
// own message wording (unknown ids are 404s, everything else a 400).
export function statusForError(err) {
  if (err?.name === 'PermissionDeniedError') return 403
  const message = String(err?.message ?? err)
  if (/unknown|no such|not found|不存在|未知/.test(message)) return 404
  if (/denied|restricted|not available|only the user|permission/i.test(message)) return 403
  return 400
}

function ok(result) {
  return { status: 200, body: { ok: true, result } }
}

function fail(err) {
  return {
    status: statusForError(err),
    body: { ok: false, error: { message: String(err?.message ?? err) } },
  }
}

// The pure request handler: method + path (already stripped of the API
// prefix) + query + parsed JSON body in, { status, body } out. The web
// adapter below is a thin shell over this, and the tests drive this
// function directly against a real runtime.
export function createApiHandler(surface) {
  return async function handleApi({ method, path, query = {}, body = {} }) {
    try {
      switch (`${method} ${path}`) {
        case 'GET /state':
          return ok(surface.state())
        case 'POST /bots/create':
          return ok(surface.userSide.createBot(body.def))
        case 'POST /bots/update':
          return ok(surface.userSide.updateBot(body.botId, body.patch))
        case 'POST /bots/delete':
          return ok(surface.userSide.deleteBot(body.botId))
        case 'GET /presets/status':
          return ok(surface.userSide.presetStatus())
        case 'POST /presets/assemble':
          return ok(surface.userSide.assemblePresets(body.options ?? {}))
        case 'POST /presets/uninstall':
          return ok(surface.userSide.uninstallPreset(body.presetId))
        case 'GET /wizard/status':
          return ok(surface.userSide.wizardStatus())
        case 'POST /wizard/skip':
          return ok(surface.userSide.skipWizard())
        case 'POST /wizard/resume':
          return ok(surface.userSide.resumeWizard())
        case 'POST /rooms/create':
          return ok(surface.userSide.createRoom(body.def))
        case 'POST /rooms/member': {
          if (body.op === 'remove') return ok(surface.userSide.removeRoomMember(body.roomId, body.botId))
          return ok(surface.userSide.addRoomMember(body.roomId, body.botId))
        }
        case 'POST /rooms/admin':
          return ok(surface.userSide.setRoomAdmin(body.roomId, body.botId))
        case 'POST /rooms/delete':
          return ok(surface.userSide.deleteRoom(body.roomId))
        case 'GET /rooms/log':
          return ok(surface.userSide.roomLog(body.roomId ?? query.roomId))
        case 'POST /rooms/post':
          return ok(await surface.userSide.postToRoom(body.roomId, body.text))
        case 'POST /rooms/dispatch':
          return ok(await surface.userSide.dispatchInRoom(body.roomId, body.assignments))
        case 'GET /memory':
          return ok(surface.userSide.recallMemory({
            scope: query.scope,
            botId: query.botId || undefined,
            roomId: query.roomId || undefined,
            query: query.query || undefined,
          }))
        case 'POST /memory/remember':
          return ok(surface.userSide.rememberMemory(body))
        case 'GET /handoffs':
          return ok(surface.userSide.listHandoffs({
            status: query.status || undefined,
            botId: query.botId || undefined,
            roomId: query.roomId || undefined,
          }))
        case 'POST /handoffs/offer':
          return ok(await surface.userSide.offerHandoff(body.def))
        case 'POST /handoffs/accept':
          return ok(await surface.userSide.acceptHandoff(body.handoffId))
        case 'POST /handoffs/decline':
          return ok(await surface.userSide.declineHandoff(body.handoffId, body.reason))
        case 'POST /handoffs/return':
          return ok(await surface.userSide.returnHandoff(body.handoffId, body.outcome))
        case 'GET /presets/catalog':
          return ok(surface.userSide.presetCatalog())
        case 'POST /knowledge/add':
          return ok(surface.userSide.addKnowledgeDocument(body))
        case 'GET /knowledge/list':
          return ok(surface.userSide.listKnowledgeDocuments({
            scope: query.scope || undefined, botId: query.botId || undefined,
          }))
        case 'GET /knowledge/doc':
          return ok(surface.userSide.getKnowledgeDocument({
            scope: query.scope || 'team', botId: query.botId || undefined, docId: query.docId,
          }))
        case 'POST /knowledge/remove':
          return ok(surface.userSide.removeKnowledgeDocument(body))
        case 'POST /knowledge/search':
          return ok(surface.userSide.searchKnowledge(body.query, body.options ?? {}))
        case 'GET /teams/templates':
          return ok(surface.userSide.listTeamTemplates())
        case 'POST /teams/template/save':
          return ok(surface.userSide.saveTeamTemplate(body))
        case 'POST /teams/template/delete':
          return ok(surface.userSide.deleteTeamTemplate(body.templateId))
        case 'POST /teams/assemble':
          return ok(surface.userSide.assembleTeam(body))
        case 'POST /handoffs/sweep':
          return ok(surface.userSide.sweepHandoffTimeouts(body.at))
        case 'POST /bots/talk':
          return ok(await surface.userSide.talkToBot(body.botId, body.text, body.options ?? {}))
        case 'GET /dialogs':
          return ok(surface.userSide.listDialogs())
        case 'GET /dialogs/get':
          return ok(surface.userSide.getDialog(query.dialogId))
        case 'POST /dialogs/create':
          return ok(surface.userSide.createDialog(body))
        case 'POST /dialogs/rename':
          return ok(surface.userSide.renameDialog(body.dialogId, body.title))
        case 'POST /dialogs/delete':
          return ok(surface.userSide.deleteDialog(body.dialogId))
        case 'POST /dialogs/send':
          return ok(await surface.userSide.sendDialogMessage(body.dialogId, body.text))
        case 'GET /models':
          return ok(surface.userSide.modelProviders())
        case 'POST /models/test':
          return ok(await surface.userSide.testModelProvider(body.provider))
        case 'POST /bots/model':
          return ok(await surface.userSide.setBotModel(body.botId, body.provider, body.model))
        case 'GET /prices':
          return ok(surface.userSide.listPriceLocks())
        case 'POST /prices/lock':
          return ok(surface.userSide.lockPrice(body))
        case 'POST /prices/unlock':
          return ok(surface.userSide.unlockPrice(body.id ?? body.name))
        case 'GET /studio':
          return ok(surface.userSide.studioSnapshot())
        case 'POST /studio/prompts/search':
          return ok(surface.userSide.studioSearchPrompts(body))
        case 'POST /studio/topic/add':
          return ok(surface.userSide.studioAddTopic(body.day))
        case 'POST /studio/topic/add':
          return ok(surface.userSide.studioAddTopic(body.day))
        case 'POST /studio/card/create':
          return ok(surface.userSide.studioCreateCard(body))
        case 'POST /studio/card/update':
          return ok(surface.userSide.studioUpdateCard(body.cardId, body.patch ?? {}))
        case 'POST /studio/card/move':
          return ok(surface.userSide.studioMoveCard(body.cardId, body.stage, body.order))
        case 'POST /studio/card/delete':
          return ok(surface.userSide.studioDeleteCard(body.cardId))
        case 'POST /studio/card/review-to-idea':
          return ok(surface.userSide.studioReviewToIdea(body.cardId))
        case 'POST /studio/card/dispatch':
          return ok(await surface.userSide.studioDispatch(body.cardId, body.botId))
        case 'POST /studio/account/upsert':
          return ok(surface.userSide.studioUpsertAccount(body))
        case 'POST /studio/account/delete':
          return ok(surface.userSide.studioDeleteAccount(body.accountId))
        case 'POST /studio/daily':
          return ok(surface.userSide.studioLogDaily(body))
        case 'POST /studio/profile':
          return ok(surface.userSide.studioSetProfile(body))
        case 'POST /studio/template/apply':
          return ok(surface.userSide.studioApplyTemplate(body.templateId))
        case 'POST /studio/template/save':
          return ok(surface.userSide.studioSaveTemplate(body))
        case 'POST /studio/item/upsert':
          return ok(surface.userSide.studioUpsertItem(body.collection, body.item ?? {}))
        case 'POST /studio/item/delete':
          return ok(surface.userSide.studioDeleteItem(body.collection, body.itemId))
        case 'POST /studio/funnel':
          return ok(surface.userSide.studioSetFunnel(body))
        case 'POST /studio/task':
          return ok(await surface.userSide.studioTask(body.kind, body.params ?? {}, body.botId))
        case 'POST /studio/template/delete':
          return ok(surface.userSide.studioDeleteTemplate(body.templateId))
        // 核心能力（0.15.0）：真执行 / 微信客服联调 / 定时任务 / 看板 / 备份
        case 'GET /exec/files':
          return ok(surface.userSide.execFiles())
        case 'GET /exec/ffmpeg-status':
          return ok(await surface.userSide.execFfmpegStatus())
        case 'POST /exec/upload':
          return ok(surface.userSide.execUpload(body))
        case 'POST /exec/ffmpeg':
          return ok(await surface.userSide.execFfmpeg(body))
        case 'POST /exec/image-prompt':
          return ok(surface.userSide.execImagePrompt(body))
        case 'POST /exec/file':
          return ok(surface.userSide.execWriteFile(body))
        case 'GET /files/download': {
          const file = surface.userSide.downloadFile({ kind: query.kind, name: query.name })
          return {
            status: 200,
            raw: file.buffer,
            contentType: file.contentType,
            filename: file.name,
          }
        }
        case 'GET /kf/checklist':
          return ok(surface.userSide.kfChecklist())
        case 'POST /kf/sim/message':
          return ok(surface.userSide.kfSimMessage(body.text))
        case 'POST /kf/sim/reset':
          return ok(surface.userSide.kfSimReset())
        case 'GET /kf/sim/state':
          return ok(surface.userSide.kfSimState())
        case 'POST /kf/sim/scenario':
          return ok(surface.userSide.kfSimScenario())
        case 'GET /schedules':
          return ok({ schedules: surface.userSide.listSchedules(), runs: surface.userSide.scheduleRuns() })
        case 'POST /schedules/create':
          return ok(surface.userSide.createSchedule(body))
        case 'POST /schedules/update':
          return ok(surface.userSide.updateSchedule(body.id, body.patch ?? {}))
        case 'POST /schedules/toggle':
          return ok(surface.userSide.toggleSchedule(body.id, body.enabled))
        case 'POST /schedules/delete':
          return ok(surface.userSide.deleteSchedule(body.id))
        case 'POST /schedules/run-now':
          return ok(await surface.userSide.runScheduleNow(body.id))
        case 'GET /dashboard':
          return ok(surface.userSide.dashboard())
        case 'POST /dashboard/token-price':
          return ok(surface.userSide.setTokenPrice(body.provider, body.yuanPerMillion))
        case 'GET /backup/export':
          return ok(surface.userSide.exportBackup())
        case 'POST /backup/import':
          return ok(surface.userSide.importBackup(body.backup, body.mode))
        // 能力对齐（0.18.0）：对话进度 / 任务队列 / 提醒 / 网页与本地搜索 / 文件管理
        case 'POST /dialogs/progress':
          return ok(surface.userSide.setDialogProgress(body.dialogId, body))
        case 'GET /capabilities':
          return ok(surface.userSide.capabilities())
        // 审美档案（0.20.1）
        case 'GET /taste':
          return ok(surface.userSide.tasteSnapshot())
        case 'POST /taste/save':
          return ok(surface.userSide.tasteSave(body))
        case 'POST /taste/delete':
          return ok(surface.userSide.tasteDelete(body.id))
        case 'POST /taste/active':
          return ok(surface.userSide.tasteSetActive(body.id ?? null))
        case 'POST /taste/template':
          return ok(surface.userSide.tasteEnableTemplate(body.templateId))
        // 浏览器操作（0.21.0）
        case 'GET /browser/status':
          return ok(surface.userSide.browserStatus())
        case 'POST /browser/connect':
          return ok(await surface.userSide.browserConnect(body))
        case 'POST /browser/disconnect':
          return ok(await surface.userSide.browserDisconnect())
        case 'POST /browser/blocked-domains':
          return ok(surface.userSide.browserSetBlockedDomains(body.domains))
        case 'POST /browser/action':
          return ok(await surface.userSide.browserAction(body))
        case 'POST /browser/approve':
          return ok(await surface.userSide.browserApprove(body.id))
        case 'POST /browser/reject':
          return ok(surface.userSide.browserReject(body.id))
        case 'POST /web/fetch':
          return ok(await surface.userSide.webFetch(body.url))
        case 'POST /web/search':
          return ok(await surface.userSide.webSearch(body.query))
        case 'POST /search/local':
          return ok(surface.userSide.localSearch(body.query, body.options ?? {}))
        case 'GET /queue':
          return ok({ tasks: surface.userSide.listTasks(), reminders: surface.userSide.listReminders() })
        case 'POST /queue/enqueue':
          return ok(surface.userSide.enqueueTask(body))
        case 'POST /queue/retry':
          return ok(surface.userSide.retryTask(body.taskId))
        case 'POST /queue/cancel':
          return ok(surface.userSide.cancelTask(body.taskId))
        case 'POST /reminders/create':
          return ok(surface.userSide.addReminder(body))
        case 'POST /reminders/delete':
          return ok(surface.userSide.deleteReminder(body.id))
        case 'POST /files/read':
          return ok(surface.userSide.fileReadText(body))
        case 'POST /files/rename':
          return ok(surface.userSide.fileRename(body))
        case 'POST /files/delete':
          return ok(surface.userSide.fileDelete(body))
        case 'GET /memory/archive':
          return ok(surface.userSide.exportMemoryArchive())
        case 'POST /memory/archive/import':
          return ok(surface.userSide.importMemoryArchive(body.archive, body.options ?? {}))
        // 0.23.0 七项
        case 'POST /parallel/run':
          return ok(await surface.userSide.parallelRun(body))
        case 'GET /parallel/batches':
          return ok(surface.userSide.parallelBatches())
        case 'POST /parallel/mailbox':
          return ok(surface.userSide.parallelMailbox(body))
        case 'POST /blind/start':
          return ok(await surface.userSide.blindStart(body))
        case 'POST /blind/vote':
          return ok(surface.userSide.blindVote(body))
        case 'POST /blind/choose':
          return ok(surface.userSide.blindChoose(body))
        case 'GET /blind':
          return ok(surface.userSide.blindRounds())
        case 'GET /experts':
          return ok(query.q ? surface.userSide.expertsSearch(query.q) : surface.userSide.expertsList())
        case 'POST /experts/summon':
          return ok(surface.userSide.expertsSummon(body))
        case 'POST /experts/custom':
          return ok(surface.userSide.expertsCustom(body))
        case 'POST /approvals/create':
          return ok(surface.userSide.approvalsCreate(body))
        case 'GET /approvals':
          return ok(surface.userSide.approvalsList())
        case 'POST /approvals/decide':
          return ok(surface.userSide.approvalsDecide(body))
        case 'GET /approvals/page': {
          const html = surface.userSide.approvalsPage(query.id, query.token)
          return { status: 200, raw: Buffer.from(html), contentType: 'text/html; charset=utf-8' }
        }
        case 'GET /wechat-bridge':
          return ok(surface.userSide.wechatBridgeStatus())
        case 'POST /wechat-bridge/inbound':
          return ok(await surface.userSide.wechatBridgeInbound(body))
        case 'POST /wechat-bridge/flush':
          return ok(await surface.userSide.wechatBridgeFlush())
        case 'GET /evolution':
          return ok(surface.userSide.evolutionReport())
        case 'POST /evolution/record':
          return ok(surface.userSide.evolutionRecord(body))
        case 'POST /evolution/suggestions':
          return ok(surface.userSide.evolutionSuggestions())
        case 'POST /evolution/apply':
          return ok(surface.userSide.evolutionApply(body))
        case 'GET /evolution/memory-health':
          return ok(surface.userSide.evolutionMemoryHealth())
        case 'GET /oauth':
          return ok({ providers: surface.userSide.oauthProviders(), status: surface.userSide.oauthStatus() })
        case 'POST /oauth/begin':
          return ok(surface.userSide.oauthBegin(body))
        case 'POST /oauth/exchange':
          return ok(await surface.userSide.oauthExchange(body))
        case 'POST /oauth/disconnect':
          return ok(surface.userSide.oauthDisconnect(body))
        default:
          return {
            status: 404,
            body: { ok: false, error: { message: `xyx-bot-team: no such channel route: ${method} ${path}` } },
          }
      }
    } catch (err) {
      return fail(err)
    }
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('xyx-bot-team: request body is not valid JSON'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(text)
}

// Register the two routes on one web server instance. Returns a
// disposer that removes exactly these routes.
export function attachChannel(webServer, surface) {
  const handleApi = createApiHandler(surface)
  const disposers = [
    webServer.register({
      kind: 'exact',
      path: PAGE_PATH,
      handler: (req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(loadPage())
      },
    }),
    webServer.register({
      kind: 'exact',
      path: CHAT_PATH,
      handler: (req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(loadChatPage())
      },
    }),
    webServer.register({
      kind: 'exact',
      path: '/xyx-team/mascot.png',
      handler: (req, res) => {
        const buf = loadMascot()
        res.writeHead(buf.length ? 200 : 404, { 'content-type': 'image/png', 'cache-control': 'max-age=86400' })
        res.end(buf)
      },
    }),
    webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: async (req, res) => {
        try {
          const url = new URL(req.url, 'http://localhost')
          const path = url.pathname.slice(API_PREFIX.length) || '/'
          const query = Object.fromEntries(url.searchParams)
          const body = req.method === 'POST' ? await readBody(req) : {}
          const result = await handleApi({ method: req.method, path, query, body })
          if (result.raw) {
            res.writeHead(result.status, {
              'content-type': result.contentType ?? 'application/octet-stream',
              'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.filename ?? 'download')}`,
              'content-length': result.raw.length,
            })
            res.end(result.raw)
            return
          }
          sendJson(res, result.status, result.body)
        } catch (err) {
          const { status, body: responseBody } = fail(err)
          sendJson(res, status, responseBody)
        }
      },
    }),
  ]
  return () => {
    for (const dispose of disposers) dispose()
  }
}

// Wire the channel into a plugin context. Returns a disposer, or null
// when the context offers no way to watch for a web server (plain
// unit-test contexts) — the runtime then simply has no web surface,
// exactly as in S1–S7.
export function registerChannel(ctx, surface) {
  if (!ctx || typeof ctx.reflect?.get !== 'function') return null
  let detach = null
  let off = null
  const tryAttach = () => {
    if (detach) return
    const webServer = ctx.reflect.get('webServer', false)
    if (webServer) detach = attachChannel(webServer, surface)
  }
  tryAttach()
  if (!detach && typeof ctx.on === 'function') {
    off = ctx.on('internal/service', (name) => {
      if (name === 'webServer') tryAttach()
    })
  }
  return () => {
    if (off) off()
    if (detach) detach()
  }
}
