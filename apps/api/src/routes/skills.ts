import { createHash, randomUUID } from 'node:crypto';
import {
  AGENT_RUNTIME_META,
  getOfficialSkillPackage,
  loadOfficialSkillPackages,
  readOfficialSkillFileContent,
} from '@dofwd-company/agent-runtime';
import {
  AI_ROLE_KEYS,
  DomainError,
  SKILL_FILE_CATEGORIES,
  SKILL_PACKAGE_LIMITS,
  createCustomSkillSchema,
  skillKeyToDirName,
  toggleEnterpriseSkillSchema,
  updateCustomSkillSchema,
  validateSkillFileRelativePath,
  type AiRoleKey,
  type SkillFileCategory,
} from '@dofwd-company/contracts';
import type { AppDatabase } from '@dofwd-company/db';
import {
  assertUtf8TextBuffer,
  attachCustomSkillFileRecord,
  buildSkillFileObjectKey,
  buildZipArchive,
  createCustomSkill,
  deleteCustomSkill,
  deleteCustomSkillFileRecord,
  getCustomSkillByIdOrKey,
  getCustomSkillFileRecord,
  importCustomSkillPackage,
  listCustomSkillSnapshots,
  listEnterpriseRolesAndSkills,
  parseAndValidateSkillZip,
  rollbackCustomSkillToVersion,
  toggleOfficialSkill,
  updateCustomSkill,
} from '@dofwd-company/governance';
import type { FastifyInstance } from 'fastify';
import { requireEnterpriseMember, requireEnterprisePermission } from '../plugins/auth.js';
import type { RedisService } from '../services/redis.js';
import type { StorageService } from '../services/s3.js';
import { parseOrThrow } from '../utils/validate.js';

function decodeHeaderValue(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseRoleKeyOptional(raw: string | undefined): AiRoleKey | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return (AI_ROLE_KEYS as readonly string[]).includes(trimmed) ? (trimmed as AiRoleKey) : undefined;
}

function refreshDshSkills(
  dsh: { syncCompanyConfig(enterpriseId: string): Promise<unknown> } | undefined,
  enterpriseId: string,
): void {
  void dsh?.syncCompanyConfig(enterpriseId).catch(() => {});
}

