import { randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const targetDir = resolve(projectRoot, process.env.DOFWD_COMPANY_SECRETS_DIR || '.local/storage');

const secretSizes = {
  'postgres-password': 32,
  'redis-password': 32,
  's3-access-key': 12,
  's3-secret-key': 32,
  'session-secret': 32,
  'gateway-master-key': 32,
};

function hasValidExistingSecrets() {
  const dir = lstatSync(targetDir, { throwIfNoEntry: false });
  if (!dir) return false;
  if (!dir.isDirectory() || dir.uid !== process.getuid?.()) {
    throw new Error('凭据目录必须由当前账号拥有。');
  }
  if (readdirSync(targetDir).length === 0) return false;
  if (dir.mode & 0o077) {
    throw new Error('请将凭据目录权限设为 0700。');
  }
  for (const [name, bytes] of Object.entries(secretSizes)) {
    const filePath = join(targetDir, name);
    const stat = lstatSync(filePath, { throwIfNoEntry: false });
    const hexPattern = new RegExp(`^[a-f0-9]{${bytes * 2}}\\n$`);
    if (!stat?.isFile() || stat.uid !== dir.uid || (stat.mode & 0o077) || !hexPattern.test(readFileSync(filePath, 'utf8'))) {
      throw new Error(`本机凭据不完整或权限无效（${name}），请从备份恢复或指定新的空目录。`);
    }
  }
  return true;
}

function initializeSecrets() {
  if (hasValidExistingSecrets()) return;
  const parent = dirname(targetDir);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(parent, '.storage-init-'));
  try {
    for (const [name, bytes] of Object.entries(secretSizes)) {
      writeFileSync(join(staging, name), `${randomBytes(bytes).toString('hex')}\n`, {
        mode: 0o600,
        flag: 'wx',
      });
    }
    // Atomically publish the complete credential set so concurrent runs agree on one set.
    try {
      renameSync(staging, targetDir);
    } catch (error) {
      const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
      if ((code !== 'ENOTEMPTY' && code !== 'EEXIST') || !hasValidExistingSecrets()) {
        throw error;
      }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

try {
  initializeSecrets();
  console.log('dofwd-company 本机开发凭据已就绪。');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
