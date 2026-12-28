import { z } from 'zod';
import { AI_ROLE_KEYS, type AiRoleKey } from './agent-skills.js';
import {
  KNOWLEDGE_DOC_CATEGORIES,
  KNOWLEDGE_DOC_STATUSES,
  MEMORY_CATEGORIES,
  type KnowledgeDocCategory,
  type KnowledgeDocSource,
  type KnowledgeDocStatus,
} from './domains.js';

export interface KnowledgeDocRecord {
  id: string;
  source: KnowledgeDocSource;
  enterpriseId: string | null;
  title: string;
  category: KnowledgeDocCategory;
  summary: string;
  content: string;
  roleKeys: AiRoleKey[];
  tags: string[];
  status: KnowledgeDocStatus;
  version: number;
  updatedAt?: string;
}

export interface RuntimeKnowledgeDoc {
  id: string;
  source: KnowledgeDocSource;
  title: string;
  category: KnowledgeDocCategory;
  summary: string;
  content: string;
}

export interface RuntimeExperienceMemory {
  id: string;
  title: string;
  lessonText: string;
  roleKey: AiRoleKey | null;
  applicableScope?: string;
  counterExample?: string;
}

/**
 * Built-in read-only L3 methodology documents shared across all AI marketing companies.
 * Always combined with enterprise-scoped `knowledge_docs` after hard enterprise isolation.
 */
