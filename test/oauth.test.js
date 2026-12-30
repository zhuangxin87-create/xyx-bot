// 订阅 OAuth 免 Key：授权码+PKCE 骨架、供应商天花板、
// token 只存 0600 本地文件不进 state、状态不回显 token。
// 全部 mock fetch，不联网、不碰真实账号。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createOAuthService, createPkcePair } from '../src/host/oauth.js'

function harness(t, fetchImpl) {
  const dir = mkdtempSync(join(tmpdir(), 'xyx-oauth-'))
  const state = { bots: {}, rooms: {} }
  const store = { dir, save() {} }
  const oauth = createOAuthService({ state, store, fetchImpl })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, state, store, oauth }
}

function mockFetch(calls, responder) {
  return async (url, init) => {
    calls.push({ url, init, params: new URLSearchParams(init.body) })
    const body = responder(calls.length, url, init)
    return {
      ok: body.__status ? body.__status < 400 : true,
      status: body.__status ?? 200,
      async json() { return body },
    }
  }
}

const CLIENT = { clientId: 'test-client-id', redirectUri: 'http://localhost:4317/oauth/callback' }

test('oauth: 供应商表标注订阅!=API额度，无官方通道标 ceiling 并拒绝', async (t) => {
  const { oauth } = harness(t, async () => { throw new Error('不应联网') })
  const { providers, disclaimer } = oauth.listProviders()
  assert.match(disclaimer, /订阅不等于 API 额度/)
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]))
  assert.equal(byId.google.status, 'official-oauth')
  assert.match(byId.google.subscriptionNote, /不等于 Gemini API 额度/)
  assert.equal(byId.chatgpt.status, 'ceiling')
  assert.match(byId.chatgpt.ceiling, /无官方第三方通道/)
  assert.equal(byId.claude.status, 'ceiling')
  assert.throws(() => oauth.beginAuth('chatgpt', CLIENT), /走不了订阅 OAuth/)
  assert.throws(() => oauth.beginAuth('claude', CLIENT), /不模拟官方 App/)
  assert.throws(() => oauth.beginAuth('nope', CLIENT), /未知 OAuth 供应商/)
  assert.throws(() => oauth.beginAuth('google', {}), /clientId/)
})

test('oauth: PKCE pair 符合 S256，beginAuth 生成授权 URL 且不回显 verifier', (t) => {
  const { codeVerifier, codeChallenge, codeChallengeMethod } = createPkcePair()
  assert.equal(codeChallengeMethod, 'S256')
  assert.ok(codeVerifier.length >= 43 && codeVerifier.length <= 128)
  const expect = createHash('sha256').update(codeVerifier).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  assert.equal(codeChallenge, expect)

  const { oauth, dir } = harness(t, async () => { throw new Error('不应联网') })
  const begun = oauth.beginAuth('google', {
    ...CLIENT, extraParams: { access_type: 'offline', prompt: 'consent' },
  })
  const url = new URL(begun.authorizeUrl)
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('client_id'), CLIENT.clientId)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('state'), begun.state)
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.ok(!('codeVerifier' in begun))
  // verifier 只在 0600 token 文件的 pending 区
  const vault = JSON.parse(readFileSync(join(dir, 'oauth-tokens.json'), 'utf8'))
  const pending = vault.pending[begun.state]
  assert.ok(pending.codeVerifier)
  const challenge = createHash('sha256').update(pending.codeVerifier).digest('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  assert.equal(url.searchParams.get('code_challenge'), challenge)
})

test('oauth: code 换 token 全流程，token 只进 0600 文件不进 state/状态', async (t) => {
  const calls = []
  const fetchImpl = mockFetch(calls, () => ({
    access_token: 'ACCESS-SECRET-1', refresh_token: 'REFRESH-SECRET-1',
    token_type: 'Bearer', expires_in: 3600, scope: 'openid email',
  }))
  const { oauth, state, dir } = harness(t, fetchImpl)
  const begun = oauth.beginAuth('google', CLIENT)

  // state 不匹配拒绝，且不发请求
  await assert.rejects(
    oauth.exchangeCode('google', { code: 'code-1', state: 'wrong-state' }),
    /state 不匹配/,
  )
  assert.equal(calls.length, 0)

  const status = await oauth.exchangeCode('google', { code: 'code-1', state: begun.state })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token')
  assert.equal(calls[0].params.get('grant_type'), 'authorization_code')
  assert.equal(calls[0].params.get('code'), 'code-1')
  assert.ok(calls[0].params.get('code_verifier'))
  assert.equal(status.connected, true)
  assert.equal(status.expired, false)
  assert.equal(status.hasRefreshToken, true)

  // state 与状态查询都不含 token 明文
  assert.ok(!JSON.stringify(state).includes('ACCESS-SECRET'))
  assert.ok(!JSON.stringify(state).includes('REFRESH-SECRET'))
  assert.ok(!JSON.stringify(oauth.getStatus()).includes('SECRET'))
  assert.ok(!JSON.stringify(status).includes('SECRET'))

  // token 文件 0600（POSIX）
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(dir, 'oauth-tokens.json')).mode & 0o777, 0o600)
  }
  // pending 已一次性消费，重放同一 state 被拒
  await assert.rejects(
    oauth.exchangeCode('google', { code: 'code-1', state: begun.state }),
    /state 不匹配/,
  )
  // 进程内取 token 可用
  assert.equal(await oauth.getAccessToken('google'), 'ACCESS-SECRET-1')
})

