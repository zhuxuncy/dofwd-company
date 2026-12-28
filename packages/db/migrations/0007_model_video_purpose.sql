-- REQ-013 sync: Add 5th model purpose (video generation) while preserving existing rows and preferences

ALTER TABLE model_providers
  ADD COLUMN IF NOT EXISTS is_video_default boolean NOT NULL DEFAULT false;

ALTER TABLE account_model_defaults
  ADD COLUMN IF NOT EXISTS video_provider_id uuid REFERENCES model_providers(id) ON DELETE SET NULL;
