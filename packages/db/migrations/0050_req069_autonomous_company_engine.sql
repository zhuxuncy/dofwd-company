-- REQ-069: Autonomous living company engine (two-tier QA/GM reviews, watching state, company briefings)

ALTER TABLE operating_nodes
  DROP CONSTRAINT IF EXISTS operating_nodes_status_chk;

ALTER TABLE operating_nodes
  ADD CONSTRAINT operating_nodes_status_chk
  CHECK (status IN ('pending', 'awaiting_human', 'running', 'watching', 'completed', 'needs_revision', 'skipped', 'failed'));

ALTER TABLE operating_nodes
  ADD COLUMN IF NOT EXISTS watch_condition_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS next_check_at timestamptz,
  ADD COLUMN IF NOT EXISTS qa_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS qa_score integer,
  ADD COLUMN IF NOT EXISTS qa_rounds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gm_approved_at timestamptz;

ALTER TABLE operating_nodes
  DROP CONSTRAINT IF EXISTS operating_nodes_qa_status_chk;

ALTER TABLE operating_nodes
  ADD CONSTRAINT operating_nodes_qa_status_chk
  CHECK (qa_status IN ('none', 'pending', 'approved', 'rejected', 'escalated'));

CREATE INDEX IF NOT EXISTS operating_nodes_watching_next_check_idx
  ON operating_nodes (enterprise_id, status, next_check_at);

CREATE TABLE IF NOT EXISTS operating_node_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  cycle_id uuid NOT NULL REFERENCES operating_cycles(id) ON DELETE CASCADE,
  node_id uuid NOT NULL REFERENCES operating_nodes(id) ON DELETE CASCADE,
  round_no integer NOT NULL DEFAULT 1,
  reviewer_role_key text NOT NULL DEFAULT 'role_a09',
  verdict text NOT NULL,
  score integer,
  findings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision_instructions text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  dsh_session_id text,
  cost_rmb double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_node_reviews_verdict_chk CHECK (verdict IN ('approved', 'rejected', 'escalated'))
);

CREATE INDEX IF NOT EXISTS operating_node_reviews_node_created_idx
  ON operating_node_reviews (enterprise_id, node_id, created_at DESC);

CREATE INDEX IF NOT EXISTS operating_node_reviews_goal_created_idx
  ON operating_node_reviews (enterprise_id, goal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS operating_company_briefings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  cycle_id uuid REFERENCES operating_cycles(id) ON DELETE SET NULL,
  node_id uuid REFERENCES operating_nodes(id) ON DELETE SET NULL,
  kind text NOT NULL,
  author_role_key text NOT NULL DEFAULT 'role_a01',
  severity text NOT NULL DEFAULT 'info',
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  highlights_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  action_required boolean NOT NULL DEFAULT false,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_company_briefings_kind_chk CHECK (
    kind IN ('qa_review', 'gm_summary', 'watch_reminder', 'milestone_pulse', 'cycle_retro', 'anomaly_alert', 'cycle_auto_started')
  ),
  CONSTRAINT operating_company_briefings_severity_chk CHECK (
    severity IN ('info', 'warn', 'success', 'danger')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS operating_company_briefings_ent_dedupe_uq
  ON operating_company_briefings (enterprise_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS operating_company_briefings_goal_created_idx
  ON operating_company_briefings (enterprise_id, goal_id, created_at DESC);
