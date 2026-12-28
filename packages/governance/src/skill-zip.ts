import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  DomainError,
  SKILL_DIR_CATEGORY_MAP,
  SKILL_PACKAGE_LIMITS,
  parseSkillMarkdown,
  validateSkillFileRelativePath,
  type AiRoleKey,
  type ParsedSkillMarkdown,
  type SkillFileCategory,
  type SkillScriptExecutionPolicy,
} from '@dofwd-company/contracts';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipBuildEntry {
  path: string;
  content: Buffer | string;
}

/**
 * Builds a standard PKZIP 2.0 archive (Deflate + UTF-8 flag + CRC32) with zero external deps.
 */
export function buildZipArchive(entries: readonly ZipBuildEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanPath = entry.path.replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBuf = Buffer.from(cleanPath, 'utf8');
    const dataBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compressed = deflateRawSync(dataBuf);
    const checksum = crc32(dataBuf);
    const flags = 0x0800; // UTF-8 filename flag
    const method = 8; // Deflate

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export interface ExtractedZipEntry {
  path: string;
  data: Buffer;
}

function findEocdOffset(zipBuffer: Buffer): number {
  const minOffset = Math.max(0, zipBuffer.length - 65_557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      return i;
    }
  }
  return -1;
}

function assertSafeZipEntryPath(entryPath: string): void {
  if (!entryPath || entryPath.includes('\0') || entryPath.includes('\\')) {
    throw new DomainError('VALIDATION_ERROR', `压缩包包含非法文件路径：${entryPath}`, {
      operation: 'skill.zip.extract',
    });
  }
  if (entryPath.startsWith('/') || /^[a-zA-Z]:/.test(entryPath)) {
    throw new DomainError('VALIDATION_ERROR', `压缩包不得包含绝对路径：${entryPath}`, {
      operation: 'skill.zip.extract',
    });
  }
  const parts = entryPath.split('/');
  if (parts.some((seg) => seg === '..')) {
    throw new DomainError('VALIDATION_ERROR', `检测到路径穿越（Zip Slip），已拒绝导入：${entryPath}`, {
      operation: 'skill.zip.extract',
    });
  }
}

/**
 * Extracts entries from a PKZIP 2.0 archive with strict Zip Slip, symlink, CRC32, and Zip Bomb guards.
 */
