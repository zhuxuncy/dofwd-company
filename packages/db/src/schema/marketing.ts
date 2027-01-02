import type {
  BrandFontStyle,
  BrandLogoRecord,
  BrandScreenshotRecord,
  CreativeArchetype,
  CreationStage,
  VisualCardTheme,
  VisualStoryboardSpec,
} from '@dofwd-company/contracts';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { actors } from './control.js';
import { enterprises } from './enterprise.js';

export const campaigns = pgTable(
  'campaigns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    channel: text('channel').notNull(),
    adapterMode: text('adapter_mode').notNull(),
    targetAudience: text('target_audience').notNull(),
    brief: text('brief').notNull(),
    citedEvidenceIds: jsonb('cited_evidence_ids').$type<string[]>().notNull().default([]),
    citedEvidenceCodes: jsonb('cited_evidence_codes').$type<string[]>().notNull().default([]),
    selectedSkillKeys: jsonb('selected_skill_keys').$type<string[] | null>(),
    executionTraceJson: jsonb('execution_trace_json').$type<Record<string, unknown> | null>(),
    positioningJson: jsonb('positioning_json').$type<Record<string, unknown> | null>(),
    contentFormat: text('content_format'),
    creativeArchetype: text('creative_archetype').$type<CreativeArchetype | null>(),
    creationStage: text('creation_stage').$type<CreationStage | null>(),
    approvedCopySha256: text('approved_copy_sha256'),
    visualStoryboardJson: jsonb('visual_storyboard_json').$type<VisualStoryboardSpec | null>(),
    deliverablesJson: jsonb('deliverables_json').$type<Record<string, unknown> | null>(),
    destinationUrl: text('destination_url'),
    metricsJson: jsonb('metrics_json').$type<Record<string, unknown> | null>(),
    copyHeadline: text('copy_headline'),
    copyBody: text('copy_body'),
    growthNotes: text('growth_notes'),
    authorActorIds: jsonb('author_actor_ids').$type<string[]>().notNull().default([]),
    revisionNo: integer('revision_no').notNull().default(1),
    status: text('status').notNull().default('draft'),
    vetoActive: boolean('veto_active').notNull().default(false),
    vetoReason: text('veto_reason'),
    lastRejectedRevisionNo: integer('last_rejected_revision_no').notNull().default(0),
    lastRejectedCopyHash: text('last_rejected_copy_hash'),
    budgetUnits: integer('budget_units').notNull().default(1),
    budgetReservationId: uuid('budget_reservation_id'),
    publishedUrl: text('published_url'),
    externalPostId: text('external_post_id'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id, { onDelete: 'set null' }),
    reviewerUserId: uuid('reviewer_user_id').references(() => users.id, { onDelete: 'set null' }),
    assignmentAlert: text('assignment_alert'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('campaigns_ent_slug_idx').on(table.enterpriseId, table.slug),
    index('campaigns_ent_status_idx').on(table.enterpriseId, table.status),
    index('campaigns_ent_assignee_idx').on(table.enterpriseId, table.assigneeUserId),
    index('campaigns_ent_reviewer_idx').on(table.enterpriseId, table.reviewerUserId),
  ],
);

export const workflowTasks = pgTable(
  'workflow_tasks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    taskType: text('task_type').notNull(),
    dedupKey: text('dedup_key').notNull(),
    status: text('status').notNull().default('queued'),
    generation: integer('generation').notNull().default(1),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    stepStateJson: jsonb('step_state_json').$type<Record<string, unknown>>().notNull().default({}),
    lastError: text('last_error'),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workflow_tasks_ent_dedup_idx').on(table.enterpriseId, table.dedupKey),
    index('workflow_tasks_ent_status_idx').on(table.enterpriseId, table.status),
  ],
);

export const channelActions = pgTable(
  'channel_actions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    adapterMode: text('adapter_mode').notNull(),
    channel: text('channel').notNull(),
    actionKey: text('action_key').notNull(),
    executorActorId: uuid('executor_actor_id'),
    status: text('status').notNull(),
    exportPayloadJson: jsonb('export_payload_json').$type<Record<string, unknown>>().notNull().default({}),
    receiptJson: jsonb('receipt_json').$type<Record<string, unknown>>().notNull().default({}),
    publishedUrl: text('published_url'),
    externalPostId: text('external_post_id'),
    actualSpendUnits: integer('actual_spend_units').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('channel_actions_ent_key_idx').on(table.enterpriseId, table.actionKey),
    index('channel_actions_ent_camp_idx').on(table.enterpriseId, table.campaignId),
  ],
);

