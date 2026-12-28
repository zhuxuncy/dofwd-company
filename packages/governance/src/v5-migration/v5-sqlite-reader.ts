import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DomainError } from '@dofwd-company/contracts';

export interface V5TrialFile {
  relativePath: string;
  content: Buffer;
  sha256: string;
  sizeBytes: number;
}

export interface V5GateHeader {
  enterprise: string;
  instance: string;
  active: 'a' | 'b';
  epoch: number;
  rev: number;
  hash: string;
  frozen: number;
}

export interface V5Snapshot {
  sourceDir: string;
  gate: V5GateHeader;
  state: Record<string, unknown>;
  trialFiles: V5TrialFile[];
}

function encodeCanonical(state: unknown): string {
  const text = JSON.stringify(state);
  if (!isDeepStrictEqual(JSON.parse(text), state)) {
    throw new DomainError('CONFLICT', 'V5 状态快照包含无法无损序列化的 JSON 数据', {
      operation: 'v5.sqlite.encode',
    });
  }
  return text;
}

export function computeV5StateDigest(state: unknown): string {
  return createHash('sha256').update(encodeCanonical(state)).digest('hex');
}

function witnessToken(epoch: number, rev: number, hash: string): string {
  return JSON.stringify([epoch, rev, hash]);
}

function assertRegularSingleLinkFile(dir: string, filename: string): string {
  const filePath = join(dir, filename);
  if (!existsSync(filePath)) {
    throw new DomainError('NOT_FOUND', `V5 存储目录缺少必需文件：${filename}`, {
      operation: 'v5.sqlite.open',
    });
  }
  const stat = lstatSync(filePath);
  if (!stat.isFile() || stat.nlink !== 1) {
    throw new DomainError('CONFLICT', `V5 存储文件非法（须为单链接普通文件）：${filename}`, {
      operation: 'v5.sqlite.open',
    });
  }
  return filePath;
}

async function openAttachedV5Db(dir: string, readOnly: boolean) {
  const { DatabaseSync } = await import('node:sqlite');
  const gatePath = assertRegularSingleLinkFile(dir, 'gate.sqlite');
  const aPath = assertRegularSingleLinkFile(dir, 'a.sqlite');
  const bPath = assertRegularSingleLinkFile(dir, 'b.sqlite');

  const db = new DatabaseSync(gatePath, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF');
    db.prepare('ATTACH DATABASE ? AS a').run(aPath);
    db.prepare('ATTACH DATABASE ? AS b').run(bPath);
    for (const id of ['main', 'a', 'b'] as const) {
      const row = db.prepare(`PRAGMA ${id}.journal_mode`).get() as { journal_mode?: string } | undefined;
      if (row?.journal_mode !== 'delete') {
        throw new DomainError(
          'CONFLICT',
          `V5 SQLite journal_mode 非 delete（${id}=${row?.journal_mode ?? 'unknown'}），拒绝接管`,
          { operation: 'v5.sqlite.journal' },
        );
      }
      if (!readOnly) {
        db.exec(`PRAGMA ${id}.synchronous=EXTRA; PRAGMA ${id}.fullfsync=ON`);
      }
    }
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

function readStateFromBackend(
  db: { prepare: (sql: string) => { get: () => unknown; all: () => unknown[] } },
  variant: 'a' | 'b',
): Record<string, unknown> {
  if (variant === 'a') {
    const row = db.prepare('SELECT doc FROM a.document WHERE id=1').get() as { doc: string } | undefined;
    if (!row?.doc) {
      throw new DomainError('CONFLICT', 'V5 存储 a.document 缺少主记录', { operation: 'v5.sqlite.read' });
    }
    return JSON.parse(row.doc) as Record<string, unknown>;
  }
  const rows = db.prepare('SELECT name, body FROM b.entries ORDER BY pos').all() as Array<{
    name: string;
    body: string;
  }>;
  return Object.fromEntries(rows.map((r) => [JSON.parse(r.name) as string, JSON.parse(r.body)]));
}

function readTrialDirectory(trialDir?: string): V5TrialFile[] {
  if (!trialDir || !existsSync(trialDir)) return [];
  const base = resolve(trialDir);
  const files: V5TrialFile[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const content = readFileSync(full);
        files.push({
          relativePath: full.slice(base.length + 1),
          content,
          sha256: createHash('sha256').update(content).digest('hex'),
          sizeBytes: content.byteLength,
        });
      }
    }
  };
  walk(base);
  return files;
}

/**
 * Validates and reads a V5 dual-store SQLite directory (`gate.sqlite`, `a.sqlite`, `b.sqlite`)
 * using the exact invariants of `Airumo-V5/plugins/storage/index.js`.
 */
