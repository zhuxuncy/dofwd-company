-- M5 / REQ-013: Multi-vendor model management, platform pricing, and account-scoped model defaults

ALTER TABLE model_providers
  ADD COLUMN IF NOT EXISTS owner_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS vendor text NOT NULL DEFAULT 'custom',
  ADD COLUMN IF NOT EXISTS region text NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS purpose_scope text NOT NULL DEFAULT 'chat',
  ADD COLUMN IF NOT EXISTS reasoning_mode text NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS pricing_json jsonb,
  ADD COLUMN IF NOT EXISTS is_image_default boolean NOT NULL DEFAULT false;

-- Backfill vendor for pre-REQ-013 rows without altering provider_kind or existing IDs.
UPDATE model_providers
  SET vendor = 'synthetic_mock'
  WHERE provider_kind = 'synthetic_mock' AND vendor = 'custom';

UPDATE model_providers
  SET vendor = 'gemini'
  WHERE provider_kind = 'gemini' AND vendor = 'custom';

UPDATE model_providers
  SET vendor = 'anthropic'
  WHERE provider_kind = 'anthropic' AND vendor = 'custom';

CREATE INDEX IF NOT EXISTS model_providers_scope_owner_idx
  ON model_providers (scope, owner_user_id);

CREATE TABLE IF NOT EXISTS account_model_defaults (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  mode text NOT NULL CHECK (mode IN ('platform', 'personal', 'custom')),
  chat_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  reasoning_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  vision_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  image_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
