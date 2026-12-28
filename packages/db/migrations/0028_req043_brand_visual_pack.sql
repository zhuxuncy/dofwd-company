-- REQ-043 Phase 1: L1 brand visual pack & enterprise default handoff settings
-- Idempotent migration safe to run repeatedly on existing deployments.

ALTER TABLE enterprise_product_profiles
  ADD COLUMN IF NOT EXISTS brand_accent text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS brand_default_theme text NOT NULL DEFAULT 'glass',
  ADD COLUMN IF NOT EXISTS brand_font_style text NOT NULL DEFAULT 'modern_sans',
  ADD COLUMN IF NOT EXISTS brand_logo_json jsonb,
  ADD COLUMN IF NOT EXISTS brand_logo_dark_json jsonb,
  ADD COLUMN IF NOT EXISTS brand_screenshots_json jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE enterprises
  ADD COLUMN IF NOT EXISTS default_handoff_json jsonb;
