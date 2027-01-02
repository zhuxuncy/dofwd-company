-- REQ-065 Phase 1: Brand-new independent whitebox operating hub tables.
-- Physically decoupled from legacy REQ-047 operating_mandates / portfolio_reviews / operating_matters.

CREATE TABLE IF NOT EXISTS operating_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  title text NOT NULL,
  objective text NOT NULL,
  kpis_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  project_codes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  channel_account_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  budget_cap_rmb double precision NOT NULL DEFAULT 200,
  spent_rmb double precision NOT NULL DEFAULT 0,
  review_interval_days integer NOT NULL DEFAULT 7,
  control_mode text NOT NULL DEFAULT 'checkpoint',
  principles_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active',
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_goals_control_mode_chk CHECK (control_mode IN ('checkpoint', 'async_auto')),
  CONSTRAINT operating_goals_status_chk CHECK (status IN ('active', 'paused', 'completed', 'archived')),
  CONSTRAINT operating_goals_budget_cap_chk CHECK (budget_cap_rmb > 0),
  CONSTRAINT operating_goals_spent_chk CHECK (spent_rmb >= 0),
  CONSTRAINT operating_goals_review_interval_chk CHECK (review_interval_days >= 0 AND review_interval_days <= 90)
);

CREATE INDEX IF NOT EXISTS operating_goals_ent_status_updated_idx
  ON operating_goals (enterprise_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS operating_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  cycle_no integer NOT NULL,
  stage text NOT NULL DEFAULT 'plan',
  plan_version integer NOT NULL DEFAULT 1,
  summary text NOT NULL DEFAULT '',
  metrics_snapshot_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  next_review_at timestamptz,
  status text NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_cycles_stage_chk CHECK (stage IN ('plan', 'execute', 'review', 'adjust')),
  CONSTRAINT operating_cycles_status_chk CHECK (status IN ('active', 'paused', 'completed', 'cancelled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS operating_cycles_goal_cycle_uq
  ON operating_cycles (goal_id, cycle_no);

CREATE INDEX IF NOT EXISTS operating_cycles_ent_goal_cycle_idx
  ON operating_cycles (enterprise_id, goal_id, cycle_no DESC);

CREATE TABLE IF NOT EXISTS operating_nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  cycle_id uuid NOT NULL REFERENCES operating_cycles(id) ON DELETE CASCADE,
  node_key text NOT NULL,
  node_kind text NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  depends_on_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  sort_order integer NOT NULL DEFAULT 0,
  owner_role_key text NOT NULL DEFAULT 'coordinator',
  status text NOT NULL DEFAULT 'pending',
  input_context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_summary text NOT NULL DEFAULT '',
  output_metrics_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifact_refs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  dsh_session_id text,
  cost_rmb double precision NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  revision_no integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_nodes_kind_chk CHECK (node_kind IN ('research', 'product_inspect', 'strategy', 'content_creation', 'publish_gate', 'data_review', 'custom')),
  CONSTRAINT operating_nodes_status_chk CHECK (status IN ('pending', 'awaiting_human', 'running', 'completed', 'needs_revision', 'skipped', 'failed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS operating_nodes_cycle_key_uq
  ON operating_nodes (cycle_id, node_key);

CREATE INDEX IF NOT EXISTS operating_nodes_ent_status_idx
  ON operating_nodes (enterprise_id, status);

CREATE INDEX IF NOT EXISTS operating_nodes_cycle_sort_idx
  ON operating_nodes (cycle_id, sort_order);

CREATE TABLE IF NOT EXISTS operating_annotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  cycle_id uuid REFERENCES operating_cycles(id) ON DELETE SET NULL,
  node_id uuid REFERENCES operating_nodes(id) ON DELETE SET NULL,
  stance text NOT NULL,
  content text NOT NULL,
  promote_as_principle boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open',
  ai_response_json jsonb,
  applied_revision_id uuid,
  author_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_annotations_stance_chk CHECK (stance IN ('approve', 'correct', 'pause', 'note')),
  CONSTRAINT operating_annotations_status_chk CHECK (status IN ('open', 'acknowledged', 'applied'))
);

CREATE INDEX IF NOT EXISTS operating_annotations_ent_goal_created_idx
  ON operating_annotations (enterprise_id, goal_id, created_at DESC);

CREATE INDEX IF NOT EXISTS operating_annotations_ent_status_idx
  ON operating_annotations (enterprise_id, status);

CREATE TABLE IF NOT EXISTS operating_plan_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  cycle_id uuid NOT NULL REFERENCES operating_cycles(id) ON DELETE CASCADE,
  from_version integer NOT NULL,
  to_version integer NOT NULL,
  trigger_kind text NOT NULL,
  trigger_annotation_id uuid REFERENCES operating_annotations(id) ON DELETE SET NULL,
  reason text NOT NULL DEFAULT '',
  diff_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_actor_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operating_plan_revisions_trigger_chk CHECK (trigger_kind IN ('initial_plan', 'annotation', 'review', 'retry'))
);

CREATE INDEX IF NOT EXISTS operating_plan_revisions_cycle_ver_idx
  ON operating_plan_revisions (cycle_id, to_version DESC);
