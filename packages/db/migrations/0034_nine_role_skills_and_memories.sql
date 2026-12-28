-- REQ-047 Phase 2: Migrate legacy 4 AI role keys to explicit 9+1 role keys (A01-A09 + T01).
-- Idempotent migration safe for both clean and existing dev databases.

-- 1. enterprise_custom_skills
UPDATE enterprise_custom_skills SET role_key = 'role_a07' WHERE role_key = 'role_positioning';
UPDATE enterprise_custom_skills SET role_key = 'role_a04' WHERE role_key IN ('role_content', 'role_visual');
UPDATE enterprise_custom_skills SET role_key = 'role_a05' WHERE role_key = 'role_growth';
UPDATE enterprise_custom_skills SET role_key = 'role_a03' WHERE role_key = 'role_analytics';

-- 2. experience_memories
UPDATE experience_memories SET role_key = 'role_a07' WHERE role_key = 'role_positioning';
UPDATE experience_memories SET role_key = 'role_a04' WHERE role_key IN ('role_content', 'role_visual');
UPDATE experience_memories SET role_key = 'role_a05' WHERE role_key = 'role_growth';
UPDATE experience_memories SET role_key = 'role_a03' WHERE role_key = 'role_analytics';

-- 3. memory_episodes
UPDATE memory_episodes SET role_key = 'role_a07' WHERE role_key = 'role_positioning';
UPDATE memory_episodes SET role_key = 'role_a04' WHERE role_key IN ('role_content', 'role_visual');
UPDATE memory_episodes SET role_key = 'role_a05' WHERE role_key = 'role_growth';
UPDATE memory_episodes SET role_key = 'role_a03' WHERE role_key = 'role_analytics';

-- 4. knowledge_docs.role_keys_json (array rewrite preserving order and deduplicating)
UPDATE knowledge_docs
SET role_keys_json = (
  SELECT COALESCE(jsonb_agg(DISTINCT mapped), '[]'::jsonb)
  FROM (
    SELECT CASE elem
      WHEN 'role_positioning' THEN 'role_a07'
      WHEN 'role_content' THEN 'role_a04'
      WHEN 'role_visual' THEN 'role_a04'
      WHEN 'role_growth' THEN 'role_a05'
      WHEN 'role_analytics' THEN 'role_a03'
      ELSE elem
    END AS mapped
    FROM jsonb_array_elements_text(role_keys_json) AS elem
  ) sub
)
WHERE role_keys_json ?| ARRAY['role_positioning', 'role_content', 'role_visual', 'role_growth', 'role_analytics'];

-- 5. member_tasks (if any assigned to legacy ai_role keys)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'member_tasks' AND column_name = 'assignee_role_key'
  ) THEN
    UPDATE member_tasks SET assignee_role_key = 'role_a07' WHERE assignee_role_key = 'role_positioning';
    UPDATE member_tasks SET assignee_role_key = 'role_a04' WHERE assignee_role_key IN ('role_content', 'role_visual');
    UPDATE member_tasks SET assignee_role_key = 'role_a05' WHERE assignee_role_key = 'role_growth';
    UPDATE member_tasks SET assignee_role_key = 'role_a03' WHERE assignee_role_key = 'role_analytics';
  END IF;
END $$;

-- 6. dsh_chat_session_bindings (if preset_id column exists, map legacy presets)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'dsh_chat_session_bindings' AND column_name = 'role_key'
  ) THEN
    UPDATE dsh_chat_session_bindings SET role_key = 'role_a07' WHERE role_key = 'role_positioning';
    UPDATE dsh_chat_session_bindings SET role_key = 'role_a04' WHERE role_key IN ('role_content', 'role_visual');
    UPDATE dsh_chat_session_bindings SET role_key = 'role_a05' WHERE role_key = 'role_growth';
    UPDATE dsh_chat_session_bindings SET role_key = 'role_a03' WHERE role_key = 'role_analytics';
  END IF;
END $$;
