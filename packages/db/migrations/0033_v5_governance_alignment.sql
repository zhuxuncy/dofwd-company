-- REQ-047 Phase 1: V5 governance blocker alignment (P0-03, P1-28, P1-29, P1-31)
-- Strictly idempotent migration safe for both clean databases and existing dev databases.

-- 1. Projects: explicit success metric mode & shared company budget pool key
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS success_metric_mode text NOT NULL DEFAULT 'autonomous_trial_save';

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS company_budget_pool_key text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_success_metric_mode_chk'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_success_metric_mode_chk
      CHECK (success_metric_mode IN ('autonomous_trial_save', 'lead_conversion'));
  END IF;
END $$;

-- 2. Enterprises: optional shared company-wide budget cap (e.g. V5 pilot limit=6 across 3 projects)
ALTER TABLE enterprises
  ADD COLUMN IF NOT EXISTS company_budget_limit integer;

-- 3. P0-03: Enterprise monotonic clock anchor for rollback detection & degraded fail-closed guard
CREATE TABLE IF NOT EXISTS enterprise_clock_anchors (
  enterprise_id uuid PRIMARY KEY REFERENCES enterprises(id) ON DELETE CASCADE,
  last_monotonic_epoch_ms bigint NOT NULL,
  last_wall_clock_at timestamptz NOT NULL,
  clock_source text NOT NULL DEFAULT 'system',
  clock_degraded boolean NOT NULL DEFAULT false,
  degraded_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. P0-03: Provenance of expiry basis on role_bindings & experience_memories
ALTER TABLE role_bindings
  ADD COLUMN IF NOT EXISTS expiry_proof_source text NOT NULL DEFAULT 'control_commit';

ALTER TABLE role_bindings
  ADD COLUMN IF NOT EXISTS requires_manual_reauth boolean NOT NULL DEFAULT false;

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS expiry_proof_source text NOT NULL DEFAULT 'control_commit';

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS requires_manual_reauth boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'role_bindings_expiry_proof_source_chk'
  ) THEN
    ALTER TABLE role_bindings
      ADD CONSTRAINT role_bindings_expiry_proof_source_chk
      CHECK (expiry_proof_source IN ('control_commit', 'v5_verified_anchor', 'missing_historical_proof'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'experience_memories_expiry_proof_source_chk'
  ) THEN
    ALTER TABLE experience_memories
      ADD CONSTRAINT experience_memories_expiry_proof_source_chk
      CHECK (expiry_proof_source IN ('control_commit', 'v5_verified_anchor', 'missing_historical_proof'));
  END IF;
END $$;

-- 5. P1-29: External receipt deduplication & explicit revenue_status on ledger_entries
ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS receipt_source text;

ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS external_receipt_id text;

ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS revenue_status text NOT NULL DEFAULT 'unknown';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ledger_entries_revenue_status_chk'
  ) THEN
    ALTER TABLE ledger_entries
      ADD CONSTRAINT ledger_entries_revenue_status_chk
      CHECK (revenue_status IN ('confirmed', 'unknown'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_ent_ext_receipt_uq
  ON ledger_entries (enterprise_id, receipt_source, external_receipt_id)
  WHERE external_receipt_id IS NOT NULL;

-- 6. P1-29: Explicit post-stop settlement permission flag on control_stops
ALTER TABLE control_stops
  ADD COLUMN IF NOT EXISTS allow_post_stop_settlement boolean NOT NULL DEFAULT false;

-- 7. Separate lead_reservation from verified autonomous product saves on campaign_conversions
ALTER TABLE campaign_conversions
  ADD COLUMN IF NOT EXISTS event_kind text NOT NULL DEFAULT 'lead_reservation';

ALTER TABLE campaign_conversions
  ADD COLUMN IF NOT EXISTS product_save_id text;

ALTER TABLE campaign_conversions
  ADD COLUMN IF NOT EXISTS cohort_group text;

ALTER TABLE campaign_conversions
  ADD COLUMN IF NOT EXISTS observed_window text;

ALTER TABLE campaign_conversions
  ADD COLUMN IF NOT EXISTS is_sample_or_test boolean NOT NULL DEFAULT false;

ALTER TABLE campaign_conversions
  ALTER COLUMN first_task_completed SET DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'campaign_conversions_event_kind_chk'
  ) THEN
    ALTER TABLE campaign_conversions
      ADD CONSTRAINT campaign_conversions_event_kind_chk
      CHECK (event_kind IN ('lead_reservation', 'valid_registration', 'trial_started', 'autonomous_save', 'assisted_save'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS campaign_conversions_product_save_uq
  ON campaign_conversions (enterprise_id, campaign_id, product_save_id)
  WHERE product_save_id IS NOT NULL AND event_kind IN ('autonomous_save', 'assisted_save');

-- 8. P1-31: Single-shot independent review opinion request lock per (campaign, revision, reservation)
CREATE TABLE IF NOT EXISTS review_opinion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  revision_no integer NOT NULL,
  budget_reservation_id uuid NOT NULL,
  requested_by_actor_id uuid NOT NULL REFERENCES actors(id),
  target_reviewer_actor_id uuid NOT NULL REFERENCES actors(id),
  status text NOT NULL DEFAULT 'pending',
  opinion_summary text,
  verdict_suggestion text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'review_opinion_requests_status_chk'
  ) THEN
    ALTER TABLE review_opinion_requests
      ADD CONSTRAINT review_opinion_requests_status_chk
      CHECK (status IN ('pending', 'completed', 'superseded', 'cancelled'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS review_opinion_req_once_uq
  ON review_opinion_requests (enterprise_id, campaign_id, revision_no, budget_reservation_id);

CREATE INDEX IF NOT EXISTS review_opinion_req_ent_camp_idx
  ON review_opinion_requests (enterprise_id, campaign_id, status);
