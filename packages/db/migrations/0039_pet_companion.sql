-- REQ-054: DoFwd Pet 全形态伴随宠物引擎（企业内个人专属强隔离）

CREATE TABLE IF NOT EXISTS pet_packs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  renderer_kind text NOT NULL DEFAULT 'video_pack',
  manifest_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_builtin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (enterprise_id, owner_user_id, slug)
);

CREATE INDEX IF NOT EXISTS pet_packs_ent_user_idx ON pet_packs (enterprise_id, owner_user_id);

CREATE TABLE IF NOT EXISTS pet_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id uuid NOT NULL REFERENCES pet_packs(id) ON DELETE RESTRICT,
  name text NOT NULL,
  persona_prompt text NOT NULL DEFAULT '',
  scale double precision NOT NULL DEFAULT 1,
  pos_x double precision,
  pos_y double precision,
  display_id text,
  sleep_state text NOT NULL DEFAULT 'awake',
  sleep_pose text NOT NULL DEFAULT 'cube_tuck',
  visible boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pet_instances_ent_user_idx ON pet_instances (enterprise_id, user_id);
CREATE INDEX IF NOT EXISTS pet_instances_pack_idx ON pet_instances (pack_id);

CREATE TABLE IF NOT EXISTS pet_preferences (
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preferences_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (enterprise_id, user_id)
);

CREATE TABLE IF NOT EXISTS pet_todos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pet_id uuid REFERENCES pet_instances(id) ON DELETE SET NULL,
  title text NOT NULL,
  due_at timestamptz,
  completed_at timestamptz,
  last_reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pet_todos_ent_user_idx ON pet_todos (enterprise_id, user_id, completed_at, due_at);

CREATE TABLE IF NOT EXISTS pet_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  todo_id uuid REFERENCES pet_todos(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT '无标题笔记',
  content_markdown text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '日常',
  pinned boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pet_notes_ent_user_idx ON pet_notes (enterprise_id, user_id, archived_at, pinned, updated_at);
CREATE INDEX IF NOT EXISTS pet_notes_todo_idx ON pet_notes (todo_id);

CREATE TABLE IF NOT EXISTS pet_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pet_id uuid NOT NULL REFERENCES pet_instances(id) ON DELETE CASCADE,
  role text NOT NULL,
  content text NOT NULL,
  image_storage_key text,
  image_mime_type text,
  weather_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pet_chat_messages_pet_idx ON pet_chat_messages (enterprise_id, user_id, pet_id, created_at);

CREATE TABLE IF NOT EXISTS pet_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pet_id uuid NOT NULL REFERENCES pet_instances(id) ON DELETE CASCADE,
  summary text NOT NULL,
  importance integer NOT NULL DEFAULT 3,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pet_memories_pet_idx ON pet_memories (enterprise_id, user_id, pet_id, importance DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS pet_balance_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  vendor_kind text NOT NULL DEFAULT 'deepseek',
  endpoint_url text,
  api_key_envelope text NOT NULL,
  key_hint text,
  currency text NOT NULL DEFAULT 'CNY',
  thresholds_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_snapshot_json jsonb,
  enabled boolean NOT NULL DEFAULT true,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pet_balance_providers_ent_user_idx ON pet_balance_providers (enterprise_id, user_id);
