import type { IndependentKind } from './domains.js';

export interface RoleCatalogEntry {
  code: string;
  name: string;
  defaultDuties: readonly string[];
  boundaryNote: string;
  optional?: boolean;
}

export interface DutyCatalogEntry {
  dutyKey: string;
  name: string;
  capability: string;
  requiredRight: string;
  independentKind: IndependentKind | null;
  outputSpec: string;
  acceptanceSpec: string;
}

/**
 * Default 9-role Airumo V5 template plus optional T01 technical repair plugin role.
 * Role codes only describe initial suggestions; authorization is ALWAYS resolved
 * from active control-plane bindings, never from role code alone.
 */
export const DEFAULT_ROLE_CATALOG: readonly RoleCatalogEntry[] = [
  { code: 'A01', name: 'AI 总经理', defaultDuties: ['plan', 'product'], boundaryNote: '在既定方向和预算内协调资源与产品取舍，重大方向由用户决定' },
  { code: 'A02', name: '战略与行业研究', defaultDuties: ['research'], boundaryNote: '机会评估、反证和来源归并，不批准规格' },
  { code: 'A03', name: '财务与经营分析', defaultDuties: ['ledger'], boundaryNote: '独立核算、成本与净价值复核，不得核算本人执行事项' },
  { code: 'A04', name: '创意与内容', defaultDuties: ['copy'], boundaryNote: '按获准主张产出内容，交付不附带发布许可' },
  { code: 'A05', name: '增长与渠道', defaultDuties: ['growth'], boundaryNote: '渠道分析与止损建议，投放须另核权限和预算' },
  { code: 'A06', name: '商务拓展', defaultDuties: ['business'], boundaryNote: '商机推进与交接，发起人不得代接' },
  { code: 'A07', name: '产品营销', defaultDuties: ['position'], boundaryNote: '定位、主张证据与市场反馈，不承诺未验证规格' },
  { code: 'A08', name: '客户成功', defaultDuties: ['support'], boundaryNote: '使用证据、问题分流与客户复验，不替接收人签收' },
  { code: 'A09', name: '独立审查', defaultDuties: ['review', 'quality'], boundaryNote: '与执行及利益关联方隔离，改派不解除否决' },
  { code: 'T01', name: '技术交付（可选）', defaultDuties: ['technical'], boundaryNote: '仅在启用技术插件后受理缺陷修复，不自检结案', optional: true },
] as const;

export const DEFAULT_DUTY_CATALOG: readonly DutyCatalogEntry[] = [
  { dutyKey: 'plan', name: '经营协调', capability: 'planning', requiredRight: 'coordinate', independentKind: null, outputSpec: '目标与资源计划', acceptanceSpec: '在时限和额度内形成最小必要团队' },
  { dutyKey: 'product', name: '产品取舍', capability: 'priority', requiredRight: 'decide', independentKind: null, outputSpec: '需求决定与重评条件', acceptanceSpec: '依据、优先级及反馈完整，超范围由用户决定' },
  { dutyKey: 'research', name: '行业研究', capability: 'research', requiredRight: 'analyse', independentKind: null, outputSpec: '机会与反证报告', acceptanceSpec: '标注原始来源和不确定性' },
  { dutyKey: 'ledger', name: '独立核算', capability: 'accounting', requiredRight: 'post', independentKind: 'ledger', outputSpec: '正式核算分录', acceptanceSpec: '原始凭据、单位及去重一致，不得自记收益' },
  { dutyKey: 'copy', name: '内容交付', capability: 'campaign.copy', requiredRight: 'campaign.copy', independentKind: null, outputSpec: '渠道文案与来源引用', acceptanceSpec: '仅引用有效获准主张与证据' },
  { dutyKey: 'growth', name: '渠道分析', capability: 'growth', requiredRight: 'analyse', independentKind: null, outputSpec: '增量与止损建议', acceptanceSpec: '按项目与渠道分列，区分示例与自填' },
  { dutyKey: 'business', name: '商务交接', capability: 'prospect', requiredRight: 'handover', independentKind: null, outputSpec: '商机交接依据', acceptanceSpec: '严格区分意向、成交与到账' },
  { dutyKey: 'position', name: '产品定位', capability: 'positioning', requiredRight: 'analyse', independentKind: null, outputSpec: '定位与主张证据', acceptanceSpec: '标明适用对象与限制条件' },
  { dutyKey: 'support', name: '客户问题分流', capability: 'triage', requiredRight: 'followup', independentKind: null, outputSpec: '脱敏原案与复验追踪', acceptanceSpec: '区分缺陷与需求，追踪客户复验' },
  { dutyKey: 'review', name: '独立审查', capability: 'audit', requiredRight: 'review', independentKind: 'review', outputSpec: '有据审核决定', acceptanceSpec: '执行者及关联方严格回避，否决保留' },
  { dutyKey: 'quality', name: '技术质量验证', capability: 'testing', requiredRight: 'verify', independentKind: 'quality', outputSpec: '独立复验结果', acceptanceSpec: '对照复现与回归材料，修复人回避' },
  { dutyKey: 'technical', name: '技术接件', capability: 'repair', requiredRight: 'repair', independentKind: null, outputSpec: '修复证据、影响与回退方案', acceptanceSpec: '须另经独立质检与客户复验' },
] as const;

export const TEMPLATE_LABELS: Record<'robot-marketing' | 'airumo-sandbox', { title: string; summary: string }> = {
  'robot-marketing': {
    title: '机器人营销公司',
    summary: '固定九岗协同团队与推广流程，预置 3 个机器人产品推广项目与初始人机主体。',
  },
  'airumo-sandbox': {
    title: 'Airumo V5 标准验收公司',
    summary: '1:1 复刻 Airumo V5 合成公司（3 项目、5 模拟渠道、17 主体），用于全链路治理回归。',
  },
};
