// Channel config: explicit config object wins, environment fills gaps.
// Secrets come from env only — never commit real values; see
// docs/channels-env-example.md at the package root.

function csv(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string' && value.trim()) return value.split(',').map((s) => s.trim()).filter(Boolean)
  return undefined
}

export function resolveChannelConfig(config = {}, env = process.env) {
  const feishu = {
    enabled: config.feishu?.enabled ?? Boolean(config.feishu?.appId ?? env.XYX_FEISHU_APP_ID),
    appId: config.feishu?.appId ?? env.XYX_FEISHU_APP_ID,
    appSecret: config.feishu?.appSecret ?? env.XYX_FEISHU_APP_SECRET,
    // Internal staff surface: chief reachable by default.
    defaultBotId: config.feishu?.defaultBotId ?? env.XYX_FEISHU_DEFAULT_BOT,
    allowedBotIds: csv(config.feishu?.allowedBotIds ?? env.XYX_FEISHU_ALLOWED_BOTS),
    allowSenders: csv(config.feishu?.allowSenders ?? env.XYX_FEISHU_ALLOW_SENDERS),
    sdk: config.feishu?.sdk,
    client: config.feishu?.client,
  }
  const wecom = {
    enabled: config.wecom?.enabled ?? Boolean(config.wecom?.botId ?? env.XYX_WECOM_BOT_ID),
    botId: config.wecom?.botId ?? env.XYX_WECOM_BOT_ID,
    secret: config.wecom?.secret ?? env.XYX_WECOM_SECRET,
    wsUrl: config.wecom?.wsUrl ?? env.XYX_WECOM_WS_URL,
    // Employee/customer-adjacent surface: read-only support by default,
    // chief only if the owner explicitly allows it.
    defaultBotId: config.wecom?.defaultBotId ?? env.XYX_WECOM_DEFAULT_BOT ?? 'support',
    allowedBotIds: csv(config.wecom?.allowedBotIds ?? env.XYX_WECOM_ALLOWED_BOTS) ?? ['support', 'sales', 'ops'],
    allowSenders: csv(config.wecom?.allowSenders ?? env.XYX_WECOM_ALLOW_SENDERS),
  }
  const kf = {
    // 微信客服 (external customers / 导购). Enabled by corp id presence.
    enabled: config.kf?.enabled ?? Boolean(config.kf?.corpId ?? env.XYX_KF_CORP_ID),
    corpId: config.kf?.corpId ?? env.XYX_KF_CORP_ID,
    // 微信客服 dedicated secret (not a self-built app secret).
    secret: config.kf?.secret ?? env.XYX_KF_SECRET,
    token: config.kf?.token ?? env.XYX_KF_TOKEN,
    encodingAesKey: config.kf?.encodingAesKey ?? env.XYX_KF_ENCODING_AES_KEY,
    openKfid: config.kf?.openKfid ?? env.XYX_KF_OPEN_KFID,
    port: config.kf?.port ?? (env.XYX_KF_PORT ? Number(env.XYX_KF_PORT) : undefined),
    host: config.kf?.host ?? env.XYX_KF_HOST,
    path: config.kf?.path ?? env.XYX_KF_PATH ?? '/xyx-kf-callback',
    servicerUserid: config.kf?.servicerUserid ?? env.XYX_KF_SERVICER_USERID,
    welcomeText: config.kf?.welcomeText ?? env.XYX_KF_WELCOME_TEXT,
    catalog: config.kf?.catalog,
    catalogPath: config.kf?.catalogPath ?? env.XYX_KF_CATALOG_PATH,
    shopName: config.kf?.shopName ?? env.XYX_KF_SHOP_NAME,
    cursorFile: config.kf?.cursorFile ?? env.XYX_KF_CURSOR_FILE,
    apiBase: config.kf?.apiBase,
    fetchImpl: config.kf?.fetchImpl,
    now: config.kf?.now,
    // External customers: support （小服） default, sales （小销） reachable
    // by @mention; chief/ops never face customers by default.
    defaultBotId: config.kf?.defaultBotId ?? env.XYX_KF_DEFAULT_BOT ?? 'support',
    allowedBotIds: csv(config.kf?.allowedBotIds ?? env.XYX_KF_ALLOWED_BOTS) ?? ['support', 'sales'],
    allowSenders: csv(config.kf?.allowSenders ?? env.XYX_KF_ALLOW_SENDERS),
  }
  return { feishu, wecom, kf }
}
