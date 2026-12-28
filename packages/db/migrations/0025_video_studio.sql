-- REQ-040: Content Specialist AI Video Studio multi-tenant schema

CREATE TABLE IF NOT EXISTS video_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  room_id uuid REFERENCES chat_rooms(id) ON DELETE SET NULL,
  campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'team')),
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  format text NOT NULL DEFAULT 'portrait' CHECK (format IN ('landscape', 'portrait')),
  source_mode text NOT NULL DEFAULT 'library' CHECK (source_mode IN ('text', 'library')),
  plan_hash text NOT NULL,
  plan_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  files_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  timeline_json jsonb,
  audio_settings_json jsonb,
  cast_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  edit_history_json jsonb NOT NULL DEFAULT '{"undo":[],"redo":[]}'::jsonb,
  transcripts_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_project_id uuid REFERENCES video_projects(id) ON DELETE SET NULL,
  previous_revision integer,
  active_render_job_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS video_projects_ent_updated_idx
  ON video_projects (enterprise_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS video_projects_ent_room_idx
  ON video_projects (enterprise_id, room_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS video_projects_ent_campaign_idx
  ON video_projects (enterprise_id, campaign_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS video_projects_ent_creator_idx
  ON video_projects (enterprise_id, created_by_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS video_shot_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES video_projects(id) ON DELETE CASCADE,
  shot_id text NOT NULL,
  base_revision integer NOT NULL CHECK (base_revision > 0),
  kind text NOT NULL CHECK (kind IN ('workspace', 'image', 'video')),
  workspace_item_id uuid REFERENCES member_workspace_items(id) ON DELETE SET NULL,
  model_request_id uuid,
  file_json jsonb,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS video_shot_candidates_proj_shot_idx
  ON video_shot_candidates (project_id, shot_id, created_at DESC);

CREATE TABLE IF NOT EXISTS video_shot_adoptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES video_projects(id) ON DELETE CASCADE,
  shot_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  previous_file_json jsonb,
  adopted_file_json jsonb NOT NULL,
  closed_revision integer,
  closed_reason text CHECK (closed_reason IS NULL OR closed_reason IN ('replaced', 'undone')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS video_shot_adoptions_proj_shot_idx
  ON video_shot_adoptions (project_id, shot_id, revision DESC);

CREATE TABLE IF NOT EXISTS video_render_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES video_projects(id) ON DELETE CASCADE,
  request_id text NOT NULL,
  studio_job_id text,
  status text NOT NULL DEFAULT 'materials'
    CHECK (status IN ('materials', 'confirming', 'queued', 'running', 'succeeded', 'canceled', 'failed', 'unknown')),
  stage text,
  progress_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_workspace_item_id uuid REFERENCES member_workspace_items(id) ON DELETE SET NULL,
  subtitle_workspace_item_id uuid REFERENCES member_workspace_items(id) ON DELETE SET NULL,
  campaign_video_asset_id uuid REFERENCES campaign_assets(id) ON DELETE SET NULL,
  campaign_subtitle_asset_id uuid REFERENCES campaign_assets(id) ON DELETE SET NULL,
  result_sha256 text,
  result_size_bytes integer,
  error_message text,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT video_render_jobs_ent_req_uq UNIQUE (enterprise_id, request_id)
);

CREATE INDEX IF NOT EXISTS video_render_jobs_proj_created_idx
  ON video_render_jobs (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS video_speech_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES video_projects(id) ON DELETE CASCADE,
  submission_id text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('voice', 'dialogue', 'dubbing', 'transcribe')),
  shot_id text,
  speaker text,
  text_content text,
  model_id text NOT NULL,
  voice_id text,
  is_local_free boolean NOT NULL DEFAULT false,
  units integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  cost_micro_usd bigint NOT NULL DEFAULT 0,
  cost_micro_cny bigint NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'succeeded', 'failed', 'unknown', 'rejected')),
  workspace_item_id uuid REFERENCES member_workspace_items(id) ON DELETE SET NULL,
  result_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT video_speech_records_ent_sub_uq UNIQUE (enterprise_id, submission_id)
);

CREATE INDEX IF NOT EXISTS video_speech_records_proj_created_idx
  ON video_speech_records (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS video_workbench_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES video_projects(id) ON DELETE CASCADE,
  room_id uuid REFERENCES chat_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  base_revision integer NOT NULL CHECK (base_revision > 0),
  operation_kind text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS video_workbench_previews_proj_user_idx
  ON video_workbench_previews (project_id, user_id, created_at DESC);
