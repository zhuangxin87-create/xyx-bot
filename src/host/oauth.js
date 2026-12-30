// 订阅 OAuth 免 Key（自写骨架）：OAuth2 授权码 + PKCE。
//
// 先说清天花板（写进供应商表、也写进报错，不硬闯）：
// - 订阅 != API 额度。ChatGPT Plus / Claude Pro / Gemini Advanced
//   这类订阅买的是官方产品内的使用权，不等于可供第三方程序调用
//   的 API 额度；API 一般单独计费、单独配额。
// - 官方是否允许第三方用 OAuth 拿订阅权益调用，以各家现行条款
//   为准。本模块只对「有官方公开 OAuth 通道」的供应商提供流程；
//   没有官方通道的标 ceiling，beginAuth 直接拒绝并说明原因，
//   不模拟官方 App、不抓取网页登录态、不绕过条款。
// - 即便走官方 OAuth（如 Google / GitHub），拿到的是账号授权，
//   后续 API 调用仍受对应 API 的计费、配额与条款约束。
//
// 安全纪律：
// - token 只存本地文件（store.dir/oauth-tokens.json），权限 0600，
//   原子写（临时文件 + rename）。state 里只记 connected/过期时间/
//   scope 等元信息，绝不存 token 明文；状态查询永不回显 token；
//   报错不带 code/token/clientSecret；clientSecret 只在调用时传入，
//   不落盘。getAccessToken 仅供进程内发请求用，调用方不得打日志。
// - PKCE verifier 与 state 暂存同一 0600 文件的 _pending 区，
//   10 分钟过期，换 token 时校验 state 且一次性使用。
//
// 依赖注入：createOAuthService({ state, store, fetchImpl })。
// fetchImpl 须兼容全局 fetch 的 (url, init) -> { ok, status, json() }。

