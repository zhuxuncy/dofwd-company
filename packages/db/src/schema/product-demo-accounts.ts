import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { enterprises } from './enterprise.js';

export type ProductDemoLoginStatusDb =
  | 'never'
  | 'ok'
  | 'needs_human_verification'
  | 'auth_failed'
  | 'error';

export interface ProductDemoLoginHintsDb {
  usernameSelector?: string;
  passwordSelector?: string;
  submitSelector?: string;
  postLoginIndicator?: string;
}

export const enterpriseProductDemoAccounts = pgTable(
  'enterprise_product_demo_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    baseUrl: text('base_url').notNull(),
    loginUrl: text('login_url'),
    allowedHostsJson: jsonb('allowed_hosts_json').$type<string[]>().notNull().default([]),
    usernameEncrypted: text('username_encrypted').notNull(),
    usernameHint: text('username_hint').notNull(),
    passwordEncrypted: text('password_encrypted').notNull(),
    storageStateEncrypted: text('storage_state_encrypted'),
    loginHintsJson: jsonb('login_hints_json').$type<ProductDemoLoginHintsDb>().notNull().default({}),
    enabled: boolean('enabled').notNull().default(true),
    lastLoginStatus: text('last_login_status')
      .$type<ProductDemoLoginStatusDb>()
      .notNull()
      .default('never'),
    lastLoginMessage: text('last_login_message'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    createdByUserId: uuid('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('enterprise_product_demo_accounts_ent_idx').on(table.enterpriseId, table.createdAt),
  ],
);
