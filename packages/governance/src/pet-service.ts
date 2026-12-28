import {
  DEFAULT_PET_PREFERENCES,
  DomainError,
  petPreferencesSchema,
  type CreatePetBalanceProviderInput,
  type CreatePetInstanceInput,
  type CreatePetMemoryInput,
  type CreatePetNoteInput,
  type CreatePetPackInput,
  type CreatePetTodoInput,
  type PetAnimationBucket,
  type PetBalanceItem,
  type PetBalanceThresholds,
  type PetChatMessageRecord,
  type PetClipEntry,
  type PetInstanceRecord,
  type PetMemoryRecord,
  type PetNoteRecord,
  type PetPackManifest,
  type PetPackRecord,
  type PetPreferences,
  type PetTodoRecord,
  type PetWeatherSnapshot,
  type UpdatePetBalanceProviderInput,
  type UpdatePetInstanceInput,
  type UpdatePetNoteInput,
  type UpdatePetPackInput,
  type UpdatePetTodoInput,
} from '@dofwd-company/contracts';
import {
  petBalanceProviders,
  petChatMessages,
  petInstances,
  petMemories,
  petNotes,
  petPacks,
  petPreferences,
  petTodos,
  type AppDatabase,
  type PetBalanceLastSnapshot,
} from '@dofwd-company/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { decryptPetSecret, encryptPetSecret, maskPetSecretHint } from './pet-crypto.js';
import {
  BUILTIN_WALLE_NAME,
  BUILTIN_WALLE_PACK_MANIFEST,
  BUILTIN_WALLE_PERSONA,
  BUILTIN_WALLE_SLUG,
  classifyBalanceTier,
} from './pet-rules.js';

export interface PetScope {
  enterpriseId: string;
  userId: string;
}

