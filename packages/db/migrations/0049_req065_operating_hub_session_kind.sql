-- REQ-066: Isolate internal operating hub DSH sessions from user chat thread list.
ALTER TABLE dsh_chat_session_bindings
  DROP CONSTRAINT IF EXISTS dsh_chat_session_bindings_room_kind_check;

ALTER TABLE dsh_chat_session_bindings
  ADD CONSTRAINT dsh_chat_session_bindings_room_kind_check
  CHECK (room_kind IN ('dm_ai', 'channel', 'campaign_room', 'thread', 'operating_hub'));

UPDATE dsh_chat_session_bindings
SET room_kind = 'operating_hub'
WHERE dsh_session_id LIKE 'ophub-%' AND room_kind = 'thread';
