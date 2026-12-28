import { randomUUID } from 'node:crypto';
import {
  AI_ROLE_SPECS,
  DomainError,
  OFFICIAL_SKILL_MAP,
  OFFICIAL_SKILLS,
  parseSkillMarkdown,
  renderSkillMarkdown,
  type AiRoleKey,
  type OfficialSkillSeed,
  type SkillDefinition,
  type SkillFileCategory,
  type SkillPackageFile,
  type SkillScriptExecutionPolicy,
} from '@dofwd-company/contracts';
import {
  enterpriseCustomSkillSnapshots,
  enterpriseCustomSkills,
  enterpriseSkillBindings,
  enterpriseSkillFiles,
  type AppDatabase,
} from '@dofwd-company/db';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { appendAuditLog } from './control-service.js';

export interface OfficialSkillBindingRow {
  skillKey: string;
  enabled: boolean;
}

export interface OfficialSkillPackageSeed extends OfficialSkillSeed {
  skillMd?: string;
  files?: SkillPackageFile[];
}

export interface CustomSkillRow {
  id: string;
  roleKey: string;
  skillKey: string;
  name: string;
  triggerHint: string;
  instructions: string;
  outputFormat: string;
  guardChecklistJson: string[];
  skillMd?: string | null;
  version: number;
  enabled: boolean;
}

export interface CustomSkillFileRow {
  id: string;
  customSkillId: string;
  category: SkillFileCategory;
  relativePath: string;
  filename: string;
  objectKey?: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  executionPolicy: SkillScriptExecutionPolicy;
  createdAt?: Date;
}

function toSkillPackageFile(row: CustomSkillFileRow): SkillPackageFile {
  return {
    id: row.id,
    category: row.category,
    relativePath: row.relativePath,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    executionPolicy: row.executionPolicy,
    ...(row.createdAt ? { createdAt: row.createdAt.toISOString() } : {}),
  };
}

function toCustomSkillDefinition(
  row: CustomSkillRow,
  files: SkillPackageFile[],
): SkillDefinition {
  const guardChecklist = Array.isArray(row.guardChecklistJson) ? row.guardChecklistJson : [];
  const skillMd =
    row.skillMd && row.skillMd.trim().length > 0
      ? row.skillMd
      : renderSkillMarkdown({
          name: row.name,
          skillKey: row.skillKey,
          roleKey: row.roleKey as AiRoleKey,
          triggerHint: row.triggerHint,
          instructions: row.instructions,
          outputFormat: row.outputFormat,
          guardChecklist,
          defaultEnabled: true,
          version: row.version,
        });

  return {
    id: row.id,
    skillKey: row.skillKey,
    roleKey: row.roleKey as AiRoleKey,
    name: row.name,
    source: 'custom',
    triggerHint: row.triggerHint,
    instructions: row.instructions,
    outputFormat: row.outputFormat,
    guardChecklist,
    defaultEnabled: true,
    version: row.version,
    enabled: row.enabled,
    skillMd,
    files,
  };
}

/**
 * Pure merge of official catalog defaults (with optional disk SKILL.md & files),
 * enterprise toggle overrides, custom skills, and attached custom skill files.
 */
export function mergeRoleSkills(
  officialCatalog: readonly OfficialSkillPackageSeed[],
  bindings: readonly OfficialSkillBindingRow[],
  customRows: readonly CustomSkillRow[],
  customFiles: readonly CustomSkillFileRow[] = [],
): SkillDefinition[] {
  const bindingMap = new Map(bindings.map((b) => [b.skillKey, b.enabled]));
  const filesBySkillId = new Map<string, SkillPackageFile[]>();

  for (const row of customFiles) {
    const list = filesBySkillId.get(row.customSkillId) ?? [];
    list.push(toSkillPackageFile(row));
    filesBySkillId.set(row.customSkillId, list);
  }

  const platformItems: SkillDefinition[] = officialCatalog.map((seed) => ({
    id: `official:${seed.skillKey}`,
    skillKey: seed.skillKey,
    roleKey: seed.roleKey,
    name: seed.name,
    source: 'platform',
    triggerHint: seed.triggerHint,
    instructions: seed.instructions,
    outputFormat: seed.outputFormat,
    guardChecklist: [...seed.guardChecklist],
    defaultEnabled: seed.defaultEnabled,
    version: seed.version,
    enabled: bindingMap.has(seed.skillKey) ? Boolean(bindingMap.get(seed.skillKey)) : seed.defaultEnabled,
    skillMd:
      seed.skillMd ??
      renderSkillMarkdown({
        name: seed.name,
        skillKey: seed.skillKey,
        roleKey: seed.roleKey,
        triggerHint: seed.triggerHint,
        instructions: seed.instructions,
        outputFormat: seed.outputFormat,
        guardChecklist: seed.guardChecklist,
        defaultEnabled: seed.defaultEnabled,
        version: seed.version,
      }),
    files: seed.files ? [...seed.files] : [],
  }));

  const customItems: SkillDefinition[] = customRows.map((row) =>
    toCustomSkillDefinition(row, filesBySkillId.get(row.id) ?? []),
  );

  return [...platformItems, ...customItems];
}

