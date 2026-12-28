-- REQ-025: Independent member workspaces (human & AI role) and explicit sharing

CREATE TABLE IF NOT EXISTS member_workspace_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  owner_type text NOT NULL CHECK (owner_type IN ('human', 'ai_role')),
  owner_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  owner_role_key text,
  item_type text NOT NULL DEFAULT 'note',
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  tags_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared', 'enterprise')),
  source_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_ws_owner_check CHECK (
    (owner_type = 'human' AND owner_user_id IS NOT NULL AND owner_role_key IS NULL)
    OR (owner_type = 'ai_role' AND owner_role_key IS NOT NULL AND owner_user_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS member_ws_items_ent_owner_user_idx
  ON member_workspace_items (enterprise_id, owner_user_id);

CREATE INDEX IF NOT EXISTS member_ws_items_ent_owner_role_idx
  ON member_workspace_items (enterprise_id, owner_role_key);

CREATE INDEX IF NOT EXISTS member_ws_items_ent_vis_idx
  ON member_workspace_items (enterprise_id, visibility, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS member_ws_items_campaign_ai_role_uq
  ON member_workspace_items (enterprise_id, source_campaign_id, owner_role_key)
  WHERE owner_type = 'ai_role' AND source_campaign_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS member_workspace_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES member_workspace_items(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('human', 'ai_role')),
  target_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  target_role_key text,
  shared_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_ws_share_target_check CHECK (
    (target_type = 'human' AND target_user_id IS NOT NULL AND target_role_key IS NULL)
    OR (target_type = 'ai_role' AND target_role_key IS NOT NULL AND target_user_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS member_ws_shares_item_idx
  ON member_workspace_shares (item_id);

CREATE INDEX IF NOT EXISTS member_ws_shares_ent_target_user_idx
  ON member_workspace_shares (enterprise_id, target_user_id);

CREATE INDEX IF NOT EXISTS member_ws_shares_ent_target_role_idx
  ON member_workspace_shares (enterprise_id, target_role_key);

CREATE TABLE IF NOT EXISTS member_workspace_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES member_workspace_items(id) ON DELETE CASCADE,
  filename text NOT NULL,
  object_key text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL,
  sha256 text NOT NULL,
  uploaded_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS member_ws_files_item_idx
  ON member_workspace_files (item_id);

CREATE INDEX IF NOT EXISTS member_ws_files_ent_idx
  ON member_workspace_files (enterprise_id);
