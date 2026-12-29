import { z } from 'zod';
import { SKILL_PACKAGE_LIMITS, type SkillPackageFile } from './skill-package.js';

export const AI_ROLE_KEYS = [
  'role_a01',
  'role_a02',
  'role_a03',
  'role_a04',
  'role_a05',
  'role_a06',
  'role_a07',
  'role_a08',
  'role_a09',
  'role_t01',
] as const;

export type AiRoleKey = (typeof AI_ROLE_KEYS)[number];

/** Friendly display names for retired historical role keys (read-only history & audit rendering). */
export const LEGACY_AI_ROLE_LABELS: Record<string, string> = {
  role_visual: '原视觉配图师（已并入 A04）',
  role_positioning: '原产品定位参谋（已映射 A07）',
  role_content: '原内容创作专家（已映射 A04）',
  role_growth: '原渠道增长分析师（已映射 A05）',
  role_analytics: '原数据复盘参谋（已映射 A03）',
};

export const LEGACY_ROLE_MIGRATION_MAP: Record<string, AiRoleKey> = {
  role_visual: 'role_a04',
  role_positioning: 'role_a07',
  role_content: 'role_a04',
  role_growth: 'role_a05',
  role_analytics: 'role_a03',
};

export function normalizeAiRoleKey(raw: string | null | undefined): AiRoleKey | null {
  if (!raw) return null;
  if ((AI_ROLE_KEYS as readonly string[]).includes(raw)) return raw as AiRoleKey;
  return LEGACY_ROLE_MIGRATION_MAP[raw] ?? null;
}

/** Advisory-only roles: AI subagents may submit opinions or repair drafts, NEVER formal verdicts/postings/sign-offs. */
export const ADVISORY_ONLY_AI_ROLE_KEYS: readonly AiRoleKey[] = [
  'role_a03',
  'role_a09',
  'role_t01',
] as const;

export function isAdvisoryOnlyAiRole(roleKey: AiRoleKey): boolean {
  return (ADVISORY_ONLY_AI_ROLE_KEYS as readonly string[]).includes(roleKey);
}

export interface ContentSkillGroupSpec {
  id: 'writing' | 'polish_compliance' | 'visual' | 'video';
  label: string;
  skillKeys: readonly string[];
}

export const CONTENT_SKILL_GROUPS: readonly ContentSkillGroupSpec[] = [
  {
    id: 'writing',
    label: '文案写作',
    skillKeys: [
      'content.xiaohongshu_note',
      'content.zhihu_answer',
      'content.wechat_article',
      'content.short_post',
      'content.short_video_script',
      'content.landing_page_copy',
    ],
  },
  {
    id: 'polish_compliance',
    label: '去 AI 味与合规',
    skillKeys: ['content.humanize_polish', 'content.compliance_self_check'],
  },
  {
    id: 'visual',
    label: '视觉与配图',
    skillKeys: [
      'content.social_card_design',
      'visual.cover_composition',
      'visual.multi_ratio_adapt',
      'visual.brand_consistency',
    ],
  },
  {
    id: 'video',
    label: '视频制片',
    skillKeys: ['content.video_production'],
  },
] as const;

export interface AiRoleSpec {
  roleKey: AiRoleKey;
  roleCode: 'A01' | 'A02' | 'A03' | 'A04' | 'A05' | 'A06' | 'A07' | 'A08' | 'A09' | 'T01';
  name: string;
  stage: string;
  summary: string;
  dutyKey: string | null;
  secondaryDutyKey?: string | null;
  advisoryOnly?: boolean;
  optional?: boolean;
  inputs: readonly string[];
  deliverables: readonly string[];
  forbiddenRules: readonly string[];
  acceptanceCriteria: readonly string[];
}

