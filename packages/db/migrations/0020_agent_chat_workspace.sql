-- REQ-028: Three-column Agent Chat collaboration workspace, SSE rooms, messages & bi-directional member tasks

CREATE TABLE IF NOT EXISTS chat_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('channel', 'campaign_room', 'dm_ai', 'dm_human')),
  slug text,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT 'hash',
  campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  dm_ai_role_key text,
  dm_pair_key text,
  is_default boolean NOT NULL DEFAULT false,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_ent_slug_uq
  ON chat_rooms (enterprise_id, slug)
  WHERE slug IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS chat_rooms_ent_dmpair_uq
  ON chat_rooms (enterprise_id, dm_pair_key)
  WHERE dm_pair_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS chat_rooms_ent_lastmsg_idx
  ON chat_rooms (enterprise_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS chat_room_members (
  room_id uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  mention_unread_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, user_id)
);

CREATE INDEX IF NOT EXISTS chat_room_members_user_idx
  ON chat_room_members (user_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  room_id uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender_type text NOT NULL CHECK (sender_type IN ('human', 'ai_role', 'system')),
  sender_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  sender_role_key text,
  content text NOT NULL,
  mentions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  card_type text,
  card_payload_json jsonb,
  linked_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  reply_to_message_id uuid REFERENCES chat_messages(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_messages_room_created_idx
  ON chat_messages (room_id, created_at DESC);

CREATE INDEX IF NOT EXISTS chat_messages_ent_created_idx
  ON chat_messages (enterprise_id, created_at DESC);

CREATE TABLE IF NOT EXISTS member_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done', 'cancelled')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high', 'urgent')),
  assignee_type text NOT NULL CHECK (assignee_type IN ('human', 'ai_role')),
  assignee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  assignee_role_key text,
  assigner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_room_id uuid REFERENCES chat_rooms(id) ON DELETE SET NULL,
  source_message_id uuid REFERENCES chat_messages(id) ON DELETE SET NULL,
  linked_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  result_summary text,
  due_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS member_tasks_ent_assignee_idx
  ON member_tasks (enterprise_id, assignee_user_id, status);

CREATE INDEX IF NOT EXISTS member_tasks_ent_assigner_idx
  ON member_tasks (enterprise_id, assigner_user_id, status);

CREATE INDEX IF NOT EXISTS member_tasks_ent_created_idx
  ON member_tasks (enterprise_id, created_at DESC);
