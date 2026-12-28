-- REQ-046 Phase 2: Allow room_kind='thread' for standalone task threads on already-migrated DBs.

ALTER TABLE dsh_chat_session_bindings
  DROP CONSTRAINT IF EXISTS dsh_chat_session_bindings_room_kind_check;

ALTER TABLE dsh_chat_session_bindings
  ADD CONSTRAINT dsh_chat_session_bindings_room_kind_check
  CHECK (room_kind IN ('dm_ai', 'channel', 'campaign_room', 'thread'));
