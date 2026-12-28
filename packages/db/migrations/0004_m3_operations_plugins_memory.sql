-- M3: Portfolio reviews (A01), research reports (A02), business handovers (A06),
-- support/repair/QA/retest tickets (A08+T01+A09), experience memories, and enterprise plugins.

CREATE TABLE IF NOT EXISTS portfolio_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  round_no integer NOT NULL,
  coordinator_actor_id uuid NOT NULL REFERENCES actors(id),
  focus_note text,
  trigger_condition text NOT NULL,
  recommendations_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  requires_human_decision boolean NOT NULL DEFAULT false,
  next_revisit_at timestamptz,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS portfolio_reviews_ent_round_idx
  ON portfolio_reviews (enterprise_id, round_no);

CREATE TABLE IF NOT EXISTS research_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text,
  researcher_actor_id uuid NOT NULL REFERENCES actors(id),
  topic text NOT NULL,
  summary text NOT NULL,
  sources_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_source_count integer NOT NULL,
  deduped_source_count integer NOT NULL,
  counter_evidence text NOT NULL,
  uncertainty_note text NOT NULL,
  can_approve_spec boolean NOT NULL DEFAULT false,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS research_reports_ent_created_idx
  ON research_reports (enterprise_id, created_at);

CREATE TABLE IF NOT EXISTS business_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  customer_name text NOT NULL,
  stage text NOT NULL,
  amount_units integer NOT NULL DEFAULT 0,
  evidence_summary text NOT NULL,
  initiator_actor_id uuid NOT NULL REFERENCES actors(id),
  recipient_actor_id uuid REFERENCES actors(id),
  status text NOT NULL DEFAULT 'pending',
  decision_note text,
  decided_at timestamptz,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS business_handovers_ent_status_idx
  ON business_handovers (enterprise_id, status);

CREATE TABLE IF NOT EXISTS support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  kind text NOT NULL,
  customer_label text NOT NULL,
  sanitized_case text NOT NULL,
  status text NOT NULL DEFAULT 'triaged',
  triage_actor_id uuid NOT NULL REFERENCES actors(id),
  repair_actor_id uuid REFERENCES actors(id),
  repair_evidence text,
  impact_scope text,
  rollback_plan text,
  qa_actor_id uuid REFERENCES actors(id),
  qa_passed boolean,
  qa_note text,
  customer_signoff_name text,
  customer_retest_confirmed boolean,
  customer_retest_note text,
  closed_at timestamptz,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_tickets_ent_status_idx
  ON support_tickets (enterprise_id, status);

CREATE TABLE IF NOT EXISTS experience_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text,
  category text NOT NULL,
  title text NOT NULL,
  lesson_text text NOT NULL,
  source_ref text,
  status text NOT NULL DEFAULT 'active',
  revoked_at timestamptz,
  revoked_reason text,
  revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS experience_memories_ent_status_cat_idx
  ON experience_memories (enterprise_id, status, category);

CREATE TABLE IF NOT EXISTS enterprise_plugins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  plugin_key text NOT NULL,
  display_name text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS enterprise_plugins_ent_key_idx
  ON enterprise_plugins (enterprise_id, plugin_key);
