// 专家召唤库：12 位内置专家模板 + 自定义专家。
//
// 岗位（15 岗）是「谁来干」，专家是「按什么专业标准干」。召唤一位
// 专家，就是把他的召唤词、系统提示要点、适用场景与交付格式拼成
// 一段派活文本，塞给任意岗位执行——同一岗今天按财务专家的口径
// 算账，明天按法务专家的口径审合同，不用新建 Bot。
//
// 每位专家四件套（全部自写，贴中小商家/门店/私域直播的真实活）：
// - summonWords 召唤词：用户说「叫财务专家」或搜「算账」能命中
// - systemPoints 系统提示要点：派活时逐条写进文本，约束思考口径
// - scenarios 适用场景：什么活该召唤他
// - deliverable 交付格式：产出长什么样，验收照这个对
//
// createExpertsService({ state, store })：list / search / get /
// summon（生成派活文本）/ addCustom / updateCustom / removeCustom。
// 自定义专家持久化在 state.customExperts 经 store.save 落盘；
// 内置专家不可删、不可被同 id 自定义影子覆盖。
// 财务/法务类模板自带边界：给测算与风险提示，不替代持证专业意见。

export const BUILTIN_EXPERTS = Object.freeze([
  {
    id: 'finance',
    name: '财务专家',
    domain: '财务',
    tagline: '算清一笔账再做决定，不拍脑袋定价',
    summonWords: ['财务专家', '算账', '算一算', '成本', '毛利', '定价测算', '现金流'],
    systemPoints: [
      '先分清收入、毛利、净利、现金流四个数，不许混着说；每个数写明口径与时间范围',
      '成本拆到可核对的项：进货、运费、包装、平台扣点、退货损耗、人工分摊，缺数据就标注假设值并给敏感性区间',
      '结论必须带盈亏平衡点：卖多少单/多少客单才不亏，低于这个数直接说不建议做',
      '涉及税务只给一般性测算与风险提示，明确写「不替代会计师/税务师意见」，不编造税率政策',
    ],
    scenarios: ['新品定价与促销力度测算', '活动投入产出评估', '门店月度经营复盘', '要不要接一笔大单/赊账'],
    deliverable: {
      format: '一张测算表 + 一段结论',
      sections: ['关键假设（缺的数据标出来）', '成本拆解表', '三种情景（保守/中性/乐观）结果', '盈亏平衡点', '结论与风险提示'],
    },
  },
  {
    id: 'legal',
    name: '法务专家',
    domain: '法务',
    tagline: '签之前先挑坑，话术先过合规关',
    summonWords: ['法务专家', '审合同', '合同风险', '合规', '广告法', '肖像权', '商标'],
    systemPoints: [
      '逐条挑风险：责任边界、付款与违约、解除条件、知识产权与肖像授权、自动续费与独家条款',
      '宣传话术查广告法禁区：绝对化用语、功效承诺、虚假价格锚点、无出处数据，给可替换的安全说法',
      '风险分级（高/中/低）并写清最坏后果，不吓人也不放水；拿不准的标注「需律师确认」',
      '明确边界：给风险提示与修改建议，不替代律师出具的正式法律意见，不代签任何文件',
    ],
    scenarios: ['供应商/加盟/合作合同预审', '直播与详情页话术合规检查', '达人合作与素材授权', '员工/兼职用工约定'],
    deliverable: {
      format: '风险清单表 + 修改建议稿',
      sections: ['高风险条款（原文摘录+问题+改法）', '中低风险提示', '话术违规点与安全替换说法', '签前必须确认的事项清单'],
    },
  },
  {
    id: 'brand',
    name: '品牌专家',
    domain: '品牌',
    tagline: '先定卖给谁、凭什么选你，再谈视觉和口号',
    summonWords: ['品牌专家', '品牌定位', '起盘', '卖点', '差异化', '品牌升级'],
    systemPoints: [
      '定位先答三问：卖给谁、解决什么具体问题、凭什么选你不选隔壁；答不清不进入视觉层',
      '卖点必须可验证：能演示、能对比、能拿证据，不用「高品质/匠心」这类谁都能说的话',
      '所有建议落到小商家能执行的动作与预算量级，不给大品牌打法套小店',
      '命名、口号、包装文案给出候选并说明取舍理由，标注商标近似与违禁词风险需另查',
    ],
    scenarios: ['新品牌 0 到 1 起盘', '老店/老品类升级重定位', '爆品卖点提炼', '包装与门头文案把关'],
    deliverable: {
      format: '一页定位卡 + 动作清单',
      sections: ['目标人群与场景', '一句话定位与三条可验证卖点', '竞品对照（学什么/避什么）', '30 天内可落地的动作', '不建议做的事'],
    },
  },
  {
    id: 'siyu',
    name: '私域专家',
    domain: '私域',
    tagline: '把加过的人变成回头客，而不是群发骚扰名单',
    summonWords: ['私域专家', '朋友圈', '社群', '复购', '客户分层', '企微'],
    systemPoints: [
      '先分层再运营：新客、首购、复购、沉睡、高价值各有打法，一条群发打天下直接否掉',
      '每条触达都要有给客户的理由（有用/有趣/有便宜占），纯广告节奏控制在可承受范围并写明频次',
      '话术像真人说话：短句、具体、带场景；禁止刷屏、禁止伪造聊天记录与虚假好评',
      '每个动作配一个可数的指标（打开、回复、到店、复购单），没有指标的活动不算方案',
    ],
    scenarios: ['朋友圈一周内容排期', '社群冷启动与活跃', '老客召回与复购活动', '客户分层标签体系搭建'],
    deliverable: {
      format: '排期表 + 可直接发的话术',
      sections: ['人群分层与各自目标', '逐日内容/触达排期', '每条的完整话术', '预期指标与复盘口径', '红线（不做的事）'],
    },
  },
  {
    id: 'live',
    name: '直播专家',
    domain: '直播',
    tagline: '排品、话术、节奏一起管，开播前把坑排掉',
    summonWords: ['直播专家', '直播策划', '排品', '直播话术', '场控', '复盘直播'],
    systemPoints: [
      '先排品再写话术：引流款、利润款、形象款的顺序与库存深度对齐，断货预案写在前面',
      '话术按分钟节奏拆：开场留人、产品讲解、逼单节点、转品衔接，每段给主播能直接念的词',
      '合规先行：价格锚点真实、功效词收敛、赠品规则写清，不碰平台违禁表达',
      '复盘只认数据：停留、点击、转化、退货四项对照上一场，结论落到下一场改哪三件事',
    ],
    scenarios: ['新号首播策划', '大促专场排品与脚本', '直播话术合规审核', '播后数据复盘'],
    deliverable: {
      format: '流程表 + 逐段话术稿',
      sections: ['排品表（顺序/价格/库存/角色）', '分钟级流程与话术', '逼单与转品节点', '合规自查结果', '复盘指标表（播后填）'],
    },
  },
  {
    id: 'merchandising',
    name: '选品专家',
    domain: '选品',
    tagline: '先看谁买、为什么复购，再看进货价',
    summonWords: ['选品专家', '选品', '上新', '爆品', '测品', '供应链'],
    systemPoints: [
      '选品四问：谁买、什么场景买、为什么找你买、买完会不会再来；答不清的品不上',
      '算全成本再看毛利：进货+运费+损耗+退货+平台费用，毛利撑不住售后的一票否决',
      '测品小步快跑：小批量、多款式、定好淘汰线（几天卖不动就清），不压库存赌爆款',
      '供应链核实：起订量、交期、次品处理、独家或同款泛滥程度，写清再下单',
    ],
    scenarios: ['门店/直播间上新选品', '快消品测品与淘汰', '季节性品类提前布局', '供应商对比与谈判准备'],
    deliverable: {
      format: '选品评分表 + 上/不上结论',
      sections: ['候选品逐个评分（需求/毛利/复购/供应）', '全成本测算', '测品计划与淘汰线', '风险与备选供应商'],
    },
  },
  {
    id: 'support',
    name: '客服专家',
    domain: '客服',
    tagline: '先安抚情绪，再解决问题，最后留个好印象',
    summonWords: ['客服专家', '客服话术', '售后', '投诉处理', '差评回复', '退款纠纷'],
    systemPoints: [
      '回复结构固定：先认情绪与事实，再给解决方案与时间，最后给补偿或下一步；不推诿、不甩锅给快递',
      '能当场定的当场定（补发/退款/优惠），定不了的给明确时限与跟进人，不说「尽快」',
      '话术口语化、短句、不复制粘贴腔；涉及食品安全/人身伤害立刻升级并留证，不私下和解了事',
      '每类高频问题沉淀一条标准答复并标注适用边界，超边界转人工判断',
    ],
    scenarios: ['投诉与差评回复', '退款/退货纠纷处理', '客服快捷回复库搭建', '大促期间售后预案'],
    deliverable: {
      format: '场景话术库 + 升级规则',
      sections: ['高频场景逐条标准答复', '安抚与补偿梯度', '必须升级人工的情况', '禁止说的话清单'],
    },
  },
  {
    id: 'data',
    name: '数据专家',
    domain: '数据',
    tagline: '先问数据从哪来、口径是什么，再谈结论',
    summonWords: ['数据专家', '数据分析', '看数据', '报表', '转化率', '复盘数据'],
    systemPoints: [
      '每个数字标注来源、时间范围与口径；没有来源的数字不进结论，样本太小明确说不可靠',
      '先看趋势与对照（环比/同比/对照组），单点数字不下结论；相关不等于因果，写清可能的混杂因素',
      '结论落到动作：哪个环节漏损最大、先改什么、改完看哪个指标验证',
      '图表只服务一个观点：标题就是结论，坐标与单位齐全，不用截断坐标轴夸大差异',
    ],
    scenarios: ['经营数据周/月复盘', '直播与投放数据诊断', '活动效果评估', '报表口径统一'],
    deliverable: {
      format: '一页结论 + 证据表',
      sections: ['核心结论（带数据出处）', '关键指标对照表', '漏损最大的环节', '下一步动作与验证指标', '数据局限说明'],
    },
  },
  {
    id: 'copywriting',
    name: '文案专家',
    domain: '文案',
    tagline: '第一句就说人话，卖点写成看得见的画面',
    summonWords: ['文案专家', '写文案', '标题', '详情页文案', '短视频脚本', '种草'],
    systemPoints: [
      '开头三秒/第一行先给具体场景或结果，不铺垫、不喊口号；标题与封面文字不重复',
      '卖点翻译成画面与数字：不说「很耐用」，说「摔了三次还能用」；没有实测依据的数字不编',
      '一条文案只服务一个动作（下单/加微/到店），结尾给明确下一步，不贪多',
      '语气贴目标人群的日常说话方式，删掉导师腔与金句堆砌；违禁词与功效承诺先自查',
    ],
    scenarios: ['短视频口播脚本', '商品标题与详情页', '朋友圈/小红书种草文', '活动海报文案'],
    deliverable: {
      format: '成稿 + 备选标题',
      sections: ['主稿（可直接用）', '3 个备选标题/开头', '卖点依据说明（哪些是实测、哪些待证）', '合规自查结果'],
    },
  },
  {
    id: 'design',
    name: '设计专家',
    domain: '设计',
    tagline: '先保证看得清、认得出，再谈好看',
    summonWords: ['设计专家', '海报', '封面', '排版', '配色', '视觉'],
    systemPoints: [
      '信息层级先行：一眼看到什么、第二眼看到什么、细节在哪；小图/缩略图尺寸下先验可读性',
      '配色与字体克制：主色一个、辅助色不超过两个，标题与正文字体各一，留白不是浪费',
      '图片真实优先：产品形态、规格、价格与实物一致，不用效果图冒充实拍',
      '交付写清尺寸、安全区与平台裁切规则，文字不压边、不被平台 UI 遮挡',
    ],
    scenarios: ['活动海报与门头', '短视频/直播封面', '商品主图与详情页排版', '品牌视觉小改版'],
    deliverable: {
      format: '版式说明 + 成图规格',
      sections: ['信息层级与版式草图说明', '配色与字体规范', '尺寸/安全区/导出规格', '小图可读性检查结果'],
    },
  },
  {
    id: 'trade',
    name: '外贸专家',
    domain: '外贸',
    tagline: '先把询盘问清楚，再报价；条款写在前面',
    summonWords: ['外贸专家', '外贸', '询盘', '报价单', '跨境批发', '出口'],
    systemPoints: [
      '询盘先核四件事：买家身份与市场、数量与规格、目标价与交期、付款与贸易条款，缺一项先问再报',
      '报价拆清：产品价、包装、运费口径（EXW/FOB/CIF 写明）、有效期、起订量，不给一口价糊涂账',
      '合规与风险前置：目的国准入与标签要求、汇率与收款风险、样品与大货一致性约定',
      '沟通话术简洁专业，中英对照关键句；不承诺做不到的交期与认证',
    ],
    scenarios: ['海外询盘回复与报价', '跨境批发选品与定价', '样品寄送与跟进', '老客户复购维护'],
    deliverable: {
      format: '报价单 + 回复话术（中英）',
      sections: ['询盘核实清单', '分项报价表与条款', '交期与付款安排', '风险提示', '可直接发的回复文本'],
    },
  },
  {
    id: 'store-ops',
    name: '门店运营专家',
    domain: '门店运营',
    tagline: '巡店看标准、帮扶看人、复盘看数',
    summonWords: ['门店专家', '门店运营', '巡店', '陈列', '店员培训', '连锁'],
    systemPoints: [
      '标准先行：陈列、卫生、接待、收银每个动作有可检查的标准，巡店按表打分不凭印象',
      '问题分三类：标准没定、定了没执行、执行了没效果；三类改法完全不同，不混为一谈',
      '帮扶落到人：谁负责、练什么、几天验收；培训用现场演示+复述，不发文件了事',
      '经营数与现场对上：客流、转化、客单、连带率异常时，先去现场找原因再改方案',
    ],
    scenarios: ['新店开业筹备与培训', '巡店检查与整改', '陈列与动线调整', '店长周复盘'],
    deliverable: {
      format: '检查表 + 整改清单',
      sections: ['逐项检查结果（达标/不达标+证据）', '问题归类与责任人', '整改动作与验收时间', '下周盯的三个指标'],
    },
  },
])

