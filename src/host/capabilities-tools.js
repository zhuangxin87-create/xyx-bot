// 能力对齐的模型侧工具（0.18.0）：岗位干活时能真调用——
// web_fetch 抓公开网页 / web_search 联网搜索（best-effort）/
// local_search 查本地记忆·对话框·知识库·工作区 /
// task_enqueue 把子任务入队派给另一位小伙伴异步跑（产出回对话框）/
// dialog_progress 更新本对话框进度（做到哪一步，用户列表一眼看清）。
import { defineTool } from '@deepseek-ai/dsh-tools'
import { actorOfExec } from './permissions.js'
import { webFetch, webSearch } from './capabilities.js'

export function createCapabilityTools(runtime) {
  const { state, localSearch, taskQueue, dialogs } = runtime

  const fetchTool = defineTool({
    name: 'web_fetch',
    description: 'Fetch a public web page and return its main text. Only http/https public URLs; login-walled or JS-rendered pages may fail — say so honestly instead of inventing content.',
    parameters: {
      url: { type: 'string', required: true, description: 'Public page URL to fetch.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { url: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' } } },
      render: (args, v) => [{ type: 'text', text: `《${v.title || v.url}》\n${v.text.slice(0, 4000)}` }],
    },
    async execute(args) { return webFetch(args.url) },
  })

  const searchTool = defineTool({
    name: 'web_search',
    description: 'Search the web (no-key best-effort endpoint; may be rate-limited). Returns real result links/snippets only — if it fails, report the failure, never invent results.',
    parameters: {
      query: { type: 'string', required: true, description: 'Search query.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { query: { type: 'string' }, results: { type: 'array' } } },
      render: (args, v) => [{ type: 'text', text: v.results.map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n') }],
    },
    async execute(args) { return webSearch(args.query) },
  })

  const localTool = defineTool({
    name: 'local_search',
    description: 'Search local memory files, dialog history, knowledge base and workspace text files by keyword. Use before asking the user to repeat something the team may already know.',
    parameters: {
      query: { type: 'string', required: true, description: 'Keyword to search locally.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { query: { type: 'string' }, total: { type: 'number' }, hits: { type: 'array' } } },
      render: (args, v) => [{ type: 'text', text: v.total === 0 ? `本地没找到「${v.query}」。` : v.hits.map((h) => `[${h.source}] ${h.title}：${h.snippet}`).join('\n') }],
    },
    async execute(args) { return localSearch.search(args.query) },
  })

  const enqueueTool = defineTool({
    name: 'task_enqueue',
    description: 'Enqueue a subtask for another teammate to run asynchronously in the background (queue, concurrency-limited). The result lands back in a dialog; the user sees task status in the panel. Use for parallelizable work instead of blocking.',
    parameters: {
      botId: { type: 'string', required: true, description: 'Teammate bot id who should run the subtask.' },
      text: { type: 'string', required: true, description: 'Self-contained subtask brief: goal, context, expected output.' },
      title: { type: 'string', description: 'Short task title.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, status: { type: 'string' } } },
      render: (args, v) => [{ type: 'text', text: `子任务已入队（${v.id}），后台执行中，产出回对话框。` }],
    },
    async execute(args, exec) {
      actorOfExec(state, exec)
      return taskQueue.enqueue(args)
    },
  })

  const progressTool = defineTool({
    name: 'dialog_progress',
    description: 'Update a dialog progress status so the user can see at a glance how far things got: doing/half/waiting/done/todo, current step, next action. Call when starting, halfway, blocked waiting for user confirmation, or done.',
    parameters: {
      dialogId: { type: 'string', required: true, description: 'Dialog id to update.' },
      status: { type: 'string', enum: ['doing', 'half', 'waiting', 'done', 'todo'], description: 'Progress status.' },
      step: { type: 'string', description: 'Current step, e.g. 第2/4步：已出选题表.' },
      nextAction: { type: 'string', description: 'What happens next / what the user needs to confirm.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, progress: { type: 'object', additionalProperties: true } } },
      render: (args, v) => [{ type: 'text', text: `进度已更新：${v.progress.label}${v.progress.step ? ` · ${v.progress.step}` : ''}` }],
    },
    async execute(args, exec) {
      actorOfExec(state, exec)
      return dialogs.setProgress(args.dialogId, args)
    },
  })

  return [fetchTool, searchTool, localTool, enqueueTool, progressTool]
}

export function registerCapabilityTools(ctx, runtime) {
  if (typeof ctx?.tools?.register !== 'function') return null
  const disposers = createCapabilityTools(runtime).map((def) => ctx.tools.register(def))
  if (ctx?.logger?.info) ctx.logger.info(`xyx-bot-team: registered ${disposers.length} capability tool(s)`)
  return () => { for (const dispose of disposers.splice(0)) dispose() }
}
