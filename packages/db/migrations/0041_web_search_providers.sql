-- REQ-056: Independent web search provider configuration & audit logs.
-- Additive and idempotent; never modifies existing model_providers tables.

CREATE TABLE IF NOT EXISTS web_search_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (scope IN ('platform', 'enterprise')),
  enterprise_id uuid REFERENCES enterprises(id) ON DELETE CASCADE,
  vendor text NOT NULL CHECK (vendor IN ('tavily', 'bocha', 'brave', 'serper', 'mock')),
  name text NOT NULL,
  base_url text NOT NULL,
  encrypted_api_key text,
  key_hint text,
  enabled boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  default_max_results integer NOT NULL DEFAULT 5 CHECK (default_max_results BETWEEN 1 AND 10),
  monthly_quota integer CHECK (monthly_quota IS NULL OR monthly_quota >= 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_search_providers_scope_enterprise_chk CHECK (
    (scope = 'platform' AND enterprise_id IS NULL)
    OR (scope = 'enterprise' AND enterprise_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS web_search_providers_scope_ent_idx
  ON web_search_providers (scope, enterprise_id);

CREATE UNIQUE INDEX IF NOT EXISTS web_search_providers_platform_default_uidx
  ON web_search_providers (scope)
  WHERE scope = 'platform' AND is_default = true;

CREATE UNIQUE INDEX IF NOT EXISTS web_search_providers_enterprise_default_uidx
  ON web_search_providers (enterprise_id)
  WHERE scope = 'enterprise' AND is_default = true;

CREATE TABLE IF NOT EXISTS web_search_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  provider_id uuid REFERENCES web_search_providers(id) ON DELETE SET NULL,
  vendor text NOT NULL,
  actor_user_id uuid,
  query text NOT NULL,
  result_count integer NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('ok', 'error')),
  latency_ms integer NOT NULL DEFAULT 0,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS web_search_logs_ent_created_idx
  ON web_search_logs (enterprise_id, created_at DESC);
