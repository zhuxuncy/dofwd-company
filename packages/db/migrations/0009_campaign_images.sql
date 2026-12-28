-- REQ-016: Real image generation assets stored in private S3
CREATE TABLE IF NOT EXISTS campaign_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'cover',
  provider_id uuid,
  model text NOT NULL,
  prompt text NOT NULL,
  aspect_ratio text NOT NULL DEFAULT '1:1',
  object_key text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL,
  sha256 text NOT NULL,
  is_cover boolean NOT NULL DEFAULT false,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campaign_assets_ent_camp_idx
  ON campaign_assets (enterprise_id, campaign_id);
