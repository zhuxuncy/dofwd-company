-- REQ-057 follow-up:
-- 1) Add soft-delete support to model_connections so vendors with historical model_requests
--    billing receipts can be cleanly removed from the UI while wiping encrypted API keys.
-- 2) Normalize legacy single-model connection names (e.g. "deepseek-flash" -> "DeepSeek").

ALTER TABLE model_connections
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS model_connections_active_idx
  ON model_connections (scope, enterprise_id)
  WHERE deleted_at IS NULL;

UPDATE model_connections mc
SET name = CASE mc.vendor
    WHEN 'deepseek' THEN 'DeepSeek'
    WHEN 'qwen' THEN 'Qwen 通义千问'
    WHEN 'openai' THEN 'OpenAI'
    WHEN 'kimi' THEN 'Kimi 月之暗面'
    WHEN 'minimax' THEN 'MiniMax'
    WHEN 'anthropic' THEN 'Anthropic Claude'
    WHEN 'gemini' THEN 'Google Gemini'
    ELSE mc.name
  END || CASE mc.region
    WHEN 'cn' THEN '（中国站）'
    WHEN 'intl' THEN '（国际站）'
    ELSE ''
  END,
  updated_at = NOW()
WHERE mc.deleted_at IS NULL
  AND mc.vendor NOT IN ('custom', 'synthetic_mock')
  AND (
    EXISTS (
      SELECT 1
      FROM model_providers mp
      WHERE mp.connection_id = mc.id
        AND LOWER(TRIM(mp.default_model)) = LOWER(TRIM(mc.name))
    )
    OR mc.name ~* '^(deepseek-|qwen-image|qwen\d|wanx?\d|gpt-|claude-|gemini-|kimi-|moonshot-|minimax-hailuo|cosyvoice|paraformer|speech-)'
  );
