import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function findRepoRoot(startDir: string): string {
  let current = startDir;
  for (let i = 0; i < 6; i += 1) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return startDir;
}

const repoRoot = findRepoRoot(fileURLToPath(new URL('./', import.meta.url)));

function readSecret(secretsDir: string, name: string): string {
  const path = join(secretsDir, name);
  if (!existsSync(path)) {
    throw new Error(`缺少本机凭据文件 ${path}，请先运行 node docker/init-storage.mjs`);
  }
  return readFileSync(path, 'utf8').trim();
}

export interface RuntimeConfig {
  repoRoot: string;
  secretsDir: string;
  apiPort: number;
  gatewayPort: number;
  databaseUrl: string;
  redisHost: string;
  redisPort: number;
  redisPassword: string;
  redisPrefix: string;
  s3Endpoint: string;
  s3Bucket: string;
  s3AccessKey: string;
  s3SecretKey: string;
  sessionSecret: string;
  gatewayMasterKey: string;
  registrationMode: 'open' | 'invite_only';
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const secretsDir = resolve(repoRoot, env.DOFWD_COMPANY_SECRETS_DIR || '.local/storage');
  const pgHost = env.DOFWD_COMPANY_PG_HOST || '127.0.0.1';
  const pgPort = Number(env.DOFWD_COMPANY_PG_PORT || '15433');
  const pgDb = env.DOFWD_COMPANY_PG_DB || 'dofwd_company';
  const pgUser = env.DOFWD_COMPANY_PG_USER || 'dofwd_company';

  const databaseUrl =
    env.DOFWD_COMPANY_DATABASE_URL ||
    `postgresql://${encodeURIComponent(pgUser)}:${encodeURIComponent(readSecret(secretsDir, 'postgres-password'))}@${pgHost}:${pgPort}/${encodeURIComponent(pgDb)}`;

  const s3Port = Number(env.DOFWD_COMPANY_S3_PORT || '19334');

  return {
    repoRoot,
    secretsDir,
    apiPort: Number(env.DOFWD_COMPANY_API_PORT || '3200'),
    gatewayPort: Number(env.DOFWD_COMPANY_GATEWAY_PORT || '3202'),
    databaseUrl,
    redisHost: env.DOFWD_COMPANY_REDIS_HOST || '127.0.0.1',
    redisPort: Number(env.DOFWD_COMPANY_REDIS_PORT || '16379'),
    redisPassword: env.DOFWD_COMPANY_REDIS_PASSWORD || readSecret(secretsDir, 'redis-password'),
    redisPrefix: env.DOFWD_COMPANY_REDIS_PREFIX || 'dofwd-company',
    s3Endpoint: env.DOFWD_COMPANY_S3_ENDPOINT || `http://127.0.0.1:${s3Port}`,
    s3Bucket: env.DOFWD_COMPANY_S3_BUCKET || 'dofwd-company-files',
    s3AccessKey: env.DOFWD_COMPANY_S3_ACCESS_KEY || readSecret(secretsDir, 's3-access-key'),
    s3SecretKey: env.DOFWD_COMPANY_S3_SECRET_KEY || readSecret(secretsDir, 's3-secret-key'),
    sessionSecret: env.DOFWD_COMPANY_SESSION_SECRET || readSecret(secretsDir, 'session-secret'),
    gatewayMasterKey: env.DOFWD_COMPANY_GATEWAY_MASTER_KEY || readSecret(secretsDir, 'gateway-master-key'),
    registrationMode: env.DOFWD_COMPANY_REGISTRATION_MODE === 'invite_only' ? 'invite_only' : 'open',
  };
}

/**
 * Shared HMAC-derived token authenticating API -> model-gateway internal calls
 * without exposing session-secret or gateway-master-key directly over HTTP.
 */
export function deriveGatewayInternalToken(sessionSecret: string): string {
  return createHmac('sha256', sessionSecret).update('dofwd-company:model-gateway:internal:v1').digest('hex');
}
