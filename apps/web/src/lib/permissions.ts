import type { EnterprisePermission, EnterpriseSummary } from '../api/client';

export const ALL_PERMISSIONS: readonly EnterprisePermission[] = [
  'product:edit',
  'campaign:create',
  'campaign:review',
  'channels:manage',
  'channels:view',
  'analytics:view',
  'budget:manage',
  'models:manage',
  'members:manage',
  'governance:stop',
] as const;

export const PERMISSION_CATALOG: ReadonlyArray<{
  key: EnterprisePermission;
  label: string;
  desc: string;
}> = [
  { key: 'product:edit', label: '产品与证据编辑', desc: '编辑产品档案、上传/撤回证据素材、换 Logo' },
  { key: 'campaign:create', label: '写稿与配图', desc: '创建活动、AI 选题/写稿/改写/生图、回填数据' },
  { key: 'campaign:review', label: '审稿与发布', desc: '审核通过/驳回、发布公开落地页' },
  { key: 'channels:manage', label: '渠道账号与采集管理', desc: '绑定小红书/抖音/X/B站/公众号账号、导入数据与同步' },
  { key: 'channels:view', label: '查看渠道采集数据', desc: '查看各创作者平台采集到的粉丝、阅读、互动与点击数据' },
  { key: 'analytics:view', label: '查看复盘与成本', desc: '查看推广效果、模型用量成本与导出 CSV' },
  { key: 'budget:manage', label: '公司预算管理', desc: '设置月度 CNY/USD 预算上限与项目预算' },
  { key: 'models:manage', label: '公司模型池管理', desc: '添加/编辑/停用本公司模型与密钥，配置 6 用途默认路由' },
  { key: 'members:manage', label: '成员与权限管理', desc: '邀请/移出成员、调权、开关双人复核' },
  { key: 'governance:stop', label: '紧急停派与审计', desc: '紧急停派/接管、管理高级风控与审计' },
];

export const PERMISSION_LABELS: Record<EnterprisePermission, string> = Object.fromEntries(
  PERMISSION_CATALOG.map((p) => [p.key, p.label]),
) as Record<EnterprisePermission, string>;

export const PERMISSION_PRESETS: ReadonlyArray<{
  key: string;
  label: string;
  permissions: readonly EnterprisePermission[];
}> = [
  { key: 'admin', label: '管理员', permissions: [...ALL_PERMISSIONS] },
  {
    key: 'operator',
    label: '运营成员',
    permissions: ['product:edit', 'campaign:create', 'channels:view', 'analytics:view'],
  },
  {
    key: 'reviewer',
    label: '审稿把关',
    permissions: ['campaign:review', 'channels:view', 'analytics:view'],
  },
  {
    key: 'channel_ops',
    label: '渠道运营',
    permissions: ['channels:manage', 'channels:view', 'analytics:view'],
  },
  {
    key: 'finance_readonly',
    label: '财务 / 只读',
    permissions: ['channels:view', 'analytics:view'],
  },
];

export function hasPermission(enterprise: EnterpriseSummary, perm: EnterprisePermission): boolean {
  if (enterprise.role === 'owner') return true;
  if (Array.isArray(enterprise.permissions)) {
    return enterprise.permissions.includes(perm);
  }
  if (enterprise.role === 'admin') return true;
  return ['product:edit', 'campaign:create', 'channels:view', 'analytics:view'].includes(perm);
}

export function hasAnyPermission(
  enterprise: EnterpriseSummary,
  perms: readonly EnterprisePermission[],
): boolean {
  return perms.some((perm) => hasPermission(enterprise, perm));
}

export interface VisibleCompanySections {
  overview: boolean;
  product: boolean;
  campaigns: boolean;
  spaces: boolean;
  analytics: boolean;
  governanceHub: boolean;
}

/**
 * Computes which company workspace navigation sections are visible for the active member's real permissions.
 * Server-side permission checks remain the authoritative security boundary.
 */
export function getVisibleCompanySections(enterprise: EnterpriseSummary): VisibleCompanySections {
  return {
    overview: true,
    product: hasAnyPermission(enterprise, ['product:edit', 'campaign:create', 'campaign:review']),
    campaigns: hasAnyPermission(enterprise, ['campaign:create', 'campaign:review']),
    spaces: true,
    analytics: hasAnyPermission(enterprise, ['analytics:view', 'channels:view', 'channels:manage']),
    governanceHub: hasAnyPermission(enterprise, ['members:manage', 'budget:manage', 'governance:stop']),
  };
}

export function isSafeInternalRedirect(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  return trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\');
}
