// 工作台 Skill 注册表（0.8.0）：每个按钮/选项 = 一套完整 Skill。
//
// 用户要求：工作台解决实际问题，每个按钮每个选项都是一套完整
// Skill。每套 Skill 含：解决什么实际问题、输入表单、完整工作流
// （步骤 + 铁律写死）、产出物模板、验收清单。面板点按钮先打开
// Skill 卡（说明 + 输入 + 执行派 Bot + 产出落卡）；派活提示词由
// 本表拼装；skills/ 目录下每套一份可导出的 SKILL.md（由
// dev/gen-skills.mjs 从本表生成，测试校验不漂移）。
//
// 铁律（全部 Skill 共用，写死在提示词里）：
// 不编造（数字未核实标「未核实」，没给的数据写「待确认」）、
// 价格只引用锁定价（没锁定的写「价格待确认」）、开头 15 秒抓人、
// 标题与封面分开写、合规（普通食品不写功效、不做虚假榜单、
// 退款补偿承诺转人工、不自动发送对外消息）。
//
// 0.9.0 后端线：EXTRA_SKILLS（skills-extra.js，直播/私域/视频/
// 内容已有资产集成）合并进 STUDIO_SKILLS；每套带 category 分类
// 与 source 来源，原 25 套由 skillCatalog 默认填充。

import { EXTRA_SKILLS } from './skills-extra.js'
import { ROLE_SKILLS } from './skills-roles.js'
import { MARKETING_SKILLS } from './skills-marketing.js'
import { CONTENT_IRON_RULES } from './content-system.js'

export { CONTENT_IRON_RULES }

export { EXTRA_SKILLS, ROLE_SKILLS, MARKETING_SKILLS }

export const SKILL_IRON_RULES = Object.freeze([
'不编造：只用输入和知识库口径；数字未核实标「未核实」，没给的数据写「待确认」，不编造播放量/销量/粉丝数。',
'价格锁定：价格只引用锁定价（知识库锁定）；没有锁定价写「价格待确认」，绝不自创价格。',
'开头 15 秒：视频类产出第一帧和第一句就要抓人，开头单独打磨。',
'标题封面分开：标题直白主题词开头带关键词，封面短钩子，两边不重复。',
'合规：普通食品不写功效/疗效承诺，不做虚假榜单；退款补偿承诺一律转人工；对外消息只出草稿不自动发送。',
'可验收：产出按模板交付，末尾逐条自检验收清单，没过的明说。',
])