/**
 * Pure selector returning the effective active skills for a given role.
 */
export function selectEffectiveSkills(
  allSkills: readonly SkillDefinition[],
  roleKey: AiRoleKey,
  overrideKeys?: readonly string[] | null,
): SkillDefinition[] {
  const roleSkills = allSkills.filter((s) => s.roleKey === roleKey);
  if (overrideKeys === undefined || overrideKeys === null) {
    return roleSkills.filter((s) => s.enabled);
  }
  const allowed = new Set(overrideKeys);
  return roleSkills
    .filter((s) => allowed.has(s.skillKey))
    .map((s) => ({ ...s, enabled: true }));
}

export function buildSkillFileObjectKey(
  enterpriseId: string,
  customSkillId: string,
  relativePath: string,
): string {
  return `enterprises/${enterpriseId}/skills/${customSkillId}/${relativePath}`;
}

export async function listEnterpriseRolesAndSkills(
  db: AppDatabase,
  enterpriseId: string,
  options?: { officialCatalog?: readonly OfficialSkillPackageSeed[] },
) {
  const [bindings, customRows, customFiles] = await Promise.all([
    db
      .select({
        skillKey: enterpriseSkillBindings.skillKey,
        enabled: enterpriseSkillBindings.enabled,
      })
      .from(enterpriseSkillBindings)
      .where(eq(enterpriseSkillBindings.enterpriseId, enterpriseId)),
    db
      .select({
        id: enterpriseCustomSkills.id,
        roleKey: enterpriseCustomSkills.roleKey,
        skillKey: enterpriseCustomSkills.skillKey,
        name: enterpriseCustomSkills.name,
        triggerHint: enterpriseCustomSkills.triggerHint,
        instructions: enterpriseCustomSkills.instructions,
        outputFormat: enterpriseCustomSkills.outputFormat,
        guardChecklistJson: enterpriseCustomSkills.guardChecklistJson,
        skillMd: enterpriseCustomSkills.skillMd,
        version: enterpriseCustomSkills.version,
        enabled: enterpriseCustomSkills.enabled,
      })
      .from(enterpriseCustomSkills)
      .where(eq(enterpriseCustomSkills.enterpriseId, enterpriseId))
      .orderBy(asc(enterpriseCustomSkills.createdAt)),
    db
      .select({
        id: enterpriseSkillFiles.id,
        customSkillId: enterpriseSkillFiles.customSkillId,
        category: enterpriseSkillFiles.category,
        relativePath: enterpriseSkillFiles.relativePath,
        filename: enterpriseSkillFiles.filename,
        mimeType: enterpriseSkillFiles.mimeType,
        sizeBytes: enterpriseSkillFiles.sizeBytes,
        sha256: enterpriseSkillFiles.sha256,
        executionPolicy: enterpriseSkillFiles.executionPolicy,
        createdAt: enterpriseSkillFiles.createdAt,
      })
      .from(enterpriseSkillFiles)
      .where(eq(enterpriseSkillFiles.enterpriseId, enterpriseId))
      .orderBy(asc(enterpriseSkillFiles.relativePath)),
  ]);

  const skills = mergeRoleSkills(
    options?.officialCatalog ?? OFFICIAL_SKILLS,
    bindings,
    customRows,
    customFiles,
  );
  return {
    roles: AI_ROLE_SPECS,
    skills,
  };
}

export async function resolveEffectiveSkillsForRole(
  db: AppDatabase,
  enterpriseId: string,
  roleKey: AiRoleKey,
  overrideSkillKeys?: readonly string[] | null,
): Promise<SkillDefinition[]> {
  const { skills } = await listEnterpriseRolesAndSkills(db, enterpriseId);
  return selectEffectiveSkills(skills, roleKey, overrideSkillKeys);
}

