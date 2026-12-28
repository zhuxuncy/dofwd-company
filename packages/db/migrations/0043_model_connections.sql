-- REQ-057: Two-layer model management (model_connections -> model_providers)
-- Idempotent and purely additive: preserves existing model_providers.id,
-- enterprise_model_defaults, and historical model_requests billing records.

CREATE TABLE IF NOT EXISTS model_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL,
  enterprise_id UUID REFERENCES enterprises(id) ON DELETE CASCADE,
  owner_user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  provider_kind TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT 'custom',
  region TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  encrypted_api_key TEXT,
  key_hint TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  discovered_models_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  models_synced_at TIMESTAMPTZ,
  last_tested_at TIMESTAMPTZ,
  last_test_ok BOOLEAN,
  last_test_message TEXT,
  created_by_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS model_connections_scope_ent_idx
  ON model_connections (scope, enterprise_id);

CREATE INDEX IF NOT EXISTS model_connections_scope_owner_idx
  ON model_connections (scope, owner_user_id);

ALTER TABLE model_providers
  ADD COLUMN IF NOT EXISTS connection_id UUID REFERENCES model_connections(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS is_reasoning_default BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_vision_default BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS model_providers_connection_idx
  ON model_providers (connection_id);

-- Idempotently backfill existing model_providers into model_connections.
-- Group by key_hint (NOT encrypted_api_key) because AES-GCM uses a random IV per encryption.
DO $$
DECLARE
  grp RECORD;
  v_conn_id UUID;
  v_latest RECORD;
  v_name TEXT;
  v_models JSONB;
  v_vendor_label TEXT;
  v_region_label TEXT;
BEGIN
  FOR grp IN
    SELECT
      scope,
      enterprise_id,
      owner_user_id,
      vendor,
      region,
      base_url,
      COALESCE(key_hint, '') AS key_hint_norm,
      COUNT(*) AS row_count,
      BOOL_OR(enabled) AS any_enabled,
      MIN(created_at) AS min_created_at,
      MAX(updated_at) AS max_updated_at
    FROM model_providers
    WHERE connection_id IS NULL
    GROUP BY scope, enterprise_id, owner_user_id, vendor, region, base_url, COALESCE(key_hint, '')
  LOOP
    SELECT id INTO v_conn_id
    FROM model_connections
    WHERE scope = grp.scope
      AND enterprise_id IS NOT DISTINCT FROM grp.enterprise_id
      AND owner_user_id IS NOT DISTINCT FROM grp.owner_user_id
      AND vendor = grp.vendor
      AND region = grp.region
      AND base_url = grp.base_url
      AND COALESCE(key_hint, '') = grp.key_hint_norm
    ORDER BY updated_at DESC, created_at DESC
    LIMIT 1;

    IF v_conn_id IS NULL THEN
      SELECT provider_kind, name, encrypted_api_key, key_hint, created_by_id
      INTO v_latest
      FROM model_providers
      WHERE connection_id IS NULL
        AND scope = grp.scope
        AND enterprise_id IS NOT DISTINCT FROM grp.enterprise_id
        AND owner_user_id IS NOT DISTINCT FROM grp.owner_user_id
        AND vendor = grp.vendor
        AND region = grp.region
        AND base_url = grp.base_url
        AND COALESCE(key_hint, '') = grp.key_hint_norm
      ORDER BY (encrypted_api_key IS NOT NULL) DESC, updated_at DESC, created_at DESC
      LIMIT 1;

      SELECT COALESCE(jsonb_agg(DISTINCT default_model), '[]'::jsonb)
      INTO v_models
      FROM model_providers
      WHERE connection_id IS NULL
        AND scope = grp.scope
        AND enterprise_id IS NOT DISTINCT FROM grp.enterprise_id
        AND owner_user_id IS NOT DISTINCT FROM grp.owner_user_id
        AND vendor = grp.vendor
        AND region = grp.region
        AND base_url = grp.base_url
        AND COALESCE(key_hint, '') = grp.key_hint_norm
        AND NULLIF(TRIM(default_model), '') IS NOT NULL;

      IF grp.row_count = 1 THEN
        v_name := v_latest.name;
      ELSE
        v_vendor_label := CASE grp.vendor
          WHEN 'deepseek' THEN 'DeepSeek'
          WHEN 'qwen' THEN 'Qwen 通义千问'
          WHEN 'openai' THEN 'OpenAI'
          WHEN 'kimi' THEN 'Kimi 月之暗面'
          WHEN 'minimax' THEN 'MiniMax'
          WHEN 'anthropic' THEN 'Anthropic Claude'
          WHEN 'gemini' THEN 'Google Gemini'
          WHEN 'synthetic_mock' THEN '合成模拟 (零费用)'
          ELSE v_latest.name
        END;
        v_region_label := CASE grp.region
          WHEN 'cn' THEN '（中国站）'
          WHEN 'intl' THEN '（国际站）'
          ELSE ''
        END;
        v_name := v_vendor_label || v_region_label;
      END IF;

      INSERT INTO model_connections (
        scope,
        enterprise_id,
        owner_user_id,
        provider_kind,
        vendor,
        region,
        name,
        base_url,
        encrypted_api_key,
        key_hint,
        enabled,
        discovered_models_json,
        models_synced_at,
        created_by_id,
        created_at,
        updated_at
      ) VALUES (
        grp.scope,
        grp.enterprise_id,
        grp.owner_user_id,
        v_latest.provider_kind,
        grp.vendor,
        grp.region,
        v_name,
        grp.base_url,
        v_latest.encrypted_api_key,
        v_latest.key_hint,
        grp.any_enabled,
        COALESCE(v_models, '[]'::jsonb),
        NOW(),
        v_latest.created_by_id,
        grp.min_created_at,
        grp.max_updated_at
      )
      RETURNING id INTO v_conn_id;
    END IF;

    UPDATE model_providers
    SET connection_id = v_conn_id
    WHERE connection_id IS NULL
      AND scope = grp.scope
      AND enterprise_id IS NOT DISTINCT FROM grp.enterprise_id
      AND owner_user_id IS NOT DISTINCT FROM grp.owner_user_id
      AND vendor = grp.vendor
      AND region = grp.region
      AND base_url = grp.base_url
      AND COALESCE(key_hint, '') = grp.key_hint_norm;
  END LOOP;
END $$;