// inputs: [key, label, placeholder]
// task(params): 本套 Skill 的核心指令（工作流步骤在 steps，
// 产出格式在 output，验收在 checklist，拼装时统一注入）。
const BASE_SKILLS = Object.freeze([
{
id: 'topic-generate', name: '幸运鑫选题策划', module: '选题策划', button: '生成选题',
presetId: 'media-ops', action: 'task',
problem: '不知道拍什么：从赛道和平台出发，一次出一批能真拍、能出结果的选题，而不是空想清单。',
inputs: [['track', '赛道', '如 AI工具实测'], ['platform', '目标平台', '如 抖音+小红书'], ['hookType', '偏好钩子类型', '如 反常识/占便宜/中外对比'], ['count', '生成条数', '10']],
steps: ['先判断赛道受众最痛的 3 个问题，选题从问题长出来', '每条选题定钩子类型与开头 15 秒第一句', '标制作难度与所需素材，难的降级或拆小', '按推荐度排序，前 3 说明先做理由'],
output: '选题表：标题 / 开头 15 秒钩子 / 内容角度 / 适合平台 / 制作难度 / 为什么可能爆（一句话）；末尾推荐前 3 及理由。',
checklist: ['每条都能在现有条件下真拍', '钩子第一句具体不空泛', '没有未核实数字当卖点', '难度与素材标注齐全'],
task: (p) => `给我生成 ${p.count || 10} 条自媒体选题。赛道：${p.track || '待确认'}；目标平台：${p.platform || '多平台'}；偏好钩子类型：${p.hookType || '不限'}。`,
},
{
id: 'topic-score', name: '幸运鑫选题评分', module: '选题策划', button: '评分',
presetId: 'media-ops', action: 'task',
problem: '选题池一堆不知道先做哪条：四维打分给出做/改了再做/放弃的明确结论。',
inputs: [['title', '选题标题', ''], ['track', '赛道', ''], ['platform', '平台', ''], ['hookType', '钩子类型', '']],
steps: ['四维各 25 分：需求强度、钩子抓力、制作成本（越低分越高）、变现关联', '每维一句理由，不许只给分', '给 3 条改强建议（改钩子/改角度/改形式）', '下结论：做 / 改了再做 / 放弃'],
output: '总分 + 四维分与理由 + 改强建议 3 条 + 结论。',
checklist: ['四维都有分有理由', '结论明确不骑墙', '改强建议可直接执行'],
task: (p) => `给这条选题评分：《${p.title || ''}》赛道 ${p.track || '未填'}，平台 ${p.platform || '未填'}，钩子 ${p.hookType || '未填'}。`,
},
{
id: 'viral-teardown', name: '幸运鑫爆款拆解', module: '选题策划/工具箱', button: '拆解',
presetId: 'media-ops', action: 'task',
problem: '看到爆款只会羡慕：拆出钩子、结构、节奏与可复刻手法，换成自己定位的一条选题。只学逻辑不搬物件构图。',
inputs: [['target', '爆款链接或标题', ''], ['track', '我的赛道/定位', '']],
steps: ['拆开头钩子（前 3 秒/15 秒在干什么）', '拆内容结构、节奏点与情绪曲线', '找评论区引爆点', '列可复刻手法清单（只学逻辑手法，不搬标志物件）', '换成我的定位给一版选题与大纲'],
output: '钩子拆解 / 结构节奏 / 情绪曲线 / 评论引爆点 / 可复刻清单 / 我的版本选题+大纲。',
checklist: ['拆的是手法不是抄文案', '我的版本从自己定位长出来', '没编造对方播放数据'],
task: (p) => `拆解这条爆款内容：${p.target || ''}。我的定位：${p.track || '我的赛道'}。`,
},
{
id: 'viral-search', name: '幸运鑫爆款搜索', module: '工具箱', button: '调研爆款打法',
presetId: 'media-ops', action: 'task',
problem: '不知道赛道现在什么打法在跑：调研正在跑的选题角度与钩子套路，找差异化切入点。',
inputs: [['keyword', '关键词/赛道', ''], ['platform', '平台', '如 抖音/小红书']],
steps: ['列 5 种正在跑的选题角度与钩子套路', '每种标适合谁、制作门槛', '给我的差异化切入（避开烂大街角度）', '能查证标来源，查不到明说未核实'],
output: '5 种打法表（角度/钩子/适合谁/门槛）+ 差异化切入建议。',
checklist: ['不编造具体播放数据', '未核实已标注', '切入点与我定位相关'],
task: (p) => `调研「${p.keyword || ''}」在 ${p.platform || '主流平台'} 最近的爆款打法。`,
},
{
id: 'script-outline', name: '幸运鑫脚本大纲', module: '内容创作', button: 'AI 生成大纲',
presetId: 'copywriter', action: 'task',
problem: '直接写全文容易散：大纲先行定钩子、三段主体与结尾行动，过了再写全文。',
inputs: [['title', '选题标题', ''], ['platform', '平台', ''], ['duration', '目标时长', '60 秒']],
steps: ['开头 15 秒钩子：第一句就要抓人', '三段主体，每段一个信息点', '结尾行动指令一句', '每段标时长与画面'],
output: '大纲表：段落 / 时长 / 画面 / 要点。',
checklist: ['钩子在前 15 秒', '每段只有一个信息点', '总时长对得上目标'],
task: (p) => `给选题《${p.title || ''}》写脚本大纲（平台 ${p.platform || '未填'}，时长 ${p.duration || '60 秒'}）。`,
},
{
id: 'script-full', name: '幸运鑫脚本创作', module: '内容创作', button: 'AI 写全文',
presetId: 'copywriter', action: 'task',
problem: '大纲有了念不出来：写成逐句可念的口语化口播稿，重点句标重音，大白话收尾。',
inputs: [['title', '选题标题', ''], ['outline', '大纲', '粘贴大纲'], ['duration', '目标时长', '60 秒']],
steps: ['按大纲逐段写逐句可念的口播', '口语化、短句、重点句标', '控制总时长，超时先砍次要信息点', '结尾一句大白话短评，不金句升华'],
output: '完整口播稿（分段、标重音、标预估时长）。',
checklist: ['逐句能直接念', '没有范文式 AI 腔', '数字未核实已标注', '结尾大白话收尾'],
task: (p) => `按大纲写完整口播脚本。选题：《${p.title || ''}》大纲：${p.outline || '（无大纲，按选题自拟结构）'}。`,
},
{
id: 'title-cover', name: '幸运鑫标题封面', module: '内容创作', button: '标题+封面大字',
presetId: 'copywriter', action: 'task',
problem: '标题封面写成一句话没人点：标题带主题词与关键词，封面短钩子，两边分开打。',
inputs: [['title', '内容主题', '']],
steps: ['标题 10 个：直白主题词开头、带关键词、不用夸张标题党', '封面大字 5 版：短钩子，与标题不重复', '每版标适用平台'],
output: '标题 10 个 + 封面大字 5 版（标平台）。',
checklist: ['标题封面不重复', '没有未核实数字', '封面字够短够大'],
task: (p) => `给内容《${p.title || ''}》出标题与封面方案。`,
},
{
id: 'graphic-copy', name: '幸运鑫图文文案', module: '内容创作', button: '图文文案',
presetId: 'copywriter', action: 'task',
problem: '图文笔记写成流水账：标题、正文、标签、置顶评论一次配齐，干货密度拉满。',
inputs: [['title', '主题', ''], ['platform', '平台', '小红书']],
steps: ['标题 5 选（主题词开头）', '正文分段、口语、干货密度高', '标签 8 个避开敏感词', '置顶评论 1 条引导互动'],
output: '标题5选 / 正文 / 标签8个 / 置顶评论。',
checklist: ['正文有可收藏的干货点', '标签无敏感词', '不站外导流'],
task: (p) => `写一篇图文笔记文案：主题《${p.title || ''}》，平台 ${p.platform || '小红书'}。`,
},
{
id: 'storyboard', name: '幸运鑫分镜表', module: '视频制作', button: '生成六段分镜表',
presetId: 'copywriter', action: 'task',
problem: 'AI 视频单段只有几秒拼不成长片：六段式分镜接续拼 30 秒以上连贯长片。',
inputs: [['title', '选题标题', '']],
steps: ['拆 6 段，每段定景别机位、主体动作、台词', '写镜头运动与转场接续（尾帧或动作接续）', '开头 15 秒必须抓人', '竖版标平台安全区（字幕不贴底）'],
output: '六段分镜表：段号/时长/景别机位/画面主体与动作/台词/镜头运动/转场接续。',
checklist: ['段间接续写明', '开头 15 秒抓人', '人物锚点全段统一'],
task: (p) => `给《${p.title || ''}》做六段式分镜表（幸运鑫长视频提示词结构）。`,
},
{
id: 'video-prompts', name: '幸运鑫分镜提示词', module: '视频制作', button: '一键生成分镜提示词',
presetId: 'copywriter', action: 'task',
problem: '提示词写不好画面就崩：逐段中英双版十段式提示词，人物一致、无字幕无水印。',
inputs: [['title', '选题标题', ''], ['tool', '目标工具', '即梦/可灵']],
steps: ['逐段按十段式写：比例时长/景别机位/主体稳定特征/主动作节拍/场景/主运镜/光线/风格质感/声音/约束', '人物锚点全段统一', '段间写明接续方式', '约束写死：人物一致、无字幕、无水印'],
output: '6 段中英双版提示词（可直接粘贴到生成工具）。',
checklist: ['中英双版齐全', '人物锚点统一', '无水印无字幕约束在内'],
task: (p) => `按六段式给《${p.title || ''}》逐段生成 AI 视频提示词，中英双版。目标工具：${p.tool || '即梦/可灵'}。`,
},
{
id: 'shoot-list', name: '幸运鑫拍摄清单', module: '视频制作', button: '拍摄清单',
presetId: 'media-ops', action: 'task',
problem: '开拍才发现漏镜头：逐镜清单加必拍最低配，照单拍完不返工。真人真录屏不假演。',
inputs: [['title', '选题标题', '']],
steps: ['镜头逐个列：景别、拍什么、台词、道具场景、预估时长', '标必拍 5 镜最低配与可选镜', '给拍摄顺序与总时长'],
output: '拍摄清单表 + 必拍最低配 + 顺序与总时长。',
checklist: ['必拍镜齐全', '道具场景写明', '不假演不假图'],
task: (p) => `给《${p.title || ''}》出拍摄清单。`,
},
{
id: 'edit-brief', name: '幸运鑫剪辑任务单', module: '视频制作', button: '剪辑任务单',
presetId: 'copywriter', action: 'task',
problem: '剪辑全凭感觉：删点、字幕、BGM、封面帧、导出规格一次定死，发布前自检。',
inputs: [['title', '选题标题', ''], ['platform', '发布平台/规格', '竖版 720×1280']],
steps: ['粗剪删点原则（删重复、删等待、保信息点）', '字幕规范：重点字放大标色、安全区位置', 'BGM 与音效点', '封面帧选择与导出规格', '发布前自检清单'],
output: '剪辑任务单 + 发布前自检清单。',
checklist: ['字幕在安全区', '无平台水印', '开头 15 秒节奏紧'],
task: (p) => `给《${p.title || ''}》出剪辑任务单（平台 ${p.platform || '竖版 720×1280'}）。`,
},
{
id: 'analytics-review', name: '幸运鑫数据复盘', module: '数据分析', button: '按登记数据生成复盘',
presetId: 'data', action: 'task',
problem: '发完就不管了：只用登记数据复盘哪条跑出来、为什么、下周怎么排，结论回流选题池。',
inputs: [['summary', '登记数据汇总', '工作台自动带入']],
steps: ['哪条跑出来了及可能原因（区分查实/推断）', '类型与平台表现判断', '下周排期建议 5 条', '要停掉的动作'],
output: '复盘结论：跑出内容+原因 / 类型平台判断 / 下周排期5条 / 停掉的动作。',
checklist: ['只用登记数据', '查实与推断分开', '建议可直接排期'],
task: (p) => `复盘自媒体数据。登记汇总：${p.summary || '（见工作台登记）'}。`,
},
{
id: 'daily-report', name: '幸运鑫数据日报', module: '数据概览/数据分析', button: '生成数据日报解读',
presetId: 'data', action: 'task',
problem: '数字看不懂：把近 7 日登记数据翻译成一句人话结论加今天该干什么。',
inputs: [['summary', '近7日登记汇总', '工作台自动带入']],
steps: ['一句话结论（涨了还是跌了、靠什么）', '异常点指出（哪天哪项不对劲）', '今天 3 件该干的事'],
output: '一句话结论 / 异常点 / 今日 3 件事。',
checklist: ['没登记明说未登记', '不编造环比', '今日动作具体'],
task: (p) => `解读近 7 日自媒体登记数据：${p.summary || '（见工作台登记）'}。`,
},
{
id: 'fan-scripts', name: '幸运鑫粉丝话术', module: '粉丝管理', button: 'AI 按分层生成',
presetId: 'siyu-ops', action: 'task',
problem: '粉丝一锅烩没转化：按分层给触达时机、开场、价值点与跟进节奏。只出草稿不自动发。',
inputs: [['segments', '粉丝分层情况', '工作台自动带入']],
steps: ['每层定触达时机与开场一句', '给价值点与行动指令', '定跟进节奏（几天一次、几次停）'],
output: '分层话术表：层级/时机/开场/价值点/行动指令/跟进节奏。',
checklist: ['价格只引用锁定价', '只出草稿不自动发送', '每层动作不同'],
task: (p) => `按粉丝分层出互动话术：分层情况 ${p.segments || '未登记'}。`,
},
{
id: 'comment-reply', name: '幸运鑫评论回复', module: '互动运营', button: '生成 3 版回复',
presetId: 'support', action: 'task',
problem: '评论区回不好丢粉又惹事：亲切/专业/幽默三版草稿，退款承诺类转人工。',
inputs: [['comment', '评论内容', '粘贴评论'], ['scene', '场景', '内容评论区']],
steps: ['判断评论类型（提问/夸/质疑/售后）', '出亲切版、专业版、幽默版各一两句', '涉及退款补偿承诺标转人工，不给承诺性说法'],
output: '3 版回复草稿 + 是否转人工标注。',
checklist: ['不承诺退款补偿', '不编造价格功效', '语气符合账号人设'],
task: (p) => `给这条评论出回复草稿：「${p.comment || ''}」场景：${p.scene || '内容评论区'}。`,
},
{
id: 'followup-scripts', name: '幸运鑫私信跟进', module: '互动运营', button: '生成跟进话术',
presetId: 'siyu-ops', action: 'task',
problem: '私信聊一半就凉了：按跟进清单逐个给下一句怎么接、什么时候发。只出草稿。',
inputs: [['followups', '跟进清单', '工作台自动带入']],
steps: ['逐个判断卡在哪一步（没回/犹豫/比价/售后）', '每人给下一句草稿与发送时机', '标需要老板本人接手的'],
output: '跟进表：昵称/卡点/下一句草稿/时机/是否转人工。',
checklist: ['价格只引用锁定价', '不自动发送', '转人工标注齐全'],
task: (p) => `按私信跟进清单出跟进话术：${p.followups || '未登记'}。`,
},
{
id: 'growth-plan', name: '幸运鑫流量增长', module: '流量增长', button: '排期建议',
presetId: 'media-ops', action: 'task',
problem: '排期凭感觉发：按现有排期与账号给发布时间、平台配比与加热候选。',
inputs: [['schedule', '本周排期', '工作台自动带入'], ['accounts', '账号情况', '']],
steps: ['发布时间建议（按平台与受众作息）', '平台配比（一题多拆怎么分）', '加热候选：哪条值得投、预算口径待确认', '互动作战清单'],
output: '排期建议表 + 加热候选 + 互动作战清单。',
checklist: ['预算不编造标待确认', '配比与产能对得上', '动作可执行'],
task: (p) => `按现有排期给流量增长建议：本周排期 ${p.schedule || '未登记'}，账号 ${p.accounts || '未登记'}。`,
},
{
id: 'heating-decision', name: '幸运鑫加热判断', module: '流量增长', button: '加热值不值得投',
presetId: 'ads', action: 'task',
problem: '加热怕白花钱：按登记数据判断哪条值得投、投多少、什么信号停投。',
inputs: [['heating', '加热清单与登记数据', '工作台自动带入']],
steps: ['逐条看自然数据信号（完播/互动/转化登记）', '给投/不投/再观察结论', '预算口径待确认，不编造投放效果', '定停投信号'],
output: '加热判断表：内容/信号/结论/预算口径/停投信号。',
checklist: ['只用登记数据', '不承诺投放效果', '停投信号明确'],
task: (p) => `判断加热清单值不值得投：${p.heating || '未登记'}。`,
},
{
id: 'funnel-diagnose', name: '幸运鑫变现漏斗', module: '变现中心', button: '漏斗诊断',
presetId: 'data', action: 'task',
problem: '有流量没收入不知道漏在哪：曝光→点击→订单逐级诊断，指出最漏的一级和补法。',
inputs: [['funnel', '漏斗登记', '工作台自动带入'], ['products', '货架情况', '']],
steps: ['算各级转化率（只用登记数）', '找最漏的一级并分析原因（查实/推断分开）', '给补漏动作 3 条（内容/货架/话术）', '价格口径只引用锁定价'],
output: '漏斗诊断：各级率 / 最漏一级+原因 / 补漏动作 3 条。',
checklist: ['没登记明说未登记', '不编造行业均值当事实', '动作能落地'],
task: (p) => `诊断变现漏斗：${p.funnel || '未登记'}。货架：${p.products || '未登记'}。`,
},
{
id: 'account-diagnose', name: '幸运鑫账号矩阵', module: '账号管理', button: '矩阵诊断',
presetId: 'media-ops', action: 'task',
problem: '账号一堆不知道主攻哪个：按登记粉丝与更新状态给主攻/维护/停更建议。',
inputs: [['accounts', '账号登记', '工作台自动带入']],
steps: ['逐号看粉丝量级与更新频率（登记口径）', '给主攻/维护/停更分级', '一题多拆分发顺序建议'],
output: '账号分级表 + 分发顺序建议。',
checklist: ['只用登记数据', '分级有理由', '产能对得上'],
task: (p) => `诊断账号矩阵：${p.accounts || '未登记'}。`,
},
{
id: 'inspiration', name: '幸运鑫灵感发散', module: '工具箱', button: 'AI 发散',
presetId: 'media-ops', action: 'task',
problem: '一个灵感想不深：围绕种子发散 10 个能真跑通的角度，标钩子与形式。',
inputs: [['seed', '灵感一句话', '']],
steps: ['发散 10 个角度，每条一句话', '每条标钩子与适合形式（口播/图文/直播）', '优先能真跑通、能出结果的排序'],
output: '灵感表：角度/钩子/形式，按可执行度排序。',
checklist: ['角度不重复', '形式标注齐全', '能真跑通优先'],
task: (p) => `围绕「${p.seed || ''}」发散 10 个内容灵感。`,
},
{
id: 'material-organize', name: '幸运鑫素材整理', module: '工具箱', button: '素材整理入库',
presetId: 'copywriter', action: 'task',
problem: '素材存了一堆用不上：把素材登记整理成可检索、可直接引用的条目与用法。',
inputs: [['materials', '素材登记', '工作台自动带入']],
steps: ['逐条分类（标题/开场/案例/话术/数据）', '每条标适用场景与用法', '指出缺口素材（还该存什么）'],
output: '素材索引表：条目/分类/适用场景/用法 + 缺口清单。',
checklist: ['不改素材原口径', '价格类标锁定状态', '缺口具体'],
task: (p) => `整理素材库登记：${p.materials || '未登记'}。`,
},
{
id: 'card-dispatch', name: '幸运鑫流水线派活', module: '选题策划（流水线）', button: '🚀 派给 Bot',
presetId: 'media-ops', action: 'dispatch',
problem: '卡片停在流水线没人干：按阶段把活派给对应岗位 Bot，背景全带上不用再解释。',
inputs: [['title', '卡片标题', '卡片自动带入'], ['stage', '所在阶段', '卡片自动带入']],
steps: ['按阶段选岗位（选题小媒/脚本小文/发布小运/复盘小媒）', '任务文本带平台、排期、备注', '产出与待确认项列清楚'],
output: 'Bot 产出落产出物卡，可查看可复制。',
checklist: ['派对岗位', '背景信息齐全', '不编造数据'],
task: (p) => `按流水线阶段派活：《${p.title || ''}》阶段 ${p.stage || ''}。`,
},
{
id: 'review-to-idea', name: '幸运鑫复盘回流', module: '选题策划（流水线）', button: '复盘回流选题池',
presetId: 'media-ops', action: 'local',
problem: '复盘结论写完就沉底：结论一键变成新选题卡，来源可追溯，选题池越滚越准。',
inputs: [['conclusion', '复盘结论', '卡片自动带入']],
steps: ['结论提炼成选题标题', '生成新选题卡进选题池', '备注保留来源卡与完整结论'],
output: '新选题卡（带来源追溯）。',
checklist: ['结论非空才回流', '来源可追溯'],
task: (p) => `把复盘结论回流成选题：${p.conclusion || ''}。`,
},
])