export async function toggleOfficialSkill(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    skillKey: string;
    enabled: boolean;
    userId: string;
  },
) {
  const official = OFFICIAL_SKILL_MAP[input.skillKey];
  if (!official) {
    throw new DomainError('NOT_FOUND', `官方技能不存在：${input.skillKey}`, {
      operation: 'skill.official.toggle',
    });
  }

  return db.transaction(async (tx) => {
    const now = new Date();
    const [existing] = await tx
      .select({ id: enterpriseSkillBindings.id })
      .from(enterpriseSkillBindings)
      .where(
        and(
          eq(enterpriseSkillBindings.enterpriseId, input.enterpriseId),
          eq(enterpriseSkillBindings.skillKey, input.skillKey),
        ),
      );

    if (existing) {
      await tx
        .update(enterpriseSkillBindings)
        .set({ enabled: input.enabled, updatedByUserId: input.userId, updatedAt: now })
        .where(eq(enterpriseSkillBindings.id, existing.id));
    } else {
      await tx.insert(enterpriseSkillBindings).values({
        enterpriseId: input.enterpriseId,
        skillKey: input.skillKey,
        enabled: input.enabled,
        updatedByUserId: input.userId,
        updatedAt: now,
      });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: input.enabled ? 'skill.official_enabled' : 'skill.official_disabled',
      targetType: 'role_skill',
      targetId: input.skillKey,
      outcome: 'allowed',
      metadata: { skillKey: input.skillKey, roleKey: official.roleKey, enabled: input.enabled },
    });

    return { skillKey: input.skillKey, enabled: input.enabled, updatedAt: now };
  });
}

function generateCustomSkillKey(roleKey: AiRoleKey): string {
  const shortRole = roleKey.replace(/^role_/, '');
  return `custom.${shortRole}.${randomUUID().slice(0, 8)}`;
}

export async function createCustomSkill(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    roleKey: AiRoleKey;
    skillKey?: string;
    name?: string;
    triggerHint?: string;
    instructions?: string;
    outputFormat?: string;
    guardChecklist?: string[];
    skillMd?: string;
    enabled: boolean;
  },
) {
  let effectiveRoleKey = input.roleKey;
  let name = input.name?.trim() ?? '';
  let triggerHint = input.triggerHint?.trim() ?? '';
  let instructions = input.instructions?.trim() ?? '';
  let outputFormat = input.outputFormat?.trim() ?? '';
  let guardChecklist = input.guardChecklist ?? [];
  let skillKey = input.skillKey?.trim() ?? '';

  if (input.skillMd && input.skillMd.trim().length > 0) {
    const parsed = parseSkillMarkdown(input.skillMd, {
      roleKey: input.roleKey,
      skillKey: skillKey || undefined,
    });
    effectiveRoleKey = parsed.roleKey ?? input.roleKey;
    name = parsed.name;
    triggerHint = parsed.triggerHint;
    instructions = parsed.instructions;
    outputFormat = parsed.outputFormat;
    guardChecklist = parsed.guardChecklist;
    if (!skillKey && parsed.skillKey) skillKey = parsed.skillKey;
  }

  if (!skillKey) skillKey = generateCustomSkillKey(effectiveRoleKey);

  if (OFFICIAL_SKILL_MAP[skillKey]) {
    throw new DomainError('CONFLICT', `技能标识 ${skillKey} 与官方标准技能冲突`, {
      operation: 'skill.custom.create',
      field: 'skillKey',
    });
  }

  const canonicalSkillMd = renderSkillMarkdown({
    name,
    skillKey,
    roleKey: effectiveRoleKey,
    triggerHint,
    instructions,
    outputFormat,
    guardChecklist,
    defaultEnabled: true,
    version: 1,
  });

  return db.transaction(async (tx) => {
    const [dup] = await tx
      .select({ id: enterpriseCustomSkills.id })
      .from(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
          eq(enterpriseCustomSkills.skillKey, skillKey),
        ),
      );
    if (dup) {
      throw new DomainError('CONFLICT', `技能标识 ${skillKey} 已存在`, {
        operation: 'skill.custom.create',
        field: 'skillKey',
      });
    }

    const [created] = await tx
      .insert(enterpriseCustomSkills)
      .values({
        enterpriseId: input.enterpriseId,
        roleKey: effectiveRoleKey,
        skillKey,
        name,
        triggerHint,
        instructions,
        outputFormat,
        guardChecklistJson: guardChecklist,
        skillMd: canonicalSkillMd,
        version: 1,
        enabled: input.enabled,
        createdByUserId: input.userId,
      })
      .returning();

    if (!created) {
      throw new DomainError('PERMANENT_FAILURE', '创建自定义技能失败', {
        operation: 'skill.custom.create',
      });
    }

    await tx.insert(enterpriseCustomSkillSnapshots).values({
      enterpriseId: input.enterpriseId,
      customSkillId: created.id,
      version: created.version,
      parentVersion: null,
      name: created.name,
      triggerHint: created.triggerHint,
      instructions: created.instructions,
      outputFormat: created.outputFormat,
      guardChecklistJson: created.guardChecklistJson ?? [],
      skillMd: created.skillMd,
      filesManifestJson: [],
      changeNote: '初始创建',
      createdByUserId: input.userId,
    });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.custom_created',
      targetType: 'enterprise_custom_skill',
      targetId: created.id,
      outcome: 'allowed',
      metadata: { skillKey: created.skillKey, roleKey: created.roleKey, name: created.name },
    });

    return toCustomSkillDefinition(created, []);
  });
}

