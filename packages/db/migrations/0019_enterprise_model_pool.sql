-- REQ-027: Company-scoped 6-purpose model pool, models:manage permission, and legacy personal model migration

ALTER TABLE model_providers
  ADD COLUMN IF NOT EXISTS is_audio_default boolean NOT NULL DEFAULT false;

ALTER TABLE account_model_defaults
  ADD COLUMN IF NOT EXISTS audio_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS enterprise_model_defaults (
  enterprise_id uuid PRIMARY KEY REFERENCES enterprises(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  mode text NOT NULL DEFAULT 'platform' CHECK (mode IN ('enterprise', 'platform', 'custom')),
  chat_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  reasoning_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  vision_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  image_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  video_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  audio_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Copy enabled legacy personal models into each enterprise owned by that user (idempotent).
INSERT INTO model_providers (
  scope,
  enterprise_id,
  owner_user_id,
  provider_kind,
  vendor,
  region,
  purpose_scope,
  reasoning_mode,
  name,
  base_url,
  default_model,
  encrypted_api_key,
  key_hint,
  pricing_json,
  enabled,
  is_default,
  is_image_default,
  is_video_default,
  is_audio_default,
  created_by_id
)
SELECT
  'enterprise',
  em.enterprise_id,
  mp.owner_user_id,
  mp.provider_kind,
  mp.vendor,
  mp.region,
  mp.purpose_scope,
  mp.reasoning_mode,
  mp.name,
  mp.base_url,
  mp.default_model,
  mp.encrypted_api_key,
  mp.key_hint,
  mp.pricing_json,
  mp.enabled,
  mp.is_default,
  mp.is_image_default,
  mp.is_video_default,
  mp.is_audio_default,
  mp.created_by_id
FROM model_providers mp
JOIN enterprise_memberships em
  ON em.user_id = mp.owner_user_id
  AND em.role = 'owner'
WHERE mp.scope = 'personal'
  AND mp.enabled = true
  AND NOT EXISTS (
    SELECT 1
    FROM model_providers ex
    WHERE ex.scope = 'enterprise'
      AND ex.enterprise_id = em.enterprise_id
      AND ex.vendor = mp.vendor
      AND ex.default_model = mp.default_model
      AND ex.name = mp.name
  );

-- Initialize enterprise_model_defaults for companies that now hold enabled enterprise models (idempotent).
-- Remap the owner's legacy account_model_defaults personal provider pointers to the copied enterprise rows when present.
INSERT INTO enterprise_model_defaults (
  enterprise_id,
  version,
  mode,
  chat_provider_id,
  reasoning_provider_id,
  vision_provider_id,
  image_provider_id,
  video_provider_id,
  audio_provider_id,
  updated_by_user_id,
  updated_at
)
SELECT
  em.enterprise_id,
  1,
  CASE
    WHEN amd.mode = 'custom' THEN 'custom'
    WHEN amd.mode IN ('personal', 'enterprise') THEN 'enterprise'
    ELSE 'enterprise'
  END,
  COALESCE(
    (
      SELECT ep.id FROM model_providers op
      JOIN model_providers ep
        ON ep.scope = 'enterprise'
       AND ep.enterprise_id = em.enterprise_id
       AND ep.vendor = op.vendor
       AND ep.default_model = op.default_model
       AND ep.name = op.name
       AND ep.enabled = true
      WHERE op.id = amd.chat_provider_id AND op.scope = 'personal'
      LIMIT 1
    ),
    (
      SELECT pp.id FROM model_providers pp
      WHERE pp.id = amd.chat_provider_id AND pp.scope = 'platform' AND pp.enabled = true
      LIMIT 1
    ),
    (
      SELECT ep.id FROM model_providers ep
      WHERE ep.scope = 'enterprise' AND ep.enterprise_id = em.enterprise_id AND ep.enabled = true AND ep.purpose_scope = 'chat'
      ORDER BY ep.is_default DESC, ep.created_at DESC
      LIMIT 1
    )
  ),
  COALESCE(
    (
      SELECT ep.id FROM model_providers op
      JOIN model_providers ep
        ON ep.scope = 'enterprise'
       AND ep.enterprise_id = em.enterprise_id
       AND ep.vendor = op.vendor
       AND ep.default_model = op.default_model
       AND ep.name = op.name
       AND ep.enabled = true
      WHERE op.id = amd.reasoning_provider_id AND op.scope = 'personal'
      LIMIT 1
    ),
    (
      SELECT pp.id FROM model_providers pp
      WHERE pp.id = amd.reasoning_provider_id AND pp.scope = 'platform' AND pp.enabled = true
      LIMIT 1
    )
  ),
  COALESCE(
    (
      SELECT ep.id FROM model_providers op
      JOIN model_providers ep
        ON ep.scope = 'enterprise'
       AND ep.enterprise_id = em.enterprise_id
       AND ep.vendor = op.vendor
       AND ep.default_model = op.default_model
       AND ep.name = op.name
       AND ep.enabled = true
      WHERE op.id = amd.vision_provider_id AND op.scope = 'personal'
      LIMIT 1
    ),
    (
      SELECT pp.id FROM model_providers pp
      WHERE pp.id = amd.vision_provider_id AND pp.scope = 'platform' AND pp.enabled = true
      LIMIT 1
    )
  ),
  COALESCE(
    (
      SELECT ep.id FROM model_providers op
      JOIN model_providers ep
        ON ep.scope = 'enterprise'
       AND ep.enterprise_id = em.enterprise_id
       AND ep.vendor = op.vendor
       AND ep.default_model = op.default_model
       AND ep.name = op.name
       AND ep.enabled = true
      WHERE op.id = amd.image_provider_id AND op.scope = 'personal'
      LIMIT 1
    ),
    (
      SELECT pp.id FROM model_providers pp
      WHERE pp.id = amd.image_provider_id AND pp.scope = 'platform' AND pp.enabled = true
      LIMIT 1
    ),
    (
      SELECT ep.id FROM model_providers ep
      WHERE ep.scope = 'enterprise' AND ep.enterprise_id = em.enterprise_id AND ep.enabled = true AND ep.purpose_scope = 'image'
      ORDER BY ep.is_image_default DESC, ep.created_at DESC
      LIMIT 1
    )
  ),
  COALESCE(
    (
      SELECT ep.id FROM model_providers op
      JOIN model_providers ep
        ON ep.scope = 'enterprise'
       AND ep.enterprise_id = em.enterprise_id
       AND ep.vendor = op.vendor
       AND ep.default_model = op.default_model
       AND ep.name = op.name
       AND ep.enabled = true
      WHERE op.id = amd.video_provider_id AND op.scope = 'personal'
      LIMIT 1
    ),
    (
      SELECT pp.id FROM model_providers pp
      WHERE pp.id = amd.video_provider_id AND pp.scope = 'platform' AND pp.enabled = true
      LIMIT 1
    ),
    (
      SELECT ep.id FROM model_providers ep
      WHERE ep.scope = 'enterprise' AND ep.enterprise_id = em.enterprise_id AND ep.enabled = true AND ep.purpose_scope = 'video'
      ORDER BY ep.is_video_default DESC, ep.created_at DESC
      LIMIT 1
    )
  ),
  COALESCE(
    (
      SELECT ep.id FROM model_providers op
      JOIN model_providers ep
        ON ep.scope = 'enterprise'
       AND ep.enterprise_id = em.enterprise_id
       AND ep.vendor = op.vendor
       AND ep.default_model = op.default_model
       AND ep.name = op.name
       AND ep.enabled = true
      WHERE op.id = amd.audio_provider_id AND op.scope = 'personal'
      LIMIT 1
    ),
    (
      SELECT pp.id FROM model_providers pp
      WHERE pp.id = amd.audio_provider_id AND pp.scope = 'platform' AND pp.enabled = true
      LIMIT 1
    ),
    (
      SELECT ep.id FROM model_providers ep
      WHERE ep.scope = 'enterprise' AND ep.enterprise_id = em.enterprise_id AND ep.enabled = true AND ep.purpose_scope = 'audio'
      ORDER BY ep.is_audio_default DESC, ep.created_at DESC
      LIMIT 1
    )
  ),
  em.user_id,
  now()
FROM enterprise_memberships em
LEFT JOIN account_model_defaults amd
  ON amd.user_id = em.user_id
WHERE em.role = 'owner'
  AND EXISTS (
    SELECT 1
    FROM model_providers ep
    WHERE ep.scope = 'enterprise'
      AND ep.enterprise_id = em.enterprise_id
      AND ep.enabled = true
  )
ON CONFLICT (enterprise_id) DO NOTHING;

-- Backfill models:manage permission for existing owner/admin memberships.
UPDATE enterprise_memberships
SET permissions_json = permissions_json || '["models:manage"]'::jsonb,
    updated_at = now()
WHERE role IN ('owner', 'admin')
  AND permissions_json IS NOT NULL
  AND NOT (permissions_json @> '["models:manage"]'::jsonb);