export const STUDIO_SKILLS = Object.freeze([...BASE_SKILLS, ...EXTRA_SKILLS, ...ROLE_SKILLS, ...MARKETING_SKILLS])

// 原 25 套的 category/source 默认填充（扩展套自带）。
const BASE_CATEGORY_BY_MODULE = [
  [/直播/, '直播'], [/私域|粉丝|互动/, '私域'],
  [/视频/, '视频'], [/选题|内容|工具箱|数据|流量|变现|账号/, '内容'],
]
export function skillCategory(skill) {
  if (skill.category) return skill.category
  for (const [re, cat] of BASE_CATEGORY_BY_MODULE) if (re.test(skill.module)) return cat
  return '内容'
}
export function skillSource(skill) {
  return skill.source ?? '工作台内置 Skill 注册表（src/host/skills.js）'
}

// 内容类 Skill（分类 内容/视频）额外注入用户内容硬规则要点
// （0.11.0 ④：单篇一任务/要素齐全/未实测标注/价格版本核实/
// 商业视角/发布前清单，源自 Obsidian 内容体系）。
export function isContentSkill(skill) {
  return ['内容', '视频'].includes(skillCategory(skill))
}
export function ironRulesFor(skill) {
  return isContentSkill(skill)
    ? [...SKILL_IRON_RULES, ...CONTENT_IRON_RULES]
    : [...SKILL_IRON_RULES]
}

