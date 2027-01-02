-- REQ-075: Post-hoc interventions, external stop receipts, cross-goal resource conflicts, and 3-tier control mode

ALTER TABLE operating_goals
  ADD COLUMN IF NOT EXISTS control_revision integer NOT NULL DEFAULT 1;

ALTER TABLE operating_goals
  DROP CONSTRAINT IF EXISTS operating_goals_control_mode_chk;

ALTER TABLE operating_goals
  ADD CONSTRAINT operating_goals_control_mode_chk
  CHECK (control_mode IN ('checkpoint', 'async_auto', 'step_approval'));

CREATE TABLE IF NOT EXISTS governance_interventions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  intent text NOT NULL CHECK (intent IN ('inquiry', 'suggestion', 'adjust', 'pause', 'resume', 'terminate')),
  message text NOT NULL,
  response_summary text NOT NULL DEFAULT '',
  impact_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'awaiting_receipts', 'completed', 'cancelled')),
  control_revision_at_action integer NOT NULL DEFAULT 1,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS governance_interventions_ent_goal_idx
  ON governance_interventions (enterprise_id, goal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS governance_external_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  intervention_id uuid NOT NULL REFERENCES governance_interventions(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  channel_action_id uuid REFERENCES channel_actions(id) ON DELETE SET NULL,
  channel text NOT NULL,
  external_ref text NOT NULL,
  receipt_status text NOT NULL DEFAULT 'external_unknown' CHECK (receipt_status IN ('pending_check', 'confirmed_stopped', 'external_unknown', 'manual_verified')),
  note text,
  verified_by_user_id uuid REFERENCES users(id),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS governance_external_receipts_ent_status_idx
  ON governance_external_receipts (enterprise_id, receipt_status);
CREATE INDEX IF NOT EXISTS governance_external_receipts_intervention_idx
  ON governance_external_receipts (intervention_id);

CREATE TABLE IF NOT EXISTS governance_resource_conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  conflict_key text NOT NULL,
  conflict_type text NOT NULL CHECK (conflict_type IN ('budget_oversubscribed', 'channel_overlap')),
  severity text NOT NULL DEFAULT 'advisory' CHECK (severity IN ('blocking', 'advisory')),
  resource_label text NOT NULL,
  available_amount double precision,
  requested_amount double precision,
  shortfall_amount double precision,
  affected_goal_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  summary text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution_note text,
  resolved_by_user_id uuid REFERENCES users(id),
  resolved_at timestamptz,
  last_checked_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS governance_resource_conflicts_ent_key_uq
  ON governance_resource_conflicts (enterprise_id, conflict_key);
CREATE INDEX IF NOT EXISTS governance_resource_conflicts_ent_status_idx
  ON governance_resource_conflicts (enterprise_id, status);