import {
  chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'

export const OAUTH_DISCLAIMER =
  '订阅不等于 API 额度：订阅买的是官方产品内使用权，第三方程序调用一般走单独计费的 API。' +
  '官方是否允许第三方 OAuth 调用以各家现行条款为准；无官方公开通道的供应商本模块标 ceiling 并拒绝，' +
  '不模拟官方 App、不抓登录态。走官方 OAuth 拿到的也只是账号授权，后续调用仍受对应 API 计费/配额/条款约束。'

// 供应商配置表。status:
// - official-oauth：有官方公开 OAuth2 通道，可走授权码+PKCE
//   （仍须用户自备 OAuth client，clientId 在调用时传入）。
// - ceiling：无官方第三方通道，拒绝，不硬闯。
// - custom：用户自填端点（自建/企业 IdP 等），条款责任在用户。
export const OAUTH_PROVIDERS = Object.freeze([
  {
    id: 'google',
    name: 'Google（Gemini / Google 账号）',
    status: 'official-oauth',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    defaultScopes: ['openid', 'email', 'profile'],
    subscriptionNote: 'Gemini Advanced / Google One 订阅不等于 Gemini API 额度；OAuth 拿到 Google 账号授权，调用 Gemini API 仍按 Google Cloud / AI Studio 的计费与配额走。',
    termsNote: '须用户在 Google Cloud 自建 OAuth client 并配置 redirectUri；scope 能拿到什么以 Google 官方文档与审核为准。',
    ceiling: null,
  },
  {
    id: 'github',
    name: 'GitHub（Copilot / GitHub 账号）',
    status: 'official-oauth',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    defaultScopes: ['read:user'],
    subscriptionNote: 'Copilot 订阅不等于模型 API 额度；GitHub OAuth 拿到账号授权，GitHub Models 等 API 有自己的额度与条款，不能拿 Copilot 订阅当通用模型 API 用。',
    termsNote: '须用户自建 GitHub OAuth App；scope 与可用 API 以 GitHub 官方文档为准。',
    ceiling: null,
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT（OpenAI 订阅）',
    status: 'ceiling',
    authorizeUrl: null,
    tokenUrl: null,
    defaultScopes: [],
    subscriptionNote: 'ChatGPT Plus/Pro 订阅不等于 OpenAI API 额度，API 单独充值按 token 计费。',
    termsNote: 'OpenAI 未向第三方开放「用 ChatGPT 订阅 OAuth 调模型」的公开通道；官方登录端点是给自家产品用的。',
    ceiling: '无官方第三方通道：请改用 OpenAI API Key（按量计费），或在 ChatGPT/Codex 官方产品内使用。本模块不模拟官方 App、不抓登录态硬闯。',
  },
  {
    id: 'claude',
    name: 'Claude（Anthropic 订阅）',
    status: 'ceiling',
    authorizeUrl: null,
    tokenUrl: null,
    defaultScopes: [],
    subscriptionNote: 'Claude Pro/Max 订阅不等于 Anthropic API 额度，API 单独计费。',
    termsNote: 'Anthropic 未向第三方开放「用 Claude 订阅 OAuth 调模型」的公开通道。',
    ceiling: '无官方第三方通道：请改用 Anthropic API Key（按量计费），或在 Claude 官方产品内使用。本模块不模拟官方 App、不抓登录态硬闯。',
  },
  {
    id: 'custom',
    name: '自定义 OAuth2 供应商（自建/企业 IdP）',
    status: 'custom',
    authorizeUrl: null,
    tokenUrl: null,
    defaultScopes: [],
    subscriptionNote: '端点与 scope 由用户自填；该供应商是否允许第三方调用、额度如何算，以其条款为准，责任在配置者。',
    termsNote: 'beginAuth/exchangeCode/refresh 时传 custom:{authorizeUrl,tokenUrl}；只接受 https 端点（localhost 回环除外）。',
    ceiling: null,
  },
])

export function oauthProviderById(id) {
  return OAUTH_PROVIDERS.find((p) => p.id === id) ?? null
}

export function ensureOAuthState(state) {
  if (!state || typeof state !== 'object') {
    throw new Error('xyx-bot-team: oauth 需要 state 对象')
  }
  if (!state.oauth || typeof state.oauth !== 'object') state.oauth = { providers: {} }
  if (!state.oauth.providers || typeof state.oauth.providers !== 'object') {
    state.oauth.providers = {}
  }
  return state.oauth
}

function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// PKCE（RFC 7636）S256：verifier 43-128 字符，challenge = sha256 后 base64url。
export function createPkcePair() {
  const codeVerifier = base64url(randomBytes(48)) // 64 字符
  const codeChallenge = base64url(createHash('sha256').update(codeVerifier).digest())
  return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' }
}

function assertEndpoint(url, label) {
  let parsed
  try { parsed = new URL(url) } catch {
    throw new Error(`xyx-bot-team: ${label} 不是合法 URL`)
  }
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(loopback && parsed.protocol === 'http:')) {
    throw new Error(`xyx-bot-team: ${label} 必须用 https（localhost 回环可 http），拒绝把授权码/token 发到明文端点`)
  }
  return parsed.toString()
}

const PENDING_TTL_MS = 10 * 60 * 1000
const EXPIRY_SKEW_MS = 60 * 1000

