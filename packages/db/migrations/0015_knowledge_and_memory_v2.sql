-- REQ-023: L1 operating principles, L3 knowledge_docs, and L4 experience_memories state machine v2

ALTER TABLE enterprise_product_profiles
  ADD COLUMN IF NOT EXISTS operating_principles_json jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS knowledge_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  title text NOT NULL,
  category text NOT NULL DEFAULT 'industry'
    CHECK (category IN ('industry', 'competitor', 'channel_rule', 'brand_guide', 'methodology')),
  summary text NOT NULL DEFAULT '',
  content text NOT NULL,
  role_keys_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  tags_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived')),
  version integer NOT NULL DEFAULT 1,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS knowledge_docs_ent_status_idx
  ON knowledge_docs (enterprise_id, status);

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS role_key text,
  ADD COLUMN IF NOT EXISTS applicable_scope text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS counter_example text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS linked_evidence_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS source_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS quarantined_at timestamptz,
  ADD COLUMN IF NOT EXISTS quarantine_reason text;

CREATE INDEX IF NOT EXISTS experience_memories_ent_status_role_idx
  ON experience_memories (enterprise_id, status, role_key);