export const reviewVerdicts = pgTable(
  'review_verdicts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    revisionNo: integer('revision_no').notNull(),
    reviewerActorId: uuid('reviewer_actor_id')
      .notNull()
      .references(() => actors.id),
    reviewerKind: text('reviewer_kind').notNull(),
    decision: text('decision').notNull(),
    rationale: text('rationale').notNull(),
    preservesVeto: boolean('preserves_veto').notNull().default(false),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('review_verdicts_ent_camp_created_idx').on(table.enterpriseId, table.campaignId, table.createdAt),
  ],
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    actionId: uuid('action_id')
      .notNull()
      .references(() => channelActions.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    projectCode: text('project_code').notNull(),
    accountantActorId: uuid('accountant_actor_id')
      .notNull()
      .references(() => actors.id),
    entryKind: text('entry_kind').notNull(),
    reversesEntryId: uuid('reverses_entry_id'),
    spendUnits: integer('spend_units').notNull(),
    attributedConversions: integer('attributed_conversions').notNull().default(0),
    netValueUnits: integer('net_value_units').notNull().default(0),
    receiptSource: text('receipt_source'),
    externalReceiptId: text('external_receipt_id'),
    revenueStatus: text('revenue_status').notNull().default('unknown'),
    evidenceNote: text('evidence_note').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('ledger_entries_ent_created_idx').on(table.enterpriseId, table.createdAt)],
);

export const campaignConversions = pgTable(
  'campaign_conversions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    visitorKey: text('visitor_key').notNull(),
    contactName: text('contact_name').notNull(),
    contactEmail: text('contact_email').notNull(),
    organization: text('organization'),
    consentAccepted: boolean('consent_accepted').notNull(),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    eventKind: text('event_kind').notNull().default('lead_reservation'),
    productSaveId: text('product_save_id'),
    cohortGroup: text('cohort_group'),
    observedWindow: text('observed_window'),
    isSampleOrTest: boolean('is_sample_or_test').notNull().default(false),
    firstTaskCompleted: boolean('first_task_completed').notNull().default(false),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('campaign_conversions_camp_visitor_idx').on(table.campaignId, table.visitorKey),
    index('campaign_conversions_ent_camp_idx').on(table.enterpriseId, table.campaignId),
  ],
);

export const enterpriseProductProfiles = pgTable('enterprise_product_profiles', {
  enterpriseId: uuid('enterprise_id')
    .primaryKey()
    .references(() => enterprises.id, { onDelete: 'cascade' }),
  productName: text('product_name').notNull(),
  tagline: text('tagline').notNull().default(''),
  websiteUrl: text('website_url').notNull().default(''),
  downloadUrl: text('download_url').notNull().default(''),
  summary: text('summary').notNull().default(''),
  targetAudiencesJson: jsonb('target_audiences_json').$type<string[]>().notNull().default([]),
  valuePropsJson: jsonb('value_props_json')
    .$type<Array<{ title: string; detail: string; proofHint?: string }>>()
    .notNull()
    .default([]),
  useCasesJson: jsonb('use_cases_json').$type<string[]>().notNull().default([]),
  differentiatorsJson: jsonb('differentiators_json').$type<string[]>().notNull().default([]),
  ctaText: text('cta_text').notNull().default(''),
  brandTone: text('brand_tone').notNull().default(''),
  forbiddenClaimsJson: jsonb('forbidden_claims_json').$type<string[]>().notNull().default([]),
  operatingPrinciplesJson: jsonb('operating_principles_json').$type<string[]>().notNull().default([]),
  brandAccent: text('brand_accent').notNull().default(''),
  brandDefaultTheme: text('brand_default_theme').$type<VisualCardTheme>().notNull().default('glass'),
  brandFontStyle: text('brand_font_style').$type<BrandFontStyle>().notNull().default('modern_sans'),
  brandLogoJson: jsonb('brand_logo_json').$type<BrandLogoRecord | null>(),
  brandLogoDarkJson: jsonb('brand_logo_dark_json').$type<BrandLogoRecord | null>(),
  brandScreenshotsJson: jsonb('brand_screenshots_json').$type<BrandScreenshotRecord[]>().notNull().default([]),
  updatedByUserId: uuid('updated_by_user_id').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const campaignCtaClicks = pgTable(
  'campaign_cta_clicks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    visitorKey: text('visitor_key').notNull(),
    targetUrl: text('target_url').notNull(),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('campaign_cta_clicks_ent_camp_idx').on(table.enterpriseId, table.campaignId)],
);

export const campaignAssets = pgTable(
  'campaign_assets',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('cover'),
    providerId: uuid('provider_id'),
    model: text('model').notNull(),
    prompt: text('prompt').notNull(),
    aspectRatio: text('aspect_ratio').notNull().default('1:1'),
    objectKey: text('object_key').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    isCover: boolean('is_cover').notNull().default(false),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('campaign_assets_ent_camp_idx').on(table.enterpriseId, table.campaignId)],
);

export const reviewOpinionRequests = pgTable(
  'review_opinion_requests',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    enterpriseId: uuid('enterprise_id')
      .notNull()
      .references(() => enterprises.id, { onDelete: 'cascade' }),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    revisionNo: integer('revision_no').notNull(),
    budgetReservationId: uuid('budget_reservation_id').notNull(),
    requestedByActorId: uuid('requested_by_actor_id')
      .notNull()
      .references(() => actors.id),
    targetReviewerActorId: uuid('target_reviewer_actor_id')
      .notNull()
      .references(() => actors.id),
    status: text('status').notNull().default('pending'),
    opinionSummary: text('opinion_summary'),
    verdictSuggestion: text('verdict_suggestion'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('review_opinion_req_once_uq').on(
      table.enterpriseId,
      table.campaignId,
      table.revisionNo,
      table.budgetReservationId,
    ),
    index('review_opinion_req_ent_camp_idx').on(table.enterpriseId, table.campaignId, table.status),
  ],
);
