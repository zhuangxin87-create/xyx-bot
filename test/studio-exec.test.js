// 工作台实跑链路（0.10.3）：按钮 -> Skill -> /studio/task -> 派 Bot
// -> 宿主对话服务 -> 产出落卡。真机断点是预设 Bot model=null 且插件
// 配置无 turns 路由，旧版每派必抛 "has no model route"。这里用模拟
// 宿主（agentLoop + agentDefaultModel）跑真实 runtime + 真实 API
// handler，验证三条链路出结果、落卡，且模型路由走宿主默认。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync} from 'node:fs'
import { tmpdir} from 'node:os'
import { join} from 'node:path'
import { test} from 'node:test'
import { createRuntime} from '../index.js'
import { createApiHandler} from '../src/host/channel.js'

function mockHost() {
const created = []
const ctx = {
logger: { info() {}},
reflect: {
get(name) {
if (name === 'agentDefaultModel') {
return { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat'})}
}
return null
},
},
agentLoop: {
async create(sessionId, options) {
created.push({ sessionId, options})
const events = []
let seq = 0
return {
status: 'idle',
session: { snapshotEvents: () => events},
send(message) {
const text = message.content.map((b) => b.text?? '').join('')
events.push({ type: 'user/message', seq: seq++, data: { content: [{ type: 'text', text}]}})
const kind = text.includes('选题')? '选题清单'
: text.includes('评论') || text.includes('回复')? '评论回复三版'
: '脚本全文'
events.push({
type: 'assistant/message', seq: seq++,
data: { message: { content: [{ type: 'text', text: `已按要求完成，这是可直接使用的产出。`}]}},
})
},
async whenIdle() {},
}
},
},
}
return { ctx, created}
}

test('studio exec: three skill chains run end to end on host default model', async () => {
const dir = mkdtempSync(join(tmpdir(), 'xyx-studio-exec-'))
const { ctx, created} = mockHost()
const runtime = createRuntime(ctx, {
dataDir: dir, ensureMainBot: true, onboarding: { seedOnFirstRun: true},
})
try {
const bots = runtime.listBots()
assert.ok(bots.length >= 14, `墙上应有 14+ 位，实际 ${bots.length}`)
assert.ok(bots.every((b) =>!b.model), '预设 Bot model 应为空（复现真机断点条件）')

const handle = createApiHandler({
userSide: runtime.userSide,
state: () => ({ bots: runtime.listBots(), studio: runtime.userSide.studioSnapshot()}),
})
const byPreset = (pid) => bots.find((b) => b.presetId === pid || b.id === pid).id

const chains = [
{ kind: 'topic-generate', params: { track: 'AI工具实测', platform: '抖音', hookType: '信息差', count: 5}, botId: byPreset('media-ops')},
{ kind: 'script-full', params: { title: '我用AI组了一支团队', outline: '钩子-演示-结论'}, botId: byPreset('copywriter')},
{ kind: 'comment-reply', params: { comment: '这个多少钱？', scene: '直播间'}, botId: byPreset('support')},
]
for (const chain of chains) {
const res = await handle({ method: 'POST', path: '/studio/task', body: chain})
assert.equal(res.status, 200, `${chain.kind} 应成功：${JSON.stringify(res.body)}`)
assert.equal(res.body.result.sent, true)
assert.ok(res.body.result.artifact?.body?.length > 10, `${chain.kind} 产出应落卡且非空`)
}

// 模型路由：全部走宿主默认 deepseek/deepseek-chat，没人被拒。
assert.equal(created.length, 3)
for (const c of created) {
assert.deepEqual(
{ provider: c.options.provider, model: c.options.model},
{ provider: 'deepseek', model: 'deepseek-chat'},
)
}

const artifacts = runtime.userSide.studioSnapshot().collections.artifacts
assert.equal(artifacts.length, 3, '三条链路产出都应落卡')
} finally {
runtime.close()
rmSync(dir, { recursive: true, force: true})
}
})

test('studio exec: empty reply fails loudly instead of landing a blank card', async () => {
const dir = mkdtempSync(join(tmpdir(), 'xyx-studio-exec-'))
const ctx = {
logger: { info() {}},
agentLoop: {
async create() {
const events = []
return {
status: 'idle',
session: { snapshotEvents: () => events},
send() {
events.push({ type: 'assistant/message', seq: 0, data: { message: { content: [{ type: 'text', text: ' '}]}}})
},
async whenIdle() {},
}
},
},
}
const runtime = createRuntime(ctx, { dataDir: dir, ensureMainBot: true})
try {
await assert.rejects(
() => runtime.userSide.studioTask('comment-reply', { comment: '多少钱'}, 'chief'),
/产出为空/,
)
assert.equal(runtime.userSide.studioSnapshot().collections.artifacts.length, 0)
} finally {
runtime.close()
rmSync(dir, { recursive: true, force: true})
}
})
