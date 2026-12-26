// 多模型接入（0.14.0）：DeepSeek（宿主默认）/ GPT / Gemini 三家
// 官方 OpenAI 兼容端点 + WorkBuddy 状态说明。
//
// 路由口径：Bot 的 model 字段存 "provider/model"（如 openai/gpt-5.4-mini），
// 宿主 DSH 的 pi-ai 层按 provider 路由；用户须先在 DSH 设置 → Models
// 配好对应供应商（或本地环境变量填 Key）。Key 只读环境变量、永不回显、
// 永不落盘、永不进聊天。
//
// 失败回退：选了外部供应商但本地没填 Key、或宿主建 agent 失败时，
// turns.js 回退宿主默认模型（DeepSeek），不让派活直接死。

export const MODEL_PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    kind: 'host-default',
    baseUrl: 'https://api.deepseek.com/v1',
    envKey: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-chat',
    note: '现有默认路线，DSH 设置 → Models 已配即可用；计费按 DeepSeek 官方 token 价（以官网为准）。',
    selectable: true,
  },
  {
    id: 'openai',
    name: 'GPT（OpenAI）',
    kind: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    defaultModel: 'gpt-5.4-mini',
    note: '官方 API 按 token 计费，与 ChatGPT 订阅分开充值；模型名以 OpenAI 官方模型列表为准，可改。',
    selectable: true,
  },
  {
    id: 'google',
    name: 'Gemini（Google）',
    kind: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envKey: 'GEMINI_API_KEY',
    defaultModel: 'gemini-2.5-flash',
    note: '官方 OpenAI 兼容端点（beta）；Key 在 Google AI Studio 申请，计费以官方为准，可改模型名。',
    selectable: true,
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    kind: 'agent-session-only',
    baseUrl: null,
    envKey: null,
    defaultModel: null,
    note: '有官方 Open API（OAuth 应用接入），但对外单位是 Agent 会话/云端任务，不是模型补全接口，不能当 GPT/Gemini 那样给岗位选模型；只能在 WorkBuddy 内使用，或后续按 Open API 做任务级对接。',
    selectable: false,
  },
]

export function providerById(id) {
  return MODEL_PROVIDERS.find((p) => p.id === id) ?? null
}

// 供应商状态：只报 Key 是否已配置（布尔），永不回显 Key 值。
export function providerStatus(env = process.env) {
  return MODEL_PROVIDERS.map((p) => ({
    ...p,
    keyConfigured: p.envKey ? Boolean(env[p.envKey]?.trim()) : null,
  }))
}

// 校验并拼路由字符串；provider 为空/default 返回 null（走宿主默认）。
export function buildModelRoute(provider, model) {
  if (!provider || provider === 'default') return null
  const p = providerById(provider)
  if (!p) throw new Error(`xyx-bot-team: 未知模型供应商 ${provider}`)
  if (!p.selectable) throw new Error(`xyx-bot-team: ${p.name} 不能作为岗位模型供应商（${p.note}）`)
  const m = typeof model === 'string' && model.trim() ? model.trim() : p.defaultModel
  if (!/^[\w.:-]+$/.test(m)) throw new Error('xyx-bot-team: 模型名只能含字母数字与 . _ : -')
  return `${p.id}/${m}`
}

// Bot 当前路由解析（供面板显示与回退判断）。
export function botRoute(bot) {
  const raw = typeof bot?.model === 'string' ? bot.model.trim() : ''
  if (!raw) return { provider: 'default', model: null, label: '宿主默认（DeepSeek）' }
  const slash = raw.indexOf('/')
  if (slash > 0) {
    const provider = raw.slice(0, slash)
    const model = raw.slice(slash + 1)
    return { provider, model, label: `${providerById(provider)?.name ?? provider} · ${model}` }
  }
  return { provider: 'default', model: raw, label: `宿主默认 · ${raw}` }
}

// 连通性测试：GET {baseUrl}/models 带 Bearer Key。只报状态码与耗时，
// 不回显 Key、不发计费请求（models 列表不计 token 费）。
export async function testProviderConnection(providerId, { env = process.env, fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const p = providerById(providerId)
  if (!p) throw new Error(`xyx-bot-team: 未知模型供应商 ${providerId}`)
  if (!p.selectable || !p.baseUrl) {
    return { provider: p.id, ok: false, reason: 'not-model-api', message: p.note }
  }
  const key = env[p.envKey]?.trim()
  if (!key) {
    return {
      provider: p.id, ok: false, reason: 'missing-key',
      message: `本地还没填 ${p.envKey}。Windows 上 setx ${p.envKey} "你的Key" 后重开 dsh web，再点测试。Key 只填本地，不要发聊天里。`,
    }
  }
  const started = Date.now()
  try {
    const res = await fetchImpl(`${p.baseUrl}/models`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
    const ms = Date.now() - started
    if (res.ok) return { provider: p.id, ok: true, status: res.status, ms, message: `${p.name} 连通（${ms}ms）` }
    return {
      provider: p.id, ok: false, status: res.status, ms, reason: 'http-error',
      message: `${p.name} 返回 ${res.status}：多半是 Key 不对、余额不足或地区限制，去官方控制台核对。`,
    }
  } catch (err) {
    return {
      provider: p.id, ok: false, reason: 'network',
      message: `${p.name} 连不上：${String(err?.message ?? err)}。检查网络/代理后重试；派活会自动回退宿主默认。`,
    }
  }
}