export async function updateCustomSkill(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    skillId: string;
    userId: string;
    name?: string;
    triggerHint?: string;
    instructions?: string;
    outputFormat?: string;
    guardChecklist?: string[];
    skillMd?: string;
    enabled?: boolean;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.skillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      );
    if (!existing) {
      throw new DomainError('NOT_FOUND', '自定义技能不存在', {
        operation: 'skill.custom.update',
      });
    }

    let nextName = input.name ?? existing.name;
    let nextTrigger = input.triggerHint ?? existing.triggerHint;
    let nextInstructions = input.instructions ?? existing.instructions;
    let nextOutputFormat = input.outputFormat ?? existing.outputFormat;
    let nextGuards = input.guardChecklist ?? existing.guardChecklistJson;

    if (input.skillMd && input.skillMd.trim().length > 0) {
      const parsed = parseSkillMarkdown(input.skillMd, {
        roleKey: existing.roleKey as AiRoleKey,
        skillKey: existing.skillKey,
      });
      nextName = parsed.name;
      nextTrigger = parsed.triggerHint;
      nextInstructions = parsed.instructions;
      nextOutputFormat = parsed.outputFormat;
      nextGuards = parsed.guardChecklist;
    }

    const contentChanged =
      nextName !== existing.name ||
      nextTrigger !== existing.triggerHint ||
      nextInstructions !== existing.instructions ||
      nextOutputFormat !== existing.outputFormat ||
      JSON.stringify(nextGuards) !== JSON.stringify(existing.guardChecklistJson);

    const nextVersion = contentChanged ? existing.version + 1 : existing.version;
    const nextSkillMd = renderSkillMarkdown({
      name: nextName,
      skillKey: existing.skillKey,
      roleKey: existing.roleKey as AiRoleKey,
      triggerHint: nextTrigger,
      instructions: nextInstructions,
      outputFormat: nextOutputFormat,
      guardChecklist: nextGuards,
      defaultEnabled: true,
      version: nextVersion,
    });

    const [updated] = await tx
      .update(enterpriseCustomSkills)
      .set({
        name: nextName,
        triggerHint: nextTrigger,
        instructions: nextInstructions,
        outputFormat: nextOutputFormat,
        guardChecklistJson: nextGuards,
        skillMd: nextSkillMd,
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        version: nextVersion,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.skillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();

    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '更新自定义技能失败', {
        operation: 'skill.custom.update',
      });
    }

    const fileRows = await tx
      .select({
        id: enterpriseSkillFiles.id,
        customSkillId: enterpriseSkillFiles.customSkillId,
        category: enterpriseSkillFiles.category,
        relativePath: enterpriseSkillFiles.relativePath,
        filename: enterpriseSkillFiles.filename,
        mimeType: enterpriseSkillFiles.mimeType,
        sizeBytes: enterpriseSkillFiles.sizeBytes,
        sha256: enterpriseSkillFiles.sha256,
        executionPolicy: enterpriseSkillFiles.executionPolicy,
        createdAt: enterpriseSkillFiles.createdAt,
      })
      .from(enterpriseSkillFiles)
      .where(
        and(
          eq(enterpriseSkillFiles.enterpriseId, input.enterpriseId),
          eq(enterpriseSkillFiles.customSkillId, input.skillId),
        ),
      )
      .orderBy(asc(enterpriseSkillFiles.relativePath));

    if (contentChanged) {
      await tx.insert(enterpriseCustomSkillSnapshots).values({
        enterpriseId: input.enterpriseId,
        customSkillId: updated.id,
        version: updated.version,
        parentVersion: existing.version,
        name: updated.name,
        triggerHint: updated.triggerHint,
        instructions: updated.instructions,
        outputFormat: updated.outputFormat,
        guardChecklistJson: updated.guardChecklistJson ?? [],
        skillMd: updated.skillMd,
        filesManifestJson: fileRows.map((f) => ({
          relativePath: f.relativePath,
          category: f.category,
          sha256: f.sha256,
          sizeBytes: f.sizeBytes,
        })),
        changeNote: `自 v${existing.version} 更新至 v${updated.version}`,
        createdByUserId: input.userId,
      });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.custom_updated',
      targetType: 'enterprise_custom_skill',
      targetId: updated.id,
      outcome: 'allowed',
      metadata: { skillKey: updated.skillKey, version: updated.version, enabled: updated.enabled },
    });

    return toCustomSkillDefinition(updated, fileRows.map(toSkillPackageFile));
  });
}

