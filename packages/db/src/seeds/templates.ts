import type { ActorKind, BindingRelation, EnterpriseTemplate } from '@dofwd-company/contracts';

export interface SeedProject {
  code: string;
  name: string;
  objective: string;
  budgetLimit: number;
  targetCount: number;
  channels: string[];
  successMetricMode: 'autonomous_trial_save' | 'lead_conversion';
}

export interface SeedActor {
  kind: ActorKind;
  subjectCode: string;
  displayName: string;
  principalKey: string;
  roles: string[];
  capabilities: string[];
  rights: string[];
  isCreator?: boolean;
}

export interface SeedDraftBinding {
  subjectCode: string;
  roleCode: string;
  dutyKey: string;
  relation: BindingRelation;
  projectScope: string;
}

export interface TemplateSeedSpec {
  companyBudgetLimit?: number;
  projects: SeedProject[];
  actors: SeedActor[];
  draftBindings: SeedDraftBinding[];
}

/**
 * All suggested bindings from templates are ALWAYS inserted with status='draft'.
 * They never take effect until an authorized human previews conflicts and commits.
 */
export function buildTemplateSeed(
  template: EnterpriseTemplate,
  creatorDisplayName: string,
): TemplateSeedSpec {
  const ownerActor: SeedActor = {
    kind: 'human',
    subjectCode: 'owner',
    displayName: `${creatorDisplayName}（管理员）`,
    principalKey: 'human-owner',
    roles: [],
    capabilities: [],
    rights: ['manage', 'stop'],
    isCreator: true,
  };

  if (template === 'robot-marketing') {
    return {
      projects: [
        {
          code: 'embodied-launch',
          name: '核心产品首发推广',
          objective: '围绕核心卖点输出经证据核验的发布文案与落地页留资',
          budgetLimit: 12,
          targetCount: 3,
          channels: ['wechat', 'xiaohongshu', 'zhihu', 'landing'],
          successMetricMode: 'lead_conversion',
        },
        {
          code: 'inspection-leads',
          name: '行业客户线索增长',
          objective: '沉淀真实案例主张，面向目标行业收集试用与商机线索',
          budgetLimit: 10,
          targetCount: 2,
          channels: ['wechat', 'zhihu', 'email', 'landing'],
          successMetricMode: 'lead_conversion',
        },
        {
          code: 'dev-community',
          name: '内容与社区生态推广',
          objective: '通过深度内容与社区渠道持续扩大品牌影响与自然获客',
          budgetLimit: 8,
          targetCount: 2,
          channels: ['zhihu', 'community', 'landing'],
          successMetricMode: 'lead_conversion',
        },
      ],
      actors: [
        ownerActor,
        { kind: 'ai_agent', subjectCode: 'ai-gm', displayName: 'AI 总经理', principalKey: 'agent-gm', roles: ['A01'], capabilities: ['planning', 'priority'], rights: ['coordinate', 'decide'] },
        { kind: 'ai_agent', subjectCode: 'ai-researcher', displayName: '行业研究助手', principalKey: 'agent-research', roles: ['A02'], capabilities: ['research', 'priority'], rights: ['analyse', 'decide'] },
        { kind: 'human', subjectCode: 'finance-lead', displayName: '财务核算负责人', principalKey: 'human-finance', roles: ['A03'], capabilities: ['accounting'], rights: ['post'] },
        { kind: 'ai_agent', subjectCode: 'ai-writer-a', displayName: '内容创作助手 A', principalKey: 'agent-content', roles: ['A04'], capabilities: ['campaign.copy'], rights: ['campaign.copy'] },
        { kind: 'ai_agent', subjectCode: 'ai-writer-b', displayName: '内容创作助手 B', principalKey: 'agent-content-alt', roles: ['A04'], capabilities: ['campaign.copy'], rights: ['campaign.copy'] },
        { kind: 'ai_agent', subjectCode: 'ai-growth', displayName: '增长分析助手', principalKey: 'agent-growth', roles: ['A05'], capabilities: ['growth'], rights: ['analyse'] },
        { kind: 'ai_agent', subjectCode: 'ai-sales', displayName: '商务拓展助手', principalKey: 'agent-sales', roles: ['A06'], capabilities: ['prospect'], rights: ['handover'] },
        { kind: 'ai_agent', subjectCode: 'ai-marketer', displayName: '产品营销助手', principalKey: 'agent-marketer', roles: ['A07'], capabilities: ['positioning'], rights: ['analyse'] },
        { kind: 'ai_agent', subjectCode: 'ai-support', displayName: '客户成功助手', principalKey: 'agent-support', roles: ['A08'], capabilities: ['triage'], rights: ['followup'] },
        { kind: 'human', subjectCode: 'reviewer-a', displayName: '独立审查员甲', principalKey: 'human-reviewer-a', roles: ['A09'], capabilities: ['audit', 'testing'], rights: ['review', 'verify'] },
        { kind: 'human', subjectCode: 'reviewer-b', displayName: '独立审查员乙', principalKey: 'human-reviewer-b', roles: ['A09'], capabilities: ['audit', 'testing'], rights: ['review', 'verify'] },
        { kind: 'human', subjectCode: 'engineer-a', displayName: '技术接件人', principalKey: 'human-engineer', roles: ['T01'], capabilities: ['repair'], rights: ['repair'] },
      ],
      draftBindings: [
        { subjectCode: 'ai-gm', roleCode: 'A01', dutyKey: 'plan', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-gm', roleCode: 'A01', dutyKey: 'product', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-researcher', roleCode: 'A02', dutyKey: 'research', relation: 'lead', projectScope: '*' },
        { subjectCode: 'finance-lead', roleCode: 'A03', dutyKey: 'ledger', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-writer-a', roleCode: 'A04', dutyKey: 'copy', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-growth', roleCode: 'A05', dutyKey: 'growth', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-sales', roleCode: 'A06', dutyKey: 'business', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-marketer', roleCode: 'A07', dutyKey: 'position', relation: 'lead', projectScope: '*' },
        { subjectCode: 'ai-support', roleCode: 'A08', dutyKey: 'support', relation: 'lead', projectScope: '*' },
        { subjectCode: 'reviewer-a', roleCode: 'A09', dutyKey: 'review', relation: 'lead', projectScope: '*' },
        { subjectCode: 'reviewer-b', roleCode: 'A09', dutyKey: 'quality', relation: 'lead', projectScope: '*' },
      ],
    };
  }

  // 1:1 synthetic acceptance enterprise matching Airumo V5 bindings/pilot.json & bindings/company.json.
  return {
    companyBudgetLimit: 6,
    projects: [
      {
        code: 'launch',
        name: '首发推广',
        objective: '面向营销团队获取首个自主试用完成',
        budgetLimit: 2,
        targetCount: 2,
        channels: ['search', 'video'],
        successMetricMode: 'autonomous_trial_save',
      },
      {
        code: 'growth',
        name: '内容增长',
        objective: '通过内容与社群触达积累自主试用样本',
        budgetLimit: 2,
        targetCount: 2,
        channels: ['search', 'blog'],
        successMetricMode: 'autonomous_trial_save',
      },
      {
        code: 'trial',
        name: '试用激活',
        objective: '推动有效注册用户独立完成并保存首项成果',
        budgetLimit: 2,
        targetCount: 2,
        channels: ['social', 'email'],
        successMetricMode: 'autonomous_trial_save',
      },
    ],
    actors: [
      ownerActor,
      { kind: 'human', subjectCode: 'deputy', displayName: '协同管理员', principalKey: 'human-deputy', roles: [], capabilities: [], rights: ['manage', 'stop'] },
      { kind: 'ai_agent', subjectCode: 'planner', displayName: '经营协调员', principalKey: 'sim-planner', roles: ['A01'], capabilities: ['planning', 'priority'], rights: ['coordinate', 'decide'] },
      { kind: 'ai_agent', subjectCode: 'researcher', displayName: '研究员', principalKey: 'sim-researcher', roles: ['A02'], capabilities: ['research', 'priority'], rights: ['analyse', 'decide'] },
      { kind: 'human', subjectCode: 'accountant', displayName: '核算员', principalKey: 'sim-accountant', roles: ['A03'], capabilities: ['accounting'], rights: ['post'] },
      { kind: 'human', subjectCode: 'auditor', displayName: '替补核算员', principalKey: 'sim-auditor', roles: ['A03'], capabilities: ['accounting'], rights: ['post'] },
      { kind: 'ai_agent', subjectCode: 'editor', displayName: '创作员甲', principalKey: 'sim-editor', roles: ['A04'], capabilities: ['campaign.copy'], rights: ['campaign.copy', 'simulate'] },
      { kind: 'ai_agent', subjectCode: 'alternate', displayName: '创作员乙', principalKey: 'sim-alternate', roles: ['A04'], capabilities: ['campaign.copy'], rights: ['campaign.copy', 'simulate'] },
      { kind: 'ai_agent', subjectCode: 'growth', displayName: '渠道分析员', principalKey: 'sim-growth', roles: ['A05'], capabilities: ['growth'], rights: ['analyse'] },
      { kind: 'ai_agent', subjectCode: 'sales', displayName: '商务专员', principalKey: 'sim-sales', roles: ['A06'], capabilities: ['prospect'], rights: ['handover'] },
      { kind: 'ai_agent', subjectCode: 'marketer', displayName: '产品营销员', principalKey: 'sim-marketer', roles: ['A07'], capabilities: ['positioning'], rights: ['analyse'] },
      { kind: 'ai_agent', subjectCode: 'support', displayName: '客户成功专员', principalKey: 'sim-support', roles: ['A08'], capabilities: ['triage'], rights: ['followup'] },
      { kind: 'human', subjectCode: 'reviewer', displayName: '审查员甲', principalKey: 'sim-reviewer', roles: ['A09'], capabilities: ['audit'], rights: ['review'] },
      { kind: 'human', subjectCode: 'inspector', displayName: '审查员乙', principalKey: 'sim-inspector', roles: ['A09'], capabilities: ['audit'], rights: ['review'] },
      { kind: 'human', subjectCode: 'tester', displayName: '独立质检员', principalKey: 'sim-tester', roles: ['A09'], capabilities: ['testing'], rights: ['verify'] },
      { kind: 'human', subjectCode: 'engineer', displayName: '技术接件人', principalKey: 'sim-engineer', roles: ['T01'], capabilities: ['repair'], rights: ['repair'] },
      { kind: 'human', subjectCode: 'observer', displayName: '观察员', principalKey: 'sim-observer', roles: [], capabilities: [], rights: [] },
    ],
    draftBindings: [
      { subjectCode: 'planner', roleCode: 'A01', dutyKey: 'plan', relation: 'lead', projectScope: '*' },
      { subjectCode: 'planner', roleCode: 'A01', dutyKey: 'product', relation: 'lead', projectScope: '*' },
      { subjectCode: 'researcher', roleCode: 'A02', dutyKey: 'research', relation: 'lead', projectScope: '*' },
      { subjectCode: 'accountant', roleCode: 'A03', dutyKey: 'ledger', relation: 'lead', projectScope: '*' },
      { subjectCode: 'editor', roleCode: 'A04', dutyKey: 'copy', relation: 'lead', projectScope: '*' },
      { subjectCode: 'growth', roleCode: 'A05', dutyKey: 'growth', relation: 'lead', projectScope: '*' },
      { subjectCode: 'sales', roleCode: 'A06', dutyKey: 'business', relation: 'lead', projectScope: '*' },
      { subjectCode: 'marketer', roleCode: 'A07', dutyKey: 'position', relation: 'lead', projectScope: '*' },
      { subjectCode: 'support', roleCode: 'A08', dutyKey: 'support', relation: 'lead', projectScope: '*' },
      { subjectCode: 'reviewer', roleCode: 'A09', dutyKey: 'review', relation: 'lead', projectScope: '*' },
      { subjectCode: 'tester', roleCode: 'A09', dutyKey: 'quality', relation: 'lead', projectScope: '*' },
    ],
  };
}
