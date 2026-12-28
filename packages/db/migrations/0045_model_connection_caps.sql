-- REQ-057 follow-up: persist authoritative vendor capability metadata per discovered model
-- (e.g. DashScope TG/Reasoning/VU/IG/VG/TTS/ASR -> chat/reasoning/vision/image/video/audio).

ALTER TABLE model_connections
  ADD COLUMN IF NOT EXISTS discovered_model_caps_json JSONB NOT NULL DEFAULT '{}'::jsonb;