export async function readAndVerifyV5Store(
  sourceDir: string,
  options: { expectedEnterprise?: string; trialDir?: string } = {},
): Promise<V5Snapshot> {
  const dir = resolve(sourceDir);
  const db = await openAttachedV5Db(dir, true);
  try {
    const gate = db.prepare('SELECT * FROM gate WHERE id=1').get() as V5GateHeader | undefined;
    if (!gate) {
      throw new DomainError('CONFLICT', 'V5 gate.sqlite 缺少头记录', { operation: 'v5.sqlite.gate' });
    }
    if (options.expectedEnterprise && gate.enterprise !== options.expectedEnterprise) {
      throw new DomainError(
        'FORBIDDEN',
        `V5 源企业不匹配：期望 ${options.expectedEnterprise}，实际 ${gate.enterprise}`,
        { operation: 'v5.sqlite.gate' },
      );
    }
    if (gate.active !== 'a' && gate.active !== 'b') {
      throw new DomainError('CONFLICT', `V5 active 存储标识非法：${String(gate.active)}`, {
        operation: 'v5.sqlite.gate',
      });
    }
    const peer: 'a' | 'b' = gate.active === 'a' ? 'b' : 'a';

    const activeStamp = db
      .prepare(`SELECT instance, rev, epoch, frozen FROM ${gate.active}.stamp WHERE id=1`)
      .get() as { instance: string; rev: number; epoch: number; frozen: number } | undefined;
    if (
      !activeStamp ||
      activeStamp.instance !== gate.instance ||
      Number(activeStamp.rev) !== Number(gate.rev) ||
      Number(activeStamp.epoch) !== Number(gate.epoch) ||
      Number(activeStamp.frozen) !== Number(gate.frozen)
    ) {
      throw new DomainError('CONFLICT', 'V5 活跃存储 stamp 与 gate 不一致，拒绝接管', {
        operation: 'v5.sqlite.verify',
      });
    }

    const peerStamp = db
      .prepare(`SELECT instance, epoch, frozen, witness FROM ${peer}.stamp WHERE id=1`)
      .get() as { instance: string; epoch: number; frozen: number; witness: string } | undefined;
    const expectedWitness = witnessToken(Number(gate.epoch), Number(gate.rev), gate.hash);
    if (
      !peerStamp ||
      peerStamp.instance !== gate.instance ||
      Number(peerStamp.epoch) !== 0 ||
      Number(peerStamp.frozen) !== Number(gate.frozen) ||
      peerStamp.witness !== expectedWitness
    ) {
      throw new DomainError('CONFLICT', 'V5 备份 peer witness 校验失败，拒绝接管（防陈旧快照混拼）', {
        operation: 'v5.sqlite.verify',
      });
    }

    const state = readStateFromBackend(db, gate.active);
    const actualHash = computeV5StateDigest(state);
    if (actualHash !== gate.hash) {
      throw new DomainError(
        'CONFLICT',
        `V5 状态内容哈希不匹配：期望 ${gate.hash}，实际 ${actualHash}`,
        { operation: 'v5.sqlite.verify' },
      );
    }

    return {
      sourceDir: dir,
      gate: {
        enterprise: gate.enterprise,
        instance: gate.instance,
        active: gate.active,
        epoch: Number(gate.epoch),
        rev: Number(gate.rev),
        hash: gate.hash,
        frozen: Number(gate.frozen),
      },
      state,
      trialFiles: readTrialDirectory(options.trialDir),
    };
  } finally {
    db.close();
  }
}

/**
 * Atomically freezes the V5 source store (`frozen=1` across gate, a, and b) before takeover
 * so the legacy runtime can never dual-write after cutover.
 */
export async function freezeV5SourceGate(
  sourceDir: string,
  expected: { instance: string; epoch: number; rev: number; hash: string },
): Promise<void> {
  const dir = resolve(sourceDir);
  const db = await openAttachedV5Db(dir, false);
  try {
    db.exec('BEGIN IMMEDIATE');
    const gate = db.prepare('SELECT * FROM gate WHERE id=1').get() as V5GateHeader | undefined;
    if (
      !gate ||
      gate.instance !== expected.instance ||
      Number(gate.epoch) !== expected.epoch ||
      Number(gate.rev) !== expected.rev ||
      gate.hash !== expected.hash
    ) {
      throw new DomainError('CONFLICT', '冻结前检测到 V5 源库版本已变化，中止接管以防双写', {
        operation: 'v5.sqlite.freeze',
      });
    }
    db.exec('UPDATE a.stamp SET frozen=1; UPDATE b.stamp SET frozen=1; UPDATE gate SET frozen=1');
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}