export function extractZipEntries(zipBuffer: Buffer): ExtractedZipEntry[] {
  if (zipBuffer.length === 0) {
    throw new DomainError('VALIDATION_ERROR', '压缩包内容为空', { operation: 'skill.zip.extract' });
  }
  if (zipBuffer.length > SKILL_PACKAGE_LIMITS.maxZipBytes) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `技能包压缩文件超过上限（最大 ${Math.round(SKILL_PACKAGE_LIMITS.maxZipBytes / 1024 / 1024)}MB）`,
      { operation: 'skill.zip.extract' },
    );
  }

  const eocdOffset = findEocdOffset(zipBuffer);
  if (eocdOffset === -1) {
    throw new DomainError('VALIDATION_ERROR', '无效的 .zip 压缩包格式（缺少 EOCD 尾记录）', {
      operation: 'skill.zip.extract',
    });
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  if (centralOffset + centralSize > eocdOffset) {
    throw new DomainError('VALIDATION_ERROR', '压缩包目录偏移损坏', { operation: 'skill.zip.extract' });
  }
  if (totalEntries > SKILL_PACKAGE_LIMITS.maxFiles * 4) {
    throw new DomainError('VALIDATION_ERROR', '压缩包条目过多，请精简后再导入', {
      operation: 'skill.zip.extract',
    });
  }

  const entries: ExtractedZipEntry[] = [];
  let cursor = centralOffset;
  let totalUnpackedBytes = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new DomainError('VALIDATION_ERROR', '压缩包中心目录结构损坏', { operation: 'skill.zip.extract' });
    }

    const flags = zipBuffer.readUInt16LE(cursor + 8);
    if ((flags & 0x0001) !== 0) {
      throw new DomainError('VALIDATION_ERROR', '不支持加密的 .zip 技能包', {
        operation: 'skill.zip.extract',
      });
    }
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const externalAttr = zipBuffer.readUInt32LE(cursor + 38);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > zipBuffer.length) {
      throw new DomainError('VALIDATION_ERROR', '压缩包文件名字段越界', { operation: 'skill.zip.extract' });
    }

    const rawName = zipBuffer.subarray(cursor + 46, nameEnd).toString('utf8');
    cursor = nameEnd + extraLen + commentLen;

    // Ignore macOS archive metadata files.
    if (rawName.startsWith('__MACOSX/') || rawName.endsWith('/.DS_Store') || rawName === '.DS_Store') {
      continue;
    }

    assertSafeZipEntryPath(rawName);

    // Reject UNIX symbolic links (file type bits 0o120000 in upper 16 bits of external attributes).
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new DomainError('VALIDATION_ERROR', `压缩包不得包含符号链接：${rawName}`, {
        operation: 'skill.zip.extract',
      });
    }

    // Skip directory entries.
    if (rawName.endsWith('/')) continue;

    if (entries.length >= SKILL_PACKAGE_LIMITS.maxFiles) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `技能包文件数量超过上限（最多 ${SKILL_PACKAGE_LIMITS.maxFiles} 个文件）`,
        { operation: 'skill.zip.extract' },
      );
    }

    if (uncompSize > SKILL_PACKAGE_LIMITS.maxSingleFileBytes) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `文件「${rawName}」超出单文件大小上限（最大 ${Math.round(SKILL_PACKAGE_LIMITS.maxSingleFileBytes / 1024)}KB）`,
        { operation: 'skill.zip.extract' },
      );
    }

    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new DomainError('VALIDATION_ERROR', `压缩包本地文件头损坏：${rawName}`, {
        operation: 'skill.zip.extract',
      });
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBuffer.length) {
      throw new DomainError('VALIDATION_ERROR', `压缩包数据段越界：${rawName}`, {
        operation: 'skill.zip.extract',
      });
    }

    const compressed = zipBuffer.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, {
          maxOutputLength: SKILL_PACKAGE_LIMITS.maxSingleFileBytes + 1,
        });
      } catch {
        throw new DomainError('VALIDATION_ERROR', `解压失败或文件超出大小限制：${rawName}`, {
          operation: 'skill.zip.extract',
        });
      }
    } else {
      throw new DomainError('VALIDATION_ERROR', `不支持的压缩算法（method=${method}）：${rawName}`, {
        operation: 'skill.zip.extract',
      });
    }

    if (data.length > SKILL_PACKAGE_LIMITS.maxSingleFileBytes) {
      throw new DomainError('VALIDATION_ERROR', `文件「${rawName}」实际解压大小超过 512KB`, {
        operation: 'skill.zip.extract',
      });
    }

    totalUnpackedBytes += data.length;
    if (totalUnpackedBytes > SKILL_PACKAGE_LIMITS.maxUnpackedBytes) {
      throw new DomainError('VALIDATION_ERROR', '技能包解压总大小超过 2MB 上限', {
        operation: 'skill.zip.extract',
      });
    }

    if (crc32(data) !== expectedCrc) {
      throw new DomainError('VALIDATION_ERROR', `文件校验和（CRC32）不匹配：${rawName}`, {
        operation: 'skill.zip.extract',
      });
    }

    entries.push({ path: rawName, data });
  }

  return entries;
}

export interface ValidatedSkillZipFile {
  category: SkillFileCategory;
  relativePath: string;
  filename: string;
  mimeType: string;
  buffer: Buffer;
  sizeBytes: number;
  sha256: string;
  executionPolicy: SkillScriptExecutionPolicy;
}

export interface ValidatedSkillPackage {
  packageDirName: string;
  parsedSkill: ParsedSkillMarkdown;
  files: ValidatedSkillZipFile[];
}

export function assertUtf8TextBuffer(buffer: Buffer, label: string): string {
  if (buffer.includes(0x00)) {
    throw new DomainError('VALIDATION_ERROR', `检测到二进制内容，仅允许 UTF-8 文本文件：${label}`, {
      operation: 'skill.file.validate',
    });
  }
  return buffer.toString('utf8');
}

