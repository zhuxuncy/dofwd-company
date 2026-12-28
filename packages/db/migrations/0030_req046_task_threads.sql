-- REQ-046 Phase 2: Evolve dsh_chat_session_bindings into task threads (private / team)
-- while keeping legacy room_id rows readable for archive compatibility.

ALTER TABLE dsh_chat_session_bindings
  ALTER COLUMN room_id DROP NOT NULL;

ALTER TABLE dsh_chat_session_bindings
  DROP CONSTRAINT IF EXISTS dsh_chat_session_bindings_room_kind_check;

ALTER TABLE dsh_chat_session_bindings
  ADD CONSTRAINT dsh_chat_session_bindings_room_kind_check
  CHECK (room_kind IN ('dm_ai', 'channel', 'campaign_room', 'thread'));

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '新对话';

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private';

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS linked_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL;

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS linked_video_project_id uuid REFERENCES video_projects(id) ON DELETE SET NULL;

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS pinned_at timestamptz;

DROP INDEX IF EXISTS dsh_chat_session_bindings_active_uq;

CREATE UNIQUE INDEX IF NOT EXISTS dsh_chat_session_bindings_active_uq
  ON dsh_chat_session_bindings (enterprise_id, room_id, role_key)
  WHERE status = 'active' AND room_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS dsh_chat_session_bindings_ent_thread_idx
  ON dsh_chat_session_bindings (enterprise_id, visibility, archived_at, updated_at DESC);

CREATE INDEX IF NOT EXISTS dsh_chat_session_bindings_ent_campaign_idx
  ON dsh_chat_session_bindings (enterprise_id, linked_campaign_id)
  WHERE linked_campaign_id IS NOT NULL;

UPDATE dsh_chat_session_bindings
SET visibility = 'team'
WHERE room_kind NOT IN ('dm_ai', 'thread')
  AND visibility = 'private';