export async function listCustomSkillSnapshots(
  db: AppDatabase,
  enterpriseId: string,
  skillId: string,
) {
  return db
    .select()
    .from(enterpriseCustomSkillSnapshots)
    .where(
      and(
        eq(enterpriseCustomSkillSnapshots.enterpriseId, enterpriseId),
        eq(enterpriseCustomSkillSnapshots.customSkillId, skillId),
      ),
    )
    .orderBy(desc(enterpriseCustomSkillSnapshots.version));
}

export async function rollbackCustomSkillToVersion(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    skillId: string;
    targetVersion: number;
    userId: string;
    reason?: string;
  },
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.skillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      );
    if (!existing) {
      throw new DomainError('NOT_FOUND', '自定义技能不存在', { operation: 'skill.custom.rollback' });
    }

    const [snapshot] = await tx
      .select()
      .from(enterpriseCustomSkillSnapshots)
      .where(
        and(
          eq(enterpriseCustomSkillSnapshots.enterpriseId, input.enterpriseId),
          eq(enterpriseCustomSkillSnapshots.customSkillId, input.skillId),
          eq(enterpriseCustomSkillSnapshots.version, input.targetVersion),
        ),
      );
    if (!snapshot) {
      throw new DomainError('NOT_FOUND', `未找到可恢复的版本快照 v${input.targetVersion}`, {
        operation: 'skill.custom.rollback',
        field: 'targetVersion',
      });
    }

    const nextVersion = existing.version + 1;
    const restoredSkillMd = renderSkillMarkdown({
      name: snapshot.name,
      skillKey: existing.skillKey,
      roleKey: existing.roleKey as AiRoleKey,
      triggerHint: snapshot.triggerHint,
      instructions: snapshot.instructions,
      outputFormat: snapshot.outputFormat,
      guardChecklist: snapshot.guardChecklistJson ?? [],
      defaultEnabled: true,
      version: nextVersion,
    });

    const [updated] = await tx
      .update(enterpriseCustomSkills)
      .set({
        name: snapshot.name,
        triggerHint: snapshot.triggerHint,
        instructions: snapshot.instructions,
        outputFormat: snapshot.outputFormat,
        guardChecklistJson: snapshot.guardChecklistJson ?? [],
        skillMd: restoredSkillMd,
        version: nextVersion,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.skillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();
    if (!updated) {
      throw new DomainError('PERMANENT_FAILURE', '回滚自定义技能失败', { operation: 'skill.custom.rollback' });
    }

    const fileRows = await tx
      .select({
        id: enterpriseSkillFiles.id,
        customSkillId: enterpriseSkillFiles.customSkillId,
        category: enterpriseSkillFiles.category,
        relativePath: enterpriseSkillFiles.relativePath,
        filename: enterpriseSkillFiles.filename,
        mimeType: enterpriseSkillFiles.mimeType,
        sizeBytes: enterpriseSkillFiles.sizeBytes,
        sha256: enterpriseSkillFiles.sha256,
        executionPolicy: enterpriseSkillFiles.executionPolicy,
        createdAt: enterpriseSkillFiles.createdAt,
      })
      .from(enterpriseSkillFiles)
      .where(
        and(
          eq(enterpriseSkillFiles.enterpriseId, input.enterpriseId),
          eq(enterpriseSkillFiles.customSkillId, input.skillId),
        ),
      )
      .orderBy(asc(enterpriseSkillFiles.relativePath));

    await tx.insert(enterpriseCustomSkillSnapshots).values({
      enterpriseId: input.enterpriseId,
      customSkillId: updated.id,
      version: nextVersion,
      parentVersion: existing.version,
      name: updated.name,
      triggerHint: updated.triggerHint,
      instructions: updated.instructions,
      outputFormat: updated.outputFormat,
      guardChecklistJson: updated.guardChecklistJson ?? [],
      skillMd: updated.skillMd,
      filesManifestJson: fileRows.map((f) => ({
        relativePath: f.relativePath,
        category: f.category,
        sha256: f.sha256,
        sizeBytes: f.sizeBytes,
      })),
      changeNote: input.reason?.trim() || `回滚恢复至 v${input.targetVersion} 内容`,
      createdByUserId: input.userId,
    });

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.custom_rolled_back',
      targetType: 'enterprise_custom_skill',
      targetId: updated.id,
      outcome: 'allowed',
      reason: input.reason ?? null,
      metadata: {
        skillKey: updated.skillKey,
        previousVersion: existing.version,
        restoredFromVersion: input.targetVersion,
        nextVersion,
      },
    });

    return toCustomSkillDefinition(updated, fileRows.map(toSkillPackageFile));
  });
}