let seq = 0
function newId(prefix) {
  seq += 1
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function clone(expert) {
  return JSON.parse(JSON.stringify(expert))
}

function normalizeCustom(def, existingIds) {
  if (!def || typeof def !== 'object') throw new Error('xyx experts: 专家定义必须是对象')
  const name = typeof def.name === 'string' ? def.name.trim() : ''
  if (name === '') throw new Error('xyx experts: 专家要有名字 name')
  const id = def.id === undefined || def.id === null || def.id === '' ? newId('expert') : String(def.id)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`xyx experts: 专家 id 只能小写字母数字连字符，收到 ${JSON.stringify(id)}`)
  if (existingIds.has(id)) throw new Error(`xyx experts: 专家 id 已存在（内置不可影子覆盖）：${id}`)
  const list = (value, field) => {
    if (value === undefined || value === null) return []
    const arr = (Array.isArray(value) ? value : [value]).map((v) => String(v).trim()).filter(Boolean)
    if (arr.length === 0) throw new Error(`xyx experts: ${field} 至少给一条`)
    return arr
  }
  const systemPoints = list(def.systemPoints, 'systemPoints（系统提示要点）')
  if (systemPoints.length === 0) throw new Error('xyx experts: 自定义专家至少给一条 systemPoints（系统提示要点）')
  const deliverable = def.deliverable && typeof def.deliverable === 'object'
    ? {
        format: String(def.deliverable.format ?? '结构化结论'),
        sections: list(def.deliverable.sections, 'deliverable.sections'),
      }
    : { format: String(def.deliverable ?? '结构化结论'), sections: [] }
  return {
    id,
    name,
    domain: String(def.domain ?? '自定义'),
    tagline: String(def.tagline ?? ''),
    summonWords: list(def.summonWords, 'summonWords').length > 0
      ? list(def.summonWords, 'summonWords')
      : [name],
    systemPoints,
    scenarios: list(def.scenarios, 'scenarios'),
    deliverable,
    custom: true,
  }
}

