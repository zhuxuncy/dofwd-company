import { createDb, loadRuntimeConfig, runMigrations } from '@dofwd-company/db';
import { formatReconciliationMarkdown, runV5Takeover } from '@dofwd-company/governance';
import { StorageService } from '../services/s3.js';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

const sourceDir = getArg('--source');
const trialDir = getArg('--trial-dir');
const expectedSourceEnterprise = getArg('--expected-source-enterprise');
const targetEnterpriseSlug = getArg('--enterprise-slug');
const targetEnterpriseName = getArg('--enterprise-name');
const ownerUserId = getArg('--owner-user-id');
const modeRaw = getArg('--mode') ?? 'dry-run';
const expectAlreadyFrozen = hasFlag('--expect-already-frozen');

if (
  !sourceDir ||
  !targetEnterpriseSlug ||
  !ownerUserId ||
  (modeRaw !== 'dry-run' && modeRaw !== 'takeover')
) {
  console.error(
    [
      '用法: pnpm --filter @dofwd-company/api v5:takeover \\',
      '  --source <V5 SQLite 目录> \\',
      '  --enterprise-slug <目标企业 slug> \\',
      '  --owner-user-id <目标企业负责人 UUID> \\',
      '  [--enterprise-name <目标企业名称>] \\',
      '  [--expected-source-enterprise <源企业名校验>] \\',
      '  [--trial-dir <V5 trial 目录>] \\',
      '  [--mode dry-run|takeover] \\',
      '  [--expect-already-frozen]',
    ].join('\n'),
  );
  process.exit(1);
}

const config = loadRuntimeConfig();
if (modeRaw === 'takeover') {
  await runMigrations(config.databaseUrl);
}

const dbHandle = createDb(config.databaseUrl);
const storage =
  modeRaw === 'takeover'
    ? new StorageService({
        endpoint: config.s3Endpoint,
        bucket: config.s3Bucket,
        accessKey: config.s3AccessKey,
        secretKey: config.s3SecretKey,
      })
    : null;

try {
  const report = await runV5Takeover(dbHandle.db, {
    sourceDir,
    trialDir,
    expectedSourceEnterprise,
    targetEnterpriseSlug,
    targetEnterpriseName,
    ownerUserId,
    mode: modeRaw,
    expectAlreadyFrozen,
    putS3Object: storage ? (input) => storage.putObject(input) : undefined,
  });

  console.log(formatReconciliationMarkdown(report));
  console.log('\n--- JSON ---');
  console.log(JSON.stringify(report, null, 2));

  if (!report.ok) {
    process.exitCode = 1;
  }
} finally {
  storage?.destroy();
  await dbHandle.close();
}