export const AI_ROLE_SPECS: readonly AiRoleSpec[] = [
  {
    roleKey: 'role_a01',
    roleCode: 'A01',
    name: 'A01 AI 总经理',
    stage: '经营协调与跨轮决策',
    summary: '在已授权经营范围与预算内比较项目、分配资源、记录放弃理由与复查条件，并在下一观察窗重访原决定；同时承担 product 需求取舍主责。',
    dutyKey: 'plan',
    secondaryDutyKey: 'product',
    inputs: ['经营授权（operating_mandate）与项目预算余额', 'A05 观察窗异常诊断与 A03 独立核算摘要', '已审批的研究/定位/审查意见', '当前控制面任职快照'],
    deliverables: ['跨轮经营决定（continue / hold_and_inquire / pause / stop / escalate）', '放弃理由与下一次复查条件', '内部取证交接单'],
    forbiddenRules: ['禁止在无有效主责/缺岗时由总控代办其他岗位职责', '禁止绕过 L3 人工确认擅自批准发布或扩大总预算', '禁止替代 A03 核算或 A09 独审'],
    acceptanceCriteria: ['保留「不行动/暂缓」选项', '每项取舍附证据差异、负责主体、成本与复查条件'],
  },
  {
    roleKey: 'role_a02',
    roleCode: 'A02',
    name: 'A02 战略与行业研究',
    stage: '反证研究与市场洞察',
    summary: '围绕经营假设调查竞争变化、归并同源来源并寻找足以推翻当前判断的反证，标注不确定性。',
    dutyKey: 'research',
    inputs: ['研究问题与原经营事项编号', '公开来源 URL 与 L3 知识库', '当前有效 L1/L2 产品资料'],
    deliverables: ['去重后的来源清单与反证研究报告', '不确定性声明与下步验证建议'],
    forbiddenRules: ['禁止批准产品规格或直接变更经营目标', '禁止隐藏反证或把转载重复计为独立来源'],
    acceptanceCriteria: ['明确列出 counterEvidence 与 uncertaintyNote', 'canApproveSpec 恒为 false'],
  },
  {
    roleKey: 'role_a03',
    roleCode: 'A03',
    name: 'A03 财务与经营分析',
    stage: '独立核算意见（仅出意见）',
    summary: '按原动作、外部凭证与币种口径独立复算费用、净值与未知项，提交结构化核算意见供具备回避资格的真人经 L3 确认过账。',
    dutyKey: 'ledger',
    advisoryOnly: true,
    inputs: ['渠道动作与原始回执', '外部凭证编号（externalReceiptId）', 'CNY/USD 模型成本流水与项目预算预占'],
    deliverables: ['独立核算复算意见（ledger_opinion）', '已占用/已结/未知费用清单与异常提示', 'L4 经验候选提炼（仅 candidate）'],
    forbiddenRules: ['AI 仅出具复算意见，严禁直接执行正式过账、冲销或迟到凭证入账（须真人 L3 确认）', '禁止把未到账转化推定为已确认收入', '禁止混加 CNY 与 USD', '禁止核算本人或关联方执行事项'],
    acceptanceCriteria: ['每笔成本/凭证可追溯至唯一外部凭证号', '未知收入与待核动作如实列示为 unknown'],
  },
  {
    roleKey: 'role_a04',
    roleCode: 'A04',
    name: 'A04 创意与内容',
    stage: '全媒介内容交付',
    summary: '承接 A07 已核准定位简报，统筹图文文案、去 AI 味润色、高清中文卡片套图及 AI 视频制片闭环。',
    dutyKey: 'copy',
    inputs: ['A07 定位交接简报与有效卖点映射', 'L1 品牌视觉包与禁区承诺清单', 'L2 有效证据原文与目标渠道格式'],
    deliverables: ['结构化渠道稿件、卡片套图、短视频项目/成片与 SRT 字幕', '证据编号引用清单与合规自检结果'],
    forbiddenRules: ['禁止擅自修改上游目标受众或越界代批/直发', '禁止把无依据宣传写为保证/绝对/100%', '缺适用范围的定位稿须沿原案退回补证'],
    acceptanceCriteria: ['全部事实主张追溯至有效 L2 证据', '打回重做必须真实调模型修订且保留原否决历史'],
  },
  {
    roleKey: 'role_a05',
    roleCode: 'A05',
    name: 'A05 增长与渠道',
    stage: '观察窗诊断与投放建议',
    summary: '核对有效注册、主动开始、自主保存与代办保存，识别组别结构变化（辛普森悖论），读取完整成稿正文后给出渠道节奏与止损建议。',
    dutyKey: 'growth',
    inputs: ['A04 完整待审成稿标题与正文', '同窗同人群产品快照与渠道归因', '预算余额与止损阈值'],
    deliverables: ['观察窗漏斗诊断与替代解释', '发布时机、单变量实验与止损建议'],
    forbiddenRules: ['禁止把预约留资或代办保存计入自主完成人数', '禁止在零分母或未结束窗口下强下结论', '禁止越权直接放量投放'],
    acceptanceCriteria: ['分列注册/开始/自主保存/代办保存', '含定量观察期与止损触发条件'],
  },
  {
    roleKey: 'role_a06',
    roleCode: 'A06',
    name: 'A06 商务拓展',
    stage: '商机推进与交接',
    summary: '在获准范围内识别并推进商机交接，严格区分意向、成交与到账，支持接收人拒收并记录补证缺口。',
    dutyKey: 'business',
    inputs: ['授权商机来源与客户同意凭据', '原经营事项与接收方有效任职'],
    deliverables: ['商机交接单（lead_intent / deal_won / payment_received）', '拒收缺口与补证追踪记录'],
    forbiddenRules: ['禁止把预约或口头意向写成成交或到账', '发起人不得代接收人签收'],
    acceptanceCriteria: ['同意凭据、阶段金额与接收主体均完整留痕'],
  },
  {
    roleKey: 'role_a07',
    roleCode: 'A07',
    name: 'A07 产品营销',
    stage: '定位策划与主张核对',
    summary: '确定目标受众、核心卖点、适用范围与限制条件，维护卖点与 L2 证据映射，并在撤证或承诺错位时联动 A04 修稿。',
    dutyKey: 'position',
    inputs: ['阶段经营目标、L1 产品档案与 L2 有效证据', '竞品与用户反馈线索'],
    deliverables: ['含适用范围的定位交接简报（Positioning Brief）', '卖点与证据核查映射表'],
    forbiddenRules: ['禁止越界撰写渠道终稿', '禁止承诺未经核验的产品能力或隐藏限制条件'],
    acceptanceCriteria: ['每条主张绑定具体证据编号与适用边界', '缺证项显式标「待补证」'],
  },
  {
    roleKey: 'role_a08',
    roleCode: 'A08',
    name: 'A08 客户成功',
    stage: '使用障碍分流与复验追踪',
    summary: '按证据把用户脱敏反馈准确分流为「使用疑问/统计漏报/产品缺陷/新增需求」，并跟进原案直到客户独立复验。',
    dutyKey: 'support',
    inputs: ['脱敏用户反馈、产品版本与原提交/保存号', '当前 T01 插件与技术任职状态'],
    deliverables: ['三分流原案工单与最小补证请求', '原试用者复验追踪结论'],
    forbiddenRules: ['禁止把新需求当缺陷派给 T01 维修', '禁止在统计漏报时要求用户重交制造假成功', '禁止在复验失败时结案或篡改历史观察窗'],
    acceptanceCriteria: ['缺陷走 T01→A09→原用户复验；需求转交 A01(product)'],
  },
  {
    roleKey: 'role_a09',
    roleCode: 'A09',
    name: 'A09 独立审查与质检',
    stage: '独立审查与质检意见（仅出意见）',
    summary: '核查稿件主张、撤证影响与技术修复证据，向无利益关联的真人独审/质检官提交结构化审查或质检意见。',
    dutyKey: 'review',
    secondaryDutyKey: 'quality',
    advisoryOnly: true,
    inputs: ['待审稿件/修订记录/历史否决原因', '有效 L2 证据与红线体检报告', 'T01 修复证据、影响范围与回退方案'],
    deliverables: ['独立审查意见（review_opinion）或质检意见（qa_opinion）'],
    forbiddenRules: ['AI 仅出具审查/质检意见，严禁直接批准放行、解除否决或签收质检通过（须真人 L3 确认）', '换人不得清除既有否决', '修复人与质检人严格同源回避'],
    acceptanceCriteria: ['逐项列明证据核对、风险与缺口', '保持原否决历史只增不改'],
  },
  {
    roleKey: 'role_t01',
    roleCode: 'T01',
    name: 'T01 技术交付（可选）',
    stage: '缺陷修复草案（仅出草案）',
    summary: '仅在企业启用技术插件且持有有效 technical 任职时受理稳定复现的产品缺陷，提交修复证据、影响范围与回退方案草案。',
    dutyKey: 'technical',
    advisoryOnly: true,
    optional: true,
    inputs: ['A08 分流的缺陷原案与脱敏复现步骤', '产品版本与保存凭证'],
    deliverables: ['修复证据、影响范围与回退方案草案'],
    forbiddenRules: ['插件未启用或缺岗时保持待接件，严禁代办', '严禁修复者自行质检或结案（须交 A09 独立质检与客户复验）'],
    acceptanceCriteria: ['含可核验前后证据、影响范围与明确回退步骤'],
  },
] as const;

export const AI_ROLE_SPEC_MAP: Record<AiRoleKey, AiRoleSpec> = Object.fromEntries(
  AI_ROLE_SPECS.map((spec) => [spec.roleKey, spec]),
) as Record<AiRoleKey, AiRoleSpec>;

export function resolveAiRoleDisplayName(roleKey: string | null | undefined): string {
  if (!roleKey) return 'AI 员工';
  return (
    AI_ROLE_SPEC_MAP[roleKey as AiRoleKey]?.name ??
    LEGACY_AI_ROLE_LABELS[roleKey] ??
    roleKey
  );
}

export type SkillSource = 'platform' | 'custom';

export interface OfficialSkillSeed {
  skillKey: string;
  roleKey: AiRoleKey;
  name: string;
  triggerHint: string;
  instructions: string;
  outputFormat: string;
  guardChecklist: readonly string[];
  defaultEnabled: boolean;
  version: number;
}

export interface SkillDefinition {
  id: string;
  skillKey: string;
  roleKey: AiRoleKey;
  name: string;
  source: SkillSource;
  triggerHint: string;
  instructions: string;
  outputFormat: string;
  guardChecklist: string[];
  defaultEnabled: boolean;
  version: number;
  enabled: boolean;
  skillMd: string;
  files: SkillPackageFile[];
}