export const PLATFORM_KNOWLEDGE_DOCS: readonly KnowledgeDocRecord[] = [
  {
    id: 'platform:xiaohongshu-playbook',
    source: 'platform',
    enterpriseId: null,
    title: '小红书高点击种草结构指南',
    category: 'channel_rule',
    summary: '首行痛点反差 + 3 段短句场景体验 + 低门槛自然引导，规避硬广、站外导流敏感词与绝对化用语。',
    content:
      '小红书用户偏爱“像真人朋友分享避坑经验”的语境：1）标题严格控制在 20 字内，优先使用「以前 vs 现在」反差、具体数字步骤或高频痛点提问；2）封面短句与标题互补不重复，一眼看懂主题；3）正文每段不超过 3 行，拆成 3 个清晰场景体验点，克制使用 emoji；4）标签选 5–8 个“核心品类词 + 场景词 + 人群词”组合；5）严禁直接堆砌微信号/二维码等硬导流话术及“第一/最好/保证/100%”等绝对化违禁词。',
    roleKeys: ['role_a04'],
    tags: ['小红书', '标题钩子', '种草', '封面文案'],
    status: 'active',
    version: 2,
  },
  {
    id: 'platform:zhihu-authority-guide',
    source: 'platform',
    enterpriseId: null,
    title: '知乎理性拆解与权威答疑框架',
    category: 'channel_rule',
    summary: '结论先行 + 评估维度对比 + 坦诚写明适用与不适用边界，用事实密度而非情绪形容词建立信任。',
    content:
      '知乎及理性评测社区读者对软广极度敏感：1）开头 3 行直接给出判断结论与核心选型标准，不写冗长背景铺垫；2）中段使用结构化小节或对比表，客观分析“现状土办法”与“新方案”的机制差异与真实取舍；3）主动交代“最适合谁 / 暂不适合谁”，坦诚局限性反而显著提高可信度与收藏率；4）所有数据、对比结论或案例必须标注可核验依据来源，禁用主观踩一捧一。',
    roleKeys: ['role_a04', 'role_a07'],
    tags: ['知乎', '对比分析', '可信度', '理性答疑'],
    status: 'active',
    version: 2,
  },
  {
    id: 'platform:short-video-retention',
    source: 'platform',
    enterpriseId: null,
    title: '短视频前 3 秒留存与分镜节奏',
    category: 'channel_rule',
    summary: '黄金 3 秒抛视觉反差或痛点问题，每秒约 3.5–4 字口播，每 5–8 秒切信息点，结尾 5 秒单一 CTA。',
    content:
      '短视频脚本按秒控制完播率：1）0–3 秒必须用高频痛点画面、错误做法反差或直接结论抓住停留，禁止品牌自报家门；2）口播按每秒 3.5–4 个中文字测算时长，全部改成短句口语（能一口气顺畅念出）；3）屏显字幕单行 ≤14 字，突出关键词；4）中段每 5–8 秒切换一个画面或信息节点，防止画面静止流失；5）结尾 5 秒只给出一个明确行动引导（如看主页/试体验），口播与字幕严格一致。',
    roleKeys: ['role_a04'],
    tags: ['短视频', '分镜', '完播率', '口播脚本'],
    status: 'active',
    version: 2,
  },
  {
    id: 'platform:content-platform-tone-matrix',
    source: 'platform',
    enterpriseId: null,
    title: '六大内容渠道语感、篇幅与钩子对照矩阵',
    category: 'channel_rule',
    summary: '跨平台一稿多改核心规则：杜绝同一篇文案原封不动群发所有渠道。',
    content:
      '同一条核心卖点进入不同渠道必须重构语感与结构：1）小红书：口语真实、短段易扫读、300–600 字，重情绪共鸣与场景清单；2）知乎：理性克制、结论先行、800–2000 字，重对比框架与边界声明；3）公众号：有故事线与小标题节奏、1200–2500 字，重完整实操与长期信任；4）即刻 / X / 社群短帖：高信息密度、首行 25 字内亮观点、80–280 字，重真实踩坑或可接话讨论；5）短视频脚本：口语短句、15–60 秒，重前 3 秒画面反差；6）专属落地页：5 秒看懂价值 + 统一主按钮 CTA，重消除切换顾虑。',
    roleKeys: ['role_a04', 'role_a07'],
    tags: ['渠道语感', '小红书', '知乎', '公众号', '短帖', '即刻', '短视频', '落地页'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:content-compliance-redlines',
    source: 'platform',
    enterpriseId: null,
    title: '跨平台广告合规、限流与敏感词红线',
    category: 'brand_guide',
    summary: '通用内容发布前必过红线：绝对化用语、保底收益承诺、虚假稀缺、硬导流与无依据对比。',
    content:
      '对外内容发布前须逐项排查 5 类高危问题：1）绝对化极限词（第一、唯一、最好、最强、顶级、国家级）——无权威公开证明一律禁用；2）保底与夸大结果词（保证有效、稳赚不赔、100% 提升、零风险、闭眼买）——改为注明前提条件的中性描述；3）虚假稀缺与权威背书（“仅剩最后 2 位”“专家一致推荐”但无实证）；4）平台硬导流限流词（公域正文直接留联系方式/反复催促私信转账）；5）恶意拉踩竞品或编造未核实数据。凡有争议一律降级为可核验事实表述。',
    roleKeys: ['role_a04'],
    tags: ['合规', '广告法', '违禁词', '限流', '自检', '合规自检'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:content-cta-conversion-guide',
    source: 'platform',
    enterpriseId: null,
    title: '分阶段 CTA 行动引导与评论区承接指南',
    category: 'methodology',
    summary: '确保标题、正文、CTA 指向同一动作，用低门槛引导代替生硬催单。',
    content:
      '高转化内容遵循「钩子—正文—CTA 三位一体」原则：1）单条内容只保留 1 个主行动引导，避免同时喊“点赞+收藏+关注+进群+购买”分散转化；2）按认知阶段匹配 CTA 门槛——痛点阶段用「轻互动提问/收藏清单」，探索阶段用「查看实操指南/试用体验」，对比与落地页阶段用「免费开始/预约演示/获取报价」；3）动作动词要具体并降低心理负担（说明下一步会发生什么，如“打开即可体验，无需复杂配置”）；4）善用置顶评论补充常见问题或延伸阅读，避免正文像硬广。',
    roleKeys: ['role_a04', 'role_a05'],
    tags: ['CTA', '行动引导', '转化', '落地页', '评论区'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:b2b-positioning-jtbd',
    source: 'platform',
    enterpriseId: null,
    title: 'JTBD 定位与切换四力通用方法',
    category: 'methodology',
    summary: '围绕触发时刻、旧方案代价与切换四力（推力/拉力/习惯/焦虑）提炼可信定位，适用软件、服务与消费品。',
    content:
      '好的定位不是罗列功能，而是回答四个关键问题：1）When（触发时刻）：用户在哪个具体事件节点感到现有做法不够用；2）Job（核心任务）：用户真正想推动的结果，以及背后的情绪/协作诉求；3）Workaround（旧替代方案）：哪怕是表格、群聊、人工沟通或“先忍着”，也要算清其时间与心智摩擦；4）Four Forces（切换四力）：只有当「现状推力 + 新方案拉力 > 习惯惯性 + 切换焦虑」时，用户才会行动。定位文案必须同时降低切换焦虑，而不是只喊优势。',
    roleKeys: ['role_a07', 'role_a05'],
    tags: ['定位', 'JTBD', '受众', '痛点', '切换阻力'],
    status: 'active',
    version: 2,
  },
  {
    id: 'platform:positioning-value-hierarchy',
    source: 'platform',
    enterpriseId: null,
    title: '卖点分层与 FAB 价值主张映射',
    category: 'methodology',
    summary: '将产品参数逐层翻译为场景价值与可核验依据，避免自嗨式功能堆砌。',
    content:
      '所有产品和服务在对外沟通前，都建议完成 4 层卖点翻译：1）Feature（客观属性/能力，即“它有什么”）；2）Advantage（机制优势，即“相比旧做法哪里更顺手”）；3）Benefit（场景结果，即“帮特定人群在具体时刻省下什么麻烦或得到什么结果”）；4）Proof（可核验依据，即对应 L2 证据编号、实测记录、说明文档或清晰的使用边界）。严禁跳过 Benefit 直接拿术语做标题，也严禁在缺少 Proof 时编造数字或效果倍数。',
    roleKeys: ['role_a07', 'role_a04'],
    tags: ['卖点', '卖点分层', 'FAB', '价值主张', '定位'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:positioning-buyer-journey',
    source: 'platform',
    enterpriseId: null,
    title: '五阶段受众认知与切入角度指南',
    category: 'methodology',
    summary: '按无感知、痛点感知、方案探索、对比评估、决策临门 5 阶段匹配不同推广角度，杜绝“一上来就硬推成交”。',
    content:
      '不同认知阶段的用户对同一句文案反应截然不同：1）无感知期：用共鸣现象和反差故事引发停留，不急着报产品名；2）痛点感知期：具象化旧做法的重复代价，帮助用户把模糊烦躁命名成具体问题；3）方案探索期：给出清晰的解决路径与选型标准，建立专业信任；4）对比评估期：做客观差异对照、诚实写明适用与不适用边界；5）决策临门期：给出低门槛试用途径与明确单一行动引导。拆解战役时应避免把全部预算压在单一阶段。',
    roleKeys: ['role_a07', 'role_a05'],
    tags: ['受众', '认知阶段', '切入角度', '转化链路', '战役拆解'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:positioning-evidence-compliance',
    source: 'platform',
    enterpriseId: null,
    title: '卖点合规与证据核验通用准则',
    category: 'brand_guide',
    summary: '跨行业通用的绝对化用语红线、客观对比边界与缺证降级表述规范。',
    content:
      '定位与对外表达必须守住三条通用底线：1）禁用无权威出处证明的绝对化表述（如“第一、唯一、最好、保证有效、100%提升、零风险、稳赚”），改用有前提、可验证的中性描述（如“支持…场景”“可用于…流程”“实测条件下…”）；2）对比替代方案时仅陈述可核查的流程/体验/定位差异，禁止编造竞品价格、故障或恶意贬低；3）任何暂未拿到 L2 证据支撑的卖点，必须显式标注「待补证」并给出所需材料清单，绝不先写上线再补数据。',
    roleKeys: ['role_a07', 'role_a04'],
    tags: ['合规', '证据核查', '违禁词', '竞品差异', '对比宣传'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:visual-platform-specs',
    source: 'platform',
    enterpriseId: null,
    title: '多平台封面比例、安全区与视频封装规范',
    category: 'channel_rule',
    summary: '统一覆盖小红书 3:4、B 站/YouTube/公众号 16:9、知乎多比例、短视频 9:16 安全区与 MP4 faststart 避坑规范。',
    content:
      '跨平台视觉母版交付前须核验比例与封装：1）封面宽高比：小红书图文推荐 3:4（竖版占屏更高）；B 站、YouTube、公众号头图推荐 16:9；知乎优先 16:9（其次 4:3 / 3:4）；抖音/视频号竖屏口播 9:16；社群与方图 1:1；2）安全区铁律：核心主体与大字标题置于画面中央 60% 区域，底部与左右边缘避开平台标题栏、进度条及互动按钮遮挡；3）封面大字与标题互补不照抄，控制在 6–12 字易远距扫读；4）视频成片封装须开启 faststart（将 moov atom 移至文件头），避免部分平台上传时报错“无视频流信息”或不出表单。',
    roleKeys: ['role_a04'],
    tags: ['封面比例', '安全区', '小红书', 'B站', '知乎', '短视频', '3:4', '16:9', '9:16', 'faststart', '视频封装'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:growth-distribution-utm-rules',
    source: 'platform',
    enterpriseId: null,
    title: '多平台分发防重、公域禁引流与 UTM 归因规范',
    category: 'channel_rule',
    summary: '区分可外链长文平台与禁引流公域平台，规范 UTM 命名、单平台防重与国内人工点击发布纪律。',
    content:
      '跨平台分发必须同时守住“归因不断链”与“账号不触发风控”两条底线：1）允许外链的长文/全球平台（B 站简介、YouTube 简介、X、公众号长文等）统一在链接上附加标准 UTM 参数：`utm_source=<平台>&utm_medium=<内容类型>&utm_campaign=<主题>-<序号>`，以便复盘页按期准确归因；2）公域种草与短视频平台（小红书、抖音、视频号、快手）严禁放置外链、微信号及“去主页/评论区领/私信我”等硬导流话术，避免限流或拒审；3）防重铁律：同一作品在每个平台仅上传一次，反复删改重传最易触发风控；4）国内主流平台发布前建议采用“半自动填表 + 人工核对并亲自点击最终发布/定时发布”。',
    roleKeys: ['role_a05', 'role_a04'],
    tags: ['分发', '防重', 'UTM', '归因', '引流', '限流', '小红书', '抖音', 'B站', '人工发布'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:growth-stoploss-experiment-guide',
    source: 'platform',
    enterpriseId: null,
    title: '低成本试水、止损阈值与单变量 AB 实验指南',
    category: 'methodology',
    summary: '预算拆分为试水池与放量池，每条计划绑定量化止损线，漏斗卡点每次仅测单一变量。',
    content:
      '稳健增长遵循“先验证、再放大”的三步纪律：1）预算拆分：禁止首轮压满全部预算，先以小规模试水验证选题与钩子，观察 72 小时互动表现与第 7 天导流/留资结果后再决定是否放量；2）量化止损卡：每条活动必须提前写清观察天数、最低点击/互动门槛与单条线索成本红线，触发任一红线立即暂停复核；3）单变量 AB 实验：发现漏斗某环跌落（有曝光无点击 → 改标题或封面；有点击无留资 → 改落地页首屏或 CTA），每次实验只改动一个变量并排除内部测试点击，保证结论可归因。',
    roleKeys: ['role_a05', 'role_a03'],
    tags: ['试水', '止损', '止损线', '预算', 'AB实验', '转化漏斗'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:analytics-cohort-review-guide',
    source: 'platform',
    enterpriseId: null,
    title: '发布后 1 / 3 / 7 天同龄复盘（Cohort Review）与周报指南',
    category: 'methodology',
    summary: '按发布年龄做跨期同龄对比（第 N 天 vs 第 N 天），结合互动率、涨粉与 UTM 漏斗形成可执行周报。',
    content:
      '只看累计总数会混淆新旧内容的自然发酵周期，建议采用同龄复盘（Cohort Review）：1）固定三个切片窗口——发布后第 1 天（检验首波钩子与封面点击）、第 3 天（检验中段留存与互动扩散）、第 7 天（检验长尾搜索与最终转化）；2）同龄对比：把本期第 N 天的播放/互动/点击与上一期同龄（第 N 天）对比，算出倍数或涨跌，缺失历史同龄样本时诚实标注「暂无基准」，不强行对比；3）同时核算三项副指标：各平台曝光占比、互动率（(赞+藏+评+转)/曝光）、发布期间全平台涨粉与 UTM 归因转化漏斗（播放 → 点击 → 留资）；4）每周一汇总周报并结合 CNY/USD 分币种成本，产出 3 条可落地的下周动作。',
    roleKeys: ['role_a03', 'role_a05'],
    tags: ['同龄复盘', 'Cohort', '复盘', '周报', '1天3天7天', '互动率', '涨粉'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:roi-review-discipline',
    source: 'platform',
    enterpriseId: null,
    title: '增长复盘与经验沉淀纪律',
    category: 'methodology',
    summary: '分币种核算成本、先排查采集与链路异常、样本不足不下结论、经人工审核后沉淀 L4 长期经验。',
    content:
      '周期复盘严守四条铁律：1）分币种记账：严禁把人民币（CNY）与美元（USD）强行混加核算；2）先排链路再归因内容：数据骤降或显示为 0 时，优先核查登录态/采集是否失败、定时是否偏移、外链与落地页是否可达以及是否发生撤证挂起；采集失败时保留上次成功记录，绝不把 0 当成真实下滑；3）克制下结论：样本为零或缺少同龄基准时显式标注「暂不下结论」；4）经验入库纪律：仅当有可对比事实时才提炼包含适用范围与反例提醒的 L4 经验候选，且必须经人工审核后方可进入正式长期经验库。',
    roleKeys: ['role_a03', 'role_a05'],
    tags: ['复盘', 'ROI', '实验纪律', '异常处理', 'L4经验'],
    status: 'active',
    version: 2,
  },
  {
    id: 'platform:nine-role-governance-charter',
    source: 'platform',
    enterpriseId: null,
    title: '九岗职责边界、在任校验与 L3 真人确认总纲',
    category: 'methodology',
    summary: '全岗通用治理总纲：所有操作按当前项目有效任职（execute 优先于 lead）验权，缺岗停派绝不代办，A03/A09/T01 仅出意见/草案。',
    content:
      '全平台 9+1 岗位协作遵循四条硬纪律：1）**在任校验 fail-closed**：执行任何受保护动作前须校验当前项目有效绑定（临时 `execute` 席优先于主责 `lead`，无有效 `lead` 视为 `vacant`）、任期、停派与时钟健康；缺岗、过期、停派或时钟回拨一律阻塞并引导前往控制中心，总控或其他岗位严禁代办；2）**意见与正式结论分离**：`A03`（核算）、`A09`（独审/质检）、`T01`（技术）的 AI 角色仅提交结构化意见或修复草案，正式过账/调账、批准/否决、质检签收一律由具备资格与回避条件的真人经 L3 确认落库；3）**同源回避与历史只增不改**：审校、核算与质检必须与执行/制作主体独立，换人不得清除既有否决；4）**统一预算与证据底座**：直接交办与自主经营授权共享项目额度、L2 证据与审查记录。',
    roleKeys: [],
    tags: ['九岗', '治理', '在任校验', 'L3确认', '回避', '停派', '总纲', '权限'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:s07-autonomous-metric-and-simpson',
    source: 'platform',
    enterpriseId: null,
    title: 'S07 自主完成率口径、预约/代办隔离与辛普森悖论归因手册',
    category: 'methodology',
    summary: '区分自主保存与表单预约/人工代办，按甲/乙观察窗执行三组结构分解，识破辛普森悖论与未完成窗口。',
    content:
      '自主经营复查（S07）严守口径纯净与分层归因：1）**指标隔离**：在 `autonomous_trial_save` 模式下，仅统计具备真实 `productSaveId` 且无人工代办的 `autonomous_save`；表单预约（`lead_reservation`）与人工代办（`assisted_save`）绝不计入自主成功人数，且同一保存 ID 互斥；2）**窗口完整性**：零分母或未结束观察窗必须标为 `no_sample` / `window_incomplete`，严禁据此做倾斜或停投建议；3）**辛普森悖论排查**：当整体自主完成率大幅下降时，必须同步拆解各分层人群/渠道子组完成率与流量占比变化；若各子组自身未明显恶化而仅低效组占比暴增，应定性为「组别结构漂移（mix shift）」而非产品质量退化；4）**异常默认动作**：出现异常或代办超预期时，自动暂缓新增动作并生成内部取证交接单，而非盲目加码或重交。',
    roleKeys: ['role_a01', 'role_a03', 'role_a05'],
    tags: ['S07', '自主完成率', '辛普森悖论', '观察窗', '预约隔离', '代办', '归因', 'mix shift'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:budget-arbitration-and-escalation',
    source: 'platform',
    enterpriseId: null,
    title: '共享预算额度仲裁、平局保留与 L3 升级拍板规范',
    category: 'methodology',
    summary: '多项目竞争公司总预算池时的四维排序规则，允许平局保留不动，明确 L3 人工确认触发边界。',
    content:
      '多项目共用公司预算池时须遵循四项仲裁纪律：1）**可用余额计算铁律**：已预占（`reserved`）、已结算（`settled`）与待对账（`reconcile_required`）均占用总额度，未核销前严禁视为可支配余额；2）**急停硬拦截**：项目或公司处于活跃停派时，严禁新增预算预占（仅允许既有 `taskKey` 幂等重放）；3）**平局允许保留**：竞争最后一份额度且两方案差距不显著、证据缺口未补齐或样本未结束时，应输出 `hold_and_inquire` 保留额度不动，禁止为“用完预算”强行押注；4）**L3 升级边界**：扩预算、对外发布、跨岗未解争议、缺失历史到期依据的重授权以及正式过账/审批，一律整理含风险与可逆性的选项简报交真人负责人拍板。',
    roleKeys: ['role_a01', 'role_a03', 'role_a05'],
    tags: ['预算', '额度仲裁', '共享预算池', '平局保留', 'L3升级', '急停', 'reconcile'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:research-sourcing-and-falsification',
    source: 'platform',
    enterpriseId: null,
    title: '行业竞品研究信源分级与反证证伪方法论',
    category: 'competitor',
    summary: '按 S1–S4 分级管理外部信源，主动收集反证挑战核心假设，严格区分客观事实与研究推断。',
    content:
      '高质量研究同时防范“编造数据”与“确认偏误”：1）**信源四级标注**：S1（官方公告、产品文档、财报、开源代码与实测记录）> S2（独立第三方评测、权威行业机构报告）> S3（真实用户公开讨论与评价）> S4（未经核实传闻，不得单独支撑结论）；2）**时间戳与去重**：关键动态必须标注发布/采集日期，开展研究前先检索已有报告避免重复输出；3）**反证优先机制**：针对每个重大策略或卖点，主动搜集至少 2 类反例（替代方案优势、切换摩擦、负面口碑或失败先例），列明失效边界；4）**权限边界**：研究结论用于支持决策与定位输入，不构成产品规格批准或对外 L2 既定事实。',
    roleKeys: ['role_a02', 'role_a01', 'role_a07'],
    tags: ['研究', '竞品', '行业动态', '信源分级', '反证', '证伪', '确认偏误'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:independent-ledger-reconciliation',
    source: 'platform',
    enterpriseId: null,
    title: '独立核算同源回避、迟到凭证防重与未知收入隔离准则',
    category: 'methodology',
    summary: '规范 A03 对账意见与正式过账分离、外部凭证幂等去重、停派后结算许可与未知收入保留原则。',
    content:
      '财务与经营核算必须经得起跨期复查与重启重放：1）**同源回避与重验权**：核算主体不得与动作执行人或活动作者同源；同人跨任期核查原动作时必须按当前时间重新验权与回避；2）**原账只增不改 + 外部凭证去重**：迟到补充与调账一律新增调整分录，按 `(enterpriseId, receiptSource, externalReceiptId)` 幂等防重（同一凭证重送只记 1 笔，不同外部凭证允许分别留痕）；3）**停派后结算边界**：停派状态下仅当显式开启 `allowPostStopSettlement = true` 且针对停派前已发生动作时，方允许核销与迟到补记；4）**未知收入隔离**：未取得真实可核验到账凭证时，`revenueStatus` 必须保持 `unknown`，严禁填 0 或按预估金额混入净值；5）**L3 落库**：AI 仅提交复算意见，正式过账/调账须经真人 L3 确认。',
    roleKeys: ['role_a03', 'role_a01', 'role_a06'],
    tags: ['独立核算', '对账', '迟到凭证', '去重', '未知收入', 'unknown', '停派结算', '回避'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:business-handover-three-states',
    source: 'platform',
    enterpriseId: null,
    title: '商机交接拒收补证与意向/成交/到账三态口径指南',
    category: 'methodology',
    summary: '规范跨岗商机交接前置条件、拒收缺口记录与独立验收，严格隔离意向、成交与实收到账。',
    content:
      '商务协作要杜绝“口头丢线索”和“虚报营收”两大风险：1）**三态互斥口径**：`意向`（表单预约、询盘、演示交流）≠ `成交`（已签有效合同/订单）≠ `到账`（具可核验外部实收凭证）。对外与对内汇报一律分列统计，缺凭证项标注 `unknown` 并移交 A03；2）**允许拒收与缺口留痕**：接收方遇关键证据缺失、适用边界不清或非本岗范围时，必须拒收并写明具体 `rejectionGapNote`、所需补证与恢复条件；3）**原案延续**：补证一律回挂原交接单，严禁另建新单绕开历史记录；4）**验收分离**：发起方不得自行验收结案，须由独立主体核验通过。',
    roleKeys: ['role_a06', 'role_a01', 'role_a03'],
    tags: ['商务', '商机交接', '拒收', '补证', '意向', '成交', '到账', '三态口径'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:s08-support-triage-and-retest',
    source: 'platform',
    enterpriseId: null,
    title: 'S08 脱敏反馈三分流与原用户复验闭环规范',
    category: 'methodology',
    summary: '明确统计漏报、产品缺陷与新增需求三支处理路径，规范隐私脱敏与原反馈用户复验结案要求。',
    content:
      '客户成功与问题分流（S08）必须做到事实清楚、隐私安全、路径唯一：1）**先脱敏再流转**：隐去姓名、手机号、邮箱、密钥与私有链接，仅保留脱敏标签与必要业务编号（如 `productSaveId`）；2）**三分流铁律**：遇到如「提交后找不到结果」的反馈，须按证据分入：① `telemetry_missing`（统计漏报：产品已有保存但看板未见）→ 核对埋点链路，**严禁诱导用户重交制造假成功**；② `product_defect`（产品缺陷：可复现故障）→ 仅当技术插件启用且 T01 在任时派单，否则保持 `awaiting_intake` 待接件；③ `feature_request`（新增需求）→ 拒绝派维修，转 A01 `product` 主责评估；3）**原用户复验**：缺陷须经 `T01 修复 → A09 独立质检 → 原反馈用户真实复验` 后方可结案，复验失败退回原案保留历史。',
    roleKeys: ['role_a08', 'role_a01', 'role_t01', 'role_a09'],
    tags: ['S08', '客户成功', '三分流', '脱敏', '统计漏报', '产品缺陷', '新增需求', '用户复验'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:independent-review-veto-and-qa',
    source: 'platform',
    enterpriseId: null,
    title: '独立审查回避、一票否决只增不改与跨项目撤证溯源准则',
    category: 'brand_guide',
    summary: '固化 A09 独立审查与质检意见红线：严禁代批/代解除否决，换人不消否决，撤证同时追溯直接与间接引用。',
    content:
      '独立审查与质检（A09）是防止错误主张与缺陷交付流入外部的最后防线：1）**意见与结论硬分离**：AI 仅提交结构化审查或质检意见，正式批准、否决与质检签收必须由具备任职与回避资格的真人经 L3 确认完成；2）**同源回避**：审查人/质检人不得与稿件作者、执行席或技术修复人同源或存在关联利益冲突；3）**否决只增不改**：已生效的一票否决（`vetoActive`）不因更换审查人而自动清除，须针对原阻塞点补证修订并重新独立审查；4）**跨项目撤证溯源**：核查证据撤回时，须同时排查直接引用（`citedEvidenceIds`）与间接引用（定位正文、审批理由、相关 L4 记忆），且确保不波及无依赖的独立稿。',
    roleKeys: ['role_a09', 'role_a04', 'role_a07', 'role_t01'],
    tags: ['独立审查', '质检', 'QA', '一票否决', '回避', '撤证溯源', '合规'],
    status: 'active',
    version: 1,
  },
  {
    id: 'platform:technical-minimal-fix-and-rollback',
    source: 'platform',
    enterpriseId: null,
    title: '技术修复最小变更、可核验前后证据与回退预案规范',
    category: 'methodology',
    summary: '规范 T01 可选技术岗准入门槛、最小改动修复纪律、兼容风险检查与可执行回退步骤。',
    content:
      '技术交付（T01）以可控风险解决问题为核心：1）**严格准入**：仅在企业启用技术插件且具备有效 `technical` 任职时受理稳定复现的产品缺陷，缺岗/停用保持 `awaiting_intake`；2）**最小变更**：优先修复根因本身，避免夹带无关重构或格式改动；3）**升级兼容检查**：凡涉及数据库结构、接口字段或异步任务格式，必须验证存量数据读取与在途任务恢复；4）**前后证据包与回退剧本**：修复草案须附复现步骤、根因说明、修复前后对比证据、回归验证结果及明确可执行的回退步骤（含触发阈值与预计恢复时间）；5）**禁止自检结案**：交付必须交 A09 独立质检与原用户复验。',
    roleKeys: ['role_t01', 'role_a09', 'role_a08'],
    tags: ['技术交付', '最小变更', '修复草案', '回退预案', '兼容性', '回归测试', '证据包'],
    status: 'active',
    version: 1,
  },
];

export const createKnowledgeDocSchema = z.object({
  title: z.string().trim().min(2, '请填写知识标题').max(120),
  category: z.enum(KNOWLEDGE_DOC_CATEGORIES).default('industry'),
  summary: z.string().trim().max(300).default(''),
  content: z.string().trim().min(8, '请填写至少 8 个字符的知识正文').max(12_000),
  roleKeys: z.array(z.enum(AI_ROLE_KEYS)).max(5).default([]),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
});

export const updateKnowledgeDocSchema = z.object({
  title: z.string().trim().min(2, '请填写知识标题').max(120).optional(),
  category: z.enum(KNOWLEDGE_DOC_CATEGORIES).optional(),
  summary: z.string().trim().max(300).optional(),
  content: z.string().trim().min(8, '请填写至少 8 个字符的知识正文').max(12_000).optional(),
  roleKeys: z.array(z.enum(AI_ROLE_KEYS)).max(5).optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(12).optional(),
  status: z.enum(KNOWLEDGE_DOC_STATUSES).optional(),
});

export const MEMORY_TIERS = ['core', 'archive'] as const;
export type MemoryTier = (typeof MEMORY_TIERS)[number];

export const MEMORY_EPISODE_SCOPES = ['group', 'dm_ai'] as const;
export type MemoryEpisodeScope = (typeof MEMORY_EPISODE_SCOPES)[number];

export const MEMORY_TIER_LIMITS = {
  maxCoreMemories: 20,
  maxCoreTotalChars: 1600,
  maxCoreSingleChars: 240,
  maxSearchChars: 6000,
  maxEpisodeTopicChars: 120,
  maxEpisodeSummaryChars: 1200,
} as const;

export interface MemoryTierCounts {
  coreCount: number;
  coreChars: number;
  archiveCount: number;
  totalCount: number;
}

export const updateMemorySchema = z.object({
  category: z.enum(MEMORY_CATEGORIES).optional(),
  roleKey: z.enum(AI_ROLE_KEYS).nullable().optional(),
  title: z.string().trim().min(2, '请填写经验标题').max(120).optional(),
  lessonText: z.string().trim().min(4, '请填写经验内容').max(3000).optional(),
  applicableScope: z.string().trim().max(300).optional(),
  counterExample: z.string().trim().max(500).optional(),
  linkedEvidenceIds: z.array(z.string().uuid()).max(20).optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  tier: z.enum(MEMORY_TIERS).optional(),
  supersedesId: z.string().uuid().nullable().optional(),
});

export const approveMemorySchema = z.object({
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  note: z.string().trim().max(300).optional(),
  tier: z.enum(MEMORY_TIERS).optional(),
  supersedesId: z.string().uuid().nullable().optional(),
});

export const setMemoryTierSchema = z.object({
  tier: z.enum(MEMORY_TIERS),
});

export const createMemoryEpisodeSchema = z.object({
  scope: z.enum(MEMORY_EPISODE_SCOPES),
  roomId: z.string().uuid().nullable().optional(),
  roleKey: z.enum(AI_ROLE_KEYS).nullable().optional(),
  sessionId: z.string().trim().max(200).nullable().optional(),
  topic: z.string().trim().min(2, '请填写话题标题').max(MEMORY_TIER_LIMITS.maxEpisodeTopicChars),
  summary: z.string().trim().min(4, '请填写情景摘要').max(MEMORY_TIER_LIMITS.maxEpisodeSummaryChars),
  coveredCount: z.number().int().min(0).max(10_000).optional(),
});

export const generateMemoryCandidatesSchema = z.object({
  maxCandidates: z.number().int().min(1).max(5).default(3),
});
