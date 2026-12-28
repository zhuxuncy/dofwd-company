import {
  ENTERPRISE_PERMISSIONS,
  type EnterprisePermission,
  type MembershipRole,
} from './domains.js';

export interface PermissionMeta {
  key: EnterprisePermission;
  label: string;
  description: string;
}

export const ENTERPRISE_PERMISSION_CATALOG: readonly PermissionMeta[] = [
  { key: 'product:edit', label: '产品与证据编辑', description: '编辑产品档案、上传/撤回证据素材、更换公司 Logo' },
  { key: 'campaign:create', label: '写稿与配图', description: '创建活动、AI 选题/写稿/改写/生成配图、回填数据' },
  { key: 'campaign:review', label: '审稿与发布', description: '审核通过/驳回推广稿、发布公开落地页' },
  { key: 'channels:manage', label: '渠道账号与采集管理', description: '绑定小红书/抖音/X/B站/公众号账号、导入数据与配置同步' },
  { key: 'channels:view', label: '查看渠道采集数据', description: '查看各创作者平台采集到的粉丝、阅读、互动与点击数据' },
  { key: 'analytics:view', label: '查看复盘与成本', description: '查看推广效果、模型用量与活动成本、导出 CSV' },
  { key: 'budget:manage', label: '公司预算管理', description: '设置月度 CNY/USD 预算上限与推广项目预算' },
  { key: 'models:manage', label: '公司模型池管理', description: '添加/编辑/停用本公司模型与 API 密钥，配置 6 用途默认模型路由' },
  { key: 'members:manage', label: '成员与权限管理', description: '邀请/移出成员、调整权限、开关双人复核' },
  { key: 'governance:stop', label: '紧急停派与审计', description: '执行紧急停派/人工接管与查看审计记录' },
] as const;

export const PERMISSION_LABEL_MAP: Record<EnterprisePermission, string> = Object.fromEntries(
  ENTERPRISE_PERMISSION_CATALOG.map((item) => [item.key, item.label]),
) as Record<EnterprisePermission, string>;

export interface PermissionPreset {
  key: 'admin' | 'operator' | 'reviewer' | 'channel_ops' | 'finance_readonly';
  label: string;
  description: string;
  permissions: readonly EnterprisePermission[];
}

export const PERMISSION_PRESETS: readonly PermissionPreset[] = [
  {
    key: 'admin',
    label: '管理员',
    description: '拥有除转让负责人外的全部业务与协作权限',
    permissions: [...ENTERPRISE_PERMISSIONS],
  },
  {
    key: 'operator',
    label: '运营成员',
    description: '日常选题写稿、生成配图、编辑产品与查看复盘及渠道数据',
    permissions: ['product:edit', 'campaign:create', 'channels:view', 'analytics:view'],
  },
  {
    key: 'reviewer',
    label: '审稿把关',
    description: '负责审核内容合规与批准发布，可查看复盘与渠道数据',
    permissions: ['campaign:review', 'channels:view', 'analytics:view'],
  },
  {
    key: 'channel_ops',
    label: '渠道运营',
    description: '负责绑定小红书/抖音/X/B站/公众号账号并采集同步创作者数据',
    permissions: ['channels:manage', 'channels:view', 'analytics:view'],
  },
  {
    key: 'finance_readonly',
    label: '财务 / 只读',
    description: '仅查看推广效果复盘、渠道表现与模型消耗成本账单',
    permissions: ['channels:view', 'analytics:view'],
  },
] as const;

const VALID_PERM_SET = new Set<string>(ENTERPRISE_PERMISSIONS);

export function normalizePermissions(raw: readonly string[]): EnterprisePermission[] {
  const seen = new Set<EnterprisePermission>();
  for (const item of raw) {
    if (VALID_PERM_SET.has(item)) {
      seen.add(item as EnterprisePermission);
    }
  }
  return ENTERPRISE_PERMISSIONS.filter((perm) => seen.has(perm));
}

/**
 * Resolves effective permissions for a company member.
 * Owners always possess all permissions; legacy rows without explicit `permissionsJson`
 * gracefully fall back to their original role mapping.
 */
export function resolveEffectivePermissions(
  role: MembershipRole | string,
  storedPermissions?: readonly string[] | null,
): EnterprisePermission[] {
  if (role === 'owner') return [...ENTERPRISE_PERMISSIONS];
  if (Array.isArray(storedPermissions)) {
    return normalizePermissions(storedPermissions);
  }
  if (role === 'admin') return [...ENTERPRISE_PERMISSIONS];
  return ['product:edit', 'campaign:create', 'analytics:view'];
}

export function hasEnterprisePermission(
  role: MembershipRole | string,
  storedPermissions: readonly string[] | null | undefined,
  permission: EnterprisePermission,
): boolean {
  return resolveEffectivePermissions(role, storedPermissions).includes(permission);
}

/**
 * Anti-escalation guard: non-owners may only grant permissions they personally possess.
 */
export function canGrantPermissions(
  actorRole: MembershipRole | string,
  actorPermissions: readonly EnterprisePermission[],
  targetPermissions: readonly EnterprisePermission[],
): boolean {
  if (actorRole === 'owner') return true;
  const owned = new Set(actorPermissions);
  return targetPermissions.every((perm) => owned.has(perm));
}

/**
 * Allows only single-leading-slash relative paths to avoid open redirect after login/register.
 */
export function isSafeInternalRedirect(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  return trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\');
}
