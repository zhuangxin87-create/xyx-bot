// 浏览器操作模型侧工具（0.21.0）：岗位派活时真调用本机浏览器。
// 只读动作免确认；发送/提交/付款/删除类点击由服务层闸门生成
// 待确认卡，用户在 XYX 界面确认后才执行，工具返回 needsConfirmation
// 时如实告诉用户去确认，不要假装已点。登录用户自己登，工具不碰密码。
import { defineTool } from '@deepseek-ai/dsh-tools'
import { actorOfExec } from './permissions.js'
import { BROWSER_ROLES } from './browser.js'

export function assertBrowserRole(state, exec) {
  const actor = actorOfExec(state, exec)
  if (actor.kind === 'user') return actor
  const bot = actor.kind === 'bot' ? state.bots[actor.botId] : null
  const role = bot?.role || bot?.id
  if (!bot || !BROWSER_ROLES.includes(role)) {
    throw new Error(`浏览器工具只对队长/小策/小媒/小数/小文/小设开放（查资料类岗位）；${bot ? `「${bot.name}」` : '当前会话'}不在名单里，需要时请队长转派。`)
  }
  return actor
}

export function createBrowserTools(runtime) {
  const { state, browser } = runtime
  const meta = (args, exec) => {
    const actor = assertBrowserRole(state, exec)
    return { botId: actor.kind === 'bot' ? actor.botId : null, dialogId: args.dialogId ?? null }
  }
  const out = (props) => ({
    schema: { type: 'object', additionalProperties: true, properties: props },
    render: (args, v) => [{ type: 'text', text: v.needsConfirmation
      ? `⚠️ 已生成确认卡，尚未点击：${v.pending.reason}。请用户在 XYX 对话页左侧「浏览器」盒点「确认执行」，确认后才会点「${v.pending.elementText}」。`
      : (v.detail || JSON.stringify(v).slice(0, 500)) }],
  })

  const statusTool = defineTool({
    name: 'browser_status',
    description: 'Check whether the local browser (user Chrome/Edge) is connected and what page it is on. Call before other browser tools; if not connected, tell the user to click 连接 in the XYX chat page browser box and log in themselves.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { connected: { type: 'boolean' } } },
      render: (args, v) => [{ type: 'text', text: v.connected
        ? `浏览器已连接（${v.browserName}），当前页：《${v.page?.title || ''}》${v.page?.url || ''}`
        : '浏览器未连接。请用户在 XYX 对话页左侧「浏览器」盒点连接，并在打开的窗口里自己登录要用的网站。' }],
    },
    async execute(args, exec) { meta(args, exec); return browser.snapshot() },
  })

  const openTool = defineTool({
    name: 'browser_open',
    description: 'Open a URL in the connected local browser (read-only, no confirmation needed). Domain blocklist applies.',
    parameters: {
      url: { type: 'string', required: true, description: 'URL to open.' },
      dialogId: { type: 'string', description: 'Dialog id so the action log lands in that dialog.' },
    },
    output: out({ url: { type: 'string' }, title: { type: 'string' } }),
    async execute(args, exec) { return browser.open(args.url, meta(args, exec)) },
  })

  const readTool = defineTool({
    name: 'browser_read',
    description: 'Read current page title and visible text from the connected browser. Use for login-walled pages the user logged into themselves.',
    parameters: { dialogId: { type: 'string', description: 'Dialog id for action log.' } },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { url: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' } } },
      render: (args, v) => [{ type: 'text', text: `《${v.title}》${v.url}\n${String(v.text).slice(0, 6000)}` }],
    },
    async execute(args, exec) { return browser.read(meta(args, exec)) },
  })

  const shotTool = defineTool({
    name: 'browser_screenshot',
    description: 'Screenshot the current browser page; the image lands in the dialog as an artifact attachment.',
    parameters: { dialogId: { type: 'string', description: 'Dialog id so the screenshot lands there.' } },
    output: out({ name: { type: 'string' }, downloadPath: { type: 'string' } }),
    async execute(args, exec) { return browser.screenshot(meta(args, exec)) },
  })

  const clickTool = defineTool({
    name: 'browser_click',
    description: 'Click an element by visible text or CSS selector. Send/submit/pay/delete/publish-type buttons are gated: returns needsConfirmation and only executes after the user confirms in XYX UI. Never claim a gated click already happened.',
    parameters: {
      text: { type: 'string', description: 'Visible button/link text, e.g. 下一页.' },
      selector: { type: 'string', description: 'CSS selector (alternative to text).' },
      dialogId: { type: 'string', description: 'Dialog id for action log / confirmation card.' },
    },
    output: out({ needsConfirmation: { type: 'boolean' } }),
    async execute(args, exec) { return browser.click(args, meta(args, exec)) },
  })

  const fillTool = defineTool({
    name: 'browser_fill',
    description: 'Fill a text input/textarea by label/placeholder hint or CSS selector. Password fields are refused — the user logs in themselves.',
    parameters: {
      label: { type: 'string', description: 'Label or placeholder hint of the input.' },
      selector: { type: 'string', description: 'CSS selector (alternative).' },
      value: { type: 'string', required: true, description: 'Text to fill.' },
      dialogId: { type: 'string', description: 'Dialog id for action log.' },
    },
    output: out({}),
    async execute(args, exec) { return browser.fill(args, args.value, meta(args, exec)) },
  })

  const scrollTool = defineTool({
    name: 'browser_scroll',
    description: 'Scroll the current page by pixels (positive down, negative up).',
    parameters: {
      px: { type: 'number', description: 'Pixels, default 600.' },
      dialogId: { type: 'string', description: 'Dialog id for action log.' },
    },
    output: out({}),
    async execute(args, exec) { return browser.scroll(args, meta(args, exec)) },
  })

  const waitTool = defineTool({
    name: 'browser_wait',
    description: 'Wait for a CSS selector to appear (10s) or wait ms.',
    parameters: {
      selector: { type: 'string', description: 'CSS selector to wait for.' },
      ms: { type: 'number', description: 'Milliseconds to wait (max 15000).' },
      dialogId: { type: 'string', description: 'Dialog id for action log.' },
    },
    output: out({}),
    async execute(args, exec) { return browser.wait(args, meta(args, exec)) },
  })

  return [statusTool, openTool, readTool, shotTool, clickTool, fillTool, scrollTool, waitTool]
}

export function registerBrowserTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createBrowserTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) ctx.logger.info(`xyx-bot-team: registered ${disposers.length} browser tool(s)`)
  return () => { for (const dispose of disposers.splice(0)) dispose() }
}
