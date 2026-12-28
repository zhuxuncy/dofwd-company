-- REQ-047 Phase 3: S07/S08 Autonomous Cross-Round Operating Engine & Unified Matter Handover Chain (L4-L5)
-- Strictly idempotent migration safe for clean and existing dev databases.

-- 1. Operating Mandates (goal domain): bounded autonomous operating authorization
CREATE TABLE IF NOT EXISTS operating_mandates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  title text NOT NULL,
  objective text NOT NULL,
  goal_version integer NOT NULL DEFAULT 1,
  project_codes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  metric_mode text NOT NULL DEFAULT 'autonomous_trial_save',
  budget_cap_units integer NOT NULL,
  window_duration_seconds integer NOT NULL DEFAULT 86400,
  max_rounds integer NOT NULL DEFAULT 3,
  completed_rounds integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active',
  allowed_auto_actions_json jsonb NOT NULL DEFAULT '["recompute","pause_new_actions","create_inquiry_matter"]'::jsonb,
  l3_boundary_json jsonb NOT NULL DEFAULT '["publish","budget_increase","formal_verdict","ledger_post"]'::jsonb,
  release_digest text,
  authorized_by_user_id uuid NOT NULL REFERENCES users(id),
  authorized_control_revision integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_mandates_metric_mode_chk CHECK (metric_mode IN ('autonomous_trial_save', 'lead_conversion')),
  CONSTRAINT operating_mandates_status_chk CHECK (status IN ('active', 'paused', 'completed', 'expired', 'stopped'))
);

CREATE INDEX IF NOT EXISTS operating_mandates_ent_status_idx
  ON operating_mandates (enterprise_id, status);

-- 2. Operating Matters (handoff domain): single spine linking decisions, inquiries, tickets, handovers & threads
CREATE TABLE IF NOT EXISTS operating_matters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  mandate_id uuid REFERENCES operating_mandates(id) ON DELETE SET NULL,
  project_code text NOT NULL,
  origin_decision_id uuid,
  matter_kind text NOT NULL,
  problem_statement text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  owner_duty_key text NOT NULL,
  owner_actor_id uuid REFERENCES actors(id),
  source_evidence_versions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  remaining_budget_units integer,
  linked_campaign_id uuid,
  linked_ticket_id uuid,
  linked_handover_id uuid,
  linked_thread_id uuid,
  revisit_condition text,
  due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_matters_kind_chk CHECK (matter_kind IN (
    'cohort_anomaly', 'evidence_inquiry', 'claim_revision',
    'support_triage', 'telemetry_missing', 'defect_repair',
    'feature_request', 'business_handover', 'research_challenge'
  )),
  CONSTRAINT operating_matters_status_chk CHECK (status IN (
    'open', 'awaiting_intake', 'rejected_need_evidence',
    'in_progress', 'awaiting_verification', 'resolved',
    'escalated_human', 'stopped'
  ))
);

CREATE INDEX IF NOT EXISTS operating_matters_ent_status_idx
  ON operating_matters (enterprise_id, status, project_code);

-- 3. Matter Handovers (handoff domain): lateral handovers with rejection gaps, supplement & independent verification
CREATE TABLE IF NOT EXISTS matter_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  matter_id uuid NOT NULL REFERENCES operating_matters(id) ON DELETE CASCADE,
  sequence_no integer NOT NULL,
  from_duty_key text NOT NULL,
  from_actor_id uuid NOT NULL REFERENCES actors(id),
  to_duty_key text NOT NULL,
  to_actor_id uuid REFERENCES actors(id),
  acceptance_criteria text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_versions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  rejection_gap_note text,
  supplement_actor_id uuid REFERENCES actors(id),
  verifier_actor_id uuid REFERENCES actors(id),
  verdict_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CONSTRAINT matter_handovers_status_chk CHECK (status IN (
    'pending', 'accepted', 'rejected', 'supplemented', 'verified', 'expired'
  ))
);

CREATE UNIQUE INDEX IF NOT EXISTS matter_handovers_matter_seq_uq
  ON matter_handovers (matter_id, sequence_no);

CREATE INDEX IF NOT EXISTS matter_handovers_ent_status_idx
  ON matter_handovers (enterprise_id, status);

-- 4. Persisted Portfolio Revisit Jobs (goal/task domain): survives Redis flush & Worker restarts
CREATE TABLE IF NOT EXISTS portfolio_revisit_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  mandate_id uuid NOT NULL REFERENCES operating_mandates(id) ON DELETE CASCADE,
  parent_review_id uuid,
  trigger_version integer NOT NULL DEFAULT 1,
  trigger_kind text NOT NULL DEFAULT 'scheduled_window',
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  lease_owner text,
  lease_expires_at timestamptz,
  generation integer NOT NULL DEFAULT 0,
  result_review_id uuid,
  stop_or_pause_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portfolio_revisit_jobs_trigger_kind_chk CHECK (trigger_kind IN (
    'scheduled_window', 'evidence_changed', 'handover_completed', 'manual_recheck'
  )),
  CONSTRAINT portfolio_revisit_jobs_status_chk CHECK (status IN (
    'pending', 'claimed', 'completed', 'paused', 'cancelled'
  ))
);

CREATE UNIQUE INDEX IF NOT EXISTS portfolio_revisit_dedup_uq
  ON portfolio_revisit_jobs (enterprise_id, mandate_id, COALESCE(parent_review_id, '00000000-0000-0000-0000-000000000000'::uuid), trigger_version);

CREATE INDEX IF NOT EXISTS portfolio_revisit_due_idx
  ON portfolio_revisit_jobs (status, due_at);

-- 5. Extend portfolio_reviews for round-to-round lineage, evidence delta & responsible snapshot
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS mandate_id uuid REFERENCES operating_mandates(id) ON DELETE SET NULL;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS parent_review_id uuid;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS decision_kind text NOT NULL DEFAULT 'adjust_proposal';
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS selected_project_code text;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS rejected_alternatives_json jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS evidence_delta_json jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS responsible_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS followup_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS cost_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS control_revision integer NOT NULL DEFAULT 0;
ALTER TABLE portfolio_reviews
  ADD COLUMN IF NOT EXISTS triggered_by text NOT NULL DEFAULT 'user';
