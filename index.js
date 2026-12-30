// XYX Bot team runtime. S2 scope: on top of the S1 state layer, the
// runtime now guarantees a default Main Bot (config.ensureMainBot),
// registers the roster tools with the host's tools service (where every
// call is permission-checked in code), and exposes the user-side roster
// operations — including Bot deletion, which exists only here and never
// as a model-facing tool. S3 adds resident conversation (turns.js): when
// the host exposes its conversation services, Bots can be driven turn by
// turn through runtime.turns; without them the runtime is unchanged.
// S4 adds three-scope memory (memory.js): the memory service lives on
// the runtime, its tools register beside the roster tools under the same
// permission discipline, and turns.js freezes each session's memory
// section at first render. S5 adds group rooms (groups.js): room
// structure and membership are permission-checked like the roster,
// members speak through per-room sessions (turns.js), @-mentions route
// straight to the named members, plain messages land on the room admin,
// and a dispatch round runs assignments → member reports → one admin
// acceptance pass, all of it written to the room log and the exchange
// log. Deleting a room is user-side only, like deleting a Bot.
// S6 adds @ handoffs (handoffs.js): a Bot hands a structured piece of
// work (task / context / expected output) to another Bot, in a room or
// privately; the receiver accepts or declines, may ask one question
// back, reports progress, and returns the result. Offers that would
// close a waiting loop are refused in code, overdue handoffs stall
// with an alert instead of spinning, and every lifecycle event lands
// in the same exchange log. Open handoffs ride into each session's
// frozen prompt section next to memory (turns.js).
// S7 adds job presets and the first-run wizard (presets.js,
// wizard.js): four self-written preset Bots — the chief plus
// private-domain ops, sales and read-only support — that a Main Bot
// (or the user) installs in one act through team_assemble_presets,
// never overwriting a Bot that already exists. Until the team is
// complete, the chief's root session carries the wizard's offer
// section; the user answers 「建队」 and the team assembles. Preset
// uninstall is user-side only, like Bot deletion.
// S8 adds the user-side channel (channel.js): when the host carries
// a web server, a self-contained team panel page and a JSON API over
// the userSide surface are registered on it. The channel adds no
// business logic — it renders state and forwards user actions.

import { homedir } from 'node:os'
import { join } from 'node:path'
import { openStore } from './src/host/store.js'
import {
  createBot,
  deleteBot,
  ensureDefaultMain,
  getBot,
  listBots,
  setMainBot,
  updateBot,
} from './src/host/roster.js'
import { resolveSession } from './src/host/resolve.js'
import {
  assertCanCreateBot,
  assertCanDeleteBot,
  assertCanUpdateBot,
  userActor,
} from './src/host/permissions.js'
import { registerRosterTools } from './src/host/tools.js'
import { createTurns } from './src/host/turns.js'
import { createMemoryService } from './src/host/memory.js'
import { registerMemoryTools } from './src/host/memory-tools.js'
import { createGroupsService } from './src/host/groups.js'
import { registerGroupTools } from './src/host/groups-tools.js'
import { createHandoffsService } from './src/host/handoffs.js'
import { registerHandoffTools } from './src/host/handoffs-tools.js'
import { createPresetsService } from './src/host/presets.js'
import { createWizardService } from './src/host/wizard.js'
import { registerPresetTools } from './src/host/presets-tools.js'
import { registerChannel } from './src/host/channel.js'
import { createChannels } from './src/host/channels/index.js'
import { createKnowledgeService } from './src/host/knowledge.js'
import { createTeamsService } from './src/host/teams.js'
import { createStudioService } from './src/host/studio.js'
import { createPresence } from './src/host/presence.js'
import { createPricesService } from './src/host/prices.js'
import { seedOnFirstRun, onboardingRecord } from './src/host/onboarding.js'
import { createDialogsService, titleFromText } from './src/host/dialogs.js'
import { providerStatus, buildModelRoute, botRoute, testProviderConnection } from './src/host/models.js'
import { createExecService } from './src/host/exec-tools.js'
import { kfChecklist, createKfSimulator, runKfScenario } from './src/host/kf-sim.js'
import { loadCatalog } from './src/host/channels/guide.js'
import { resolveChannelConfig } from './src/host/channels/config.js'
import { createSchedulesService } from './src/host/schedules.js'
import { createDashboardService } from './src/host/dashboard.js'
import { createBackupService } from './src/host/backup.js'
import {
  CAPABILITY_TABLE, CAPABILITY_STATUS_LABEL, createFileManager,
  createLocalSearch, createTaskQueue, webFetch, webSearch,
} from './src/host/capabilities.js'
import { registerCapabilityTools } from './src/host/capabilities-tools.js'
import { createTasteService } from './src/host/taste.js'
import { createMarketingService } from './src/host/marketing.js'
import { createBrowserService } from './src/host/browser.js'
import { registerBrowserTools } from './src/host/browser-tools.js'
import { createParallelService } from './src/host/parallel.js'
import { createBlindService } from './src/host/blind.js'
import { createExpertsService } from './src/host/experts.js'
import { createApprovalsService } from './src/host/approvals.js'
import { createWechatBridge } from './src/host/wechat-bridge.js'
import { createEvolutionService } from './src/host/evolution.js'
import { createOAuthService } from './src/host/oauth.js'

export const APP_VERSION = '0.23.0'

export const TEST_BOT_ID = 'test-bot'

export function dataDirFor(config = {}) {
  if (config.dataDir) return config.dataDir
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'xyx-bot-team')
}

