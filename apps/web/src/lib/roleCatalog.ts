export interface RoleMeta {
  code: string;
  name: string;
  shortDesc: string;
  bg: string;
  fg: string;
}

export const ROLE_META: Record<string, RoleMeta> = {
  A01: { code: 'A01', name: 'AI 总经理', shortDesc: '目标、资源与项目协调', bg: 'rgba(124, 92, 230, 0.16)', fg: 'light-dark(#5340a8, #c4b5fd)' },
  A02: { code: 'A02', name: '战略与行业研究', shortDesc: '机会评估、反证与来源归并', bg: 'rgba(14, 165, 233, 0.16)', fg: 'light-dark(#0369a1, #7dd3fc)' },
  A03: { code: 'A03', name: '财务与经营分析', shortDesc: '独立核算、成本与净价值复核', bg: 'rgba(16, 185, 129, 0.16)', fg: 'light-dark(#047857, #6ee7b7)' },
  A04: { code: 'A04', name: '创意与内容', shortDesc: '多渠道内容创作与交付', bg: 'rgba(245, 158, 11, 0.18)', fg: 'light-dark(#b45309, #fcd34d)' },
  A05: { code: 'A05', name: '增长与渠道', shortDesc: '渠道增量分析与止损建议', bg: 'rgba(20, 184, 166, 0.16)', fg: 'light-dark(#0f766e, #5eead4)' },
  A06: { code: 'A06', name: '商务拓展', shortDesc: '商机推进与商务交接', bg: 'rgba(59, 130, 246, 0.16)', fg: 'light-dark(#1d4ed8, #93c5fd)' },
  A07: { code: 'A07', name: '产品营销', shortDesc: '定位、卖点主张与证据核对', bg: 'rgba(236, 72, 153, 0.16)', fg: 'light-dark(#be185d, #f9a8d4)' },
  A08: { code: 'A08', name: '客户成功', shortDesc: '问题分流、反馈与客户复验', bg: 'rgba(132, 204, 22, 0.18)', fg: 'light-dark(#4d7c0f, #bef264)' },
  A09: { code: 'A09', name: '独立审查', shortDesc: '独立审校、质检与否决把关', bg: 'rgba(239, 68, 68, 0.14)', fg: 'light-dark(#b91c1c, #fca5a5)' },
  T01: { code: 'T01', name: '技术交付', shortDesc: '可选插件：缺陷修复与回退方案', bg: 'rgba(100, 116, 139, 0.16)', fg: 'light-dark(#334155, #cbd5e1)' },
};

export const ROLE_ORDER = ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'T01'] as const;

export const DUTY_SHORT_DESC: Record<string, string> = {
  plan: '目标拆解、资源与项目协调',
  product: '需求取舍、优先级与重评条件',
  research: '机会评估、反证与来源归并',
  ledger: '独立核算、成本与净价值复核',
  copy: '多渠道内容创作与证据引用',
  growth: '渠道增量诊断与止损建议',
  business: '商机推进与跨岗交接',
  position: '产品定位与核心卖点核对',
  support: '问题分流与客户复验追踪',
  review: '独立审校、否决与有据复审',
  quality: '缺陷独立质检与回归验证',
  technical: '可选插件：修复与回退方案',
};

export const DUTY_ROLE_MAP: Record<string, string> = {
  plan: 'A01',
  product: 'A01',
  research: 'A02',
  ledger: 'A03',
  copy: 'A04',
  growth: 'A05',
  business: 'A06',
  position: 'A07',
  support: 'A08',
  review: 'A09',
  quality: 'A09',
  technical: 'T01',
};

export const TEMPLATE_INFO: Record<string, { title: string; badge: string; summary: string; tone: '' | 'teal' | 'amber' }> = {
  'robot-marketing': {
    title: 'AI 营销推广公司',
    badge: '营销与推广',
    summary: '内置 5 位标配 AI 员工团队，覆盖产品定位、内容创作、视觉配图、渠道投放建议与数据成本复盘全闭环。',
    tone: 'teal',
  },
  // Retained strictly for displaying legacy acceptance records; hidden from user creation flows.
  'airumo-sandbox': {
    title: 'AI 营销推广公司（验收空间）',
    badge: '验收',
    summary: '内部治理回归验收空间，不向普通创办流程开放。',
    tone: '',
  },
};

export function generateCompanySlug(name: string, template: 'robot-marketing' | 'airumo-sandbox'): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (ascii.length >= 3) {
    return ascii;
  }
  const prefix = template === 'airumo-sandbox' ? 'airumo' : 'mkt';
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}-${rand}`;
}

export const BINDING_STATUS_META: Record<string, { label: string; cls: string }> = {
  draft: { label: '待确认草案', cls: 'badge-draft' },
  scheduled: { label: '预约生效', cls: 'badge-brand' },
  active: { label: '已生效', cls: 'badge-active' },
  revoked: { label: '已撤销', cls: 'badge-danger' },
  expired: { label: '已过期', cls: 'badge-muted' },
};

export function sortDutiesByRole<T extends { dutyKey: string }>(items: T[]): T[] {
  const order = new Map<string, number>([
    ['plan', 1],
    ['product', 2],
    ['research', 3],
    ['ledger', 4],
    ['copy', 5],
    ['growth', 6],
    ['business', 7],
    ['position', 8],
    ['support', 9],
    ['review', 10],
    ['quality', 11],
    ['technical', 12],
  ]);
  return [...items].sort((a, b) => (order.get(a.dutyKey) ?? 99) - (order.get(b.dutyKey) ?? 99));
}