export function createOAuthService({ state, store, fetchImpl, tokenFile, now } = {}) {
  const oauthState = ensureOAuthState(state)
  const doFetch = fetchImpl ?? globalThis.fetch
  const nowMs = () => (typeof now === 'function' ? now() : Date.now())
  const file = tokenFile
    ?? (store?.dir ? join(store.dir, 'oauth-tokens.json') : null)

  function requireFile() {
    if (!file) {
      throw new Error('xyx-bot-team: oauth 需要 store.dir（token 只存本地 0600 文件），未提供不能存 token')
    }
    return file
  }

  function readVault() {
    const f = requireFile()
    if (!existsSync(f)) return { tokens: {}, pending: {} }
    try {
      const parsed = JSON.parse(readFileSync(f, 'utf8'))
      return {
        tokens: parsed?.tokens && typeof parsed.tokens === 'object' ? parsed.tokens : {},
        pending: parsed?.pending && typeof parsed.pending === 'object' ? parsed.pending : {},
      }
    } catch {
      throw new Error('xyx-bot-team: oauth token 文件损坏，无法解析；请删除后重新授权（文件内容不回显）')
    }
  }

  function writeVault(vault) {
    const f = requireFile()
    mkdirSync(join(f, '..'), { recursive: true })
    const tmp = `${f}.tmp-${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(vault, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, f)
    // Windows 上 chmod 基本是空操作，权限靠用户目录 ACL；POSIX 上强制 0600。
    try { chmodSync(f, 0o600) } catch { /* 平台不支持则忽略 */ }
  }

  function saveState() { try { store?.save?.() } catch { /* 同 evolution 口径 */ } }

  function resolveProvider(providerId, custom) {
    const provider = oauthProviderById(providerId)
    if (!provider) {
      throw new Error(`xyx-bot-team: 未知 OAuth 供应商 ${JSON.stringify(providerId)}，可选：${OAUTH_PROVIDERS.map((p) => p.id).join(', ')}`)
    }
    if (provider.status === 'ceiling') {
      throw new Error(`xyx-bot-team: ${provider.name} 走不了订阅 OAuth。${provider.ceiling}（${provider.subscriptionNote}）`)
    }
    if (provider.status === 'custom') {
      if (!custom?.authorizeUrl || !custom?.tokenUrl) {
        throw new Error('xyx-bot-team: 自定义供应商须传 custom:{authorizeUrl, tokenUrl}')
      }
      return {
        ...provider,
        authorizeUrl: assertEndpoint(custom.authorizeUrl, 'authorizeUrl'),
        tokenUrl: assertEndpoint(custom.tokenUrl, 'tokenUrl'),
      }
    }
    return provider
  }

  function requireClient(input) {
    const clientId = typeof input?.clientId === 'string' ? input.clientId.trim() : ''
    const redirectUri = typeof input?.redirectUri === 'string' ? input.redirectUri.trim() : ''
    if (!clientId) throw new Error('xyx-bot-team: OAuth 须传 clientId（用户自备 OAuth client，本模块不内置任何 client）')
    if (!redirectUri) throw new Error('xyx-bot-team: OAuth 须传 redirectUri（须与供应商后台登记的一致）')
    return { clientId, redirectUri }
  }

  // 1) 生成授权 URL（授权码 + PKCE）。verifier 不返回调用方，
  //    只进 0600 文件的 pending 区。
  function beginAuth(providerId, input = {}) {
    const provider = resolveProvider(providerId, input.custom)
    const { clientId, redirectUri } = requireClient(input)
    const scopes = Array.isArray(input.scopes) && input.scopes.length > 0
      ? input.scopes.map(String)
      : [...provider.defaultScopes]
    const { codeVerifier, codeChallenge } = createPkcePair()
    const authState = base64url(randomBytes(24))
    const vault = readVault()
    // 清掉过期 pending，免得文件越积越大。
    for (const [key, p] of Object.entries(vault.pending)) {
      if (!p?.expiresAt || Date.parse(p.expiresAt) <= nowMs()) delete vault.pending[key]
    }
    vault.pending[authState] = {
      providerId,
      codeVerifier,
      clientId,
      redirectUri,
      scopes,
      // custom 端点要随 pending 存下，换 token 时复用同一端点。
      tokenUrl: provider.tokenUrl,
      expiresAt: new Date(nowMs() + PENDING_TTL_MS).toISOString(),
    }
    writeVault(vault)

    const url = new URL(provider.authorizeUrl)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    if (scopes.length > 0) url.searchParams.set('scope', scopes.join(' '))
    url.searchParams.set('state', authState)
    url.searchParams.set('code_challenge', codeChallenge)
    url.searchParams.set('code_challenge_method', 'S256')
    // Google 等供应商需要 offline 才能拿到 refresh_token；由调用方
    // 通过 extraParams 显式传，本模块不替用户默认索取离线权限。
    for (const [k, v] of Object.entries(input.extraParams ?? {})) {
      if (['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge'].includes(k)) continue
      url.searchParams.set(k, String(v))
    }
    return {
      providerId,
      authorizeUrl: url.toString(),
      state: authState,
      scopes,
      expiresAt: vault.pending[authState].expiresAt,
      note: '把 authorizeUrl 给用户在浏览器打开授权；回调拿到 code+state 后调 exchangeCode。verifier 已存本地，不经手回显。',
      disclaimer: OAUTH_DISCLAIMER,
    }
  }

  async function postToken(tokenUrl, params) {
    if (typeof doFetch !== 'function') {
      throw new Error('xyx-bot-team: oauth 需要 fetchImpl（或运行时全局 fetch）')
    }
    let res
    try {
      res = await doFetch(assertEndpoint(tokenUrl, 'tokenUrl'), {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams(params).toString(),
      })
    } catch (err) {
      // 不透传原始错误对象，避免把请求细节带进日志。
      throw new Error(`xyx-bot-team: OAuth token 请求失败（网络层）：${err?.name ?? 'Error'}`)
    }
    let body = null
    try { body = await res.json() } catch { body = null }
    if (!res.ok || !body?.access_token) {
      const code = typeof body?.error === 'string' ? body.error : `http-${res.status}`
      throw new Error(`xyx-bot-team: OAuth token 交换被拒（${code}）。核对 clientId/redirectUri/code 是否过期；细节不回显。`)
    }
    return body
  }

  function storeTokens(providerId, body, previous = {}) {
    const obtainedAt = new Date(nowMs()).toISOString()
    const expiresIn = Number(body.expires_in)
    const record = {
      accessToken: body.access_token,
      // 供应商不轮换时保留旧 refresh_token。
      refreshToken: body.refresh_token ?? previous.refreshToken ?? null,
      tokenType: body.token_type ?? previous.tokenType ?? 'Bearer',
      scope: body.scope ?? previous.scope ?? null,
      obtainedAt,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0
        ? new Date(nowMs() + expiresIn * 1000).toISOString()
        : null,
    }
    const vault = readVault()
    vault.tokens[providerId] = record
    writeVault(vault)
    // state 只记元信息，绝不存 token 明文。
    oauthState.providers[providerId] = {
      connected: true,
      obtainedAt,
      expiresAt: record.expiresAt,
      scope: record.scope,
      tokenType: record.tokenType,
      hasRefreshToken: Boolean(record.refreshToken),
    }
    saveState()
    return record
  }

  // 2) code 换 token。校验 state（一次性、10 分钟内、供应商匹配）。
  async function exchangeCode(providerId, input = {}) {
    const provider = resolveProvider(providerId, input.custom)
    const code = typeof input.code === 'string' ? input.code.trim() : ''
    const authState = typeof input.state === 'string' ? input.state.trim() : ''
    if (!code || !authState) {
      throw new Error('xyx-bot-team: exchangeCode 须传回调拿到的 code 与 state')
    }
    const vault = readVault()
    const pending = vault.pending[authState]
    if (!pending || pending.providerId !== providerId) {
      throw new Error('xyx-bot-team: OAuth state 不匹配或已用过，拒绝换 token（防 CSRF/重放）。请重新 beginAuth。')
    }
    delete vault.pending[authState]
    writeVault(vault)
    if (Date.parse(pending.expiresAt) <= nowMs()) {
      throw new Error('xyx-bot-team: OAuth 授权已超时（10 分钟），请重新 beginAuth。')
    }
    const params = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: input.redirectUri ?? pending.redirectUri,
      client_id: input.clientId ?? pending.clientId,
      code_verifier: pending.codeVerifier,
    }
    if (input.clientSecret) params.client_secret = String(input.clientSecret)
    const body = await postToken(pending.tokenUrl ?? provider.tokenUrl, params)
    storeTokens(providerId, body)
    return getStatus(providerId)
  }

  // 3) refresh。clientSecret 只在调用时传，不落盘。
  async function refresh(providerId, input = {}) {
    const provider = resolveProvider(providerId, input.custom)
    const vault = readVault()
    const record = vault.tokens[providerId]
    if (!record?.refreshToken) {
      throw new Error(`xyx-bot-team: ${provider.name} 没有可用的 refresh_token（未授权或供应商未下发），请重新走授权流程。`)
    }
    const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : ''
    if (!clientId) throw new Error('xyx-bot-team: refresh 须传 clientId')
    const params = {
      grant_type: 'refresh_token',
      refresh_token: record.refreshToken,
      client_id: clientId,
    }
    if (input.clientSecret) params.client_secret = String(input.clientSecret)
    const body = await postToken(provider.tokenUrl, params)
    storeTokens(providerId, body, record)
    return getStatus(providerId)
  }

  function isExpired(providerId) {
    const vault = readVault()
    const record = vault.tokens[providerId]
    if (!record) return true
    if (!record.expiresAt) return false // 供应商未给过期时间（如部分 GitHub token）
    return Date.parse(record.expiresAt) - EXPIRY_SKEW_MS <= nowMs()
  }

  // 4) 状态查询：永不回显 token。
  function getStatus(providerId) {
    const summarize = (provider) => {
      const meta = oauthState.providers[provider.id] ?? null
      let connected = Boolean(meta?.connected)
      let expired = null
      // 以 token 文件为准校正 state 元信息（文件被删则视为未连接）。
      try {
        const record = readVault().tokens[provider.id]
        connected = Boolean(record?.accessToken)
        expired = connected ? isExpired(provider.id) : null
      } catch { /* 文件不可读时退回 state 元信息 */ }
      return {
        providerId: provider.id,
        name: provider.name,
        status: provider.status,
        connected,
        expired,
        obtainedAt: meta?.obtainedAt ?? null,
        expiresAt: meta?.expiresAt ?? null,
        scope: meta?.scope ?? null,
        hasRefreshToken: meta?.hasRefreshToken ?? false,
        subscriptionNote: provider.subscriptionNote,
        ceiling: provider.ceiling,
      }
    }
    if (providerId) {
      const provider = oauthProviderById(providerId)
      if (!provider) throw new Error(`xyx-bot-team: 未知 OAuth 供应商 ${JSON.stringify(providerId)}`)
      return summarize(provider)
    }
    return {
      providers: OAUTH_PROVIDERS.map(summarize),
      disclaimer: OAUTH_DISCLAIMER,
    }
  }

  function listProviders() {
    return {
      providers: OAUTH_PROVIDERS.map((p) => ({ ...p, defaultScopes: [...p.defaultScopes] })),
      disclaimer: OAUTH_DISCLAIMER,
    }
  }

  // 进程内取 access token 发请求用。调用方不得打日志/回显/存 state。
  async function getAccessToken(providerId, input = {}) {
    const vault = readVault()
    const record = vault.tokens[providerId]
    if (!record?.accessToken) {
      throw new Error(`xyx-bot-team: ${providerId} 未授权，先走 beginAuth + exchangeCode。`)
    }
    if (isExpired(providerId)) {
      if (input.autoRefresh !== false && record.refreshToken && input.clientId) {
        await refresh(providerId, input)
        return readVault().tokens[providerId].accessToken
      }
      throw new Error(`xyx-bot-team: ${providerId} 的 access token 已过期，请 refresh 或重新授权。`)
    }
    return record.accessToken
  }

  function disconnect(providerId) {
    const vault = readVault()
    const had = Boolean(vault.tokens[providerId])
    delete vault.tokens[providerId]
    writeVault(vault)
    delete oauthState.providers[providerId]
    saveState()
    return { providerId, disconnected: had }
  }

  return {
    listProviders,
    beginAuth,
    exchangeCode,
    refresh,
    isExpired,
    getStatus,
    getAccessToken,
    disconnect,
  }
}