/**
 * Parses and strictly validates a standard Agent Skill `.zip` package:
 * `{skill-name}/SKILL.md` (required) + optional `references/`, `templates/`, `scripts/`.
 * All enterprise-uploaded `scripts/` are unconditionally flagged `disabled_untrusted`.
 */
export function parseAndValidateSkillZip(
  zipBuffer: Buffer,
  options?: { fallbackRoleKey?: AiRoleKey },
): ValidatedSkillPackage {
  const rawEntries = extractZipEntries(zipBuffer);
  if (rawEntries.length === 0) {
    throw new DomainError('VALIDATION_ERROR', '技能包内没有任何有效文件', {
      operation: 'skill.zip.import',
    });
  }

  // Strip a single common top-level `{skill-name}/` directory when present.
  const firstSegments = new Set(
    rawEntries.map((e) => {
      const idx = e.path.indexOf('/');
      return idx === -1 ? '' : e.path.slice(0, idx);
    }),
  );
  const allHaveSingleRoot = firstSegments.size === 1 && !firstSegments.has('');
  const packageDirName = allHaveSingleRoot ? ([...firstSegments][0] ?? 'custom-skill') : 'custom-skill';

  const normalizedEntries = rawEntries.map((entry) => ({
    relPath: allHaveSingleRoot ? entry.path.slice(packageDirName.length + 1) : entry.path,
    data: entry.data,
  }));

  const skillMdEntry = normalizedEntries.find(
    (e) => e.relPath === 'SKILL.md' || e.relPath.toLowerCase() === 'skill.md',
  );
  if (!skillMdEntry) {
    throw new DomainError(
      'VALIDATION_ERROR',
      '技能包根目录缺少必需的 SKILL.md 文件（支持 {skill-name}/SKILL.md 结构）',
      { operation: 'skill.zip.import' },
    );
  }

  const rawSkillMd = assertUtf8TextBuffer(skillMdEntry.data, 'SKILL.md');
  const parsedSkill = parseSkillMarkdown(rawSkillMd, { roleKey: options?.fallbackRoleKey });
  if (!parsedSkill.roleKey) {
    throw new DomainError(
      'VALIDATION_ERROR',
      'SKILL.md 未声明 role，且导入请求未指定归属 AI 角色',
      { operation: 'skill.zip.import', field: 'role' },
    );
  }

  const files: ValidatedSkillZipFile[] = [];
  const seenPaths = new Set<string>();

  for (const entry of normalizedEntries) {
    if (entry === skillMdEntry) continue;
    const slashIdx = entry.relPath.indexOf('/');
    if (slashIdx === -1) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `不支持技能包根目录下的额外文件「${entry.relPath}」，请放入 references/、templates/ 或 scripts/ 目录`,
        { operation: 'skill.zip.import' },
      );
    }

    const topDir = entry.relPath.slice(0, slashIdx);
    const category = SKILL_DIR_CATEGORY_MAP[topDir];
    if (!category) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `不支持的技能包目录「${topDir}/」，仅允许 references/、templates/、scripts/`,
        { operation: 'skill.zip.import' },
      );
    }

    const subPath = entry.relPath.slice(slashIdx + 1);
    const validated = validateSkillFileRelativePath(category, subPath);
    if (seenPaths.has(validated.relativePath)) {
      throw new DomainError('VALIDATION_ERROR', `技能包内存在重复路径：${validated.relativePath}`, {
        operation: 'skill.zip.import',
      });
    }
    seenPaths.add(validated.relativePath);

    assertUtf8TextBuffer(entry.data, validated.relativePath);

    files.push({
      category,
      relativePath: validated.relativePath,
      filename: validated.filename,
      mimeType: validated.mimeType,
      buffer: entry.data,
      sizeBytes: entry.data.length,
      sha256: createHash('sha256').update(entry.data).digest('hex'),
      // Enterprise-uploaded scripts are strictly cataloged as untrusted and never executed on host.
      executionPolicy: 'disabled_untrusted',
    });
  }

  return { packageDirName, parsedSkill, files };
}
