-- REQ-032 Phase 1: DSH session chain for continuous /new topics and composite cursor pagination index

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS sequence_no integer NOT NULL DEFAULT 1;

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS topic_label text NOT NULL DEFAULT '';

ALTER TABLE dsh_chat_session_bindings
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DROP INDEX IF EXISTS dsh_chat_session_bindings_ent_room_role_uq;

CREATE UNIQUE INDEX IF NOT EXISTS dsh_chat_session_bindings_active_uq
  ON dsh_chat_session_bindings (enterprise_id, room_id, role_key)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS dsh_chat_session_bindings_room_seq_idx
  ON dsh_chat_session_bindings (enterprise_id, room_id, role_key, sequence_no DESC);

CREATE INDEX IF NOT EXISTS chat_messages_room_created_id_idx
  ON chat_messages (room_id, created_at DESC, id DESC);
