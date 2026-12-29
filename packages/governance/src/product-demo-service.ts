import net from 'node:net';
import {
  DomainError,
  type CreateProductDemoAccountInput,
  type ProductDemoAccountView,
  type ProductDemoLoginHints,
  type ProductDemoLoginStatus,
  type UpdateProductDemoAccountInput,
} from '@dofwd-company/contracts';
import { enterpriseProductDemoAccounts, type AppDatabase } from '@dofwd-company/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  decryptProductDemoSecret,
  encryptProductDemoSecret,
  maskProductDemoUsername,
} from './product-demo-crypto.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isPrivateOrDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isDisallowedProductHost(hostname: string, allowLocalhost = false): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (LOCAL_HOSTS.has(clean) || clean === 'localhost.localdomain') {
    return !allowLocalhost;
  }
  if (clean === 'metadata.google.internal' || clean.endsWith('.internal') || clean.endsWith('.local')) {
    return true;
  }
  const ipVer = net.isIP(clean);
  if (ipVer === 4) {
    return isPrivateOrDisallowedIpv4(clean);
  }
  if (ipVer === 6) {
    if (clean === '::' || clean === '::1') return !allowLocalhost;
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')) return true;
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrDisallowedIpv4(clean.slice('::ffff:'.length));
    }
  }
  return false;
}

function validateEndpointUrl(raw: string, fieldLabel: string, allowLocalhost: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new DomainError('VALIDATION_ERROR', `${fieldLabel}不是合法的网址`, {
      operation: 'product_demo.url.validate',
      field: fieldLabel,
    });
  }
  if (parsed.username || parsed.password) {
    throw new DomainError('VALIDATION_ERROR', `${fieldLabel}严禁内嵌账号或密码`, {
      operation: 'product_demo.url.validate',
      field: fieldLabel,
    });
  }
  const isLoopback = LOCAL_HOSTS.has(parsed.hostname.toLowerCase());
  const protocolAllowed =
    parsed.protocol === 'https:' || (allowLocalhost && isLoopback && parsed.protocol === 'http:');
  if (!protocolAllowed) {
    throw new DomainError('VALIDATION_ERROR', `${fieldLabel}必须使用 https:// 协议`, {
      operation: 'product_demo.url.validate',
      field: fieldLabel,
    });
  }
  if (isDisallowedProductHost(parsed.hostname, allowLocalhost)) {
    throw new DomainError('VALIDATION_ERROR', `${fieldLabel}不能指向内网、本机或元数据地址`, {
      operation: 'product_demo.url.validate',
      field: fieldLabel,
    });
  }
  return parsed;
}

export function normalizeProductAccountUrls(
  baseUrlRaw: string,
  loginUrlRaw?: string | null,
  extraAllowedHosts?: string[],
  opts?: { allowLocalhost?: boolean },
): { baseUrl: string; loginUrl: string | null; allowedHosts: string[] } {
  const allowLocalhost = opts?.allowLocalhost === true;
  const baseParsed = validateEndpointUrl(baseUrlRaw, '产品入口地址', allowLocalhost);
  const loginParsed =
    loginUrlRaw && loginUrlRaw.trim()
      ? validateEndpointUrl(loginUrlRaw, '登录页地址', allowLocalhost)
      : null;

  const hosts = new Set<string>();
  hosts.add(baseParsed.hostname.toLowerCase());
  if (loginParsed) {
    hosts.add(loginParsed.hostname.toLowerCase());
  }
  for (const rawHost of (extraAllowedHosts ?? []).slice(0, 6)) {
    const clean = rawHost.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0] ?? '';
    if (!clean) continue;
    const hostOnly = clean.split(':')[0] ?? clean;
    if (isDisallowedProductHost(hostOnly, allowLocalhost)) {
      throw new DomainError('VALIDATION_ERROR', `额外允许域名不合法或指向内网：${rawHost}`, {
        operation: 'product_demo.host.validate',
      });
    }
    hosts.add(hostOnly);
  }

  return {
    baseUrl: baseParsed.toString(),
    loginUrl: loginParsed ? loginParsed.toString() : null,
    allowedHosts: [...hosts],
  };
}

// Explicit projection guarantees encrypted credential columns never leave the DB boundary in read APIs.
const SAFE_ACCOUNT_PROJECTION = {
  id: enterpriseProductDemoAccounts.id,
  enterpriseId: enterpriseProductDemoAccounts.enterpriseId,
  label: enterpriseProductDemoAccounts.label,
  baseUrl: enterpriseProductDemoAccounts.baseUrl,
  loginUrl: enterpriseProductDemoAccounts.loginUrl,
  allowedHostsJson: enterpriseProductDemoAccounts.allowedHostsJson,
  usernameHint: enterpriseProductDemoAccounts.usernameHint,
  hasPassword: sql<boolean>`length(${enterpriseProductDemoAccounts.passwordEncrypted}) > 0`,
  hasSavedSession: sql<boolean>`${enterpriseProductDemoAccounts.storageStateEncrypted} IS NOT NULL`,
  loginHintsJson: enterpriseProductDemoAccounts.loginHintsJson,
  enabled: enterpriseProductDemoAccounts.enabled,
  lastLoginStatus: enterpriseProductDemoAccounts.lastLoginStatus,
  lastLoginMessage: enterpriseProductDemoAccounts.lastLoginMessage,
  lastVerifiedAt: enterpriseProductDemoAccounts.lastVerifiedAt,
  createdAt: enterpriseProductDemoAccounts.createdAt,
  updatedAt: enterpriseProductDemoAccounts.updatedAt,
};

