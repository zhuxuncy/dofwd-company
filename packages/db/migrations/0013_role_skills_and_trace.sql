-- REQ-021: Role skill overrides, enterprise custom skills, campaign-level overrides and execution trace

CREATE TABLE IF NOT EXISTS enterprise_skill_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  skill_key text NOT NULL,
  enabled boolean NOT NULL,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enterprise_id, skill_key)
);

CREATE INDEX IF NOT EXISTS enterprise_skill_bindings_ent_idx
  ON enterprise_skill_bindings (enterprise_id);

CREATE TABLE IF NOT EXISTS enterprise_custom_skills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  role_key text NOT NULL,
  skill_key text NOT NULL,
  name text NOT NULL,
  trigger_hint text NOT NULL DEFAULT '',
  instructions text NOT NULL,
  output_format text NOT NULL DEFAULT '',
  guard_checklist_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  version integer NOT NULL DEFAULT 1,
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enterprise_id, skill_key)
);

CREATE INDEX IF NOT EXISTS enterprise_custom_skills_ent_role_idx
  ON enterprise_custom_skills (enterprise_id, role_key);

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS selected_skill_keys jsonb;

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS execution_trace_json jsonb;
