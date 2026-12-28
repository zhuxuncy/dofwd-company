CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  is_owner boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS enterprises (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  template text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS enterprise_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS enterprise_memberships_unique_idx
  ON enterprise_memberships (enterprise_id, user_id);

CREATE TABLE IF NOT EXISTS actors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  kind text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  subject_code text NOT NULL,
  display_name text NOT NULL,
  principal_key text NOT NULL,
  related_actor_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  roles jsonb NOT NULL DEFAULT '[]'::jsonb,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  rights jsonb NOT NULL DEFAULT '[]'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS actors_enterprise_subject_unique_idx
  ON actors (enterprise_id, subject_code);
CREATE INDEX IF NOT EXISTS actors_enterprise_idx
  ON actors (enterprise_id);

CREATE TABLE IF NOT EXISTS duty_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  duty_key text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  name text NOT NULL,
  capability text NOT NULL,
  required_right text NOT NULL,
  independent_kind text,
  output_spec text NOT NULL,
  acceptance_spec text NOT NULL,
  retired boolean NOT NULL DEFAULT false,
  suspended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS duty_defs_enterprise_key_ver_idx
  ON duty_definitions (enterprise_id, duty_key, version);

CREATE TABLE IF NOT EXISTS enterprise_control_state (
  enterprise_id uuid PRIMARY KEY REFERENCES enterprises(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS role_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  role_code text NOT NULL,
  duty_key text NOT NULL,
  duty_version integer NOT NULL DEFAULT 1,
  relation text NOT NULL,
  project_scope text NOT NULL,
  purpose text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  effective_from timestamptz NOT NULL,
  effective_until timestamptz NOT NULL,
  control_revision integer,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS role_bindings_enterprise_status_idx
  ON role_bindings (enterprise_id, status);
CREATE INDEX IF NOT EXISTS role_bindings_enterprise_duty_idx
  ON role_bindings (enterprise_id, duty_key);

CREATE TABLE IF NOT EXISTS control_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_scope text NOT NULL,
  mode text NOT NULL,
  reason text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  triggered_by_user_id uuid NOT NULL REFERENCES users(id),
  control_revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by_user_id uuid REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS control_stops_enterprise_active_idx
  ON control_stops (enterprise_id, active);

CREATE TABLE IF NOT EXISTS control_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  action_type text NOT NULL,
  actor_user_id uuid NOT NULL REFERENCES users(id),
  summary text NOT NULL,
  diff_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS control_history_enterprise_rev_idx
  ON control_history (enterprise_id, revision);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid REFERENCES enterprises(id) ON DELETE CASCADE,
  scope text NOT NULL,
  actor_type text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  outcome text NOT NULL,
  reason text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_enterprise_created_idx
  ON audit_logs (enterprise_id, created_at);
CREATE INDEX IF NOT EXISTS audit_logs_scope_created_idx
  ON audit_logs (scope, created_at);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  objective text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  budget_limit integer NOT NULL DEFAULT 10,
  target_count integer NOT NULL DEFAULT 1,
  deadline_at timestamptz NOT NULL,
  channels_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS projects_enterprise_code_unique_idx
  ON projects (enterprise_id, code);
