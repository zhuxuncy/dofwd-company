import type {
  PetBalanceThresholds,
  PetPackManifest,
  PetPreferences,
  PetWeatherSnapshot,
} from '@dofwd-company/contracts';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';

export const petPacks = pgTable(
  'pet_packs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    rendererKind: text('renderer_kind').notNull().default('video_pack'),
    manifestJson: jsonb('manifest_json').$type<PetPackManifest>().notNull(),
    isBuiltin: boolean('is_builtin').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('pet_packs_ent_user_slug_uidx').on(table.enterpriseId, table.ownerUserId, table.slug),
    index('pet_packs_ent_user_idx').on(table.enterpriseId, table.ownerUserId),
  ],
);

export const petInstances = pgTable(
  'pet_instances',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    packId: uuid('pack_id')
      .notNull()
      .references(() => petPacks.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    personaPrompt: text('persona_prompt').notNull().default(''),
    scale: doublePrecision('scale').notNull().default(1),
    posX: doublePrecision('pos_x'),
    posY: doublePrecision('pos_y'),
    displayId: text('display_id'),
    sleepState: text('sleep_state').notNull().default('awake'),
    sleepPose: text('sleep_pose').notNull().default('cube_tuck'),
    visible: boolean('visible').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pet_instances_ent_user_idx').on(table.enterpriseId, table.userId),
    index('pet_instances_pack_idx').on(table.packId),
  ],
);

export const petPreferences = pgTable(
  'pet_preferences',
  {
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    preferencesJson: jsonb('preferences_json').$type<PetPreferences>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.enterpriseId, table.userId] })],
);

export const petTodos = pgTable(
  'pet_todos',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    petId: uuid('pet_id').references(() => petInstances.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    lastRemindedAt: timestamp('last_reminded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pet_todos_ent_user_idx').on(table.enterpriseId, table.userId, table.completedAt, table.dueAt),
  ],
);

export const petNotes = pgTable(
  'pet_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    todoId: uuid('todo_id').references(() => petTodos.id, { onDelete: 'set null' }),
    title: text('title').notNull().default('无标题笔记'),
    contentMarkdown: text('content_markdown').notNull().default(''),
    category: text('category').notNull().default('日常'),
    pinned: boolean('pinned').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pet_notes_ent_user_idx').on(table.enterpriseId, table.userId, table.archivedAt, table.pinned, table.updatedAt),
    index('pet_notes_todo_idx').on(table.todoId),
  ],
);

export const petChatMessages = pgTable(
  'pet_chat_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    petId: uuid('pet_id')
      .notNull()
      .references(() => petInstances.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    content: text('content').notNull(),
    imageStorageKey: text('image_storage_key'),
    imageMimeType: text('image_mime_type'),
    weatherJson: jsonb('weather_json').$type<PetWeatherSnapshot | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pet_chat_messages_pet_idx').on(table.enterpriseId, table.userId, table.petId, table.createdAt),
  ],
);

export const petMemories = pgTable(
  'pet_memories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    petId: uuid('pet_id')
      .notNull()
      .references(() => petInstances.id, { onDelete: 'cascade' }),
    summary: text('summary').notNull(),
    importance: integer('importance').notNull().default(3),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pet_memories_pet_idx').on(table.enterpriseId, table.userId, table.petId, table.importance, table.updatedAt),
  ],
);

export interface PetBalanceLastSnapshot {
  remainingAmount: number | null;
  totalLimitAmount: number | null;
  spentAmount: number | null;
  remainingRatio: number | null;
  tier: string;
  message: string;
}

export const petBalanceProviders = pgTable(
  'pet_balance_providers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    vendorKind: text('vendor_kind').notNull().default('deepseek'),
    endpointUrl: text('endpoint_url'),
    apiKeyEnvelope: text('api_key_envelope').notNull(),
    keyHint: text('key_hint'),
    currency: text('currency').notNull().default('CNY'),
    thresholdsJson: jsonb('thresholds_json').$type<PetBalanceThresholds>().notNull(),
    lastSnapshotJson: jsonb('last_snapshot_json').$type<PetBalanceLastSnapshot | null>(),
    enabled: boolean('enabled').notNull().default(true),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pet_balance_providers_ent_user_idx').on(table.enterpriseId, table.userId),
  ],
);