export async function deleteCustomSkill(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    skillId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const fileRows = await tx
      .select({ objectKey: enterpriseSkillFiles.objectKey })
      .from(enterpriseSkillFiles)
      .where(
        and(
          eq(enterpriseSkillFiles.enterpriseId, input.enterpriseId),
          eq(enterpriseSkillFiles.customSkillId, input.skillId),
        ),
      );

    const [deleted] = await tx
      .delete(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.skillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();
    if (!deleted) {
      throw new DomainError('NOT_FOUND', '自定义技能不存在', {
        operation: 'skill.custom.delete',
      });
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.custom_deleted',
      targetType: 'enterprise_custom_skill',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: { skillKey: deleted.skillKey, name: deleted.name, removedFiles: fileRows.length },
    });

    return { ok: true, id: deleted.id, objectKeys: fileRows.map((f) => f.objectKey) };
  });
}

export async function getCustomSkillByIdOrKey(
  db: AppDatabase,
  enterpriseId: string,
  selector: { id?: string; skillKey?: string },
) {
  const cond = selector.id
    ? and(eq(enterpriseCustomSkills.enterpriseId, enterpriseId), eq(enterpriseCustomSkills.id, selector.id))
    : and(
        eq(enterpriseCustomSkills.enterpriseId, enterpriseId),
        eq(enterpriseCustomSkills.skillKey, selector.skillKey ?? ''),
      );
  const [skillRow] = await db.select().from(enterpriseCustomSkills).where(cond);
  if (!skillRow) return null;

  const fileRows = await db
    .select()
    .from(enterpriseSkillFiles)
    .where(
      and(
        eq(enterpriseSkillFiles.enterpriseId, enterpriseId),
        eq(enterpriseSkillFiles.customSkillId, skillRow.id),
      ),
    )
    .orderBy(asc(enterpriseSkillFiles.relativePath));

  return {
    skill: toCustomSkillDefinition(skillRow, fileRows.map(toSkillPackageFile)),
    fileRows,
  };
}

export async function attachCustomSkillFileRecord(
  db: AppDatabase,
  input: {
    id: string;
    enterpriseId: string;
    customSkillId: string;
    userId: string;
    category: SkillFileCategory;
    relativePath: string;
    filename: string;
    objectKey: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    executionPolicy?: SkillScriptExecutionPolicy;
  },
) {
  return db.transaction(async (tx) => {
    const [skill] = await tx
      .select({ id: enterpriseCustomSkills.id, version: enterpriseCustomSkills.version })
      .from(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.customSkillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      );
    if (!skill) {
      throw new DomainError('NOT_FOUND', '自定义技能不存在', { operation: 'skill.file.upload' });
    }

    const [existing] = await tx
      .select()
      .from(enterpriseSkillFiles)
      .where(
        and(
          eq(enterpriseSkillFiles.customSkillId, input.customSkillId),
          eq(enterpriseSkillFiles.relativePath, input.relativePath),
        ),
      );

    let saved;
    let previousObjectKey: string | null = null;
    if (existing) {
      previousObjectKey = existing.objectKey !== input.objectKey ? existing.objectKey : null;
      const [updated] = await tx
        .update(enterpriseSkillFiles)
        .set({
          category: input.category,
          filename: input.filename,
          objectKey: input.objectKey,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          // Enterprise-uploaded scripts are always locked to disabled_untrusted.
          executionPolicy: input.executionPolicy ?? 'disabled_untrusted',
          uploadedByUserId: input.userId,
          createdAt: new Date(),
        })
        .where(eq(enterpriseSkillFiles.id, existing.id))
        .returning();
      saved = updated;
    } else {
      const [inserted] = await tx
        .insert(enterpriseSkillFiles)
        .values({
          id: input.id,
          enterpriseId: input.enterpriseId,
          customSkillId: input.customSkillId,
          category: input.category,
          relativePath: input.relativePath,
          filename: input.filename,
          objectKey: input.objectKey,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          executionPolicy: input.executionPolicy ?? 'disabled_untrusted',
          uploadedByUserId: input.userId,
        })
        .returning();
      saved = inserted;
    }

    if (!saved) {
      throw new DomainError('PERMANENT_FAILURE', '保存技能包附件记录失败', {
        operation: 'skill.file.upload',
      });
    }

    await tx
      .update(enterpriseCustomSkills)
      .set({ version: skill.version + 1, updatedAt: new Date() })
      .where(eq(enterpriseCustomSkills.id, skill.id));

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.file_uploaded',
      targetType: 'enterprise_skill_file',
      targetId: saved.id,
      outcome: 'allowed',
      metadata: {
        customSkillId: input.customSkillId,
        relativePath: saved.relativePath,
        category: saved.category,
        executionPolicy: saved.executionPolicy,
      },
    });

    return { file: toSkillPackageFile(saved), previousObjectKey };
  });
}

