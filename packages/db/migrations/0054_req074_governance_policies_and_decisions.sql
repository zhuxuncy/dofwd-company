-- REQ-074: Enterprise Governance Policies, Previews, Activations, Launch Items & Versioned Decisions

CREATE TABLE IF NOT EXISTS governance_policy_sets (
  enterprise_id uuid PRIMARY KEY REFERENCES enterprises(id) ON DELETE CASCADE,
  current_revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS governance_policy_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  rule_code text NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'disabled')),
  title text NOT NULL,
  source_text text NOT NULL DEFAULT '',
  template text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('all_new', 'normal_new', 'brand_launch')),
  trigger_event text NOT NULL,
  action text NOT NULL,
  materials_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  after_meeting text NOT NULL CHECK (after_meeting IN ('wait', 'auto')),
  approver_role text,
  depends_on_rule_codes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  apply_to text NOT NULL DEFAULT 'future' CHECK (apply_to IN ('future')),
  effective_from timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  disabled_by_user_id uuid REFERENCES users(id),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS governance_policy_rules_ent_code_rev_idx
  ON governance_policy_rules (enterprise_id, rule_code, revision);
CREATE INDEX IF NOT EXISTS governance_policy_rules_ent_status_action_idx
  ON governance_policy_rules (enterprise_id, status, action);

CREATE TABLE IF NOT EXISTS governance_policy_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  base_set_revision integer NOT NULL,
  draft_json jsonb NOT NULL,
  draft_sha256 text NOT NULL,
  evaluation_json jsonb NOT NULL,
  conflicts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  required_ack_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  has_hard_conflict boolean NOT NULL DEFAULT false,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS governance_policy_previews_ent_created_idx
  ON governance_policy_previews (enterprise_id, created_at DESC);

CREATE TABLE IF NOT EXISTS governance_policy_activations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  operator_user_id uuid NOT NULL REFERENCES users(id),
  request_id text NOT NULL,
  preview_id uuid NOT NULL REFERENCES governance_policy_previews(id) ON DELETE CASCADE,
  payload_sha256 text NOT NULL,
  resulting_revision integer NOT NULL,
  rule_id uuid NOT NULL REFERENCES governance_policy_rules(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS governance_policy_activations_idemp_idx
  ON governance_policy_activations (enterprise_id, operator_user_id, request_id);

CREATE TABLE IF NOT EXISTS governance_launch_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  campaign_id uuid REFERENCES campaigns(id) ON DELETE CASCADE,
  launch_class text NOT NULL DEFAULT 'unclassified' CHECK (launch_class IN ('normal_new', 'brand_launch', 'non_launch', 'unclassified')),
  title text NOT NULL,
  plan_revision integer NOT NULL DEFAULT 1,
  materials_status_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  meeting_summary text,
  evidence_snapshot_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS governance_launch_items_ent_camp_idx
  ON governance_launch_items (enterprise_id, campaign_id)
  WHERE campaign_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS governance_launch_items_ent_project_idx
  ON governance_launch_items (enterprise_id, project_code);

CREATE TABLE IF NOT EXISTS governance_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('campaign_publish', 'launch_item', 'operating_node')),
  target_id uuid NOT NULL,
  target_revision integer NOT NULL,
  action text NOT NULL,
  requirement_key text NOT NULL,
  subject text NOT NULL,
  question text NOT NULL,
  reason text NOT NULL,
  proposal text NOT NULL,
  waiting_impact text NOT NULL,
  deadline_at timestamptz,
  matched_rule_refs_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  required_approver_role text NOT NULL DEFAULT 'owner',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'superseded', 'expired')),
  decided_by_user_id uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  decision_request_id text,
  created_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS governance_decisions_unique_req_idx
  ON governance_decisions (enterprise_id, target_type, target_id, target_revision, action, requirement_key);
CREATE INDEX IF NOT EXISTS governance_decisions_ent_status_idx
  ON governance_decisions (enterprise_id, status, created_at DESC);