export function createRuntime(ctx, config = {}) {
  const store = openStore(dataDirFor(config))
  const state = store.state

  if (config.seedTestBot === true && !getBot(state, TEST_BOT_ID)) {
    createBot(state, {
      id: TEST_BOT_ID,
      name: '测试队员',
      role: 's1-skeleton-check',
      instructions: 'Skeleton-stage placeholder Bot used to verify state persistence.',
      permissionPreset: 'read-only',
    })
    store.save()
  }

  if (config.ensureMainBot === true) {
    ensureDefaultMain(state)
    store.save()
  }

  const log = (message) => {
    if (ctx?.logger?.info) ctx.logger.info(message)
    else console.info(message)
  }

  // Roster tools join the host's tools service when one is present. In
  // unit tests and tooling scripts there is no tools service and this is
  // a no-op; the same tool definitions are exercised directly there.
  const disposeTools = registerRosterTools(ctx, { state, store })

  // Three-scope memory: the service is plain files under the data dir,
  // so it exists with or without a host; its tools register under the
  // same rule as the roster tools.
  const memory = createMemoryService({ state, dataDir: store.dir })
  const disposeMemoryTools = registerMemoryTools(ctx, { state, store, memory })

  // Resident conversation joins when the host exposes its conversation
  // services; in unit tests and tooling scripts there are none and this
  // is null, exactly like tool registration without a tools service.
  // The bag handed to turns is shared by reference: handoffs are wired
  // into it below, before any agent is built (agents build lazily on
  // first use), so session setup sees the finished assembly.
  const presence = createPresence()
  const prices = createPricesService({ state, store })
  const knowledge = createKnowledgeService({
    state,
    dataDir: store.dir,
    onImportCatalog: (catalog) => prices.registerCatalog(catalog),
  })
  const turnsBag = { state, store, memory, knowledge, presence, prices }
  const turns = createTurns(ctx, turnsBag, config.turns ?? {})

  // Group rooms: the service exists with or without a host (structure
  // and membership are plain state), while its conversation surface
  // needs turns and says so when they are missing. Its tools register
  // under the same rule as the others.
  const groups = createGroupsService({ state, store, turns })
  const disposeGroupTools = registerGroupTools(ctx, { state, store, groups })

  // @ handoffs: the service is plain state plus the two delivery
  // channels above (room posts via groups, private turns via turns);
  // without them it still records, checks loops and sweeps timeouts,
  // and reports delivery as unavailable instead of pretending.
  const handoffs = createHandoffsService({ state, store, groups, turns }, config.handoffs ?? {})
  turnsBag.handoffs = handoffs
  const disposeHandoffTools = registerHandoffTools(ctx, { state, store, handoffs })

  // Job presets and the first-run wizard (S7): pure state plus the
  // roster, so both services exist with or without a host. The wizard
  // joins the shared turns bag before any agent is built, exactly
  // like handoffs above, so the chief's first session already carries
  // the wizard's offer section. Assembly at boot is opt-in only
  // (config.presets.autoAssembleOnBoot): the shipped default is the
  // conversational path — the chief offers, the user says 「建队」.
  const presets = createPresetsService({ state, store })
  const teams = createTeamsService({ state, store, presets, groups })
  const studio = createStudioService({ state, store })
  // 对话框（0.12.0）：一个项目/一件事一个对话框，消息流落盘。
  const dialogs = createDialogsService({ state, store })
  // 审美档案（0.20.1）：存一次品牌审美，设计/内容岗派活自动带上。
  const taste = createTasteService({ state, store })
  const marketing = createMarketingService()
  // 0.23.0 七项补齐：并行编排/盲选/专家库/手机审批/微信桥/自进化/OAuth。
  // execute 懒接 userSide.talkToBot（定义在下方），产出照常落对话框。
  let userSideRef = null
  const executeViaDialog = async (botId, text) => {
    if (!userSideRef) throw new Error('xyx-bot-team: 派活通道尚未就绪')
    const r = await userSideRef.talkToBot(botId, text, { kind: 'task' })
    return r.reply
  }
  const parallel = createParallelService({ state, store, execute: executeViaDialog })
  const blind = createBlindService({ state, store, execute: executeViaDialog })
  const experts = createExpertsService({ state, store })
  const approvals = createApprovalsService({ state, store })
  const evolution = createEvolutionService({ state, store, memory })
  const oauth = createOAuthService({ state, store, fetchImpl: fetch })
  const wechatBridge = createWechatBridge({
    state, store,
    config: config.wechatBridge ?? {},
    // 未注入真机出站：只排队不假装发出（真机需用户企微配置后接线）。
    sendOutbound: config.wechatBridge?.sendOutbound ?? null,
    onInbound: async (message, session) => {
      const botId = session.botId ?? listBots(state).find((b) => b.isMain)?.id
      if (!botId || !userSideRef) return null
      const r = await userSideRef.talkToBot(botId, message.text, { kind: 'wechat' })
      return r.reply
    },
  })
  // 核心能力补齐（0.15.0）：真执行工具 / 定时任务 / 数据看板 / 备份。
  const execTools = createExecService({ state, store, dataDir: store.dir, ...(config.exec ?? {}) })
  // 浏览器操作 v1（0.21.0）：接本机 Chrome/Edge（独立资料目录，
  // 登录用户自己登）；动作日志回对话框，截图作产出物附件。
  const browser = createBrowserService({
    state, store, dataDir: store.dir, outputsDir: execTools.outputsDir,
    config: config.browser ?? {},
    onLog: (item) => {
      if (!item.dialogId) return
      try {
        dialogs.append(item.dialogId, {
          role: item.attachment ? 'artifact' : 'system',
          botId: item.botId ?? null,
          title: item.attachment ? '浏览器截图' : null,
          text: `🌐 ${item.detail}`,
          attachment: item.attachment ?? undefined,
        })
      } catch {}
    },
  })
  const dashboard = createDashboardService({ state, store })
  const backup = createBackupService({ state, store, knowledge, exec: execTools, appVersion: APP_VERSION })
  // 能力对齐（0.18.0）：本地搜索 / 文件管理 / 任务队列 / 一次性提醒。
  // 队列执行器在 userSide 定义后接线（派活走 talkToBot 回对话框）。
  const localSearch = createLocalSearch({ state, dataDir: store.dir, knowledge })
  const fileManager = createFileManager({ dataDir: store.dir })
  let taskQueue = null
  // 微信客服模拟联调：用与真机相同的产品库（配置了真实表用真实表，否则演示店）。
  const kfCfg = resolveChannelConfig(config.channels ?? {}, process.env).kf
  const kfCatalog = loadCatalog({ catalog: kfCfg.catalog, catalogPath: kfCfg.catalogPath, shopName: kfCfg.shopName, log })
  const kfSim = createKfSimulator({ catalog: kfCatalog })
  // 定时任务执行器在 userSide 定义后接线（派活要走 talkToBot 落对话框）。
  let schedules = null
  const wizard = createWizardService({ state, store, presets })
  turnsBag.wizard = wizard
  const disposePresetTools = registerPresetTools(ctx, { state, store, presets, wizard })
  if (config.presets?.autoAssembleOnBoot === true) {
    presets.assemble(userActor(), { model: config.presets?.model ?? undefined })
  }
  // 开箱即美（0.5.0）：shipped 配置开启时，首装自动装配 14 岗上墙
  // + 示例知识库；老团队升级一次性补齐 14 位（onboarding.js）。
  if (config.onboarding?.seedOnFirstRun === true) {
    const seeded = seedOnFirstRun({ state, store, presets, knowledge, listBots })
    if (seeded) log('xyx-bot-team: first-run seed complete (core team + demo knowledge)')
  }

  log(`xyx-bot-team: state ready at ${store.file} (${listBots(state).length} bot(s) on the roster)`)

  // User-side roster operations. These are the surface the client UI and
  // bench scripts use; the actor is the user by construction, and the
  // permission assertions still run so this path can never drift looser
  // than the tool layer.
  const user = userActor()
  const userSide = {
    createBot(def) {
      assertCanCreateBot(state, user, def)
      const bot = createBot(state, def)
      store.save()
      return bot
    },
    updateBot(botId, patch) {
      const target = getBot(state, botId)
      if (Object.hasOwn(patch ?? {}, 'isMain')) {
        assertCanUpdateBot(state, user, target, patch)
        setMainBot(state, botId, patch.isMain === true)
        const { isMain, ...rest } = patch
        if (Object.keys(rest).length > 0) updateBot(state, botId, rest)
        store.save()
        return getBot(state, botId)
      }
      assertCanUpdateBot(state, user, target, patch)
      const bot = updateBot(state, botId, patch)
      store.save()
      return bot
    },
    deleteBot(botId) {
      assertCanDeleteBot(state, user)
      const bot = deleteBot(state, botId)
      store.save()
      return bot
    },
    // Room operations mirror the Bot ones: the actor is the user by
    // construction, the groups service still runs its assertions, and
    // room deletion exists only here — never as a model-facing tool.
    createRoom(def) {
      return groups.createRoom(user, def)
    },
    addRoomMember(roomId, botId) {
      return groups.addMember(user, roomId, botId)
    },
    removeRoomMember(roomId, botId) {
      return groups.removeMember(user, roomId, botId)
    },
    setRoomAdmin(roomId, botId) {
      return groups.setAdmin(user, roomId, botId)
    },
    deleteRoom(roomId) {
      return groups.deleteRoom(user, roomId)
    },
    // Read and conversation surfaces for the S8 panel: the room list
    // and log, posting as the user, and one dispatch round driven by
    // the user. The groups service runs its own assertions on the user
    // actor, exactly as it does for the structure operations above.
    listRooms() {
      return groups.listRooms()
    },
    roomLog(roomId) {
      return groups.roomLog(roomId)
    },
    // 群聊同步进群对话框（0.12.0）：群里聊的在对话框列表里也能
    // 点开看全程、接着聊。record:false 时只驱动不记（对话框内
    // 发消息走 sendDialogMessage 自己记，避免双份）。
    async postToRoom(roomId, text, options = {}) {
      const dlg = options.record === false ? null
        : dialogs.ensureForSource(`room:${roomId}`, { roomId, kind: 'room' })
      if (dlg) {
        dialogs.append(dlg.id, { role: 'user', text })
        dialogs.setBusy(dlg.id, true)
      }
      try {
        const result = await groups.postMessage(user, roomId, text, options)
        if (dlg) {
          for (const r of result.replies ?? []) {
            dialogs.append(dlg.id, { role: 'bot', botId: r.botId, text: r.reply })
          }
        }
        return dlg ? { ...result, dialogId: dlg.id } : result
      } catch (err) {
        if (dlg) dialogs.append(dlg.id, { role: 'system', text: `发送失败：${String(err?.message ?? err)}` })
        throw err
      } finally {
        if (dlg) dialogs.setBusy(dlg.id, false)
      }
    },
    async dispatchInRoom(roomId, assignments) {
      const dlg = dialogs.ensureForSource(`room:${roomId}`, { roomId, kind: 'room' })
      // 审美档案注入（0.20.1）：设计/内容岗的任务带上生效档案，
      // 对话框留可见提示，不黑箱。
      assignments = (assignments ?? []).map((a) => {
        const inj = taste.injectionFor(state.bots[a.botId])
        const mkt = marketing.injectionFor(state.bots[a.botId], a.task)
        if (inj) dialogs.append(dlg.id, { role: 'system', text: `已带审美档案「${inj.profile.name}」派给${state.bots[a.botId]?.name ?? a.botId}` })
        if (mkt) dialogs.append(dlg.id, { role: 'system', text: `已带营销技能「${mkt.names.join('、')}」派给${state.bots[a.botId]?.name ?? a.botId}` })
        const blocks = [inj?.text, mkt?.text].filter(Boolean)
        if (!blocks.length) return a
        return { ...a, task: `${blocks.join('\n\n')}\n\n任务：${a.task}` }
      })
      dialogs.append(dlg.id, {
        role: 'user', title: '群派活',
        text: (assignments ?? []).map((a) => `@${state.bots[a.botId]?.name ?? a.botId}：${a.task}`).join('\n'),
      })
      dialogs.setBusy(dlg.id, true)
      try {
        const result = await groups.dispatchRound(user, roomId, assignments)
        for (const r of result.results ?? []) {
          dialogs.append(dlg.id, { role: 'artifact', botId: r.botId, title: `回报 · ${r.task}`, text: r.reply })
        }
        if (result.acceptance) {
          dialogs.append(dlg.id, { role: 'bot', botId: result.acceptance.botId, title: '验收汇总', text: result.acceptance.reply })
        }
        return { ...result, dialogId: dlg.id }
      } catch (err) {
        dialogs.append(dlg.id, { role: 'system', text: `派活失败：${String(err?.message ?? err)}` })
        throw err
      } finally {
        dialogs.setBusy(dlg.id, false)
      }
    },
    // Memory viewing for the panel: recall resolves scopes and runs
    // the same assertions the memory tools run; remember is the
    // matching user-side write.
    recallMemory(input) {
      return memory.recall(user, input)
    },
    rememberMemory(input) {
      return memory.remember(user, input)
    },
    // Handoff operations on behalf of the user: the user may offer in
    // any Bot's name and act for either party, and the timeout sweep
    // lives here (and only here — there is no model-facing sweep).
    offerHandoff(def) {
      return handoffs.offer(user, def)
    },
    acceptHandoff(handoffId) {
      return handoffs.accept(user, handoffId)
    },
    declineHandoff(handoffId, reason) {
      return handoffs.decline(user, handoffId, reason)
    },
    returnHandoff(handoffId, outcome) {
      return handoffs.returnResult(user, handoffId, outcome)
    },
    sweepHandoffTimeouts(at) {
      return handoffs.sweepTimeouts(at)
    },
    listHandoffs(filter) {
      return handoffs.listFor(user, filter)
    },
    // Preset operations on behalf of the user. Assembly runs the same
    // service the chief's tool calls (the actor gate is inside);
    // uninstall is user-only by the delete assertion in the service.
    assemblePresets(options) {
      return presets.assemble(user, options ?? {})
    },
    uninstallPreset(presetId) {
      return presets.uninstall(user, presetId)
    },
    presetStatus() {
      return presets.status()
    },
    presetCatalog() {
      return presets.catalogStatus()
    },
    // 知识库（0.3.0）：面板上传/查看/删除 + 检索试查，用户侧操作。
    addKnowledgeDocument(def) {
      return knowledge.addDocument(def ?? {})
    },
    listKnowledgeDocuments(filter) {
      return knowledge.listDocuments(filter ?? {})
    },
    getKnowledgeDocument(def) {
      return knowledge.getDocument(def ?? {})
    },
    removeKnowledgeDocument(def) {
      return knowledge.removeDocument(def ?? {})
    },
    searchKnowledge(query, options) {
      return knowledge.search(query, options ?? {})
    },
    importCatalogToKnowledge(catalog, options) {
      return knowledge.importCatalog(catalog, options ?? {})
    },
    // 自由组队（0.3.0）：项目模板 + 勾选预设组队。
    listTeamTemplates() {
      return teams.listTemplates()
    },
    saveTeamTemplate(def) {
      return teams.saveTemplate(user, def ?? {})
    },
    deleteTeamTemplate(templateId) {
      return teams.deleteTemplate(user, templateId)
    },
    assembleTeam(def) {
      return teams.assembleTeam(user, def ?? {})
    },
    wizardStatus() {
      return wizard.status()
    },
    // 直接派活/对话（0.5.0）：面板卡片派活按钮与手机端点进对话
    // 走这里——给一位 Bot 发一条任务并拿回复。无会话服务时明说。
    // 直接派活（0.5.0 起，0.12.0 归入对话框）：每次派活是一件
    // 事——默认新开一个对话框（标题取任务首行）；带 sourceKey 时
    // 归入对应对话框（工作台同一张卡 / 同一 Skill 的活进同一个框）。
    // options: { dialogId, sourceKey, title, kind, replyKind, replyTitle, read }
    async talkToBot(botId, text, options = {}) {
      if (!turns) {
        throw new Error('xyx-bot-team: 当前宿主没有对话服务，无法直接派活（请在 DSH 对话里 @ 这位 Bot）')
      }
      const dlg = options.dialogId
        ? dialogs.summary(dialogs.raw(options.dialogId))
        : options.sourceKey
          ? dialogs.ensureForSource(options.sourceKey, {
              title: options.title, kind: options.kind ?? 'studio', botId,
            })
          : dialogs.create({ title: options.title ?? titleFromText(text), kind: options.kind ?? 'bot', botId })
      const frame = dialogs.contextFrame(dlg.id)
      dialogs.append(dlg.id, { role: 'user', text })
      const inj = taste.injectionFor(state.bots[botId])
      if (inj) {
        dialogs.append(dlg.id, { role: 'system', text: `已带审美档案「${inj.profile.name}」派给${state.bots[botId]?.name ?? botId}` })
      }
      const mkt = marketing.injectionFor(state.bots[botId], text)
      if (mkt) {
        dialogs.append(dlg.id, { role: 'system', text: `已带营销技能「${mkt.names.join('、')}」派给${state.bots[botId]?.name ?? botId}` })
      }
      dialogs.setBusy(dlg.id, true)
      try {
        const result = await turns.sendTurn(botId, `${frame}${inj ? `\n\n${inj.text}` : ''}${mkt ? `\n\n${mkt.text}` : ''}\n\n用户这次说：${text}`)
        dialogs.append(dlg.id, {
          role: options.replyKind ?? 'bot', botId,
          title: options.replyTitle ?? null, text: result.reply,
        }, { read: options.read === true })
        return { ...result, dialogId: dlg.id, dialogTitle: dlg.title, tasteProfile: inj?.profile.name ?? null, marketingSkills: mkt?.skills ?? [] }
      } catch (err) {
        dialogs.append(dlg.id, { role: 'system', text: `执行失败：${String(err?.message ?? err)}` })
        throw err
      } finally {
        dialogs.setBusy(dlg.id, false)
      }
    },
    // 对话框（0.12.0）：列表 / 新建 / 改名 / 删除 / 打开 / 继续聊。
    listDialogs() { return dialogs.list() },
    getDialog(dialogId) { return dialogs.get(dialogId) },
    createDialog(def) { return dialogs.create(def ?? {}) },
    renameDialog(dialogId, title) { return dialogs.rename(dialogId, title) },
    deleteDialog(dialogId) { return dialogs.remove(dialogId) },
    async sendDialogMessage(dialogId, text) {
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Error('xyx-bot-team: 对话框消息不能为空')
      }
      const d = dialogs.raw(dialogId)
      if (!turns) {
        throw new Error('xyx-bot-team: 当前宿主没有对话服务，无法在对话框里继续聊（请在 DSH 对话里 @ 这位 Bot）')
      }
      if (d.roomId) {
        // 群对话框：带历史摘要进群，群日志只记用户原话。
        const frame = dialogs.contextFrame(dialogId)
        dialogs.append(dialogId, { role: 'user', text })
        dialogs.setBusy(dialogId, true)
        try {
          const result = await groups.postMessage(user, d.roomId, `${frame}\n\n用户这次说：${text}`, { logText: text })
          for (const r of result.replies ?? []) {
            dialogs.append(dialogId, { role: 'bot', botId: r.botId, text: r.reply }, { read: true })
          }
          dialogs.markRead(dialogId)
          return { dialog: dialogs.get(dialogId), replies: result.replies ?? [] }
        } catch (err) {
          dialogs.append(dialogId, { role: 'system', text: `发送失败：${String(err?.message ?? err)}` })
          throw err
        } finally {
          dialogs.setBusy(dialogId, false)
        }
      }
      // 成员对话框：一位或多位成员各回一条，都带同一份历史摘要。
      const frame = dialogs.contextFrame(dialogId)
      dialogs.append(dialogId, { role: 'user', text })
      const injections = new Map((d.memberBotIds ?? []).map((botId) => [botId, taste.injectionFor(state.bots[botId])]))
      for (const [botId, inj] of injections) {
        if (inj) dialogs.append(dialogId, { role: 'system', text: `已带审美档案「${inj.profile.name}」派给${state.bots[botId]?.name ?? botId}` })
      }
      const mktInjections = new Map((d.memberBotIds ?? []).map((botId) => [botId, marketing.injectionFor(state.bots[botId], text)]))
      for (const [botId, mkt] of mktInjections) {
        if (mkt) dialogs.append(dialogId, { role: 'system', text: `已带营销技能「${mkt.names.join('、')}」派给${state.bots[botId]?.name ?? botId}` })
      }
      dialogs.setBusy(dialogId, true)
      try {
        const replies = await Promise.all((d.memberBotIds ?? []).map(async (botId) => {
          const inj = injections.get(botId)
          const mkt = mktInjections.get(botId)
          const result = await turns.sendTurn(botId, `${frame}${inj ? `\n\n${inj.text}` : ''}${mkt ? `\n\n${mkt.text}` : ''}\n\n用户这次说：${text}`)
          dialogs.append(dialogId, { role: 'bot', botId, text: result.reply }, { read: true })
          return { botId, reply: result.reply }
        }))
        dialogs.markRead(dialogId)
        return { dialog: dialogs.get(dialogId), replies }
      } catch (err) {
        dialogs.append(dialogId, { role: 'system', text: `执行失败：${String(err?.message ?? err)}` })
        throw err
      } finally {
        dialogs.setBusy(dialogId, false)
      }
    },
    // 多模型（0.14.0）：供应商状态 / 连通性测试 / 每岗位选模型。
    modelProviders() { return providerStatus() },
    async testModelProvider(providerId) { return testProviderConnection(providerId) },
    async setBotModel(botId, provider, model) {
      const route = buildModelRoute(provider, model)
      const bot = updateBot(state, botId, { model: route })
      store.save()
      if (turns?.invalidate) await turns.invalidate(botId)
      return { bot, route: botRoute(bot) }
    },
    // 价格护栏（0.5.0）：锁定价增删查，用户侧操作。
    listPriceLocks() {
      return prices.list()
    },
    lockPrice(def) {
      return prices.lock(def ?? {})
    },
    unlockPrice(idOrName) {
      return prices.unlock(idOrName)
    },
    skipWizard() {
      return wizard.skip(user)
    },
    resumeWizard() {
      return wizard.resume(user)
    },
    // 自媒体工作台（0.6.0）：流水线/账号矩阵/日历/复盘/模板。
    studioSnapshot() { return studio.snapshot() },
    studioSearchPrompts(params) { return studio.searchPrompts(params ?? {}) },
    studioCreateCard(def) { return studio.createCard(def ?? {}) },
    studioAddTopic(day) { return studio.addTopicCard(day) },
    studioUpdateCard(cardId, patch) { return studio.updateCard(cardId, patch ?? {}) },
    studioMoveCard(cardId, stage, order) { return studio.moveCard(cardId, stage, order) },
    studioDeleteCard(cardId) { return studio.deleteCard(cardId) },
    studioReviewToIdea(cardId) { return studio.reviewToIdea(cardId) },
    async studioDispatch(cardId, botId) {
      const text = studio.dispatchText(cardId)
      if (botId) studio.updateCard(cardId, { assigneeBotId: botId })
      if (!botId) return { text, sent: false }
      const card = studio.snapshot().cards.find((c) => c.id === cardId)
      const reply = await userSide.talkToBot(botId, text, {
        sourceKey: `studio:card:${cardId}`,
        title: `工作台 · ${card?.title ?? cardId}`,
        kind: 'studio', replyKind: 'artifact', replyTitle: '流水线派活产出',
      })
      return { text, sent: true, reply, dialogId: reply.dialogId }
    },
    studioUpsertAccount(def) { return studio.upsertAccount(def ?? {}) },
    studioDeleteAccount(accountId) { return studio.deleteAccount(accountId) },
    studioLogDaily(def) { return studio.logDaily(def ?? {}) },
    studioSetProfile(def) { return studio.setProfile(def ?? {}) },
    studioApplyTemplate(templateId) { return studio.applyTemplate(templateId) },
    studioSaveTemplate(def) { return studio.saveTemplate(def ?? {}) },
    studioDeleteTemplate(templateId) { return studio.deleteTemplate(templateId) },
    // 工作台一站式（0.7.0）：模块集合登记 + 派活产出落卡。
    studioUpsertItem(collection, def) { return studio.upsertItem(collection, def ?? {}) },
    studioDeleteItem(collection, itemId) { return studio.deleteItem(collection, itemId) },
    studioSetFunnel(def) { return studio.setFunnel(def ?? {}) },
    async studioTask(kind, params, botId) {
      const task = studio.taskPrompt(kind, params ?? {})
      if (!botId) return { ...task, sent: false }
      const card = params?.cardId
        ? studio.snapshot().cards.find((c) => c.id === params.cardId) : null
      const reply = await userSide.talkToBot(botId, task.prompt, {
        sourceKey: params?.cardId ? `studio:card:${params.cardId}` : `studio:task:${kind}:${botId}`,
        title: card ? `工作台 · ${card.title}` : `工作台 · ${task.title}`,
        kind: 'studio', replyKind: 'artifact', replyTitle: task.title,
      })
      const body = typeof reply?.reply === 'string' ? reply.reply.trim() : ''
      if (!body) {
        throw new Error(`「${task.title}」执行完了但产出为空，没有落卡。请重试一次，或换一位小伙伴执行。`)
      }
      const artifact = studio.addArtifact({
        kind, title: task.title, body,
        cardId: params?.cardId ?? null, botId,
      })
      return { ...task, sent: true, reply, artifact, dialogId: reply.dialogId }
    },
    // 真执行工具（0.15.0）：ffmpeg 剪辑 / 生图提示词卡 / 文件产出，
    // 产出落工作区文件 + 下载链接进对话框（带 dialogId 时）。
    execFiles() { return execTools.listFiles() },
    execLog() { return execTools.log() },
    async execFfmpegStatus() { return execTools.ffmpegAvailable() },
    execUpload(body) { return execTools.uploadInput(body ?? {}) },
    async execFfmpeg(def = {}) {
      const result = await execTools.runFfmpeg(def)
      if (def.dialogId) {
        const opLabel = { trim: '裁剪', concat: '拼接', subtitle: '烧字幕' }[result.op] ?? result.op
        dialogs.append(def.dialogId, {
          role: 'artifact', botId: def.botId ?? null, title: `ffmpeg ${opLabel}产出`,
          text: `剪好了：${result.name}（${(result.size / 1048576).toFixed(2)}MB${result.durationSec ? `，时长约 ${result.durationSec} 秒` : ''}）。点附件下载。`,
          attachment: { kind: 'video', name: result.name, size: result.size, downloadPath: result.downloadPath },
        })
      }
      return result
    },
    execImagePrompt(def = {}) {
      const { card, file } = execTools.imagePromptCard(def)
      if (def.dialogId) {
        dialogs.append(def.dialogId, {
          role: 'artifact', botId: def.botId ?? null, title: card.title,
          text: `中文提示词：${card.promptZh}\n\nEnglish: ${card.promptEn}\n\n比例 ${card.aspect}（${card.size}）。${card.usage}`,
          attachment: { kind: 'image-prompt', name: file.name, size: file.size, downloadPath: file.downloadPath },
        })
      }
      return { card, file }
    },
    execWriteFile(def = {}) {
      const file = execTools.writeTextOutput(def)
      if (def.dialogId) {
        dialogs.append(def.dialogId, {
          role: 'artifact', botId: def.botId ?? null, title: `文件产出 · ${file.name}`,
          text: `文件已生成：${file.name}（${file.size} 字节）。点附件下载。`,
          attachment: { kind: 'file', name: file.name, size: file.size, downloadPath: file.downloadPath },
        })
      }
      return file
    },
    downloadFile(query) { return execTools.readForDownload(query ?? {}) },
    // 微信客服导购联调（0.15.0）：自检清单 + 模拟联调，真机步骤停下等用户。
    kfChecklist() {
      return kfChecklist({ state, config: config.channels ?? {}, knowledgeDocs: knowledge.listDocuments() })
    },
    kfSimMessage(text) { return kfSim.message(text) },
    kfSimReset() { return kfSim.reset() },
    kfSimState() { return kfSim.state() },
    kfSimScenario() { return runKfScenario({ catalog: kfCatalog }) },
    // 定时任务（0.15.0）。
    listSchedules() { return schedules.list() },
    createSchedule(def) { return schedules.create(def ?? {}) },
    updateSchedule(id, patch) { return schedules.update(id, patch ?? {}) },
    toggleSchedule(id, enabled) { return schedules.toggle(id, enabled) },
    deleteSchedule(id) { return schedules.remove(id) },
    async runScheduleNow(id) { return schedules.runNow(id) },
    scheduleRuns() { return schedules.runs() },
    // 数据看板（0.15.0）。
    dashboard() { return dashboard.snapshot() },
    setTokenPrice(provider, yuanPerMillion) { return dashboard.setTokenPrice(provider, yuanPerMillion) },
    // 备份导出/导入（0.15.0）。
    exportBackup() { return backup.exportBackup() },
    importBackup(data, mode) { return backup.importBackup(data, { mode: mode ?? 'merge' }) },
    // 能力对齐（0.18.0）。
    capabilities() { return { table: CAPABILITY_TABLE, labels: CAPABILITY_STATUS_LABEL, appVersion: APP_VERSION } },
    // 审美档案（0.20.1）。
    tasteSnapshot() { return taste.snapshot() },
    tasteSave(def) { return taste.save(def ?? {}) },
    tasteDelete(id) { return taste.remove(id) },
    tasteSetActive(id) { return taste.setActive(id ?? null) },
    tasteEnableTemplate(templateId) { return taste.enableTemplate(templateId) },
    // 浏览器操作（0.21.0）。
    browserStatus() { return browser.snapshot() },
    async browserConnect(body) { return browser.connect(body ?? {}) },
    async browserDisconnect() { return browser.disconnect() },
    browserSetBlockedDomains(list) { return browser.setBlockedDomains(list) },
    async browserAction(body = {}) {
      const meta = { botId: body.botId ?? null, dialogId: body.dialogId ?? null }
      switch (body.action) {
        case 'open': return browser.open(body.url, meta)
        case 'read': return browser.read(meta)
        case 'screenshot': return browser.screenshot(meta)
        case 'click': return browser.click(body, meta)
        case 'fill': return browser.fill(body, body.value, meta)
        case 'scroll': return browser.scroll(body, meta)
        case 'wait': return browser.wait(body, meta)
        default: throw new Error(`未知浏览器动作 ${JSON.stringify(body.action)}（open/read/screenshot/click/fill/scroll/wait）`)
      }
    },
    async browserApprove(id) { return browser.approvePending(id) },
    browserReject(id) { return browser.rejectPending(id) },
    async webFetch(url) { return webFetch(url) },
    async webSearch(query) { return webSearch(query) },
    localSearch(query, options) { return localSearch.search(query, options ?? {}) },
    setDialogProgress(dialogId, patch) { return dialogs.setProgress(dialogId, patch ?? {}) },
    listTasks() { return taskQueue.list() },
    enqueueTask(def) { return taskQueue.enqueue(def ?? {}) },
    retryTask(taskId) { return taskQueue.retry(taskId) },
    cancelTask(taskId) { return taskQueue.cancel(taskId) },
    listReminders() { return taskQueue.listReminders() },
    addReminder(def) { return taskQueue.addReminder(def ?? {}) },
    deleteReminder(id) { return taskQueue.deleteReminder(id) },
    fileReadText(def) { return fileManager.readText(def ?? {}) },
    fileRename(def) { return fileManager.rename(def ?? {}) },
    fileDelete(def) { return fileManager.remove(def ?? {}) },
    exportMemoryArchive() { return fileManager.exportMemoryArchive() },
    importMemoryArchive(archive, options) { return fileManager.importMemoryArchive(archive, options ?? {}) },
    // 0.23.0 七项
    async parallelRun(body) { return parallel.runBatch(body ?? {}) },
    parallelBatches() { return parallel.listBatches() },
    parallelMailbox(body = {}) {
      if (body.op === 'send') return parallel.mailbox.send(body)
      if (body.op === 'ack') return parallel.mailbox.ack(body.botId, body.ids ?? body.id)
      return parallel.mailbox.inbox(body.botId, body)
    },
    async blindStart(body) { return blind.start(body ?? {}) },
    blindVote(body) { return blind.vote(body.roundId, body) },
    blindChoose(body) { return blind.choose(body.roundId, body.label, body) },
    blindRounds() { return { rounds: blind.listRounds(), stats: blind.stats(), library: blind.library() } },
    expertsList() { return experts.list() },
    expertsSearch(query) { return experts.search(query) },
    expertsSummon(body) { return experts.summon(body.id ?? body.query, body) },
    expertsCustom(body) {
      if (body.op === 'remove') return experts.removeCustom(body.id)
      if (body.op === 'update') return experts.updateCustom(body.id, body.patch ?? {})
      return experts.addCustom(body)
    },
    approvalsCreate(body) { return approvals.create(body ?? {}) },
    approvalsList() { return { pending: approvals.listPending(), audit: approvals.auditLog({ limit: 50 }) } },
    approvalsDecide(body) { return approvals.decide(body ?? {}) },
    approvalsPage(id, token) { return approvals.renderMobilePage(id, token, {}) },
    wechatBridgeStatus() { return { sessions: wechatBridge.listSessions(), outbox: wechatBridge.listOutbox(), inbox: wechatBridge.listInbox() } },
    async wechatBridgeInbound(body) { return wechatBridge.handleInbound(body ?? {}) },
    async wechatBridgeFlush() { return wechatBridge.flushOutbox() },
    evolutionReport() { return evolution.report() },
    evolutionRecord(body) { return evolution.recordExperience(body ?? {}) },
    evolutionSuggestions() { return evolution.generateSuggestions() },
    evolutionApply(body) { return evolution.applySuggestion(body.id, body) },
    evolutionMemoryHealth() { return evolution.memoryHealthCheck() },
    oauthProviders() { return oauth.listProviders() },
    oauthStatus() { return oauth.getStatus() },
    oauthBegin(body) { return oauth.beginAuth(body.providerId, body) },
    async oauthExchange(body) { return oauth.exchangeCode(body.providerId, body) },
    oauthDisconnect(body) { return oauth.disconnect(body.providerId) },
  }

  userSideRef = userSide
  // 定时任务接线（0.15.0）：派活/日报走 talkToBot 落对话框，
  // 提醒直接落对话框一条（不烧 token）。无对话服务时派活类任务
  // 明说失败并记进运行历史，不假装执行。
  schedules = createSchedulesService({
    state, store,
    execute: async (schedule) => {
      const botId = schedule.botId
        ?? listBots(state).find((b) => b.isMain)?.id
        ?? listBots(state)[0]?.id
      if (schedule.kind === 'reminder') {
        const dlg = schedule.dialogId
          ? dialogs.summary(dialogs.raw(schedule.dialogId))
          : dialogs.ensureForSource(`schedule:${schedule.id}`, {
              title: `定时提醒 · ${schedule.title}`, kind: 'schedule', botId,
            })
        dialogs.append(dlg.id, {
          role: 'artifact', botId, title: `定时提醒 · ${schedule.title}`,
          text: schedule.text,
        })
        return { dialogId: dlg.id, detail: '提醒已落对话框' }
      }
      const prompt = schedule.kind === 'report'
        ? `【定时日报 ${schedule.time}】${schedule.text}\n请汇总今天团队与业务的进展、待办与风险，条理清楚、只写有依据的，没有数据就明说缺什么。`
        : `【定时派活 ${schedule.time}】${schedule.text}`
      const reply = await userSide.talkToBot(botId, prompt, {
        dialogId: schedule.dialogId ?? undefined,
        sourceKey: schedule.dialogId ? undefined : `schedule:${schedule.id}`,
        title: `定时任务 · ${schedule.title}`,
        kind: 'schedule', replyKind: 'artifact',
        replyTitle: schedule.kind === 'report' ? '定时日报' : '定时派活产出',
      })
      return { dialogId: reply.dialogId, detail: '产出已落对话框' }
    },
  })
  if (config.schedules?.timer !== false) schedules.startTimer()

  // 任务队列接线（0.18.0）：后台派活走 talkToBot，产出回对话框；
  // 一次性提醒到点落对话框（不烧 token）。无对话服务时任务明说失败。
  taskQueue = createTaskQueue({
    state, store,
    execute: async (task) => {
      const reply = await userSide.talkToBot(task.botId, task.text, {
        dialogId: task.dialogId ?? undefined,
        title: task.title, kind: 'task', replyKind: 'artifact', replyTitle: '后台任务产出',
      })
      dialogs.setProgress(reply.dialogId, { status: 'waiting', step: `后台任务「${task.title}」已完成`, nextAction: '看产出，确认下一步' })
      return { dialogId: reply.dialogId }
    },
  })
  const fireReminder = async (r) => {
    const botId = r.botId ?? listBots(state).find((b) => b.isMain)?.id ?? listBots(state)[0]?.id
    const dlg = r.dialogId
      ? dialogs.summary(dialogs.raw(r.dialogId))
      : dialogs.ensureForSource(`reminder:${r.id}`, { title: `提醒 · ${r.text.slice(0, 24)}`, kind: 'schedule', botId })
    dialogs.append(dlg.id, { role: 'artifact', botId, title: '到点提醒', text: r.text })
    dialogs.setProgress(dlg.id, { status: 'waiting', step: '提醒已到点', nextAction: r.text })
  }
  if (config.schedules?.timer !== false) taskQueue.startTimer(fireReminder)
  const disposeCapabilityTools = registerCapabilityTools(ctx, { state, localSearch, taskQueue, dialogs })
  const disposeBrowserTools = registerBrowserTools(ctx, { state, browser })

  // S8 channel: when the host composition carries a web server, the
  // team panel page and its JSON API are registered on it (channel.js
  // finds the service without a declared inject, so headless profiles
  // activate exactly as before and simply have no web surface).
  const panelState = () => ({
    appVersion: APP_VERSION,
    bots: listBots(state),
    rooms: groups.listRooms(),
    presets: presets.status(),
    presetCatalog: presets.catalogStatus(),
    knowledge: knowledge.listDocuments(),
    teamTemplates: teams.listTemplates(),
    wizard: wizard.status(),
    handoffs: handoffs.listFor(user, {}),
    activity: presence.snapshot(listBots(state).map((b) => b.id)),
    priceLocks: prices.list(),
    onboarding: { seededAt: onboardingRecord(state).seededAt },
    studio: studio.snapshot(),
    dialogs: dialogs.list(),
    modelProviders: providerStatus(),
    execFiles: execTools.listFiles(),
    schedules: schedules.list(),
    scheduleRuns: schedules.runs(),
    dashboard: dashboard.snapshot(),
    kfChecklist: userSide.kfChecklist(),
    taskQueue: taskQueue.list(),
    reminders: taskQueue.listReminders(),
    capabilities: CAPABILITY_TABLE,
    taste: taste.snapshot(),
    browser: browser.snapshot(),
    approvalsPending: approvals.listPending(),
    experts: experts.list(),
    blindStats: blind.stats(),
    oauth: oauth.getStatus(),
  })
  const disposeChannel = registerChannel(ctx, { userSide, state: panelState })

  // S9 IM channels (Feishu + WeCom long connections). Opt-in via
  // config.channels or env credentials; absent config = no adapters,
  // runtime unchanged. Started fire-and-forget so a channel outage
  // never blocks plugin activation.
  const channels = createChannels(
    { listBots: () => listBots(state), groups, knowledge },
    config.channels ?? {},
    { log },
  )
  if (channels.adapters.length > 0) void channels.start()

  return {
    store,
    state,
    turns,
    channels,
    memory,
    groups,
    handoffs,
    presets,
    knowledge,
    teams,
    wizard,
    presence,
    prices,
    dialogs,
    execTools,
    schedules,
    dashboard,
    backup,
    taskQueue,
    localSearch,
    fileManager,
    taste,
    browser,
    parallel, blind, experts, approvals, wechatBridge, evolution, oauth,
    panelState,
    userSide,
    listBots: () => listBots(state),
    getBot: (botId) => getBot(state, botId),
    resolveSession: (sessionId) => resolveSession(state, sessionId),
    close: () => {
      schedules.stopTimer()
      taskQueue.stopTimer()
      void channels.stop()
      if (disposeChannel) disposeChannel()
      if (disposeTools) disposeTools()
      if (disposeMemoryTools) disposeMemoryTools()
      if (disposeGroupTools) disposeGroupTools()
      if (disposeHandoffTools) disposeHandoffTools()
      if (disposePresetTools) disposePresetTools()
      if (disposeCapabilityTools) disposeCapabilityTools()
      if (disposeBrowserTools) disposeBrowserTools()
      void browser.disconnect().catch(() => {})
      // Agent teardown is async; the store close below does not depend on
      // it, so it is fired and left to settle on its own.
      if (turns) void turns.dispose().catch(() => {})
      store.close()
    },
  }
}

// Cordis treats apply()'s return value as the plugin's effect: it must be a
// dispose function (or a promise/iterable of them), never an arbitrary
// object. So apply() hands back the runtime's cleanup and keeps the runtime
// itself reachable only through createRuntime() for tests and tooling.
export function apply(ctx, config = {}) {
  const runtime = createRuntime(ctx, config)
  return () => runtime.close()
}
