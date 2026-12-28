-- REQ-032 Phase 2: Tiered L4 experience memories (core/archive + LRU + supersedes) and cross-topic memory episodes

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'archive';

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS supersedes_id uuid REFERENCES experience_memories(id) ON DELETE SET NULL;

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS last_accessed_at timestamptz;

CREATE INDEX IF NOT EXISTS experience_memories_ent_tier_idx
  ON experience_memories (enterprise_id, status, tier, updated_at DESC);

CREATE TABLE IF NOT EXISTS memory_episodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('group', 'dm_ai')),
  room_id uuid REFERENCES chat_rooms(id) ON DELETE SET NULL,
  role_key text,
  owner_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  session_id text,
  topic text NOT NULL,
  summary text NOT NULL,
  covered_count integer NOT NULL DEFAULT 0,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_episodes_ent_scope_idx
  ON memory_episodes (enterprise_id, scope, role_key, updated_at DESC)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS memory_episodes_ent_owner_idx
  ON memory_episodes (enterprise_id, owner_user_id, updated_at DESC)
  WHERE archived_at IS NULL;