export async function getCustomSkillFileRecord(
  db: AppDatabase,
  enterpriseId: string,
  customSkillId: string,
  fileId: string,
) {
  const [row] = await db
    .select()
    .from(enterpriseSkillFiles)
    .where(
      and(
        eq(enterpriseSkillFiles.id, fileId),
        eq(enterpriseSkillFiles.customSkillId, customSkillId),
        eq(enterpriseSkillFiles.enterpriseId, enterpriseId),
      ),
    );
  if (!row) {
    throw new DomainError('NOT_FOUND', '技能包附件不存在', { operation: 'skill.file.read' });
  }
  return row;
}

export async function deleteCustomSkillFileRecord(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    customSkillId: string;
    fileId: string;
    userId: string;
  },
) {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(enterpriseSkillFiles)
      .where(
        and(
          eq(enterpriseSkillFiles.id, input.fileId),
          eq(enterpriseSkillFiles.customSkillId, input.customSkillId),
          eq(enterpriseSkillFiles.enterpriseId, input.enterpriseId),
        ),
      )
      .returning();
    if (!deleted) {
      throw new DomainError('NOT_FOUND', '技能包附件不存在', { operation: 'skill.file.delete' });
    }

    const [skill] = await tx
      .select({ id: enterpriseCustomSkills.id, version: enterpriseCustomSkills.version })
      .from(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.id, input.customSkillId),
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
        ),
      );
    if (skill) {
      await tx
        .update(enterpriseCustomSkills)
        .set({ version: skill.version + 1, updatedAt: new Date() })
        .where(eq(enterpriseCustomSkills.id, skill.id));
    }

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.file_deleted',
      targetType: 'enterprise_skill_file',
      targetId: deleted.id,
      outcome: 'allowed',
      metadata: { customSkillId: input.customSkillId, relativePath: deleted.relativePath },
    });

    return { ok: true, id: deleted.id, objectKey: deleted.objectKey };
  });
}

export async function listCustomSkillFilesForSkills(
  db: AppDatabase,
  enterpriseId: string,
  customSkillIds: readonly string[],
) {
  if (customSkillIds.length === 0) return [];
  return db
    .select({
      customSkillId: enterpriseSkillFiles.customSkillId,
      category: enterpriseSkillFiles.category,
      relativePath: enterpriseSkillFiles.relativePath,
      objectKey: enterpriseSkillFiles.objectKey,
    })
    .from(enterpriseSkillFiles)
    .where(
      and(
        eq(enterpriseSkillFiles.enterpriseId, enterpriseId),
        inArray(enterpriseSkillFiles.customSkillId, [...customSkillIds]),
      ),
    )
    .orderBy(asc(enterpriseSkillFiles.relativePath));
}