function toAccountView(row: {
  id: string;
  enterpriseId: string;
  label: string;
  baseUrl: string;
  loginUrl: string | null;
  allowedHostsJson: string[];
  usernameHint: string;
  hasPassword: boolean;
  hasSavedSession: boolean;
  loginHintsJson: ProductDemoLoginHints;
  enabled: boolean;
  lastLoginStatus: ProductDemoLoginStatus;
  lastLoginMessage: string | null;
  lastVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): ProductDemoAccountView {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    label: row.label,
    baseUrl: row.baseUrl,
    loginUrl: row.loginUrl,
    allowedHosts: Array.isArray(row.allowedHostsJson) ? row.allowedHostsJson : [],
    usernameHint: row.usernameHint,
    hasPassword: Boolean(row.hasPassword),
    hasSavedSession: Boolean(row.hasSavedSession),
    loginHints: row.loginHintsJson ?? {},
    enabled: row.enabled,
    lastLoginStatus: row.lastLoginStatus,
    lastLoginMessage: row.lastLoginMessage,
    lastVerifiedAt: row.lastVerifiedAt ? row.lastVerifiedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listProductDemoAccounts(
  db: AppDatabase,
  enterpriseId: string,
): Promise<ProductDemoAccountView[]> {
  const rows = await db
    .select(SAFE_ACCOUNT_PROJECTION)
    .from(enterpriseProductDemoAccounts)
    .where(eq(enterpriseProductDemoAccounts.enterpriseId, enterpriseId))
    .orderBy(desc(enterpriseProductDemoAccounts.createdAt));
  return rows.map(toAccountView);
}

export async function getProductDemoAccount(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
): Promise<ProductDemoAccountView> {
  const [row] = await db
    .select(SAFE_ACCOUNT_PROJECTION)
    .from(enterpriseProductDemoAccounts)
    .where(
      and(
        eq(enterpriseProductDemoAccounts.id, accountId),
        eq(enterpriseProductDemoAccounts.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', '产品体验账号不存在或无权访问', {
      operation: 'product_demo.get',
    });
  }
  return toAccountView(row);
}

export async function createProductDemoAccount(
  db: AppDatabase,
  params: {
    enterpriseId: string;
    actorUserId: string;
    sessionSecret: string;
    input: CreateProductDemoAccountInput;
    allowLocalhost?: boolean;
  },
): Promise<ProductDemoAccountView> {
  const urls = normalizeProductAccountUrls(
    params.input.baseUrl,
    params.input.loginUrl,
    params.input.extraAllowedHosts,
    { allowLocalhost: params.allowLocalhost },
  );
  const usernameEncrypted = encryptProductDemoSecret(params.input.username.trim(), params.sessionSecret);
  const passwordEncrypted = encryptProductDemoSecret(params.input.password, params.sessionSecret);
  const usernameHint = maskProductDemoUsername(params.input.username);

  const [inserted] = await db
    .insert(enterpriseProductDemoAccounts)
    .values({
      enterpriseId: params.enterpriseId,
      label: params.input.label.trim(),
      baseUrl: urls.baseUrl,
      loginUrl: urls.loginUrl,
      allowedHostsJson: urls.allowedHosts,
      usernameEncrypted,
      usernameHint,
      passwordEncrypted,
      storageStateEncrypted: null,
      loginHintsJson: params.input.loginHints ?? {},
      enabled: params.input.enabled ?? true,
      lastLoginStatus: 'never',
      lastLoginMessage: null,
      lastVerifiedAt: null,
      createdByUserId: params.actorUserId,
    })
    .returning({ id: enterpriseProductDemoAccounts.id });

  return getProductDemoAccount(db, params.enterpriseId, inserted!.id);
}

export async function updateProductDemoAccount(
  db: AppDatabase,
  params: {
    enterpriseId: string;
    accountId: string;
    sessionSecret: string;
    input: UpdateProductDemoAccountInput;
    allowLocalhost?: boolean;
  },
): Promise<ProductDemoAccountView> {
  const existing = await getProductDemoAccount(db, params.enterpriseId, params.accountId);
  const urls = normalizeProductAccountUrls(
    params.input.baseUrl ?? existing.baseUrl,
    params.input.loginUrl === undefined ? existing.loginUrl : params.input.loginUrl,
    params.input.extraAllowedHosts ?? existing.allowedHosts,
    { allowLocalhost: params.allowLocalhost },
  );

  const patch: Partial<typeof enterpriseProductDemoAccounts.$inferInsert> = {
    label: params.input.label !== undefined ? params.input.label.trim() : existing.label,
    baseUrl: urls.baseUrl,
    loginUrl: urls.loginUrl,
    allowedHostsJson: urls.allowedHosts,
    loginHintsJson:
      params.input.loginHints !== undefined ? params.input.loginHints : existing.loginHints,
    enabled: params.input.enabled !== undefined ? params.input.enabled : existing.enabled,
    updatedAt: new Date(),
  };

  let credentialsOrLoginChanged =
    urls.loginUrl !== existing.loginUrl || urls.baseUrl !== existing.baseUrl;

  if (params.input.username !== undefined && params.input.username.trim()) {
    patch.usernameEncrypted = encryptProductDemoSecret(
      params.input.username.trim(),
      params.sessionSecret,
    );
    patch.usernameHint = maskProductDemoUsername(params.input.username);
    credentialsOrLoginChanged = true;
  }
  if (params.input.password !== undefined && params.input.password.length > 0) {
    patch.passwordEncrypted = encryptProductDemoSecret(params.input.password, params.sessionSecret);
    credentialsOrLoginChanged = true;
  }
  if (credentialsOrLoginChanged) {
    // Invalidate saved browser session whenever identity or target origin changes.
    patch.storageStateEncrypted = null;
    patch.lastLoginStatus = 'never';
    patch.lastLoginMessage = null;
    patch.lastVerifiedAt = null;
  }

  await db
    .update(enterpriseProductDemoAccounts)
    .set(patch)
    .where(
      and(
        eq(enterpriseProductDemoAccounts.id, params.accountId),
        eq(enterpriseProductDemoAccounts.enterpriseId, params.enterpriseId),
      ),
    );

  return getProductDemoAccount(db, params.enterpriseId, params.accountId);
}

export async function deleteProductDemoAccount(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
): Promise<void> {
  const deleted = await db
    .delete(enterpriseProductDemoAccounts)
    .where(
      and(
        eq(enterpriseProductDemoAccounts.id, accountId),
        eq(enterpriseProductDemoAccounts.enterpriseId, enterpriseId),
      ),
    )
    .returning({ id: enterpriseProductDemoAccounts.id });
  if (deleted.length === 0) {
    throw new DomainError('NOT_FOUND', '产品体验账号不存在或无权访问', {
      operation: 'product_demo.delete',
    });
  }
}

/**
 * Runtime-only internal credential loader used strictly inside the API process
 * to drive the hosted Playwright product explorer.
 */
export async function loadProductDemoRuntimeCredentials(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
  sessionSecret: string,
): Promise<{
  account: ProductDemoAccountView;
  username: string;
  password: string;
  storageStateJson: string | null;
}> {
  const [row] = await db
    .select()
    .from(enterpriseProductDemoAccounts)
    .where(
      and(
        eq(enterpriseProductDemoAccounts.id, accountId),
        eq(enterpriseProductDemoAccounts.enterpriseId, enterpriseId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new DomainError('NOT_FOUND', '产品体验账号不存在或无权访问', {
      operation: 'product_demo.credentials.load',
    });
  }

  const username = decryptProductDemoSecret(row.usernameEncrypted, sessionSecret);
  const password = decryptProductDemoSecret(row.passwordEncrypted, sessionSecret);
  const storageStateJson = row.storageStateEncrypted
    ? decryptProductDemoSecret(row.storageStateEncrypted, sessionSecret)
    : null;

  return {
    account: toAccountView({
      ...row,
      hasPassword: row.passwordEncrypted.length > 0,
      hasSavedSession: Boolean(row.storageStateEncrypted),
    }),
    username,
    password,
    storageStateJson,
  };
}

export async function recordProductDemoLoginResult(
  db: AppDatabase,
  enterpriseId: string,
  accountId: string,
  sessionSecret: string,
  result: {
    status: ProductDemoLoginStatus;
    message?: string | null;
    storageStateJson?: string | null;
    clearStorageState?: boolean;
  },
): Promise<void> {
  const patch: Partial<typeof enterpriseProductDemoAccounts.$inferInsert> = {
    lastLoginStatus: result.status,
    lastLoginMessage: result.message ? result.message.slice(0, 300) : null,
    lastVerifiedAt: new Date(),
    updatedAt: new Date(),
  };
  if (result.clearStorageState) {
    patch.storageStateEncrypted = null;
  } else if (result.storageStateJson) {
    patch.storageStateEncrypted = encryptProductDemoSecret(result.storageStateJson, sessionSecret);
  }
  await db
    .update(enterpriseProductDemoAccounts)
    .set(patch)
    .where(
      and(
        eq(enterpriseProductDemoAccounts.id, accountId),
        eq(enterpriseProductDemoAccounts.enterpriseId, enterpriseId),
      ),
    );
}
