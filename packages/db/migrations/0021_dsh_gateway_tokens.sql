-- REQ-030: Company-level DSH gateway tokens (SHA-256 digest only) and chat session bindings

CREATE TABLE IF NOT EXISTS dsh_gateway_tokens (
  digest text PRIMARY KEY,
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  instance_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dsh_gateway_tokens_ent_inst_idx
  ON dsh_gateway_tokens (enterprise_id, instance_id);

CREATE TABLE IF NOT EXISTS dsh_chat_session_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  room_kind text NOT NULL CHECK (room_kind IN ('dm_ai', 'channel', 'campaign_room')),
  role_key text NOT NULL,
  owner_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  last_actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  dsh_session_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS dsh_chat_session_bindings_ent_sid_uq
  ON dsh_chat_session_bindings (enterprise_id, dsh_session_id);

CREATE UNIQUE INDEX IF NOT EXISTS dsh_chat_session_bindings_ent_room_role_uq
  ON dsh_chat_session_bindings (enterprise_id, room_id, role_key);

CREATE INDEX IF NOT EXISTS dsh_chat_session_bindings_ent_owner_idx
  ON dsh_chat_session_bindings (enterprise_id, owner_user_id);