export function registerSkillRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    redis: RedisService;
    storage: StorageService;
    dsh?: { syncCompanyConfig(enterpriseId: string): Promise<unknown> };
  },
): void {
  app.get<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/ai-roles',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const officialCatalog = loadOfficialSkillPackages();
      const data = await listEnterpriseRolesAndSkills(deps.db, enterpriseId, { officialCatalog });
      return reply.send({
        runtime: AGENT_RUNTIME_META,
        ...data,
      });
    },
  );

  app.patch<{ Params: { enterpriseId: string; skillKey: string } }>(
    '/api/enterprises/:enterpriseId/skills/official/:skillKey',
    async (request, reply) => {
      const { enterpriseId, skillKey } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(toggleEnterpriseSkillSchema, request.body, 'skill.official.toggle');
      const result = await toggleOfficialSkill(deps.db, {
        enterpriseId,
        skillKey,
        enabled: input.enabled,
        userId: user.id,
      });
      refreshDshSkills(deps.dsh, enterpriseId);
      return reply.send(result);
    },
  );

  app.get<{ Params: { enterpriseId: string; skillKey: string }; Querystring: { path?: string } }>(
    '/api/enterprises/:enterpriseId/skills/official/:skillKey/files',
    async (request, reply) => {
      const { enterpriseId, skillKey } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const relPath = (request.query.path ?? '').trim();
      const found = readOfficialSkillFileContent(skillKey, relPath);
      if (!found) {
        throw new DomainError('NOT_FOUND', `官方技能附件不存在：${relPath}`, {
          operation: 'skill.official.file.read',
        });
      }
      return reply.send({
        file: found.file,
        content: found.content,
      });
    },
  );

  app.post<{ Params: { enterpriseId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(createCustomSkillSchema, request.body, 'skill.custom.create');
      const skill = await createCustomSkill(deps.db, {
        enterpriseId,
        userId: user.id,
        ...input,
      });
      refreshDshSkills(deps.dsh, enterpriseId);
      return reply.code(201).send({ skill });
    },
  );

  app.patch<{ Params: { enterpriseId: string; skillId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId',
    async (request, reply) => {
      const { enterpriseId, skillId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const input = parseOrThrow(updateCustomSkillSchema, request.body, 'skill.custom.update');
      const skill = await updateCustomSkill(deps.db, {
        enterpriseId,
        skillId,
        userId: user.id,
        ...input,
      });
      refreshDshSkills(deps.dsh, enterpriseId);
      return reply.send({ skill });
    },
  );

  app.delete<{ Params: { enterpriseId: string; skillId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId',
    async (request, reply) => {
      const { enterpriseId, skillId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const result = await deleteCustomSkill(deps.db, {
        enterpriseId,
        skillId,
        userId: user.id,
      });
      await Promise.all(
        result.objectKeys.map((key) => deps.storage.deleteObject(key).catch(() => undefined)),
      );
      refreshDshSkills(deps.dsh, enterpriseId);
      return reply.send({ ok: result.ok, id: result.id });
    },
  );

  app.post<{ Params: { enterpriseId: string; skillId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId/files',
    async (request, reply) => {
      const { enterpriseId, skillId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');

      if (!Buffer.isBuffer(request.body)) {
        throw new DomainError('VALIDATION_ERROR', '请使用 application/octet-stream 上传文件内容', {
          operation: 'skill.file.upload',
        });
      }

      const body = request.body;
      if (body.length === 0 || body.length > SKILL_PACKAGE_LIMITS.maxSingleFileBytes) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `文件大小需在 1 字节至 ${Math.round(SKILL_PACKAGE_LIMITS.maxSingleFileBytes / 1024)}KB 之间`,
          { operation: 'skill.file.upload' },
        );
      }

      const rawCategory = decodeHeaderValue(request.headers['x-file-category']).trim() as SkillFileCategory;
      if (!(SKILL_FILE_CATEGORIES as readonly string[]).includes(rawCategory)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          `非法的目录分类：${rawCategory || '空'}（可选：reference、template、script）`,
          { operation: 'skill.file.upload', field: 'category' },
        );
      }

      const rawName = decodeHeaderValue(request.headers['x-file-name']);
      const validated = validateSkillFileRelativePath(rawCategory, rawName);
      assertUtf8TextBuffer(body, validated.relativePath);

      const fileId = randomUUID();
      const sha256 = createHash('sha256').update(body).digest('hex');
      const objectKey = buildSkillFileObjectKey(enterpriseId, skillId, validated.relativePath);

      await deps.storage.putObject({
        key: objectKey,
        body,
        contentType: validated.mimeType,
        sha256,
      });

      try {
        const result = await attachCustomSkillFileRecord(deps.db, {
          id: fileId,
          enterpriseId,
          customSkillId: skillId,
          userId: user.id,
          category: rawCategory,
          relativePath: validated.relativePath,
          filename: validated.filename,
          objectKey,
          mimeType: validated.mimeType,
          sizeBytes: body.length,
          sha256,
          executionPolicy: 'disabled_untrusted',
        });
        if (result.previousObjectKey) {
          await deps.storage.deleteObject(result.previousObjectKey).catch(() => undefined);
        }
        refreshDshSkills(deps.dsh, enterpriseId);
        return reply.code(201).send({ file: result.file });
      } catch (error) {
        await deps.storage.deleteObject(objectKey).catch(() => undefined);
        throw error;
      }
    },
  );

  app.get<{ Params: { enterpriseId: string; skillId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId/snapshots',
    async (request, reply) => {
      const { enterpriseId, skillId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const snapshots = await listCustomSkillSnapshots(deps.db, enterpriseId, skillId);
      return reply.send({ snapshots });
    },
  );

  app.post<{ Params: { enterpriseId: string; skillId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId/rollback',
    async (request, reply) => {
      const { enterpriseId, skillId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const body = (request.body ?? {}) as { targetVersion?: unknown; reason?: unknown };
      const targetVersion = Number(body.targetVersion);
      if (!Number.isInteger(targetVersion) || targetVersion < 1) {
        throw new DomainError('VALIDATION_ERROR', 'targetVersion 必须为大于 0 的整数', {
          operation: 'skill.custom.rollback',
          field: 'targetVersion',
        });
      }
      const skill = await rollbackCustomSkillToVersion(deps.db, {
        enterpriseId,
        skillId,
        targetVersion,
        userId: user.id,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      refreshDshSkills(deps.dsh, enterpriseId);
      return reply.send({ skill });
    },
  );

  app.get<{ Params: { enterpriseId: string; skillId: string; fileId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId/files/:fileId',
    async (request, reply) => {
      const { enterpriseId, skillId, fileId } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');
      const record = await getCustomSkillFileRecord(deps.db, enterpriseId, skillId, fileId);
      const { buffer } = await deps.storage.getObjectBuffer(record.objectKey);
      return reply.send({
        file: {
          id: record.id,
          category: record.category,
          relativePath: record.relativePath,
          filename: record.filename,
          mimeType: record.mimeType,
          sizeBytes: record.sizeBytes,
          sha256: record.sha256,
          executionPolicy: record.executionPolicy,
          createdAt: record.createdAt.toISOString(),
        },
        content: buffer.toString('utf8'),
      });
    },
  );

  app.delete<{ Params: { enterpriseId: string; skillId: string; fileId: string } }>(
    '/api/enterprises/:enterpriseId/skills/custom/:skillId/files/:fileId',
    async (request, reply) => {
      const { enterpriseId, skillId, fileId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');
      const deleted = await deleteCustomSkillFileRecord(deps.db, {
        enterpriseId,
        customSkillId: skillId,
        fileId,
        userId: user.id,
      });
      await deps.storage.deleteObject(deleted.objectKey).catch(() => undefined);
      refreshDshSkills(deps.dsh, enterpriseId);
      return reply.send({ ok: deleted.ok, id: deleted.id });
    },
  );

  app.post<{
    Params: { enterpriseId: string };
    Querystring: { roleKey?: string; overwrite?: string };
  }>(
    '/api/enterprises/:enterpriseId/skills/custom/import-zip',
    async (request, reply) => {
      const { enterpriseId } = request.params;
      const { user } = await requireEnterprisePermission(request, deps, enterpriseId, 'members:manage');

      if (!Buffer.isBuffer(request.body)) {
        throw new DomainError(
          'VALIDATION_ERROR',
          '请使用 application/zip 或 application/octet-stream 上传 .zip 技能包',
          { operation: 'skill.zip.import' },
        );
      }

      const fallbackRoleKey =
        parseRoleKeyOptional(request.query.roleKey) ??
        parseRoleKeyOptional(decodeHeaderValue(request.headers['x-role-key']));
      const overwrite =
        request.query.overwrite === 'true' ||
        request.query.overwrite === '1' ||
        decodeHeaderValue(request.headers['x-overwrite']) === 'true';

      const validatedPkg = parseAndValidateSkillZip(request.body, { fallbackRoleKey });
      const roleKey = validatedPkg.parsedSkill.roleKey!;
      const shortRole = roleKey.replace(/^role_/, '');
      const normalizedKey =
        validatedPkg.parsedSkill.skillKey?.trim() ||
        `custom.${shortRole}.${skillKeyToDirName(validatedPkg.packageDirName).slice(0, 24)}-${randomUUID().slice(0, 6)}`;

      const targetSkillId = randomUUID();
      const uploadedKeys: string[] = [];
      const fileEntries = validatedPkg.files.map((f) => {
        const id = randomUUID();
        const objectKey = buildSkillFileObjectKey(enterpriseId, targetSkillId, `${id}-${f.relativePath}`);
        return { ...f, id, objectKey };
      });

      try {
        for (const f of fileEntries) {
          await deps.storage.putObject({
            key: f.objectKey,
            body: f.buffer,
            contentType: f.mimeType,
            sha256: f.sha256,
          });
          uploadedKeys.push(f.objectKey);
        }

        const result = await importCustomSkillPackage(deps.db, {
          enterpriseId,
          userId: user.id,
          skillId: targetSkillId,
          roleKey,
          skillKey: normalizedKey,
          name: validatedPkg.parsedSkill.name,
          triggerHint: validatedPkg.parsedSkill.triggerHint,
          instructions: validatedPkg.parsedSkill.instructions,
          outputFormat: validatedPkg.parsedSkill.outputFormat,
          guardChecklist: validatedPkg.parsedSkill.guardChecklist,
          overwrite,
          files: fileEntries.map((f) => ({
            id: f.id,
            category: f.category,
            relativePath: f.relativePath,
            filename: f.filename,
            objectKey: f.objectKey,
            mimeType: f.mimeType,
            sizeBytes: f.sizeBytes,
            sha256: f.sha256,
            executionPolicy: 'disabled_untrusted',
          })),
        });

        await Promise.all(
          result.obsoleteObjectKeys.map((key) => deps.storage.deleteObject(key).catch(() => undefined)),
        );

        refreshDshSkills(deps.dsh, enterpriseId);
        return reply.code(201).send({
          skill: result.skill,
          importedFilesCount: result.importedFilesCount,
          scriptsUntrustedCount: result.scriptsUntrustedCount,
        });
      } catch (error) {
        await Promise.all(
          uploadedKeys.map((key) => deps.storage.deleteObject(key).catch(() => undefined)),
        );
        throw error;
      }
    },
  );

  app.get<{ Params: { enterpriseId: string; skillKey: string } }>(
    '/api/enterprises/:enterpriseId/skills/:skillKey/export.zip',
    async (request, reply) => {
      const { enterpriseId, skillKey } = request.params;
      await requireEnterpriseMember(request, deps, enterpriseId, 'member');

      const official = getOfficialSkillPackage(skillKey);
      if (official) {
        const dirName = skillKeyToDirName(official.skillKey);
        const entries = [
          { path: `${dirName}/SKILL.md`, content: official.skillMd },
          ...official.files.map((f) => ({
            path: `${dirName}/${f.relativePath}`,
            content: official.fileContents[f.relativePath] ?? '',
          })),
        ];
        const zipBuf = buildZipArchive(entries);
        return reply
          .header('content-type', 'application/zip')
          .header('content-disposition', `attachment; filename="${dirName}.zip"`)
          .header('x-content-type-options', 'nosniff')
          .send(zipBuf);
      }

      const custom = await getCustomSkillByIdOrKey(deps.db, enterpriseId, { skillKey });
      if (!custom) {
        throw new DomainError('NOT_FOUND', `技能不存在：${skillKey}`, { operation: 'skill.zip.export' });
      }

      const dirName = skillKeyToDirName(custom.skill.skillKey);
      const fileEntries = await Promise.all(
        custom.fileRows.map(async (row) => {
          const { buffer } = await deps.storage.getObjectBuffer(row.objectKey);
          return { path: `${dirName}/${row.relativePath}`, content: buffer };
        }),
      );
      const zipBuf = buildZipArchive([
        { path: `${dirName}/SKILL.md`, content: custom.skill.skillMd },
        ...fileEntries,
      ]);
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${dirName}.zip"`)
        .header('x-content-type-options', 'nosniff')
        .send(zipBuf);
    },
  );
}