export async function importCustomSkillPackage(
  db: AppDatabase,
  input: {
    enterpriseId: string;
    userId: string;
    skillId: string;
    roleKey: AiRoleKey;
    skillKey: string;
    name: string;
    triggerHint: string;
    instructions: string;
    outputFormat: string;
    guardChecklist: string[];
    overwrite?: boolean;
    files: Array<{
      id: string;
      category: SkillFileCategory;
      relativePath: string;
      filename: string;
      objectKey: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
      executionPolicy: SkillScriptExecutionPolicy;
    }>;
  },
) {
  if (OFFICIAL_SKILL_MAP[input.skillKey]) {
    throw new DomainError('CONFLICT', `技能标识 ${input.skillKey} 与官方标准技能冲突，请修改 skill_key 后再导入`, {
      operation: 'skill.zip.import',
      field: 'skillKey',
    });
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(enterpriseCustomSkills)
      .where(
        and(
          eq(enterpriseCustomSkills.enterpriseId, input.enterpriseId),
          eq(enterpriseCustomSkills.skillKey, input.skillKey),
        ),
      );

    let skillRow;
    let obsoleteObjectKeys: string[] = [];

    if (existing) {
      if (!input.overwrite) {
        throw new DomainError(
          'CONFLICT',
          `自定义技能标识 ${input.skillKey} 已存在，如需覆盖请勾选“覆盖同名技能”`,
          { operation: 'skill.zip.import', field: 'skillKey' },
        );
      }

      const oldFiles = await tx
        .select({ objectKey: enterpriseSkillFiles.objectKey })
        .from(enterpriseSkillFiles)
        .where(eq(enterpriseSkillFiles.customSkillId, existing.id));
      obsoleteObjectKeys = oldFiles.map((f) => f.objectKey);

      await tx.delete(enterpriseSkillFiles).where(eq(enterpriseSkillFiles.customSkillId, existing.id));

      const nextVersion = existing.version + 1;
      const skillMd = renderSkillMarkdown({
        name: input.name,
        skillKey: input.skillKey,
        roleKey: input.roleKey,
        triggerHint: input.triggerHint,
        instructions: input.instructions,
        outputFormat: input.outputFormat,
        guardChecklist: input.guardChecklist,
        defaultEnabled: true,
        version: nextVersion,
      });

      const [updated] = await tx
        .update(enterpriseCustomSkills)
        .set({
          roleKey: input.roleKey,
          name: input.name,
          triggerHint: input.triggerHint,
          instructions: input.instructions,
          outputFormat: input.outputFormat,
          guardChecklistJson: input.guardChecklist,
          skillMd,
          version: nextVersion,
          enabled: true,
          updatedAt: new Date(),
        })
        .where(eq(enterpriseCustomSkills.id, existing.id))
        .returning();
      skillRow = updated;
    } else {
      const skillMd = renderSkillMarkdown({
        name: input.name,
        skillKey: input.skillKey,
        roleKey: input.roleKey,
        triggerHint: input.triggerHint,
        instructions: input.instructions,
        outputFormat: input.outputFormat,
        guardChecklist: input.guardChecklist,
        defaultEnabled: true,
        version: 1,
      });

      const [created] = await tx
        .insert(enterpriseCustomSkills)
        .values({
          id: input.skillId,
          enterpriseId: input.enterpriseId,
          roleKey: input.roleKey,
          skillKey: input.skillKey,
          name: input.name,
          triggerHint: input.triggerHint,
          instructions: input.instructions,
          outputFormat: input.outputFormat,
          guardChecklistJson: input.guardChecklist,
          skillMd,
          version: 1,
          enabled: true,
          createdByUserId: input.userId,
        })
        .returning();
      skillRow = created;
    }

    if (!skillRow) {
      throw new DomainError('PERMANENT_FAILURE', '导入自定义技能包失败', {
        operation: 'skill.zip.import',
      });
    }

    const insertedFiles: CustomSkillFileRow[] = [];
    for (const file of input.files) {
      const [inserted] = await tx
        .insert(enterpriseSkillFiles)
        .values({
          id: file.id,
          enterpriseId: input.enterpriseId,
          customSkillId: skillRow.id,
          category: file.category,
          relativePath: file.relativePath,
          filename: file.filename,
          objectKey: file.objectKey,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          sha256: file.sha256,
          executionPolicy: 'disabled_untrusted',
          uploadedByUserId: input.userId,
        })
        .returning();
      if (inserted) insertedFiles.push(inserted);
    }

    const scriptsUntrustedCount = insertedFiles.filter((f) => f.category === 'script').length;

    await appendAuditLog(tx, {
      enterpriseId: input.enterpriseId,
      scope: 'enterprise',
      actorType: 'user',
      actorId: input.userId,
      action: 'skill.package_imported',
      targetType: 'enterprise_custom_skill',
      targetId: skillRow.id,
      outcome: 'allowed',
      metadata: {
        skillKey: skillRow.skillKey,
        roleKey: skillRow.roleKey,
        overwritten: Boolean(existing),
        importedFilesCount: insertedFiles.length,
        scriptsUntrustedCount,
      },
    });

    return {
      skill: toCustomSkillDefinition(skillRow, insertedFiles.map(toSkillPackageFile)),
      importedFilesCount: insertedFiles.length,
      scriptsUntrustedCount,
      obsoleteObjectKeys,
    };
  });
}
