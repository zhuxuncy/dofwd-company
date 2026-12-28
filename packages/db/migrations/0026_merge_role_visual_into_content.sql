-- REQ-041: Merge legacy role_visual data into role_content idempotently.
-- Preserves chat_rooms, chat_messages, and audit_logs untouched for read-only history & audit integrity.

-- 1. Enterprise custom skills
UPDATE enterprise_custom_skills
SET role_key = 'role_content',
    updated_at = now()
WHERE role_key = 'role_visual';

-- 2. Member workspace items
-- First handle rows that would violate member_ws_items_campaign_ai_role_uq
-- (enterprise_id, source_campaign_id, owner_role_key) WHERE owner_type = 'ai_role' AND source_campaign_id IS NOT NULL.
-- Preserve the historical asset, detach source_campaign_id, and retain traceability via tags_json.
UPDATE member_workspace_items AS target
SET owner_role_key = 'role_content',
    source_campaign_id = NULL,
    tags_json = (
      SELECT COALESCE(jsonb_agg(DISTINCT elem), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        COALESCE(target.tags_json, '[]'::jsonb)
        || jsonb_build_array('campaign:' || target.source_campaign_id::text, 'migrated_from:role_visual')
      ) AS elem
    ),
    updated_at = now()
WHERE target.owner_type = 'ai_role'
  AND target.owner_role_key = 'role_visual'
  AND target.source_campaign_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM member_workspace_items AS existing
    WHERE existing.enterprise_id = target.enterprise_id
      AND existing.source_campaign_id = target.source_campaign_id
      AND existing.owner_type = 'ai_role'
      AND existing.owner_role_key = 'role_content'
  );

-- Remaining role_visual workspace items can be safely re-assigned directly.
UPDATE member_workspace_items
SET owner_role_key = 'role_content',
    updated_at = now()
WHERE owner_type = 'ai_role'
  AND owner_role_key = 'role_visual';

-- 3. Member workspace shares (deduplicate before update)
DELETE FROM member_workspace_shares AS s
WHERE s.target_type = 'ai_role'
  AND s.target_role_key = 'role_visual'
  AND EXISTS (
    SELECT 1
    FROM member_workspace_shares AS existing
    WHERE existing.item_id = s.item_id
      AND existing.target_type = 'ai_role'
      AND existing.target_role_key = 'role_content'
  );

UPDATE member_workspace_shares
SET target_role_key = 'role_content'
WHERE target_type = 'ai_role'
  AND target_role_key = 'role_visual';

-- 4. L3 knowledge docs (replace 'role_visual' with 'role_content' in JSONB array and deduplicate)
UPDATE knowledge_docs AS kd
SET role_keys_json = (
      SELECT COALESCE(jsonb_agg(DISTINCT mapped), '[]'::jsonb)
      FROM (
        SELECT CASE WHEN elem = 'role_visual' THEN 'role_content' ELSE elem END AS mapped
        FROM jsonb_array_elements_text(COALESCE(kd.role_keys_json, '[]'::jsonb)) AS elem
      ) AS sub
    ),
    updated_at = now()
WHERE kd.role_keys_json ? 'role_visual';

-- 5. L4 experience memories & cross-topic episodes
UPDATE experience_memories
SET role_key = 'role_content',
    updated_at = now()
WHERE role_key = 'role_visual';

UPDATE memory_episodes
SET role_key = 'role_content',
    updated_at = now()
WHERE role_key = 'role_visual';

-- 6. Member tasks assigned to legacy role_visual
UPDATE member_tasks
SET assignee_role_key = 'role_content',
    updated_at = now()
WHERE assignee_type = 'ai_role'
  AND assignee_role_key = 'role_visual';