const BY_ID = new Map(STUDIO_SKILLS.map((s) => [s.id, s]))

export function skillById(id) {
return BY_ID.get(id)?? null
}

// 面板目录（不带函数）：Skill 卡渲染说明/输入/步骤/模板/清单。
export function skillCatalog() {
return STUDIO_SKILLS.map(({ task,...rest}) => ({...rest, category: skillCategory(rest), source: skillSource(rest), ironRules: ironRulesFor(rest)}))
}

// 完整工作流提示词：核心指令 + 步骤 + 铁律 + 产出模板 + 验收自检。
export function skillPrompt(id, params = {}) {
const skill = BY_ID.get(id)
if (!skill) throw new Error(`xyx studio: unknown skill: ${id}`)
const lines = [
`【${skill.name} Skill】by AI幸运鑫`,
`解决的问题：${skill.problem}`,
'',
skill.task(params?? {}),
'',
'工作流：',
...skill.steps.map((s, i) => `${i + 1}. ${s}`),
'',
'铁律：',
...ironRulesFor(skill).map((r) => `- ${r}`),
'',
`产出模板：${skill.output}`,
'',
'验收清单（交付前逐条自检，没过的明说）：',
...skill.checklist.map((c) => `- [] ${c}`),
]
return lines.join('\n')
}