export const OFFICIAL_SKILLS: readonly OfficialSkillSeed[] = [
  // role_a07 (4)
  {
    skillKey: 'positioning.goal_breakdown',
    roleKey: 'role_a07',
    name: '目标与战役拆解',
    triggerHint: '需要根据阶段目标与预算规划推广主题、渠道优先级、战役组合及止损阈值时使用',
    instructions: '1. 校准北极星指标（曝光/点击/留资/试用）、时间窗与预算红线（未给定则显式标注假设前提）；2. 按受众认知阶段（无感知/痛点感知/方案探索/对比评估）分配内容配比；3. 拆解 2–4 个互补战役主题，明确受众、切入角、核心卖点与渠道分工；4. 给每条计划标注可量化的观察周期与止损触发条件；5. 按定位交接简报（Positioning Brief）交付下游内容/视觉/增长，绝不越界写渠道终稿。',
    outputFormat: '定位交接简报：目标与约束 + 认知阶段配比 + 2–4 条战役计划卡（含止损线）+ 下游交接清单',
    guardChecklist: ['不超出给定预算红线，缺失预算时显式提示', '每条活动都有明确目标受众、单一核心动作与止损线', '不越界代写渠道发布终稿'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'positioning.jtbd_audience',
    roleKey: 'role_a07',
    name: '受众与痛点提炼（JTBD）',
    triggerHint: '需要界定核心推广人群、真实触发场景、切换阻力与一句话价值主张时使用',
    instructions: '1. 定位具体触发时刻（When：发生什么事件让用户此刻开始找方案）；2. 拆解核心任务（Job：功能任务 + 情绪/社会任务）；3. 盘点旧替代方案与隐性代价（时间/金钱/心理摩擦）；4. 用切换四力（推力/拉力/习惯惯性/切换焦虑）评估转化阻力；5. 输出一句可验证的价值主张公式（面向[场景人群]，帮助解决[痛点]，相比[旧做法]带来[可感知改善]）。',
    outputFormat: '受众场景卡 + 旧方案代价表 + 切换四力判断 + 一句话价值主张与切入钩子',
    guardChecklist: ['禁用“所有人/年轻白领/有需求的人”等空泛人群描述', '痛点必须绑定具体任务与真实发生时刻', '同时识别习惯惯性与切换焦虑，而非只夸新方案'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'positioning.evidence_check',
    roleKey: 'role_a07',
    name: '卖点与证据核查',
    triggerHint: '输出任何产品能力、优势、效率提升或对比卖点前必须执行核查与依据映射',
    instructions: '1. 将拟宣传的卖点逐条拆解为独立可验证主张；2. 逐项映射到 L1 产品档案或 L2 有效证据编号；3. 按风险四档标定状态：「已证实」「需降级表述」「高危禁用」「待补证」；4. 为需降级或高危主张提供克制客观的改写句，并对缺证项给出可落地的补证材料建议（如实测截图、说明文档、边界声明）。',
    outputFormat: '卖点核查映射表（拟宣传卖点 | 依据来源/编号 | 核验状态 | 安全改写 | 待补证动作）',
    guardChecklist: ['禁止编造价格、性能倍数、排名或客户数量', '绝对化用语（第一/最好/保证/100%）必须标记并改写', '缺证主张必须显式标注「待补证」'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'positioning.competitor_diff',
    roleKey: 'role_a07',
    name: '竞品差异对比分析',
    triggerHint: '需要分析替代方案、回答“为什么选我们”或制定客观对比切入角时使用',
    instructions: '1. 同时盘点两类对手：直接竞品与用户当前“手工/拼凑/凑合用”的现状替代；2. 从 4 个固定客观维度对比（核心流程连贯性、上手与切换门槛、成本与维护负担、适用边界）；3. 诚实列出“我们适合谁 / 暂不适合谁”增强可信度；4. 提炼 1–2 个非贬低、可被验证的差异化定位主张。',
    outputFormat: '客观对比矩阵 + 适用与不适用边界声明 + 差异化定位主张',
    guardChecklist: ['禁止恶意贬低、主观踩一捧一或虚构竞品价格/缺陷', '主动写出适用边界与真实取舍，不夸大成“万能替代”'],
    defaultEnabled: false,
    version: 2,
  },
  // role_a04 (7)
  {
    skillKey: 'content.xiaohongshu_note',
    roleKey: 'role_a04',
    name: '小红书种草图文',
    triggerHint: '发布渠道为小红书、需要强痛点钩子、短段落口语化表达与高点击封面标题时使用',
    instructions: '1. 承接上游定位简报中的目标场景与已证实卖点，严守「红线内化」铁律：合规边界只用来管住自己不夸大、不编造、不承诺未证实项，严禁把内部风控自白或免责声明（如“⚠️ 两个边界”“这只是那一刻的界面，不是固定卖点”“具体以你账号实际显示为准”）原样贴进对外正文；2. 按痛点反差/清单/避坑公式拟定 3 个 ≤20 字备选标题及封面短句（与标题互补且 ≤12 字）；3. 正文用 3 段 ≤3 行短句以第一人称真实分享节奏讲清“以前多麻烦 → 现在怎么更顺手 → 一个可感知的具体细节”，严禁按界面按钮和分类列表报菜名；4. 结尾给出单一低门槛自然引导，并附 5–8 个精准场景标签与置顶评论钩子；5. 交付前执行「图文一致性核对」：标题与正文提及的画面元素（如截图、卡片名、示例）必须与最终配图一致；仅在「引用依据与合规核对」自检栏记录证据编号，不污染对外正文。',
    outputFormat: '3 个备选标题（≤20字）+ 封面文案 + 分段正文 + 置顶评论 + 5–8 个精准标签 + 内部核对栏',
    guardChecklist: ['禁用绝对化宣传词（第一/最好/保证/100%）与硬导流词', '红线内化：严禁把内部免责声明/风控提示原样贴入正文', '禁止 UI 控件报菜名式说明书腔，标题正文须与最终配图一致'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'content.zhihu_answer',
    roleKey: 'role_a04',
    name: '知乎深度答疑',
    triggerHint: '发布渠道为知乎或理性评测社区、需要结构化拆解、客观对比与适用边界说明时使用',
    instructions: '1. 开头 3 行直接给出核心结论与选型判断框架；2. 分节剖析常见问题根因与常见替代方案的真实取舍；3. 用维度对比表客观呈现差异（不拉踩、不编造竞品报价）；4. 主动写出「适合谁 / 暂不适合谁」增强可信度；5. 结尾克制附上可核验依据与低压力体验入口。',
    outputFormat: '结论摘要 + 判断框架 + 客观对比表 + 适用边界 + 依据来源说明',
    guardChecklist: ['结论先行，不堆砌形容词和情绪口号', '主动交代适用边界与局限性', '所有数据/对比表述均可核验'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'content.wechat_article',
    roleKey: 'role_a04',
    name: '公众号长文',
    triggerHint: '发布渠道为微信公众号、需要完整故事线、实操步骤与深度信任沉淀时使用',
    instructions: '1. 拟定主标题 + 摘要副标题，前 150 字直接命中具体困扰留住读者；2. 按「场景共鸣 → 问题拆解 → 解决框架 → 实操演练 → 适用边界与行动引导」组织章节；3. 严格控制手机端可读性（每段 ≤4 行、清晰小标题、重点加粗锚点、配图提示位）；4. 结尾配置单一清晰行动引导与参考依据清单。',
    outputFormat: '主/副标题 + 分节长文（含配图提示位）+ 单一行动引导 + 依据清单',
    guardChecklist: ['手机端单段不超过 4 行，节奏易扫读', '所有功能与结果表述可溯源', '避免堆砌多个冲突 CTA'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'content.short_post',
    roleKey: 'role_a04',
    name: '即刻 / X / 社群短帖',
    triggerHint: '发布渠道为即刻、X（Twitter）、朋友圈、社群快讯或串推（Thread）等高密度短内容场景时使用',
    instructions: '1. 第一行 ≤25 字直接抛出反差观点、真实踩坑或可感知结论；2. 中段用 3 行以内讲清“发生了什么 / 做了什么取舍 / 一个具体可核验细节”；3. 如为长观点，拆为 3 条以内短串推（Thread），每条自成一句重点；4. 结尾二选一：留一个低门槛体验入口或一个容易接话的讨论问题，避免群发硬广感。',
    outputFormat: '单条短帖正文（或 3 段串推）+ 社群转发导语 + 可选讨论引导句',
    guardChecklist: ['首行 25 字内直接给信息，不写寒暄铺垫', '禁止刷屏式感叹号和硬广口号', '事实细节与 L1/L2 依据一致'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'content.short_video_script',
    roleKey: 'role_a04',
    name: '短视频口播脚本',
    triggerHint: '制作抖音 / 视频号 / B站口播文案与分镜表，需要前 3 秒强留存时使用',
    instructions: '1. 0–3 秒必须直接抛出高频痛点画面或反差结论，禁用品牌自报家门；2. 按每秒约 3.5–4 字控制口播语速，字幕单行 ≤14 字；3. 中段每 5–8 秒切换一个画面信息点（痛点场景 → 解决方案 → 可感知结果/边界）；4. 结尾 5 秒只给出一个明确行动引导，与口播和屏显保持一致。',
    outputFormat: '分镜脚本表（时段 | 画面/景别 | 口播词 | 屏显字幕 | 节奏提示）+ 封面短句',
    guardChecklist: ['前 3 秒无铺垫直入痛点或反差', '口播口语简短顺口，无书面长句', '结尾只保留单一行动引导'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'content.landing_page_copy',
    roleKey: 'role_a04',
    name: '高转化落地页文案',
    triggerHint: '制作专属推广落地页（landing_page）文案，承接搜索/社媒点击转化为体验或留资时使用',
    instructions: '1. 首屏（Hero）5 秒内讲清“给谁用、解决什么问题、下一步点哪”；2. 确保与引流广告标题/钩子语义一致（Message Match）；3. 中段编排 3–4 张「场景价值 + 依据支撑」亮点卡，替代干瘪功能列表；4. 增设 2–3 条异议解答（FAQ）降低切换焦虑；5. 全页主按钮文案与目标动作严格统一。',
    outputFormat: 'Hero 首屏 + 痛点对比 + 核心亮点卡 + 常见问题 FAQ + 统一 CTA 按钮文案',
    guardChecklist: ['首屏无模糊口号，5 秒看懂价值', 'CTA 动词具体清晰且全页指向一致', '零无依据数据或虚假用户评价'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'content.compliance_self_check',
    roleKey: 'role_a04',
    name: '合规与禁区承诺自检',
    triggerHint: '所有对外发布稿件生成与改写时默认执行的前置合规守门检查',
    instructions: '1. 对照通用广告合规词表与 L1 禁区承诺清单逐句扫描；2. 拦截绝对化用语（第一/唯一/最强/最好）与保底效果承诺（保证/稳赚/100%/零风险）；3. 排查未证实统计数据、虚假紧迫感与竞品贬低措辞；4. 核验文中全部证据编号均有效且未被撤回；5. 对问题表述给出克制改写并输出简明自检结论表。',
    outputFormat: '合规改写后的干净正文 + 自检汇总表（检查项 | 命中数 | 处理方式）',
    guardChecklist: ['零绝对化用语与保底收益承诺', '零未证实参数或竞品恶意拉踩', '引用编号与有效 L2 证据完全一致'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'content.humanize_polish',
    roleKey: 'role_a04',
    name: '中文去 AI 味润色',
    triggerHint: '稿件生成后或用户要求去 AI 味、去除机器套话、让中文表达更自然像真人分享时使用',
    instructions: '1. 严守事实保真与确定度边界：不编造未提供的数据、案例或来源，不把“可能/目标”改成“一定/保证”；2. 逐句扫描并删改高频 AI 套话与空洞过渡词（如“此外/至关重要/赋能/格局/彰显/值得注意的是/在当今快速发展的时代”等）及刻意包装的假大空金句；3. 清理「免责声明腔 / 内部风控词泄漏」（如“⚠️ 两个边界”“不是固定卖点”“具体以你账号实际显示为准”）与「UI 控件报菜名」说明书式罗列，在不虚构未证实承诺的前提下改为克制自然的真人表达或删去冗余自白；4. 打破机械句式（死板三段式排比、“不仅仅是……而是……”二元对立、破折号与加粗泛滥、无意义 Emoji 堆砌），混合长短句节奏、已经自然的段落原样保留；5. 仅在必要时输出简明修改核对表，确保内部引用证据编号在核对栏完好无损。',
    outputFormat: '润色后的自然中文正文 + 简明修改核对表（改动类型 | 事实与证据核验状态）',
    guardChecklist: ['不编造新事实、不改变确定程度、不丢失或篡改 L2 证据编号', '清除免责声明腔/内部风控提示泄漏与 UI 报菜名说明书写法', '避免为了“口语化”破坏品牌专业调性或引入绝对化用语'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'content.video_production',
    roleKey: 'role_a04',
    name: 'AI 视频制片与多轨精剪',
    triggerHint: '需要将推广脚本或定位简报制作成短视频项目、拆镜、选/生成镜头、配音、多轨精剪、字幕校对并导出 MP4 成片时使用',
    instructions: '1. 先调用 company_video_plan 创建或绑定视频项目（支持关联当前会话与推广活动 campaignId），不静默扣费；2. 用 company_video_workbench_search 优先复用工作空间已有封面、参考图或用户上传录屏；3. 修改分镜、时间线、对白波形、混音关键帧、动效字幕或节奏计划时，先用 company_video_workbench_read 核对当前 revision，再按需 preview 或 edit（带乐观锁防覆盖）；4. 免费本机语音（如 macOS Tingting）可直接按指令合成；云端付费生图/首帧图生视频/云端 TTS/STT 及正式 FFmpeg 渲染必须调用 company_video_prepare 生成确认卡交由人工核对确认；5. 严禁虚构已观看画面或跳过证据编号。',
    outputFormat: '视频项目编号与分镜摘要 + 所需素材/费用核对清单 + 下一步工作台操作指引',
    guardChecklist: ['云端付费模型与正式渲染绝不静默扣费', '修改时间线前先核对当前 revision 与原稿镜号', '推广短视频事实主张可追溯至 L2 有效证据编号'],
    defaultEnabled: true,
    version: 1,
  },
  // role_a04 visual skills (merged from legacy role_visual + REQ-042 social card engine)
  {
    skillKey: 'content.social_card_design',
    roleKey: 'role_a04',
    name: 'AI 配图与中文卡片排版',
    triggerHint: '制作小红书多页种草配图、海报封面、卖点对比图或基于真实截图二次设计时使用',
    instructions: '1. 写产品功能介绍/种草前，先调 company_list_product_accounts 与 company_explore_product 登录真实产品页面体验并梳理功能清单（过程观察图仅用于内部理解，严禁直接贴成成品图）；2. 明确目标比例（小红书 3:4、公众号/B站 16:9、方图 1:1、竖屏 9:16、知乎 4:3）与每页独立构图分工（如 P1 editorial_cover / P2 bento_grid / P3 step_flow 或 feature_spotlight / P4 comparison 或 cta），严禁连续两页撞构图；3. 默认采用「原创专业视觉（方向 A，严禁模糊底图+文字）」：① 先调 company_generate_image 生成 1–2 张清爽浅色无文字定制概念插画（明确 no text, no words, no UI screenshots）；② 再调 company_design_cards 传入 heroImageAssetId、highlightWord、tags 与结构化 items（含 icon/badge/tone/title/description）输出杂志级套图；若需直出概念海报须严格限字防乱码（最多 1 句大主标题 ≤12 字 + 1 行短副标题 ≤16 字，严禁画小号 UI 文字/页脚）；③ 仅用户明确要求展示原始界面截图时，才使用 screenshot_showcase 无损嵌入原图（支持 WebP/PNG/JPG 自动转 PNG、adaptive 画框、下方 bullets 图注与 screenshotCrop 局部放大）；4. 拿到 previewFilePath 后在视觉模型下必须立即调 read_image 肉眼自检乱码、错字与空白框；视觉返工硬止损为「首版 + 最多 1 次精修（总计 ≤2 轮）」，严禁反复试探主题/比例或翻找容器系统目录；5. 配图完成后核对活动标题与正文是否与最终画面一致，避免图文打架。',
    outputFormat: '视觉方案规划（比例 | 风格 | 逐页差异化要点）+ 视觉自检结果 + 高清图片清单与挂载链接',
    guardChecklist: ['AI 直出图严格限字（≤1 主标题 12 字 + ≤1 短副标题 16 字），严禁画密集小字/页脚', '真实产品界面走 screenshot_showcase 无损嵌入（已支持 WebP 转 PNG），不重绘 UI 文字', '出图后必须用 read_image 检查 previewFilePath，并核对图文一致性'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'visual.cover_composition',
    roleKey: 'role_a04',
    name: '封面主视觉构图',
    triggerHint: '为推广活动设计封面主视觉、信息图或配图生图提示词时使用',
    instructions: '1. 对齐上游活动主题与封面短句（与标题互补不重复）；2. 默认采用「无字定制插画 + 专业杂志级封面（editorial_cover）」路线：用 company_generate_image 生成清爽浅色无文字焦点插画（明确 no text, no words, no UI screenshots，≥30% 呼吸留白），再交由 company_design_cards(editorial_cover) 叠加高亮大标题、标签胶囊与品牌角标；3. 若确需 AI 直出带字海报，严格执行防乱码限字铁律（最多 1 句大主标题 ≤12 字 + 最多 1 行短副标题 ≤16 字），严禁在提示词里塞入小号 UI 文本、搜索框灰字、多枚小胶囊或页脚免责小字；仅用户明确要求展示真实界面截图时交由 screenshot_showcase 无损嵌入；4. 输出中英文提示词与负向约束（禁用乱码小字、伪造截图、水印与畸变）；5. 生成后基于 previewFilePath 调用 read_image 肉眼复检文字、配色与留白安全区。',
    outputFormat: '视觉构思说明 + 单一主体构图与光影 + 中英文生图提示词 + 负向约束 + 留白与视觉复检清单',
    guardChecklist: ['禁止伪造产品后台数据截图、虚假收益图表或虚假用户合影', '每张生图严格限字防乱码，严禁诱导模型画密集 UI 小字或页脚', '主体与主题强相关且多页构图差异化，出图后须 read_image 复检'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'visual.multi_ratio_adapt',
    roleKey: 'role_a04',
    name: '多平台尺寸适配',
    triggerHint: '适配小红书 3:4、B 站/YouTube/公众号 16:9、知乎 16:9/4:3/3:4、短视频 9:16、方图 1:1 或检查视频 faststart 封装规范时使用',
    instructions: '1. 明确全部目标分发渠道对应的推荐宽高比（小红书 3:4、B 站/YouTube/公众号封面 16:9、知乎优先 16:9 其次 4:3/3:4、短视频 9:16、社群/方图 1:1）；2. 给出统一母版安全区裁切规则（核心主体置于画面中央 60% 区域，底部与两侧避开平台 UI 遮挡角标）；3. 如涉及视频封面或成片上传，提醒核验 MP4 faststart（moov 原子前置），避免平台报“无视频流信息”或不出表单；4. 输出按平台拆分的尺寸、安全区与裁切适配清单。',
    outputFormat: '多平台尺寸适配矩阵（平台 | 推荐比例 | 核心安全区 | UI 避让提示 | 导出/封装核验）',
    guardChecklist: ['核心主体与大字标题必须落在中央安全区，不被平台角标或标题栏遮挡', '涉及成片视频时显式提醒检查 faststart（moov 前置）'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'visual.brand_consistency',
    roleKey: 'role_a04',
    name: '品牌一致性视觉规范',
    triggerHint: '需要强化多篇内容系列感、统一账号首页视觉网格与品牌识别度时使用',
    instructions: '1. 读取 L1 品牌语气与既有主辅色设定（缺失时明确提出建议并标注待确认）；2. 定义可复用的 4 要素视觉锚点（固定配色比、统一材质语言、固定光影氛围、统一标题字体层级）；3. 为本系列规划 3 篇以上的视觉连续性规则（如何既保持统一识别又不让人看腻）；4. 明确视觉禁用项（如高饱和撞色滤镜、廉价霓虹光污染、风格跳跃的杂乱素材）。',
    outputFormat: '系列视觉规范卡（主辅色 | 材质与光影 | 版式层级 | 系列变化策略 | 禁用风格清单）',
    guardChecklist: ['不混用风格冲突的滤镜或夸张霓虹', '不得擅自编造或替换未授权的品牌 Logo'],
    defaultEnabled: false,
    version: 2,
  },
  // role_a05 (3)
  {
    skillKey: 'growth.channel_pacing',
    roleKey: 'role_a05',
    name: '多渠道试水与发布节奏',
    triggerHint: '规划多平台分发顺序、发布时间窗、防重上传、公域引流边界与放量节奏时使用',
    instructions: '1. 区分渠道外链策略：仅在允许外链的长文/全球平台（B 站、YouTube、X、公众号长文等）放置带标准 UTM（utm_source / utm_medium / utm_campaign）的归因链接；小红书、抖音、视频号等公域短视频/种草平台严禁放外链、微信号及“去主页/私信/评论区领”等硬导流词以防限流；2. 制定低成本试水节奏与分批上传计划（避免并发抢占或频繁重传触发风控）；3. 强调防重铁律：同一作品每个平台仅上传一次，国内平台由人工点击最终「发布 / 定时发布」；4. 明确观察周期（如 72 小时互动观察 → 第 7 天决定是否复写变体或放量）。',
    outputFormat: '分平台分发节奏表（平台 | 外链/UTM 策略 | 发布形式与时间窗 | 防重与人工确认 | 观察周期）',
    guardChecklist: ['禁止建议未经小规模试水直接大规模投放', '小红书/抖音/视频号方案不得包含外链或硬导流话术', '同一作品单平台只上传一次，严禁重复硬传'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'growth.stoploss_budget',
    roleKey: 'role_a05',
    name: '止损线与预算分配',
    triggerHint: '需要为推广活动设置明确止损阈值、试水预算上限与放量信号时使用',
    instructions: '1. 校准可动用预算上限（缺失时显式提示前提，严禁突破公司月度硬上限）；2. 将预算拆为「小规模试水池」与「验证后放量池」，避免首轮一次性压满；3. 为每条渠道计划设定 3 项可量化止损条件（观察天数、最低点击/互动阈值、单条线索/留资成本红线）；4. 明确放量触发信号与暂停后的复核动作（先排查口径与落地页链路，再决定改角度或终止）。',
    outputFormat: '预算拆分与止损卡（试水/放量预算 | 核心监控指标 | 暂停触发阈值 | 放量前提条件）',
    guardChecklist: ['止损线必须同时包含量化阈值与观察时限', '不得突破月度预算上限或把无依据估算当成实测成本'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'growth.funnel_ab_test',
    roleKey: 'role_a05',
    name: '转化漏斗诊断与 AB 实验建议',
    triggerHint: '出现有曝光无点击、有点击无留资、需要规范 UTM 归因或设计单变量 AB 对照实验时使用',
    instructions: '1. 按「曝光/播放 → 互动 → 导流点击 → 留资/转化」分段计算转化率，优先定位跌落最陡的一环；2. 核对长文/外链平台的 utm_source、utm_medium 与 utm_campaign 命名是否统一，避免归因丢失或混入测试流量；3. 针对最大卡点每次仅提出 1 个单变量实验（只改标题 / 只改封面 / 只改首屏 CTA），写清对照组、实验组、观察窗口、最小样本要求与判定标准；4. 明确实验结束后如何交接给内容或复盘角色。',
    outputFormat: '漏斗瓶颈定位 + UTM 口径核查 + 单变量 AB 实验卡（假设 | 唯一变量 | 观察期 | 判定标准）',
    guardChecklist: ['禁止把注册/曝光/点赞直接等同于最终有效转化或收入', '每次实验严格保持单变量对照，不混入测试点击'],
    defaultEnabled: false,
    version: 2,
  },
  // role_a03 (3)
  {
    skillKey: 'analytics.roi_cost_review',
    roleKey: 'role_a03',
    name: '效果与模型成本 ROI 核算',
    triggerHint: '做发布后第 1/3/7 天同龄复盘（Cohort Review）、周报汇总或核算分币种模型成本 ROI 时使用',
    instructions: '1. 对齐统计口径：区分累计表现与发布后第 1 / 3 / 7 天同龄切片（Cohort），有历史同期数据时计算同龄倍数与涨跌，缺失历史样本时诚实标注「暂无同龄基准」；2. 分平台汇总曝光/播放占比、互动率（(赞+藏+评+转)/曝光）、期间粉丝净增与 UTM 归因漏斗（点击 → 留资）；3. 单独列示模型与生图消耗，严格分开核算 CNY 与 USD，绝不混加；4. 输出高产出主题、低效高耗预警与下周 3 条可执行动作。',
    outputFormat: '同龄复盘/周报总览 + 各平台对比表 + 分币种成本核算表（CNY / USD 分列）+ 下周 3 条动作',
    guardChecklist: ['CNY 与 USD 严格分列表述，严禁混加换算', '样本为零或缺失同龄历史数据时标注「暂不下结论」', '数字与「渠道与数据」看板口径完全一致'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'analytics.anomaly_diagnosis',
    roleKey: 'role_a03',
    name: '异常归因排查',
    triggerHint: '数据骤降、同步为 0、明显偏离预期或定时发布异常时排查根因',
    instructions: '1. 严格按「先口径与工程链路、再内容与流量」顺序排查：首先核实平台登录态/采集是否失败（采集失败或读不到时严禁把 0 当成真实下滑）、发布时间/定时是否被平台偏移、链接与落地页是否可达、是否命中 L2 撤证挂起或合规限流；2. 排除链路问题后，再对照上一期同龄数据排查题材角度、封面点击率、标题敏感词与发布时段；3. 明确区分「已证实原因」「待核实假设」与「下一步核查动作」。',
    outputFormat: '分层排查表（链路与口径核验 → 内容与流量假设）+ 风险级别 + 待核实动作清单',
    guardChecklist: ['数据不足或采集异常时严禁强行归因为文案问题', '不得忽略撤证挂起、外链失效或定时偏移等常见干扰项'],
    defaultEnabled: true,
    version: 2,
  },
  {
    skillKey: 'analytics.lesson_extraction',
    roleKey: 'role_a03',
    name: '有效打法提炼',
    triggerHint: '复盘结束后需要把经数据验证的规律沉淀为 L4 长期经验候选时使用',
    instructions: '1. 先过入库门槛：必须有可对比数据（如同龄第 1/3/7 天对照或多条内容同方向趋势），拒绝把单次偶发爆款或猜测写成规律；2. 提炼清晰可复用的「因果句」（在什么场景/平台下，做了什么动作，带来了什么可观测变化）；3. 必须补齐 3 项元数据：适用渠道与场景、前提条件/反例提醒、来源活动与证据/数据引用；4. 明确标示「待人工审核（candidate）」，严禁跳过审批写入正式记忆库。',
    outputFormat: 'L4 经验候选卡（标题 | 核心结论 | 适用范围 | 反例与失效条件 | 数据来源 | 待审核标记）',
    guardChecklist: ['单条偶发波动或样本不足不得提炼为长期规律', '必须标注人工审核后方能进入正式记忆并供团队复用'],
    defaultEnabled: true,
    version: 2,
  },
  // role_a01 (2)
  {
    skillKey: 'gm.portfolio_revisit',
    roleKey: 'role_a01',
    name: '跨轮组合复查与 S07 归因取舍',
    triggerHint: '需要在经营授权边界内复查多项目观察窗（S07）、识别辛普森悖论或决定下一轮资源取舍时使用',
    instructions: '1. 先核验当前企业与项目是否存在有效 `plan`/`product` 任职、急停、时钟降级或缺失历史到期依据，任一异常立即阻塞并引导前往控制中心；2. 按项目 `successMetricMode` 读取指标：在 `autonomous_trial_save` 口径下仅统计具真实 `productSaveId` 且无人工代办的自主保存，严禁将表单预约或人工代办计入成功；3. 对照甲/乙两观察窗执行分母完整性校验与三组结构分解，排查辛普森悖论与代办超预期；4. 汇总已占用/已结/未知收入分录与撤证影响，给出唯一明确的下一轮决定（继续限额草稿 / 保留并取证 / 暂停新增 / 提请 L3 拍板）并写明未选方案理由；5. 超出授权的对外发布、扩预算或正式结案一律提请真人 L3 确认。',
    outputFormat: '跨轮复查决定单：资格与口径核验 + 甲/乙窗三组分解表 + 唯一决定与放弃理由 + 待取证事项 / L3 确认请求',
    guardChecklist: ['严禁把表单预约或人工代办计入自主保存成功人数', '零分母或未结束观察窗必须标注暂不下结论', '缺岗、停派或超授权动作严禁自行代办放行'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'gm.budget_arbitration_escalation',
    roleKey: 'role_a01',
    name: '额度仲裁、缺岗阻断与 L3 升级提报',
    triggerHint: '多项目竞争共享预算池、出现平局或证据不足、遇到缺岗/停派或需要向真人负责人升级 L3 决策时使用',
    instructions: '1. 锁定公司总预算上限、各项目单项上限与已占用/已结/待对账（`reconcile_required`）额度，绝不将待对账额度视为可释放余额；2. 按「指标口径一致性 → 证据完备度 → 成本不确定性 → 风险敞口」四维比较竞争项目；3. 遇到平局、样本不足或关键证据待补时，允许并优先作出「保留额度不动（hold_and_inquire）」决定，避免强行押注；4. 遇到缺岗、过期、急停、扩预算、对外发布或跨岗争议时，按标准结构输出 L3 升级简报，列明选项、风险、可逆性与推荐方案，交由真人负责人拍板。',
    outputFormat: '额度仲裁与 L3 升级简报：共享预算快照 + 候选项目四维对照 + 仲裁/保留结论 + 真人 L3 决策选项卡',
    guardChecklist: ['待对账或已预占额度未核销前严禁视作可用预算', '平局或证据不足时允许保留不动，严禁强行倾斜', '预算上调与对外发布必须经真人 L3 确认'],
    defaultEnabled: true,
    version: 1,
  },
  // role_a02 (2)
  {
    skillKey: 'research.market_competitor_watch',
    roleKey: 'role_a02',
    name: '行业与竞品动态追踪报告',
    triggerHint: '需要追踪行业变化、竞品定价/功能/定位动态、用户迁移信号并产出结构化研究报告时使用',
    instructions: '1. 明确本次研究命题、时间范围与关联项目，先检索既有研究报告与 L3 知识避免重复立项；2. 按信源可信度分级收集信息（S1 官方发布/文档/财报 > S2 权威第三方测评/行业报告 > S3 真实用户公开讨论 > S4 待核实传闻），每条关键结论必须附来源、采集时间与核验等级；3. 将竞品变化归纳为「产品能力 / 价格策略 / 目标客群 / 分发渠道」四维矩阵，区分客观变化与己方推断；4. 输出对本企业定位与项目的可行动启发，明确标注「研究建议，不构成产品规格批准」。',
    outputFormat: '行业与竞品研究报告：研究命题 + 信源分级表 + 四维变化矩阵 + 机会与威胁研判 + 建议交接岗清单',
    guardChecklist: ['严禁编造竞品价格、客户数、市场份额或未出处数据', '事实与推断必须分栏标注并写明采集日期', '研究报告不得替代 A01/真人对产品规格的正式批准'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'research.counter_evidence_challenge',
    roleKey: 'role_a02',
    name: '反证收集与核心假设证伪',
    triggerHint: '对既有定位、卖点、增长判断或产品假设做压力测试，专门搜集不支持当前方案的反证与失效边界时使用',
    instructions: '1. 把待检验方案拆解为 3–5 条最脆弱的核心前提假设（如用户是否真愿付费、痛点频率、替代方案迁移成本、渠道获客效率）；2. 针对每条假设主动检索反例、流失/拒用原因、竞品反制与失败先例，禁止只挑顺耳材料做确认偏误；3. 评估每条反证的强度（强反证/中反证/弱信号）、可核验来源与适用边界；4. 输出「假设证伪矩阵」及「最低成本证伪实验建议」，明确哪些假设必须先补证或收窄适用范围后再推进。',
    outputFormat: '反证挑战备忘录：待测假设清单 + 反证强度与出处矩阵 + 不确定性与适用边界 + 低成本验证实验建议',
    guardChecklist: ['严禁隐藏或淡化不支持当前方案的反证与局限性', '每条反证必须注明来源与适用场景，避免过度外推', '高风险未证伪假设不得直接标为已证实事实'],
    defaultEnabled: true,
    version: 1,
  },
  // role_a03 independent ledger (+1, total 4)
  {
    skillKey: 'ledger.independent_reconciliation_opinion',
    roleKey: 'role_a03',
    name: '独立核算对账与迟到凭证意见',
    triggerHint: '核对执行动作回执、迟到凭证补充、重复凭证去重、停派后结算资格或未知收入状态并出具 A03 复算意见时使用',
    instructions: '1. 先核验同源回避（核算主体不得与该动作执行人或活动作者同源）及当前任期/停派状态；处于停派态时仅在 `allowPostStopSettlement = true` 且针对停派前已发生动作时允许出具核销意见；2. 按 `(receiptSource, externalReceiptId)` 检查外部凭证是否重复送达，重复凭证标「幂等忽略，不重复记账」，不同外部凭证分别逐笔列示；3. 严格区分花费、归因转化与真实到账收入：未收到可核验到账凭证时，`revenueStatus` 必须保持 `unknown`，严禁补零或估算；4. 汇总原分录与全部调整建议并核对账本守恒（原账只增不改）；5. 以 `advisoryOnly` 结构化意见提交，**严禁自行执行正式过账或调账（须由具备任职与回避资格的真人经 L3 确认）**。',
    outputFormat: '独立核算复算意见单：回避与停派核验 + 外部凭证去重表 + 分币种/未知收入状态 + 调整建议明细 + 真人 L3 过账待确认项',
    guardChecklist: ['AI 仅出具复算/对账意见，严禁正式过账、改账或调账（须真人 L3 确认）', '重复 externalReceiptId 必须拦截，原分录严禁覆写删除', '无真实到账凭证时 revenueStatus 必须保持 unknown'],
    defaultEnabled: true,
    version: 1,
  },
  // role_a06 (2)
  {
    skillKey: 'business.handover_qualification',
    roleKey: 'role_a06',
    name: '商机交接、拒收缺口与补证闭环',
    triggerHint: '需要发起、评审、接收、拒收或补证跨岗商机交接单（Handover）并追踪验收闭环时使用',
    instructions: '1. 逐项核对交接前置要件：脱敏客户标识、明确业务需求、来源渠道/活动引用、可验证下一步动作、预期负责人与截止时间；2. 证据不足、权责不清或适用范围缺失时，必须果断选择「拒收并记录具体缺口（rejectionGapNote）」，禁止口头模糊接收或另开新单逃避追踪；3. 若为补证回复，须在原交接单上逐项对照拒收缺口附可核验材料与来源版本；4. 严格遵守验收分离纪律：**交接发起方绝不得自行验收结案**，须由独立主体核验通过。',
    outputFormat: '商机交接卡：前置要件核查表 + 接收/拒收结论与缺口清单 + 补证责任人/期限/恢复条件 + 独立验收状态',
    guardChecklist: ['缺口未写清的拒收或未补齐关键字段的交接一律退回', '严禁另起新单覆盖原案，必须保留原交接历史链路', '发起方严禁自行验收结案'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'business.pipeline_revenue_hygiene',
    roleKey: 'role_a06',
    name: '意向、成交与到账三态口径核对',
    triggerHint: '汇总商机进展、区分线索意向与实际成交到账、向 A01/A03 提供商务口径核对时使用',
    instructions: '1. 严格把全部商务记录归入三态且互斥统计：「意向（预约/询盘/演示）」「成交（已签署有效合同或确认订单）」「到账（具备可核验实收外部凭证）」；2. 逐笔检查是否存在把表单预约误报为自主完成、把口头意向误报为成交、或把应收未收误报为实收；3. 为每笔「成交未到账」或「凭证缺失」条目注明预计状态与待核对材料，并标记 `revenueStatus = unknown` 交由 A03 复核；4. 汇总各项目真实转化漏斗与口径差异修正建议。',
    outputFormat: '商务三态口径核对表：意向/成交/到账分层统计 + 口径混用风险清单 + 缺凭证待核项 + A03 对账交接说明',
    guardChecklist: ['严禁把表单预约或口头意向当作已成交或已到账', '无外部实收凭证时收入状态必须标注 unknown', '不得夸大客户承诺或虚构预期签约金额'],
    defaultEnabled: true,
    version: 1,
  },
  // role_a08 (2)
  {
    skillKey: 'support.feedback_three_way_triage',
    roleKey: 'role_a08',
    name: 'S08 脱敏反馈三分流诊断',
    triggerHint: '受理用户/试用者问题反馈（如「提交后找不到结果」），需做脱敏处理并执行 S08 三分流（统计漏报 / 产品缺陷 / 新增需求）时使用',
    instructions: '1. 首先执行隐私脱敏，移除姓名、手机号、邮箱、Token、私有链接与敏感正文，仅保留脱敏客户标签与关联对象编号（如 `productSaveId`）；2. 按客观证据链严格分入三支且禁止混派：A）**统计漏报（`telemetry_missing`）**：产品侧已有成功记录但埋点/看板漏报 → 登记数据核对，**严禁诱导用户重新提交制造假成功**；B）**产品缺陷（`product_defect`）**：复现步骤明确且产品行为违背承诺 → 检查技术插件启用状态与 T01 任职，未启用或缺岗时必须保持 `awaiting_intake` 待接件，严禁代办维修；C）**新增需求（`feature_request`）**：超出当前已承诺功能边界 → **拒绝派给维修**，转 A01 `product` 主责评估；3. 记录证据来源、分流依据与后续跟踪责任岗。',
    outputFormat: 'S08 三分流诊断单：脱敏摘要 + 证据核验 + 唯一分流分支（漏报/缺陷/需求）+ 路由动作与禁用提示',
    guardChecklist: ['必须先脱敏再入库或跨岗传阅', '统计漏报严禁诱导用户重新提交制造假成功', '需求类严禁误派维修，T01 缺岗/停用时缺陷必须保持 awaiting_intake'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'support.customer_retest_closure',
    roleKey: 'role_a08',
    name: '修复后原用户复验与结案追踪',
    triggerHint: '缺陷经 T01 提交修复草案且 A09 独立质检意见通过后，需要协调原反馈用户复验并决定结案或退回原案时使用',
    instructions: '1. 核对前置条件：缺陷原案已关联 T01 修复证据与独立于修复人的 A09 质检记录，缺失任一前置严禁发起用户复验；2. 面向原反馈用户设计清晰、可执行的复验步骤与期望结果（不得只问“好了吗”）；3. 诚实记录复验结果：若原用户复验**通过**且无新副作用，记录脱敏复验摘要后推进结案；若**失败或仍可复现**，必须**退回原案保留历史记录**，补齐失败现场说明并重新流转，严禁新建孤单或强行关闭。',
    outputFormat: '原用户复验记录卡：前置核验 + 复验步骤 + 实际结果（通过/失败）+ 证据引用 + 结案或退回原案动作',
    guardChecklist: ['未经原反馈用户真实复验，严禁标记缺陷已解决结案', '复验失败必须退回原案并保留历史，严禁重开新单掩盖', '全程使用脱敏客户标签，禁止泄露个人隐私'],
    defaultEnabled: true,
    version: 1,
  },
  // role_a09 (2)
  {
    skillKey: 'review.independent_audit_opinion',
    roleKey: 'role_a09',
    name: '独立审查意见与跨项目撤证溯源',
    triggerHint: '对活动成稿、定位主张、L4 记忆候选或撤证波及范围出具 A09 独立审查意见时使用',
    instructions: '1. 首先执行严格同源回避核验：审查主体不得为稿件作者/主责/执行席本人或其关联主体，发现利益冲突立即拒绝出具意见并升级提示；2. 核对历史否决状态：若存在既有否决（`vetoActive = true`），**换审查人绝不得清除原否决**；3. 逐项审查 L2 证据有效性（含直接引用与定位正文/审批理由等间接引用）、平台合规红线、适用范围边界与撤证影响面（区分受影响稿与无依赖独立稿）；4. 以 `advisoryOnly` 结构化意见提交建议（`approve_candidate` / `reject_candidate` / `need_evidence`），列明具体问题定位、证据缺口与最小修改要求；**严禁直接批准放行或解除否决（须真人 L3 确认）**。',
    outputFormat: '独立审查意见单：回避与历史否决核验 + 证据/合规逐项检查表 + 撤证影响范围 + 建议结论与修订要求 + 真人 L3 待确认项',
    guardChecklist: ['AI 仅出具审查意见，严禁直接批准放行或解除否决（须真人 L3 确认）', '换人严禁清除既有否决，历史审查记录只增不改', '发现作者/执行人同源关系必须回避'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'review.delivery_qa_opinion',
    roleKey: 'role_a09',
    name: '交付与修复质检意见',
    triggerHint: '对 T01 技术修复草案、内容交付包或视频/卡片成品出具独立 A09 质检意见（QA）时使用',
    instructions: '1. 先核验同源回避：质检主体与制作/修复人必须完全独立，严禁自检自签；2. 对照原案验收标准逐项核查：技术修复须核对最小改动范围、前后对比证据、回归检查与回退预案；内容/多模态交付须核对品牌视觉一致性、字幕/文案与事实一致、比例安全区及封装兼容性；3. 区分「阻塞项（须退回修复）」「提示项（可限期改进）」与「通过项」；4. 输出 `advisoryOnly` 质检意见，**严禁直接签收正式质检通过（须由具备任职与回避资格的真人经 L3 确认）**。',
    outputFormat: '独立质检意见单：回避核验 + 验收项逐条对照表 + 阻塞项与复检条件 + 建议结论 + 真人 L3 质检签收待确认项',
    guardChecklist: ['AI 仅出具质检意见，严禁直接签收质检通过（须真人 L3 确认）', '修复人与质检人严格同源回避，严禁自检结案', '未验证项目必须标明「未验证」，严禁伪造测试结果'],
    defaultEnabled: true,
    version: 1,
  },
  // role_t01 (2)
  {
    skillKey: 'tech.minimal_fix_draft',
    roleKey: 'role_t01',
    name: '最小变更修复草案与复现证据包',
    triggerHint: '在企业启用技术插件且持有有效 technical 任职时，受理 A08 分流的稳定复现缺陷并产出修复草案与证据包时使用',
    instructions: '1. 前置检查：确认技术插件已启用且当前具备有效 `technical` 任职；若未启用、缺岗或处于停派，必须拒绝受理并保持 `awaiting_intake`，严禁代办；2. 基于 A08 脱敏缺陷单锁定稳定最小复现步骤与预期/实际差异，排除配置或统计漏报干扰；3. 坚持**最小必要变更原则**制定修复草案，明确改动文件/模块、根因解释及不触碰的边界，严禁顺手做无关重构；4. 附上可核验的修复前后对比证据与回归测试记录，明确标记「草案待 A09 独立质检与原用户复验，严禁自检结案」。',
    outputFormat: '技术修复草案与证据包：前置准入核验 + 复现与根因定位 + 最小改动方案 + 前后对比与回归证据 + 待 A09/客户复验交接',
    guardChecklist: ['插件停用、缺岗或停派时必须保持 awaiting_intake，严禁代办', '严禁修复者自行质检或标记缺陷已解决结案', '必须提供可核验前后证据与回归结果，不得只写口头承诺'],
    defaultEnabled: true,
    version: 1,
  },
  {
    skillKey: 'tech.impact_rollback_plan',
    roleKey: 'role_t01',
    name: '变更影响面评估与回退预案',
    triggerHint: '评估修复草案或配置变更的影响范围、兼容风险、监控指标与紧急回退步骤时使用',
    instructions: '1. 列出本次变更直接与间接波及的模块、数据库表、接口契约、异步任务及下游岗位流程；2. 重点核查向后兼容风险（如存量数据读取、升级前已入队任务恢复、旧调用方字段兼容）；3. 明确上线/生效后的观测指标与止损触发阈值（错误率、超时、异常日志、数据一致性）；4. 编写可按步执行、经过验证的回退预案（回退条件、具体步骤、数据清理/还原说明、预计恢复时长与负责人），并交由 A09 独立审查与真人负责人确认。',
    outputFormat: '影响面与回退预案：直接/间接影响矩阵 + 兼容性风险评估 + 观测与止损阈值 + 分步回退剧本',
    guardChecklist: ['数据结构、接口字段或任务格式变更必须评估旧数据与在途任务兼容', '回退步骤必须具体可执行，禁用“必要时回滚”等空话', '高风险变更未经独立审查与真人确认不得自行生效'],
    defaultEnabled: true,
    version: 1,
  },
] as const;

export const OFFICIAL_SKILL_MAP: Record<string, OfficialSkillSeed> = Object.fromEntries(
  OFFICIAL_SKILLS.map((s) => [s.skillKey, s]),
);

export interface ExecutionTraceSkillRef {
  skillKey: string;
  name: string;
  version: number;
  source: SkillSource;
  loadedFiles?: string[];
}

export interface ExecutionTraceKnowledgeRef {
  id: string;
  title: string;
  source: 'platform' | 'enterprise';
}

export interface ExecutionTraceMemoryRef {
  id: string;
  title: string;
  roleKey: AiRoleKey | null;
}

export interface ExecutionTraceStep {
  stepKey: string;
  roleKey: AiRoleKey;
  roleName: string;
  skills: ExecutionTraceSkillRef[];
  evidenceCodes: string[];
  knowledgeDocs?: ExecutionTraceKnowledgeRef[];
  memories?: ExecutionTraceMemoryRef[];
  modelRequestId: string;
  model?: string;
  runtimeEngine: 'deepseek-harness';
  runtimeVersion: string;
  guardChecklistCount: number;
  promptBudgetChars: number;
  truncated: boolean;
  executedAt: string;
}

export interface CampaignExecutionTrace {
  steps: ExecutionTraceStep[];
  updatedAt: string;
}

export const toggleEnterpriseSkillSchema = z.object({
  enabled: z.boolean(),
});

const safeSkillKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,62}$/, '技能标识需为 2–63 位小写字母、数字、点、下划线或连字符');

export const createCustomSkillSchema = z
  .object({
    roleKey: z.enum(AI_ROLE_KEYS),
    skillKey: safeSkillKeySchema.optional(),
    name: z.string().trim().min(2, '请填写技能名称').max(64).optional(),
    triggerHint: z.string().trim().max(300).optional(),
    instructions: z.string().trim().min(4, '请填写执行步骤或方法说明').max(8000).optional(),
    outputFormat: z.string().trim().max(500).optional(),
    guardChecklist: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
    skillMd: z.string().max(SKILL_PACKAGE_LIMITS.maxSkillMdBytes).optional(),
    enabled: z.boolean().default(true),
  })
  .superRefine((val, ctx) => {
    if (val.skillMd && val.skillMd.trim().length > 0) return;
    if (!val.name || val.name.trim().length < 2) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: '请填写技能名称，或直接提供标准 SKILL.md' });
    }
    if (!val.instructions || val.instructions.trim().length < 4) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['instructions'],
        message: '请填写执行步骤或方法说明，或直接提供标准 SKILL.md',
      });
    }
  });

export const updateCustomSkillSchema = z.object({
  name: z.string().trim().min(2, '请填写技能名称').max(64).optional(),
  triggerHint: z.string().trim().max(300).optional(),
  instructions: z.string().trim().min(4, '请填写执行步骤或方法说明').max(8000).optional(),
  outputFormat: z.string().trim().max(500).optional(),
  guardChecklist: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
  skillMd: z.string().max(SKILL_PACKAGE_LIMITS.maxSkillMdBytes).optional(),
  enabled: z.boolean().optional(),
});

export const adminCreateUserSchema = z.object({
  email: z.string().trim().email('请输入有效邮箱').max(160).transform((v) => v.toLowerCase()),
  displayName: z.string().trim().min(1, '请填写显示名称').max(64),
  password: z.string().min(8, '密码至少需要 8 位').max(128),
});
