-- REQ-015: Generic AI Marketing Studio (product profile, structured deliverables, metrics, CTA click tracking)
CREATE TABLE IF NOT EXISTS enterprise_product_profiles (
  enterprise_id uuid PRIMARY KEY REFERENCES enterprises(id) ON DELETE CASCADE,
  product_name text NOT NULL,
  tagline text NOT NULL DEFAULT '',
  website_url text NOT NULL DEFAULT '',
  download_url text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  target_audiences_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  value_props_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  use_cases_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  differentiators_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  cta_text text NOT NULL DEFAULT '',
  brand_tone text NOT NULL DEFAULT '',
  forbidden_claims_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_by_user_id uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS content_format text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS deliverables_json jsonb;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS destination_url text;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS metrics_json jsonb;

CREATE TABLE IF NOT EXISTS campaign_cta_clicks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  visitor_key text NOT NULL,
  target_url text NOT NULL,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS campaign_cta_clicks_ent_camp_idx
  ON campaign_cta_clicks (enterprise_id, campaign_id);