test('oauth: 过期判断 + refresh 轮换，refresh 不回显 token', async (t) => {
  const calls = []
  const fetchImpl = mockFetch(calls, (n) => (n === 1
    ? { access_token: 'ACCESS-1', refresh_token: 'REFRESH-1', expires_in: 1 }
    : { access_token: 'ACCESS-2', expires_in: 3600 })) // 不轮换 refresh
  const dir = mkdtempSync(join(tmpdir(), 'xyx-oauth-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const state = {}
  let clock = Date.now()
  const oauth = createOAuthService({
    state, store: { dir, save() {} }, fetchImpl, now: () => clock,
  })
  const begun = oauth.beginAuth('github', CLIENT)
  await oauth.exchangeCode('github', { code: 'c', state: begun.state })
  assert.equal(oauth.isExpired('github'), true) // 1 秒有效期 - 60 秒余量
  clock += 5000
  // 自动 refresh
  assert.equal(
    await oauth.getAccessToken('github', { clientId: CLIENT.clientId }),
    'ACCESS-2',
  )
  assert.equal(calls[1].params.get('grant_type'), 'refresh_token')
  assert.equal(calls[1].params.get('refresh_token'), 'REFRESH-1')
  assert.equal(oauth.isExpired('github'), false)
  const status = oauth.getStatus('github')
  assert.equal(status.connected, true)
  assert.ok(!JSON.stringify(status).includes('ACCESS'))
  assert.ok(!JSON.stringify(state).includes('ACCESS'))
  // 旧 refresh_token 被保留（供应商未轮换）
  const vault = JSON.parse(readFileSync(join(dir, 'oauth-tokens.json'), 'utf8'))
  assert.equal(vault.tokens.github.refreshToken, 'REFRESH-1')
})

test('oauth: token 端点拒绝时报错不带 code/token，自定义端点须 https', async (t) => {
  const calls = []
  const fetchImpl = mockFetch(calls, () => ({ __status: 400, error: 'invalid_grant' }))
  const { oauth } = harness(t, fetchImpl)
  const begun = oauth.beginAuth('google', CLIENT)
  await assert.rejects(
    oauth.exchangeCode('google', { code: 'SECRET-CODE', state: begun.state }),
    (err) => /invalid_grant/.test(err.message) && !err.message.includes('SECRET-CODE'),
  )
  assert.throws(
    () => oauth.beginAuth('custom', {
      ...CLIENT,
      custom: { authorizeUrl: 'http://evil.example.com/auth', tokenUrl: 'http://evil.example.com/token' },
    }),
    /必须用 https/,
  )
  const custom = oauth.beginAuth('custom', {
    ...CLIENT,
    custom: { authorizeUrl: 'https://idp.example.com/auth', tokenUrl: 'https://idp.example.com/token' },
    scopes: ['openid'],
  })
  assert.match(custom.authorizeUrl, /^https:\/\/idp\.example\.com\/auth\?/)
})

test('oauth: disconnect 清 token 文件与 state 元信息', async (t) => {
  const calls = []
  const fetchImpl = mockFetch(calls, () => ({ access_token: 'A1', expires_in: 3600 }))
  const { oauth, state, dir } = harness(t, fetchImpl)
  const begun = oauth.beginAuth('google', CLIENT)
  await oauth.exchangeCode('google', { code: 'c', state: begun.state })
  assert.equal(oauth.getStatus('google').connected, true)
  assert.deepEqual(oauth.disconnect('google'), { providerId: 'google', disconnected: true })
  assert.equal(oauth.getStatus('google').connected, false)
  assert.equal(state.oauth.providers.google, undefined)
  const vault = JSON.parse(readFileSync(join(dir, 'oauth-tokens.json'), 'utf8'))
  assert.equal(vault.tokens.google, undefined)
  await assert.rejects(oauth.getAccessToken('google'), /未授权/)
})