// 可导出 SKILL.md 全文（skills/<id>/SKILL.md，生成脚本与测试共用）。
export function skillMarkdown(skill) {
return [
'---',
`name: ${skill.id}`,
`description: ${skill.name}——${skill.problem}`,
'---',
'',
`# ${skill.name}`,
'',
`> 工作台按钮「${skill.button}」（${skill.module}）· by AI幸运鑫`,
'',
`分类：${skillCategory(skill)} · 来源：${skillSource(skill)}`,
'',
'## 解决什么实际问题',
'',
skill.problem,
'',
'## 输入',
'',
...skill.inputs.map(([key, label, ph]) => `- ${label}（${key}）${ph? `：${ph}`: ''}`),
'',
'## 工作流',
'',
...skill.steps.map((s, i) => `${i + 1}. ${s}`),
'',
'## 铁律',
'',
...ironRulesFor(skill).map((r) => `- ${r}`),
'',
'## 产出物模板',
'',
skill.output,
'',
'## 验收清单',
'',
...skill.checklist.map((c) => `- [] ${c}`),
'',
].join('\n')
}

export function skillsReadme() {
const rows = STUDIO_SKILLS.map((s) =>
`| ${skillCategory(s)} | ${s.module} | ${s.button} | ${s.name} | ${s.problem} | ${skillSource(s)} |`)
return [
'# 幸运鑫工作台 Skill 清单',
'',
'工作台每个按钮/选项 = 一套完整 Skill：解决实际问题、输入表单、',
'完整工作流（铁律写死）、产出物模板、验收清单。面板点按钮打开',
'Skill 卡执行派 Bot，产出落卡；本目录每套一份可导出的 SKILL.md。',
'',
'| 分类 | 模块 | 按钮 | Skill | 解决的问题 | 来源 |',
'|---|---|---|---|---|---|',
...rows,
'',
'by AI幸运鑫',
'',
].join('\n')
}
