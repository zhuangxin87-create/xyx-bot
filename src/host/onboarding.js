// 开箱即美（0.5.0）+ 伙伴墙补齐 15 位（0.10.2）：打开面板就是
// 一支完整的 15 岗团队，不用自己去预设库里一个个捞。
//
// 播种/补齐只在 shipped 配置显式开启（cordis.patch.yml 的
// onboarding.seedOnFirstRun）时发生，两条单向门：
//   - 首装（名册至多一位 bootstrap 队长且从未播种）：装配全部
//     15 个岗位预设上墙（核心四岗默认组队、其余在墙可选派活）
//     + 灌装两份示例知识库（演示数据全程明示）。
//   - 老团队升级（0.10.1 起）：一次性自动补齐缺的岗位预设入墙
//     ——装配本身不覆盖已改 Bot（present/conflict 原样保留），
//     补齐后记 wallFilledAt，之后用户删掉的岗位不会复活。
// 示例文档带 source:'demo-seed'，面板可一键删，删了不回灌；
// 老团队补齐不灌示例文档。
// 0.11.0 内容体系文档（source:'obsidian-system'，用户自己的
// Obsidian 体系、非演示数据）：首装播种，老团队升级一次性补灌，
// 同样删了不回灌（contentSystemSeededAt 单向门）。

import { ALL_PRESET_IDS } from './presets.js'
import { CONTENT_KNOWLEDGE_DOCS } from './content-system.js'

export { CONTENT_KNOWLEDGE_DOCS }

export const DEMO_DOCS = Object.freeze([
  {
    name: '示例-产品与话术（演示数据）.md',
    content: [
      '# 示例产品库（演示数据，换成你自己的）',
      '',
      '这是开箱示例，全部为演示数据，不是真实售价。把你的产品表、话术、政策灌进知识库后，删掉这份示例即可。',
      '',
      '## 演示产品',
      '- 演示礼盒装：99 元（演示价），拍 1 发 2（演示活动）',
      '- 演示袋装：49 元（演示价），拍 2 发 3（演示活动）',
      '- 演示体验装：9.9 元（演示价），每人限 1 份（演示口径）',
      '',
      '## 演示话术骨架',
      '开场先讲清这是什么、适合谁，再讲价格与活动，最后给下单路径。价格只能引用知识库与价格护栏锁定价，清单外写「价格待确认」。',
      '',
      '## 演示政策',
      '7 天无理由（演示口径）；48 小时内发货（演示口径）。真实政策以你灌装的文档为准。',
    ].join('\n'),
  },
  {
    name: '示例-团队协作SOP（演示）.md',
    content: [
      '# 团队协作 SOP（示例）',
      '',
      '## 派活',
      '队长负责拆活与验收；岗位 Bot 接到活先确认收到，做完回报结果，不只回「好的」。',
      '',
      '## 交接',
      '跨岗位的活走结构化交接：任务、背景、期望产出写清，接单与交回都有记录。',
      '',
      '## 口径',
      '数字未核实不写；案例不编造；价格只引用锁定价；客户问题答不上来转人工，不硬编。',
      '',
      '把这份换成你自己的门店/公司 SOP，团队就按你的规矩干活。',
    ].join('\n'),
  },
])

export function onboardingRecord(state) {
  if (!state.onboarding || typeof state.onboarding !== 'object') {
    state.onboarding = { seededAt: null }
  }
  return state.onboarding
}

// 老团队升级补齐：把缺的岗位预设装配上墙。assemble 对已在队
// （present）与 id 被自建 Bot 占用（conflict）都原样保留，绝不
// 覆盖用户改过的 Bot。只跑一次（wallFilledAt 单向门），补齐后
// 用户主动删掉的岗位不会在下次启动复活。
export function fillWallOnUpgrade({ state, store, presets }) {
  const record = onboardingRecord(state)
  // 版本化补齐：记已补过的岗位 id，新版本新增岗位（如 0.10.2
  // 小策）自动上墙；补过又被用户删掉的岗位不复活。老记录只有
  // wallFilledAt 时，视为 0.10.1 的 14 岗已补过。
  if (!Array.isArray(record.wallFilledIds)) {
    record.wallFilledIds = record.wallFilledAt
      ? ALL_PRESET_IDS.filter((id) => id !== 'brand-strategy')
      : []
  }
  const missing = ALL_PRESET_IDS.filter((id) => !record.wallFilledIds.includes(id))
  if (!missing.length) return null
  const assembly = presets.assemble({ kind: 'user' }, { presetIds: missing })
  record.wallFilledIds = [...new Set([...record.wallFilledIds, ...missing])]
  record.wallFilledAt = new Date().toISOString()
  store.save()
  return assembly
}

// 内容体系知识文档一次性播种：已有同名文档不重复灌，
// 播种后记 contentSystemSeededAt，用户删掉不回灌。
export function seedContentSystem({ state, store, knowledge }) {
  const record = onboardingRecord(state)
  if (record.contentSystemSeededAt || !knowledge) return []
  const existing = new Set(knowledge.listDocuments({ scope: 'team' }).map((d) => d.name))
  const docs = []
  for (const doc of CONTENT_KNOWLEDGE_DOCS) {
    if (existing.has(doc.name)) continue
    docs.push(knowledge.addDocument({
      scope: 'team', name: doc.name, content: doc.content,
      format: 'markdown', source: 'obsidian-system',
    }))
  }
  record.contentSystemSeededAt = new Date().toISOString()
  store.save()
  return docs
}

// Returns a summary when seeding ran, null when it did not apply.
// 老团队（已播种或名册已有成员）走 fillWallOnUpgrade 补齐 15 位。
export function seedOnFirstRun({ state, store, presets, knowledge, listBots }) {
  const record = onboardingRecord(state)
  if (record.seededAt || listBots(state).length > 1) {
    if (!record.seededAt) {
      // An existing team: mark as settled so a later roster shrink can
      // never trigger a demo reseed over the user's own setup.
      record.seededAt = new Date().toISOString()
      record.skippedExistingTeam = true
    }
    const filled = fillWallOnUpgrade({ state, store, presets })
    const docs = seedContentSystem({ state, store, knowledge })
    store.save()
    return (filled || docs.length)
      ? { assembly: filled, docs, filledWall: Boolean(filled) } : null
  }
  const assembly = presets.assemble({ kind: 'user' }, { presetIds: [...ALL_PRESET_IDS] })
  const docs = []
  for (const doc of DEMO_DOCS) {
    docs.push(knowledge.addDocument({
      scope: 'team',
      name: doc.name,
      content: doc.content,
      format: 'markdown',
      source: 'demo-seed',
    }))
  }
  docs.push(...seedContentSystem({ state, store, knowledge }))
  record.seededAt = new Date().toISOString()
  record.wallFilledAt = record.seededAt
  record.wallFilledIds = [...ALL_PRESET_IDS]
  store.save()
  return { assembly, docs }
}
