// Channel assembly: build enabled adapters, wire each through its
// bridge into the runtime, start/stop together. A channel that fails
// to start logs loudly and does not take the team runtime down.

import { createChannelBridge } from './core.js'
import { resolveChannelConfig } from './config.js'
import { createFeishuAdapter } from './feishu.js'
import { createWecomAdapter } from './wecom.js'
import { createKfAdapter } from './kf.js'
import { loadCatalog, guideFrame, detectHandoffIntent, extractHandoffMarker, isOrderSummary } from './guide.js'

export function createChannels(runtime, config = {}, { log = () => {}, env = process.env } = {}) {
  const resolved = resolveChannelConfig(config, env)
  const adapters = []

  for (const [id, factory] of [['feishu', createFeishuAdapter], ['wecom', createWecomAdapter], ['kf', createKfAdapter]]) {
    const cfg = resolved[id]
    if (!cfg.enabled) continue
    let adapter
    // kf = external-customer 导购： frame inbound with catalog+rules,
    // strip the Bot's 转人工 marker before sending, then actually hand
    // the session to a human (pool or named servicer) after replies.
    const catalog = id === 'kf' ? loadCatalog({ catalog: cfg.catalog, catalogPath: cfg.catalogPath, shopName: cfg.shopName, log }) : null
    // 产品库与知识库打通：灌成团队知识文档，客服 Bot 与导购共用检索。
    if (id === 'kf' && catalog && !catalog.broken && runtime.knowledge) {
      try { runtime.knowledge.importCatalog(catalog) } catch (err) { log(`xyx kf: catalog->knowledge failed: ${err.message}`) }
    }
    const bridge = createChannelBridge({
      channel: id,
      runtime,
      config: cfg,
      log,
      send: (out) => adapter.send(out),
      ...(id === 'kf' ? {
        frameText: (msg, text, { isNewRoom }) => {
          const kb = runtime.knowledge ? runtime.knowledge.frameFor(text, { botId: cfg.defaultBotId ?? 'support', limit: 3 }) : ''
          return `${guideFrame(catalog, { first: isNewRoom })}${kb ? `\n${kb}` : ''}\n${text}`
        },
        transformReply: (reply) => extractHandoffMarker(reply),
        afterReplies: async (msg, sent) => {
          for (const r of sent) {
            if (isOrderSummary(r.reply)) {
              log(`xyx kf: order summary from ${msg.chatId} awaiting owner confirmation (not auto-closed): ${r.reply.slice(0, 200)}`)
            }
          }
          if (detectHandoffIntent(msg.text) || sent.some((r) => r.handoff)) {
            try {
              await adapter.handoff({ chatId: msg.chatId, replyContext: msg.replyContext })
            } catch (err) {
              log(`xyx kf: handoff failed for ${msg.chatId}: ${err.message}`)
            }
          }
        },
      } : {}),
    })
    adapter = factory(cfg, {
      log,
      ...(cfg.fetchImpl ? { fetchImpl: cfg.fetchImpl } : {}),
      ...(cfg.now ? { now: cfg.now } : {}),
      onMessage: async (msg) => {
        try {
          await bridge.handleInbound(msg)
        } catch (err) {
          log(`xyx channels: ${id} inbound failed: ${err.message}`)
          try {
            await adapter.send({
              chatId: msg.chatId,
              chatType: msg.chatType,
              text: '收到，但我这边暂时处理不了（团队服务未就绪或出错），稍后再试。',
              replyContext: msg.replyContext,
            })
          } catch { /* reply best-effort */ }
        }
      },
    })
    adapters.push(adapter)
  }

  return {
    adapters,
    async start() {
      for (const adapter of adapters) {
        try {
          await adapter.start()
        } catch (err) {
          log(`xyx channels: ${adapter.id} failed to start: ${err.message}`)
        }
      }
    },
    async stop() {
      for (const adapter of adapters) {
        try { await adapter.stop() } catch { /* ignore */ }
      }
    },
  }
}
