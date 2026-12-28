-- M2-A: Evidence library (proof), model gateway providers & receipts, budget reservations (budget)

CREATE TABLE IF NOT EXISTS evidence_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text,
  code text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  title text NOT NULL,
  claim_text text NOT NULL,
  source_type text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  revoked_at timestamptz,
  revoked_reason text,
  revoked_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS evidence_items_ent_code_ver_idx
  ON evidence_items (enterprise_id, code, version);
CREATE INDEX IF NOT EXISTS evidence_items_ent_status_idx
  ON evidence_items (enterprise_id, status);

CREATE TABLE IF NOT EXISTS evidence_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  evidence_item_id uuid NOT NULL REFERENCES evidence_items(id) ON DELETE CASCADE,
  object_key text NOT NULL UNIQUE,
  filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL,
  sha256 text NOT NULL,
  uploaded_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS evidence_files_ent_item_idx
  ON evidence_files (enterprise_id, evidence_item_id);

CREATE TABLE IF NOT EXISTS model_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL,
  enterprise_id uuid REFERENCES enterprises(id) ON DELETE CASCADE,
  provider_kind text NOT NULL,
  name text NOT NULL,
  base_url text NOT NULL DEFAULT '',
  default_model text NOT NULL,
  encrypted_api_key text,
  key_hint text,
  enabled boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS model_providers_scope_ent_idx
  ON model_providers (scope, enterprise_id);

CREATE TABLE IF NOT EXISTS model_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES model_providers(id) ON DELETE RESTRICT,
  request_id text NOT NULL,
  purpose text NOT NULL,
  model text NOT NULL,
  status text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cost_micro_usd integer NOT NULL DEFAULT 0,
  finish_reason text,
  response_text text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS model_requests_ent_req_idx
  ON model_requests (enterprise_id, request_id);
CREATE INDEX IF NOT EXISTS model_requests_ent_created_idx
  ON model_requests (enterprise_id, created_at);

CREATE TABLE IF NOT EXISTS budget_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  task_key text NOT NULL,
  units integer NOT NULL,
  status text NOT NULL DEFAULT 'reserved',
  reason text,
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS budget_reservations_ent_task_idx
  ON budget_reservations (enterprise_id, task_key);
CREATE INDEX IF NOT EXISTS budget_reservations_ent_proj_status_idx
  ON budget_reservations (enterprise_id, project_code, status);