function toPackRecord(row: typeof petPacks.$inferSelect): PetPackRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    ownerUserId: row.ownerUserId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    rendererKind: row.rendererKind === 'procedural_walle' ? 'procedural_walle' : 'video_pack',
    manifest: row.manifestJson,
    isBuiltin: row.isBuiltin,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toInstanceRecord(row: typeof petInstances.$inferSelect): PetInstanceRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    userId: row.userId,
    packId: row.packId,
    name: row.name,
    personaPrompt: row.personaPrompt,
    scale: row.scale,
    posX: row.posX ?? null,
    posY: row.posY ?? null,
    displayId: row.displayId ?? null,
    sleepState: row.sleepState === 'sleeping' ? 'sleeping' : 'awake',
    sleepPose: row.sleepPose,
    visible: row.visible,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toNoteRecord(row: typeof petNotes.$inferSelect): PetNoteRecord {
  return {
    id: row.id,
    enterpriseId: row.enterpriseId,
    userId: row.userId,
    todoId: row.todoId ?? null,
    title: row.title,
    contentMarkdown: row.contentMarkdown,
    category: row.category,
    pinned: row.pinned,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMemoryRecord(row: typeof petMemories.$inferSelect): PetMemoryRecord {
  return {
    id: row.id,
    petId: row.petId,
    summary: row.summary,
    importance: row.importance,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function ensureDefaultPetSeeded(
  db: AppDatabase,
  scope: PetScope,
): Promise<{ packs: PetPackRecord[]; pets: PetInstanceRecord[] }> {
  // Ensure built-in WALLY-01 pack exists for this (enterprise, user).
  await db
    .insert(petPacks)
    .values({
      enterpriseId: scope.enterpriseId,
      ownerUserId: scope.userId,
      slug: BUILTIN_WALLE_SLUG,
      name: BUILTIN_WALLE_NAME,
      description: '原创致敬版双目履带小机械工：眼神追随光标、能源格随预算变色、支持缩壳/蹲睡/趴睡与压方块彩蛋。',
      rendererKind: 'procedural_walle',
      manifestJson: BUILTIN_WALLE_PACK_MANIFEST,
      isBuiltin: true,
    })
    .onConflictDoNothing({
      target: [petPacks.enterpriseId, petPacks.ownerUserId, petPacks.slug],
    });

  const packRows = await db
    .select()
    .from(petPacks)
    .where(and(eq(petPacks.enterpriseId, scope.enterpriseId), eq(petPacks.ownerUserId, scope.userId)))
    .orderBy(desc(petPacks.isBuiltin), petPacks.createdAt);

  const wallePack = packRows.find((p) => p.slug === BUILTIN_WALLE_SLUG) ?? packRows[0]!;

  let instanceRows = await db
    .select()
    .from(petInstances)
    .where(and(eq(petInstances.enterpriseId, scope.enterpriseId), eq(petInstances.userId, scope.userId)))
    .orderBy(petInstances.createdAt);

  if (instanceRows.length === 0) {
    const [created] = await db
      .insert(petInstances)
      .values({
        enterpriseId: scope.enterpriseId,
        userId: scope.userId,
        packId: wallePack.id,
        name: '瓦宝',
        personaPrompt: BUILTIN_WALLE_PERSONA,
        scale: 1,
        sleepState: 'awake',
        sleepPose: 'cube_tuck',
        visible: true,
      })
      .returning();
    instanceRows = created ? [created] : [];
  }

  return {
    packs: packRows.map(toPackRecord),
    pets: instanceRows.map(toInstanceRecord),
  };
}

export async function getPetPreferences(db: AppDatabase, scope: PetScope): Promise<PetPreferences> {
  const [row] = await db
    .select()
    .from(petPreferences)
    .where(and(eq(petPreferences.enterpriseId, scope.enterpriseId), eq(petPreferences.userId, scope.userId)));
  if (!row) return DEFAULT_PET_PREFERENCES;
  return petPreferencesSchema.parse(row.preferencesJson ?? {});
}

export async function savePetPreferences(
  db: AppDatabase,
  scope: PetScope,
  next: PetPreferences,
): Promise<PetPreferences> {
  const parsed = petPreferencesSchema.parse(next);
  await db
    .insert(petPreferences)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      preferencesJson: parsed,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [petPreferences.enterpriseId, petPreferences.userId],
      set: {
        preferencesJson: parsed,
        updatedAt: new Date(),
      },
    });
  return parsed;
}

export async function listPetPacks(db: AppDatabase, scope: PetScope): Promise<PetPackRecord[]> {
  const rows = await db
    .select()
    .from(petPacks)
    .where(and(eq(petPacks.enterpriseId, scope.enterpriseId), eq(petPacks.ownerUserId, scope.userId)))
    .orderBy(desc(petPacks.isBuiltin), petPacks.createdAt);
  return rows.map(toPackRecord);
}

export async function createPetPack(
  db: AppDatabase,
  scope: PetScope,
  input: CreatePetPackInput,
): Promise<PetPackRecord> {
  const [existing] = await db
    .select({ id: petPacks.id })
    .from(petPacks)
    .where(
      and(
        eq(petPacks.enterpriseId, scope.enterpriseId),
        eq(petPacks.ownerUserId, scope.userId),
        eq(petPacks.slug, input.slug),
      ),
    );
  if (existing) {
    throw new DomainError('CONFLICT', `物种标识「${input.slug}」已存在`, { operation: 'pet.pack.create' });
  }
  const [created] = await db
    .insert(petPacks)
    .values({
      enterpriseId: scope.enterpriseId,
      ownerUserId: scope.userId,
      slug: input.slug,
      name: input.name,
      description: input.description,
      rendererKind: input.rendererKind,
      manifestJson: input.manifest,
      isBuiltin: false,
    })
    .returning();
  if (!created) throw new DomainError('PERMANENT_FAILURE', '创建物种包失败', { operation: 'pet.pack.create' });
  return toPackRecord(created);
}

export async function updatePetPack(
  db: AppDatabase,
  scope: PetScope,
  packId: string,
  input: UpdatePetPackInput,
): Promise<PetPackRecord> {
  const [existing] = await db
    .select()
    .from(petPacks)
    .where(
      and(
        eq(petPacks.id, packId),
        eq(petPacks.enterpriseId, scope.enterpriseId),
        eq(petPacks.ownerUserId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应物种包或无权访问', { operation: 'pet.pack.update' });
  }
  const [updated] = await db
    .update(petPacks)
    .set({
      name: input.name ?? existing.name,
      description: input.description ?? existing.description,
      manifestJson: input.manifest ?? existing.manifestJson,
      updatedAt: new Date(),
    })
    .where(eq(petPacks.id, packId))
    .returning();
  return toPackRecord(updated!);
}

export async function appendClipToPetPack(
  db: AppDatabase,
  scope: PetScope,
  packId: string,
  bucket: PetAnimationBucket,
  clip: PetClipEntry,
): Promise<PetPackRecord> {
  const [existing] = await db
    .select()
    .from(petPacks)
    .where(
      and(
        eq(petPacks.id, packId),
        eq(petPacks.enterpriseId, scope.enterpriseId),
        eq(petPacks.ownerUserId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应物种包或无权访问', { operation: 'pet.pack.asset' });
  }
  const manifest: PetPackManifest = {
    ...existing.manifestJson,
    animations: {
      ...existing.manifestJson.animations,
      [bucket]: [...(existing.manifestJson.animations?.[bucket] ?? []), clip],
    },
  };
  const [updated] = await db
    .update(petPacks)
    .set({
      manifestJson: manifest,
      rendererKind: existing.isBuiltin ? existing.rendererKind : 'video_pack',
      updatedAt: new Date(),
    })
    .where(eq(petPacks.id, packId))
    .returning();
  return toPackRecord(updated!);
}

export async function deletePetPack(db: AppDatabase, scope: PetScope, packId: string): Promise<void> {
  const [existing] = await db
    .select()
    .from(petPacks)
    .where(
      and(
        eq(petPacks.id, packId),
        eq(petPacks.enterpriseId, scope.enterpriseId),
        eq(petPacks.ownerUserId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应物种包', { operation: 'pet.pack.delete' });
  }
  if (existing.isBuiltin) {
    throw new DomainError('CONFLICT', '内置物种包「瓦宝 WALLY-01」不可删除', { operation: 'pet.pack.delete' });
  }
  const [used] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(petInstances)
    .where(and(eq(petInstances.packId, packId), eq(petInstances.enterpriseId, scope.enterpriseId)));
  if ((used?.count ?? 0) > 0) {
    throw new DomainError('CONFLICT', '该物种包正被宠物使用，请先切换宠物物种或删除对应宠物', {
      operation: 'pet.pack.delete',
    });
  }
  await db.delete(petPacks).where(eq(petPacks.id, packId));
}

export async function listPetInstances(db: AppDatabase, scope: PetScope): Promise<PetInstanceRecord[]> {
  const rows = await db
    .select()
    .from(petInstances)
    .where(and(eq(petInstances.enterpriseId, scope.enterpriseId), eq(petInstances.userId, scope.userId)))
    .orderBy(petInstances.createdAt);
  return rows.map(toInstanceRecord);
}

async function assertOwnedPack(db: AppDatabase, scope: PetScope, packId: string): Promise<void> {
  const [pack] = await db
    .select({ id: petPacks.id })
    .from(petPacks)
    .where(
      and(
        eq(petPacks.id, packId),
        eq(petPacks.enterpriseId, scope.enterpriseId),
        eq(petPacks.ownerUserId, scope.userId),
      ),
    );
  if (!pack) {
    throw new DomainError('FORBIDDEN', '物种包不存在或无权使用', { operation: 'pet.instance.pack' });
  }
}

export async function assertOwnedPetInstance(
  db: AppDatabase,
  scope: PetScope,
  petId: string,
): Promise<typeof petInstances.$inferSelect> {
  const [row] = await db
    .select()
    .from(petInstances)
    .where(
      and(
        eq(petInstances.id, petId),
        eq(petInstances.enterpriseId, scope.enterpriseId),
        eq(petInstances.userId, scope.userId),
      ),
    );
  if (!row) {
    throw new DomainError('NOT_FOUND', '未找到对应宠物或无权访问', { operation: 'pet.instance' });
  }
  return row;
}

export async function createPetInstance(
  db: AppDatabase,
  scope: PetScope,
  input: CreatePetInstanceInput,
): Promise<PetInstanceRecord> {
  await assertOwnedPack(db, scope, input.packId);
  const [created] = await db
    .insert(petInstances)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      packId: input.packId,
      name: input.name,
      personaPrompt: input.personaPrompt,
      scale: input.scale,
      posX: input.posX ?? null,
      posY: input.posY ?? null,
      displayId: input.displayId ?? null,
      sleepState: 'awake',
      sleepPose: input.sleepPose,
      visible: true,
    })
    .returning();
  return toInstanceRecord(created!);
}

export async function updatePetInstance(
  db: AppDatabase,
  scope: PetScope,
  petId: string,
  input: UpdatePetInstanceInput,
): Promise<PetInstanceRecord> {
  const existing = await assertOwnedPetInstance(db, scope, petId);
  if (input.packId) {
    await assertOwnedPack(db, scope, input.packId);
  }
  const [updated] = await db
    .update(petInstances)
    .set({
      packId: input.packId ?? existing.packId,
      name: input.name ?? existing.name,
      personaPrompt: input.personaPrompt ?? existing.personaPrompt,
      scale: input.scale ?? existing.scale,
      posX: input.posX === undefined ? existing.posX : input.posX,
      posY: input.posY === undefined ? existing.posY : input.posY,
      displayId: input.displayId === undefined ? existing.displayId : input.displayId,
      sleepState: input.sleepState ?? existing.sleepState,
      sleepPose: input.sleepPose ?? existing.sleepPose,
      visible: input.visible ?? existing.visible,
      updatedAt: new Date(),
    })
    .where(eq(petInstances.id, petId))
    .returning();
  return toInstanceRecord(updated!);
}

export async function deletePetInstance(db: AppDatabase, scope: PetScope, petId: string): Promise<void> {
  await assertOwnedPetInstance(db, scope, petId);
  await db.delete(petInstances).where(eq(petInstances.id, petId));
}

export async function listPetTodos(db: AppDatabase, scope: PetScope): Promise<PetTodoRecord[]> {
  const rows = await db
    .select({
      todo: petTodos,
      noteCount: sql<number>`count(${petNotes.id})::int`,
      linkedNoteId: sql<string | null>`(array_agg(${petNotes.id} ORDER BY ${petNotes.updatedAt} DESC) FILTER (WHERE ${petNotes.id} IS NOT NULL))[1]`,
    })
    .from(petTodos)
    .leftJoin(
      petNotes,
      and(
        eq(petNotes.todoId, petTodos.id),
        eq(petNotes.enterpriseId, scope.enterpriseId),
        eq(petNotes.userId, scope.userId),
        isNull(petNotes.archivedAt),
      ),
    )
    .where(and(eq(petTodos.enterpriseId, scope.enterpriseId), eq(petTodos.userId, scope.userId)))
    .groupBy(petTodos.id)
    .orderBy(sql`${petTodos.completedAt} IS NOT NULL`, sql`${petTodos.dueAt} ASC NULLS LAST`, desc(petTodos.createdAt));

  return rows.map(({ todo, noteCount, linkedNoteId }) => ({
    id: todo.id,
    enterpriseId: todo.enterpriseId,
    userId: todo.userId,
    petId: todo.petId ?? null,
    title: todo.title,
    dueAt: todo.dueAt ? todo.dueAt.toISOString() : null,
    completedAt: todo.completedAt ? todo.completedAt.toISOString() : null,
    lastRemindedAt: todo.lastRemindedAt ? todo.lastRemindedAt.toISOString() : null,
    noteCount: Number(noteCount ?? 0),
    linkedNoteId: linkedNoteId ?? null,
    createdAt: todo.createdAt.toISOString(),
    updatedAt: todo.updatedAt.toISOString(),
  }));
}

export async function createPetTodo(
  db: AppDatabase,
  scope: PetScope,
  input: CreatePetTodoInput,
): Promise<PetTodoRecord> {
  if (input.petId) {
    await assertOwnedPetInstance(db, scope, input.petId);
  }
  const [created] = await db
    .insert(petTodos)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      petId: input.petId ?? null,
      title: input.title,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
    })
    .returning();
  return {
    id: created!.id,
    enterpriseId: created!.enterpriseId,
    userId: created!.userId,
    petId: created!.petId ?? null,
    title: created!.title,
    dueAt: created!.dueAt ? created!.dueAt.toISOString() : null,
    completedAt: null,
    lastRemindedAt: null,
    noteCount: 0,
    linkedNoteId: null,
    createdAt: created!.createdAt.toISOString(),
    updatedAt: created!.updatedAt.toISOString(),
  };
}

export async function updatePetTodo(
  db: AppDatabase,
  scope: PetScope,
  todoId: string,
  input: UpdatePetTodoInput,
): Promise<PetTodoRecord> {
  const [existing] = await db
    .select()
    .from(petTodos)
    .where(
      and(
        eq(petTodos.id, todoId),
        eq(petTodos.enterpriseId, scope.enterpriseId),
        eq(petTodos.userId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应待办或无权访问', { operation: 'pet.todo.update' });
  }
  if (input.petId) {
    await assertOwnedPetInstance(db, scope, input.petId);
  }
  const completedAt =
    input.completed === undefined ? existing.completedAt : input.completed ? (existing.completedAt ?? new Date()) : null;
  await db
    .update(petTodos)
    .set({
      petId: input.petId === undefined ? existing.petId : input.petId,
      title: input.title ?? existing.title,
      dueAt: input.dueAt === undefined ? existing.dueAt : input.dueAt ? new Date(input.dueAt) : null,
      completedAt,
      lastRemindedAt:
        input.lastRemindedAt === undefined
          ? existing.lastRemindedAt
          : input.lastRemindedAt
            ? new Date(input.lastRemindedAt)
            : null,
      updatedAt: new Date(),
    })
    .where(eq(petTodos.id, todoId));

  const all = await listPetTodos(db, scope);
  return all.find((t) => t.id === todoId)!;
}

export async function deletePetTodo(db: AppDatabase, scope: PetScope, todoId: string): Promise<void> {
  const [existing] = await db
    .select({ id: petTodos.id })
    .from(petTodos)
    .where(
      and(
        eq(petTodos.id, todoId),
        eq(petTodos.enterpriseId, scope.enterpriseId),
        eq(petTodos.userId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应待办或无权访问', { operation: 'pet.todo.delete' });
  }
  await db.delete(petTodos).where(eq(petTodos.id, todoId));
}

export async function listPetNotes(
  db: AppDatabase,
  scope: PetScope,
  options?: { includeArchived?: boolean; todoId?: string },
): Promise<PetNoteRecord[]> {
  const conditions = [eq(petNotes.enterpriseId, scope.enterpriseId), eq(petNotes.userId, scope.userId)];
  if (!options?.includeArchived) {
    conditions.push(isNull(petNotes.archivedAt));
  }
  if (options?.todoId) {
    conditions.push(eq(petNotes.todoId, options.todoId));
  }
  const rows = await db
    .select()
    .from(petNotes)
    .where(and(...conditions))
    .orderBy(desc(petNotes.pinned), desc(petNotes.updatedAt));
  return rows.map(toNoteRecord);
}

export async function createPetNote(
  db: AppDatabase,
  scope: PetScope,
  input: CreatePetNoteInput,
): Promise<PetNoteRecord> {
  if (input.todoId) {
    const [todo] = await db
      .select({ id: petTodos.id })
      .from(petTodos)
      .where(
        and(
          eq(petTodos.id, input.todoId),
          eq(petTodos.enterpriseId, scope.enterpriseId),
          eq(petTodos.userId, scope.userId),
        ),
      );
    if (!todo) {
      throw new DomainError('FORBIDDEN', '关联待办不存在或无权访问', { operation: 'pet.note.create' });
    }
  }
  const [created] = await db
    .insert(petNotes)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      todoId: input.todoId ?? null,
      title: input.title,
      contentMarkdown: input.contentMarkdown,
      category: input.category,
      pinned: input.pinned,
    })
    .returning();
  return toNoteRecord(created!);
}

export async function updatePetNote(
  db: AppDatabase,
  scope: PetScope,
  noteId: string,
  input: UpdatePetNoteInput,
): Promise<PetNoteRecord> {
  const [existing] = await db
    .select()
    .from(petNotes)
    .where(
      and(
        eq(petNotes.id, noteId),
        eq(petNotes.enterpriseId, scope.enterpriseId),
        eq(petNotes.userId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应笔记或无权访问', { operation: 'pet.note.update' });
  }
  if (input.todoId) {
    const [todo] = await db
      .select({ id: petTodos.id })
      .from(petTodos)
      .where(
        and(
          eq(petTodos.id, input.todoId),
          eq(petTodos.enterpriseId, scope.enterpriseId),
          eq(petTodos.userId, scope.userId),
        ),
      );
    if (!todo) {
      throw new DomainError('FORBIDDEN', '关联待办不存在或无权访问', { operation: 'pet.note.update' });
    }
  }
  const archivedAt =
    input.archived === undefined ? existing.archivedAt : input.archived ? (existing.archivedAt ?? new Date()) : null;
  const [updated] = await db
    .update(petNotes)
    .set({
      todoId: input.todoId === undefined ? existing.todoId : input.todoId,
      title: input.title ?? existing.title,
      contentMarkdown: input.contentMarkdown ?? existing.contentMarkdown,
      category: input.category ?? existing.category,
      pinned: input.pinned ?? existing.pinned,
      archivedAt,
      updatedAt: new Date(),
    })
    .where(eq(petNotes.id, noteId))
    .returning();
  return toNoteRecord(updated!);
}

export async function deletePetNote(db: AppDatabase, scope: PetScope, noteId: string): Promise<void> {
  const [existing] = await db
    .select({ id: petNotes.id })
    .from(petNotes)
    .where(
      and(
        eq(petNotes.id, noteId),
        eq(petNotes.enterpriseId, scope.enterpriseId),
        eq(petNotes.userId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应笔记或无权访问', { operation: 'pet.note.delete' });
  }
  await db.delete(petNotes).where(eq(petNotes.id, noteId));
}

export async function listPetChatMessages(
  db: AppDatabase,
  scope: PetScope,
  petId: string,
  limit = 60,
): Promise<PetChatMessageRecord[]> {
  await assertOwnedPetInstance(db, scope, petId);
  const rows = await db
    .select()
    .from(petChatMessages)
    .where(
      and(
        eq(petChatMessages.enterpriseId, scope.enterpriseId),
        eq(petChatMessages.userId, scope.userId),
        eq(petChatMessages.petId, petId),
      ),
    )
    .orderBy(desc(petChatMessages.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));

  return rows.reverse().map((row) => ({
    id: row.id,
    petId: row.petId,
    role: row.role === 'assistant' ? 'assistant' : 'user',
    content: row.content,
    imageUrl: row.imageStorageKey
      ? `/api/enterprises/${scope.enterpriseId}/pet/assets/${row.imageStorageKey.replace(/^enterprises\/[^/]+\/pet\/[^/]+\//, '')}`
      : null,
    weather: row.weatherJson ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function appendPetChatMessage(
  db: AppDatabase,
  scope: PetScope,
  input: {
    petId: string;
    role: 'user' | 'assistant';
    content: string;
    imageStorageKey?: string | null;
    imageMimeType?: string | null;
    weather?: PetWeatherSnapshot | null;
  },
): Promise<PetChatMessageRecord> {
  await assertOwnedPetInstance(db, scope, input.petId);
  const [created] = await db
    .insert(petChatMessages)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      petId: input.petId,
      role: input.role,
      content: input.content,
      imageStorageKey: input.imageStorageKey ?? null,
      imageMimeType: input.imageMimeType ?? null,
      weatherJson: input.weather ?? null,
    })
    .returning();
  return {
    id: created!.id,
    petId: created!.petId,
    role: created!.role === 'assistant' ? 'assistant' : 'user',
    content: created!.content,
    imageUrl: created!.imageStorageKey
      ? `/api/enterprises/${scope.enterpriseId}/pet/assets/${created!.imageStorageKey.replace(/^enterprises\/[^/]+\/pet\/[^/]+\//, '')}`
      : null,
    weather: created!.weatherJson ?? null,
    createdAt: created!.createdAt.toISOString(),
  };
}

export async function clearPetChatHistory(db: AppDatabase, scope: PetScope, petId: string): Promise<void> {
  await assertOwnedPetInstance(db, scope, petId);
  await db
    .delete(petChatMessages)
    .where(
      and(
        eq(petChatMessages.enterpriseId, scope.enterpriseId),
        eq(petChatMessages.userId, scope.userId),
        eq(petChatMessages.petId, petId),
      ),
    );
}

export async function listPetMemories(
  db: AppDatabase,
  scope: PetScope,
  petId: string,
): Promise<PetMemoryRecord[]> {
  await assertOwnedPetInstance(db, scope, petId);
  const rows = await db
    .select()
    .from(petMemories)
    .where(
      and(
        eq(petMemories.enterpriseId, scope.enterpriseId),
        eq(petMemories.userId, scope.userId),
        eq(petMemories.petId, petId),
      ),
    )
    .orderBy(desc(petMemories.importance), desc(petMemories.updatedAt))
    .limit(50);
  return rows.map(toMemoryRecord);
}

export async function createPetMemory(
  db: AppDatabase,
  scope: PetScope,
  petId: string,
  input: CreatePetMemoryInput,
): Promise<PetMemoryRecord> {
  await assertOwnedPetInstance(db, scope, petId);
  const [created] = await db
    .insert(petMemories)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      petId,
      summary: input.summary,
      importance: input.importance,
    })
    .returning();
  return toMemoryRecord(created!);
}

export async function deletePetMemory(
  db: AppDatabase,
  scope: PetScope,
  petId: string,
  memoryId: string,
): Promise<void> {
  await assertOwnedPetInstance(db, scope, petId);
  const [existing] = await db
    .select({ id: petMemories.id })
    .from(petMemories)
    .where(
      and(
        eq(petMemories.id, memoryId),
        eq(petMemories.enterpriseId, scope.enterpriseId),
        eq(petMemories.userId, scope.userId),
        eq(petMemories.petId, petId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应记忆', { operation: 'pet.memory.delete' });
  }
  await db.delete(petMemories).where(eq(petMemories.id, memoryId));
}

export interface PetBalanceProviderInternalRow {
  id: string;
  name: string;
  vendorKind: string;
  endpointUrl: string | null;
  apiKey: string;
  keyHint: string | null;
  currency: string;
  thresholds: PetBalanceThresholds;
  enabled: boolean;
}

export async function listPetBalanceProviderItems(
  db: AppDatabase,
  scope: PetScope,
): Promise<PetBalanceItem[]> {
  const rows = await db
    .select()
    .from(petBalanceProviders)
    .where(and(eq(petBalanceProviders.enterpriseId, scope.enterpriseId), eq(petBalanceProviders.userId, scope.userId)))
    .orderBy(petBalanceProviders.createdAt);

  return rows.map((row) => {
    const snap = row.lastSnapshotJson;
    const tier =
      snap && (snap.tier === 'abundant' || snap.tier === 'healthy' || snap.tier === 'low' || snap.tier === 'critical')
        ? snap.tier
        : 'unknown';
    return {
      id: row.id,
      source: 'external_provider',
      name: row.name,
      vendorKind: row.vendorKind,
      currency: row.currency,
      remainingAmount: snap?.remainingAmount ?? null,
      totalLimitAmount: snap?.totalLimitAmount ?? null,
      spentAmount: snap?.spentAmount ?? null,
      remainingRatio: snap?.remainingRatio ?? null,
      tier,
      keyHint: row.keyHint ?? null,
      message: snap?.message ?? '尚未刷新余额',
      checkedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
      enabled: row.enabled,
    };
  });
}

export async function listPetBalanceProvidersForProbe(
  db: AppDatabase,
  scope: PetScope,
  sessionSecret: string,
): Promise<PetBalanceProviderInternalRow[]> {
  const rows = await db
    .select()
    .from(petBalanceProviders)
    .where(
      and(
        eq(petBalanceProviders.enterpriseId, scope.enterpriseId),
        eq(petBalanceProviders.userId, scope.userId),
        eq(petBalanceProviders.enabled, true),
      ),
    );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    vendorKind: row.vendorKind,
    endpointUrl: row.endpointUrl ?? null,
    apiKey: decryptPetSecret(row.apiKeyEnvelope, sessionSecret),
    keyHint: row.keyHint ?? null,
    currency: row.currency,
    thresholds: row.thresholdsJson,
    enabled: row.enabled,
  }));
}

export async function createPetBalanceProvider(
  db: AppDatabase,
  scope: PetScope,
  input: CreatePetBalanceProviderInput,
  sessionSecret: string,
): Promise<PetBalanceItem> {
  const [created] = await db
    .insert(petBalanceProviders)
    .values({
      enterpriseId: scope.enterpriseId,
      userId: scope.userId,
      name: input.name,
      vendorKind: input.vendorKind,
      endpointUrl: input.endpointUrl ?? null,
      apiKeyEnvelope: encryptPetSecret(input.apiKey, sessionSecret),
      keyHint: maskPetSecretHint(input.apiKey),
      currency: input.currency,
      thresholdsJson: input.thresholds,
      enabled: input.enabled,
    })
    .returning();

  return {
    id: created!.id,
    source: 'external_provider',
    name: created!.name,
    vendorKind: created!.vendorKind,
    currency: created!.currency,
    remainingAmount: null,
    totalLimitAmount: null,
    spentAmount: null,
    remainingRatio: null,
    tier: 'unknown',
    keyHint: created!.keyHint ?? null,
    message: '已安全加密登记，点击刷新查询余额',
    checkedAt: null,
    enabled: created!.enabled,
  };
}

export async function updatePetBalanceProvider(
  db: AppDatabase,
  scope: PetScope,
  providerId: string,
  input: UpdatePetBalanceProviderInput,
  sessionSecret: string,
): Promise<PetBalanceItem> {
  const [existing] = await db
    .select()
    .from(petBalanceProviders)
    .where(
      and(
        eq(petBalanceProviders.id, providerId),
        eq(petBalanceProviders.enterpriseId, scope.enterpriseId),
        eq(petBalanceProviders.userId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应余额服务商', { operation: 'pet.balance.update' });
  }
  const [updated] = await db
    .update(petBalanceProviders)
    .set({
      name: input.name ?? existing.name,
      vendorKind: input.vendorKind ?? existing.vendorKind,
      endpointUrl: input.endpointUrl === undefined ? existing.endpointUrl : input.endpointUrl,
      apiKeyEnvelope: input.apiKey ? encryptPetSecret(input.apiKey, sessionSecret) : existing.apiKeyEnvelope,
      keyHint: input.apiKey ? maskPetSecretHint(input.apiKey) : existing.keyHint,
      currency: input.currency ?? existing.currency,
      thresholdsJson: input.thresholds ?? existing.thresholdsJson,
      enabled: input.enabled ?? existing.enabled,
      updatedAt: new Date(),
    })
    .where(eq(petBalanceProviders.id, providerId))
    .returning();

  const items = await listPetBalanceProviderItems(db, scope);
  return items.find((i) => i.id === updated!.id)!;
}

export async function savePetBalanceProviderSnapshot(
  db: AppDatabase,
  scope: PetScope,
  providerId: string,
  snapshot: PetBalanceLastSnapshot,
): Promise<void> {
  await db
    .update(petBalanceProviders)
    .set({
      lastSnapshotJson: snapshot,
      lastCheckedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(petBalanceProviders.id, providerId),
        eq(petBalanceProviders.enterpriseId, scope.enterpriseId),
        eq(petBalanceProviders.userId, scope.userId),
      ),
    );
}

export async function deletePetBalanceProvider(
  db: AppDatabase,
  scope: PetScope,
  providerId: string,
): Promise<void> {
  const [existing] = await db
    .select({ id: petBalanceProviders.id })
    .from(petBalanceProviders)
    .where(
      and(
        eq(petBalanceProviders.id, providerId),
        eq(petBalanceProviders.enterpriseId, scope.enterpriseId),
        eq(petBalanceProviders.userId, scope.userId),
      ),
    );
  if (!existing) {
    throw new DomainError('NOT_FOUND', '未找到对应余额服务商', { operation: 'pet.balance.delete' });
  }
  await db.delete(petBalanceProviders).where(eq(petBalanceProviders.id, providerId));
}

export function buildEnterpriseBudgetBalanceItem(input: {
  name: string;
  currency: 'CNY' | 'USD';
  monthlyLimitMicro: number;
  spentMicro: number;
}): PetBalanceItem | null {
  if (input.monthlyLimitMicro <= 0 && input.spentMicro <= 0) return null;
  const totalLimitAmount = input.monthlyLimitMicro > 0 ? input.monthlyLimitMicro / 1_000_000 : null;
  const spentAmount = input.spentMicro / 1_000_000;
  const remainingAmount = totalLimitAmount !== null ? Math.max(0, totalLimitAmount - spentAmount) : null;
  const remainingRatio =
    totalLimitAmount !== null && totalLimitAmount > 0 ? Math.max(0, Math.min(1, remainingAmount! / totalLimitAmount)) : null;

  const tier = classifyBalanceTier({
    remainingRatio,
    remainingAmount,
    thresholds: {
      lowRatio: 0.25,
      criticalRatio: 0.1,
      lowAmount: input.currency === 'CNY' ? 20 : 3,
      criticalAmount: input.currency === 'CNY' ? 5 : 1,
    },
  });

  const symbol = input.currency === 'CNY' ? '¥' : '$';
  const message =
    remainingAmount !== null && totalLimitAmount !== null
      ? `本月预算剩余 ${symbol}${remainingAmount.toFixed(2)} / ${symbol}${totalLimitAmount.toFixed(2)}`
      : `本月已消耗 ${symbol}${spentAmount.toFixed(2)}`;

  return {
    id: `enterprise-budget-${input.currency.toLowerCase()}`,
    source: 'enterprise_budget',
    name: input.name,
    vendorKind: 'dofwd_ledger',
    currency: input.currency,
    remainingAmount,
    totalLimitAmount,
    spentAmount,
    remainingRatio,
    tier,
    message,
    checkedAt: new Date().toISOString(),
    enabled: true,
  };
}
