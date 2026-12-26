// 营销技能自动带岗（0.22.0）：派营销活给小策/小媒（及小投/
// 小文）时，按任务关键词自动带上对应营销 Skill 索引，对话框
// 留可见提示，不黑箱——同审美档案机制。技能本体在
// skills-marketing.js（结构借 marketingskills MIT，内容自写）。

import { MARKETING_SKILLS } from './skills-marketing.js'

export const MARKETING_ROLES = [
  'brand-strategy', // 小策 品牌策划
  'media-ops', // 小媒 自媒体运营
  'ads', // 小投 投放
  'copywriter', // 小文 文案
]

const KEYWORDS = [
  ['mkt-offers', /报价|定价|嫌贵|卖不动|价格方案|套餐/],
  ['mkt-launch', /发布|上市|上架|首发|预热|推广包|活动上线/],
  ['mkt-lead-magnet', /引流|加微信|留资|钩子|免费送|获客/],
  ['mkt-referral', /转介绍|老带新|裂变|口碑|推荐奖励/],
  ['mkt-customer-research', /调研|访谈|客户原话|为什么不买|用户研究/],
  ['mkt-psychology', /营销心理|锚定|社会证明|损失厌恶|说服/],
  ['mkt-cro', /转化|详情页|落地页|没人买|下单率/],
  ['mkt-ab-test', /a\/?b\s*测试|AB测试|两个版本|对照测试/i],
]

const BY_ID = new Map(MARKETING_SKILLS.map((s) => [s.id, s]))

export function marketingSkillsForTask(text) {
  const t = String(text ?? '')
  const hit = []
  for (const [id, re] of KEYWORDS) if (re.test(t)) hit.push(BY_ID.get(id))
  // 泛营销活没命中具体技能时，带全套索引让岗位自己挑
  if (!hit.length && /营销|推广|增长|卖货|成交/.test(t)) return [...MARKETING_SKILLS]
  return hit
}

export function createMarketingService() {
  function injectionFor(bot, taskText) {
    if (!bot) return null
    const role = bot.role || bot.id
    if (!MARKETING_ROLES.includes(role) && !MARKETING_ROLES.includes(bot.id)) return null
    const skills = marketingSkillsForTask(taskText)
    if (!skills.length) return null
    const lines = ['【营销技能 · 自动带岗】本次是营销活，请按对应 Skill 的工作流做（面板 Skill 卡可打开完整版）：']
    for (const s of skills) lines.push(`- ${s.name}（${s.button}）：${s.problem}`)
    lines.push('铁律：数字与证明真实、价格只引用锁定价、紧迫感与稀缺必须是真的、不刷量不诱导。')
    return { skills: skills.map((s) => s.id), names: skills.map((s) => s.name), text: lines.join('\n') }
  }
  return { injectionFor }
}
