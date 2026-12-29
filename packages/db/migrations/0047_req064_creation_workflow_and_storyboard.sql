ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS creative_archetype TEXT,
  ADD COLUMN IF NOT EXISTS creation_stage TEXT,
  ADD COLUMN IF NOT EXISTS visual_storyboard_json JSONB;
