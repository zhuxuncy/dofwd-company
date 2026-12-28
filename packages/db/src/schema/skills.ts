import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';

export const enterpriseSkillBindings = pgTable(
  'enterprise_skill_bindings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    skillKey: text('skill_key').notNull(),
    enabled: boolean('enabled').notNull(),
    updatedByUserId: uuid('updated_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('enterprise_skill_bindings_ent_skill_idx').on(table.enterpriseId, table.skillKey),
    index('enterprise_skill_bindings_ent_idx').on(table.enterpriseId),
  ],
);

export const enterpriseCustomSkills = pgTable(
  'enterprise_custom_skills',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    roleKey: text('role_key').notNull(),
    skillKey: text('skill_key').notNull(),
    name: text('name').notNull(),
    triggerHint: text('trigger_hint').notNull().default(''),
    instructions: text('instructions').notNull(),
    outputFormat: text('output_format').notNull().default(''),
    guardChecklistJson: jsonb('guard_checklist_json').$type<string[]>().notNull().default([]),
    skillMd: text('skill_md'),
    version: integer('version').notNull().default(1),
    enabled: boolean('enabled').notNull().default(true),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('enterprise_custom_skills_ent_skill_idx').on(table.enterpriseId, table.skillKey),
    index('enterprise_custom_skills_ent_role_idx').on(table.enterpriseId, table.roleKey),
  ],
);

export const enterpriseSkillFiles = pgTable(
  'enterprise_skill_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    customSkillId: uuid('custom_skill_id')
      .notNull()
      .references(() => enterpriseCustomSkills.id, { onDelete: 'cascade' }),
    category: text('category').$type<'reference' | 'template' | 'script'>().notNull(),
    relativePath: text('relative_path').notNull(),
    filename: text('filename').notNull(),
    objectKey: text('object_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    executionPolicy: text('execution_policy')
      .$type<'disabled_untrusted' | 'allowlisted_builtin'>()
      .notNull()
      .default('disabled_untrusted'),
    uploadedByUserId: uuid('uploaded_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('enterprise_skill_files_skill_path_idx').on(table.customSkillId, table.relativePath),
    index('enterprise_skill_files_ent_skill_idx').on(table.enterpriseId, table.customSkillId),
  ],
);

export const enterpriseCustomSkillSnapshots = pgTable(
  'enterprise_custom_skill_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    customSkillId: uuid('custom_skill_id')
      .notNull()
      .references(() => enterpriseCustomSkills.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    parentVersion: integer('parent_version'),
    name: text('name').notNull(),
    triggerHint: text('trigger_hint').notNull().default(''),
    instructions: text('instructions').notNull(),
    outputFormat: text('output_format').notNull().default(''),
    guardChecklistJson: jsonb('guard_checklist_json').$type<string[]>().notNull().default([]),
    skillMd: text('skill_md'),
    filesManifestJson: jsonb('files_manifest_json')
      .$type<Array<{ relativePath: string; category: string; sha256: string; sizeBytes: number }>>()
      .notNull()
      .default([]),
    changeNote: text('change_note').notNull().default(''),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('enterprise_custom_skill_snapshots_skill_ver_idx').on(table.customSkillId, table.version),
    index('enterprise_custom_skill_snapshots_ent_skill_idx').on(table.enterpriseId, table.customSkillId),
  ],
);
