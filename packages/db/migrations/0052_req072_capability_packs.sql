-- REQ-072: A04 capability packs, enterprise policy overrides, proposal review & execution records

CREATE TABLE IF NOT EXISTS enterprise_capability_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  capability_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  mode text NOT NULL DEFAULT 'confirm_each',
  base_version text NOT NULL DEFAULT '1.0.0',
  revision integer NOT NULL DEFAULT 0,
  active_rules_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision_history_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS enterprise_capability_bindings_ent_cap_uq
  ON enterprise_capability_bindings (enterprise_id, capability_id);

CREATE TABLE IF NOT EXISTS capability_policy_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  capability_id text NOT NULL,
  base_version text NOT NULL,
  expected_revision integer NOT NULL,
  action text NOT NULL DEFAULT 'add_rule',
  target_rule_id text,
  title text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  when_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  change_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  diff_preview_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_sha256 text NOT NULL,
  source text NOT NULL DEFAULT 'user_confirmed',
  status text NOT NULL DEFAULT 'pending',
  gate_id uuid,
  dsh_session_id text,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text,
  applied_revision integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS capability_policy_proposals_ent_cap_status_idx
  ON capability_policy_proposals (enterprise_id, capability_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS capability_run_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  run_id text NOT NULL,
  attempt_id integer NOT NULL DEFAULT 1,
  execution_mode text NOT NULL DEFAULT 'interactive',
  role_key text NOT NULL,
  capability_id text NOT NULL,
  base_version text NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  project_code text,
  channel text,
  campaign_id uuid,
  operating_node_id uuid,
  dsh_session_id text,
  matched_rule_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  resolved_plan_sha256 text NOT NULL DEFAULT '',
  loaded_skill_keys_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  copy_sha256 text,
  status text NOT NULL DEFAULT 'running',
  rework_reason text,
  duration_ms integer,
  human_wait_ms integer,
  token_usage_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS capability_run_records_ent_run_attempt_uq
  ON capability_run_records (enterprise_id, run_id, attempt_id);

CREATE INDEX IF NOT EXISTS capability_run_records_ent_cap_created_idx
  ON capability_run_records (enterprise_id, capability_id, created_at DESC);

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS approved_copy_sha256 text;