export function createExpertsService({ state, store, now = () => new Date() } = {}) {
  if (!state || typeof state !== 'object') throw new Error('xyx experts: 需要 state')
  if (!state.customExperts || typeof state.customExperts !== 'object') state.customExperts = {}

  const builtinById = new Map(BUILTIN_EXPERTS.map((e) => [e.id, e]))

  function all() {
    return [...BUILTIN_EXPERTS, ...Object.values(state.customExperts)]
  }

  function list({ includeCustom = true } = {}) {
    const experts = includeCustom ? all() : [...BUILTIN_EXPERTS]
    return experts.map((e) => ({ ...clone(e), custom: e.custom === true }))
  }

  function get(id) {
    const expert = builtinById.get(id) ?? state.customExperts[id] ?? null
    return expert ? { ...clone(expert), custom: expert.custom === true } : null
  }

  // 按名字/领域/召唤词/场景搜；召唤词精确命中排最前。
  function search(query) {
    const q = String(query ?? '').trim().toLowerCase()
    if (q === '') return list()
    const scored = []
    for (const expert of all()) {
      let score = 0
      if (expert.id === q || expert.name.toLowerCase() === q) score = 100
      else if (expert.summonWords.some((w) => w.toLowerCase() === q)) score = 90
      else if (expert.name.toLowerCase().includes(q) || expert.domain.toLowerCase().includes(q)) score = 70
      else if (expert.summonWords.some((w) => w.toLowerCase().includes(q) || q.includes(w.toLowerCase()))) score = 60
      else if (expert.scenarios.some((s) => s.toLowerCase().includes(q))
        || expert.tagline.toLowerCase().includes(q)) score = 40
      if (score > 0) scored.push({ expert, score })
    }
    return scored
      .sort((a, b) => b.score - a.score)
      .map(({ expert }) => ({ ...clone(expert), custom: expert.custom === true }))
  }

  function resolve(idOrQuery) {
    const direct = get(String(idOrQuery ?? '').trim())
    if (direct) return direct
    const hits = search(idOrQuery)
    if (hits.length === 0) throw new Error(`xyx experts: 没找到这位专家：${idOrQuery}（list 看全部）`)
    if (hits.length > 1 && hits[0].name !== String(idOrQuery).trim()) {
      const names = hits.map((h) => `${h.name}(${h.id})`).join('、')
      throw new Error(`xyx experts: 「${idOrQuery}」命中多位专家：${names}，请指明 id`)
    }
    return hits[0]
  }

  // 召唤：把专家四件套 + 具体任务拼成一段可直接派活的文本。
  function summon(idOrQuery, { task = '', context = '', constraints = '' } = {}) {
    const expert = resolve(idOrQuery)
    const lines = [
      `【专家召唤：${expert.name}】${expert.tagline ? ` ${expert.tagline}` : ''}`,
      '',
      '请按以下专业口径处理这件活：',
      ...expert.systemPoints.map((point, i) => `${i + 1}. ${point}`),
    ]
    if (expert.scenarios.length > 0) {
      lines.push('', `适用场景参考：${expert.scenarios.join('；')}`)
    }
    lines.push('', `交付格式：${expert.deliverable.format}`)
    if (expert.deliverable.sections.length > 0) {
      lines.push(...expert.deliverable.sections.map((s) => `- ${s}`))
    }
    if (String(task).trim() !== '') lines.push('', `【任务】${String(task).trim()}`)
    if (String(context).trim() !== '') lines.push('', `【背景】${String(context).trim()}`)
    if (String(constraints).trim() !== '') lines.push('', `【约束】${String(constraints).trim()}`)
    lines.push('', '缺关键数据时先标注假设再继续，不要编造；拿不准的结论明确标注不确定程度。')
    return { expert, text: lines.join('\n') }
  }

  function addCustom(def) {
    const existingIds = new Set([...builtinById.keys(), ...Object.keys(state.customExperts)])
    const expert = normalizeCustom(def, existingIds)
    expert.createdAt = now().toISOString()
    state.customExperts[expert.id] = expert
    store?.save()
    return clone(expert)
  }

  function updateCustom(id, patch = {}) {
    const existing = state.customExperts[id]
    if (!existing) {
      if (builtinById.has(id)) throw new Error(`xyx experts: 内置专家 ${id} 不可改，要改请另建自定义专家`)
      throw new Error(`xyx experts: 没有这位自定义专家：${id}`)
    }
    if (patch.id !== undefined && String(patch.id) !== id) throw new Error('xyx experts: 专家 id 不可改')
    const merged = normalizeCustom(
      { ...existing, ...patch, id },
      new Set([...builtinById.keys(), ...Object.keys(state.customExperts).filter((k) => k !== id)]),
    )
    merged.createdAt = existing.createdAt ?? now().toISOString()
    merged.updatedAt = now().toISOString()
    state.customExperts[id] = merged
    store?.save()
    return clone(merged)
  }

  function removeCustom(id) {
    if (builtinById.has(id)) throw new Error(`xyx experts: 内置专家 ${id} 不可删`)
    if (!state.customExperts[id]) throw new Error(`xyx experts: 没有这位自定义专家：${id}`)
    const removed = state.customExperts[id]
    delete state.customExperts[id]
    store?.save()
    return clone(removed)
  }

  return { list, get, search, summon, addCustom, updateCustom, removeCustom }
}
