import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MODEL_PROVIDERS, providerStatus, buildModelRoute, botRoute, testProviderConnection,
} from '../src/host/models.js'

test('三家可选 + WorkBuddy 不可选作岗位模型', () => {
  const selectable = MODEL_PROVIDERS.filter((p) => p.selectable).map((p) => p.id)
  assert.deepEqual(selectable, ['deepseek', 'openai', 'google'])
  assert.equal(MODEL_PROVIDERS.find((p) => p.id === 'workbuddy').selectable, false)
})

test('providerStatus 只报布尔不回显 Key', () => {
  const st = providerStatus({ OPENAI_API_KEY: 'sk-secret-value' })
  const openai = st.find((p) => p.id === 'openai')
  assert.equal(openai.keyConfigured, true)
  assert.ok(!JSON.stringify(st).includes('sk-secret-value'))
  assert.equal(st.find((p) => p.id === 'google').keyConfigured, false)
})

test('buildModelRoute 拼路由与校验', () => {
  assert.equal(buildModelRoute('default', ''), null)
  assert.equal(buildModelRoute('openai', ''), 'openai/gpt-5.4-mini')
  assert.equal(buildModelRoute('google', 'gemini-2.5-pro'), 'google/gemini-2.5-pro')
  assert.throws(() => buildModelRoute('workbuddy', 'x'), /不能作为岗位模型/)
  assert.throws(() => buildModelRoute('nope', 'x'), /未知/)
  assert.throws(() => buildModelRoute('openai', 'a/b'), /模型名/)
})

test('botRoute 显示', () => {
  assert.equal(botRoute({ model: null }).provider, 'default')
  assert.equal(botRoute({ model: 'openai/gpt-5.4-mini' }).label, 'GPT（OpenAI） · gpt-5.4-mini')
})

test('连通性测试：缺 Key / 成功 / HTTP 错误都不回显 Key', async () => {
  const missing = await testProviderConnection('openai', { env: {} })
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, 'missing-key')
  assert.match(missing.message, /OPENAI_API_KEY/)

  let seenAuth = null
  const okRes = await testProviderConnection('google', {
    env: { GEMINI_API_KEY: 'gem-secret' },
    fetchImpl: async (url, opts) => {
      seenAuth = opts.headers.authorization
      assert.match(url, /generativelanguage\.googleapis\.com\/v1beta\/openai\/models/)
      return { ok: true, status: 200 }
    },
  })
  assert.equal(okRes.ok, true)
  assert.equal(seenAuth, 'Bearer gem-secret')
  assert.ok(!JSON.stringify(okRes).includes('gem-secret'))

  const bad = await testProviderConnection('openai', {
    env: { OPENAI_API_KEY: 'sk-x' },
    fetchImpl: async () => ({ ok: false, status: 401 }),
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.status, 401)

  const wb = await testProviderConnection('workbuddy', { env: {} })
  assert.equal(wb.reason, 'not-model-api')
})
