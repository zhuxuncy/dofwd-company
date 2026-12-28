-- REQ-018: Automated official pricing watch, change alerts, and effective-time reprice batches

CREATE TABLE IF NOT EXISTS pricing_watch_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor text NOT NULL,
  display_name text NOT NULL,
  pricing_url text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  check_interval_hours integer NOT NULL DEFAULT 24,
  last_checked_at timestamptz,
  last_status text NOT NULL DEFAULT 'never',
  last_error text,
  last_content_hash text,
  last_excerpt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS pricing_watch_sources_vendor_url_idx
  ON pricing_watch_sources (vendor, pricing_url);

INSERT INTO pricing_watch_sources (vendor, display_name, pricing_url, enabled, check_interval_hours)
VALUES
  ('deepseek', 'DeepSeek 官方定价页（含缓存价）', 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing', true, 24),
  ('qwen', '通义千问（阿里云百炼）定价页', 'https://help.aliyun.com/zh/model-studio/getting-started/models', true, 24),
  ('kimi', 'Kimi 开放平台计费说明', 'https://platform.moonshot.cn/docs/pricing/chat', true, 24),
  ('minimax', 'MiniMax 开放平台计费说明', 'https://platform.minimaxi.com/document/Price', true, 24),
  ('openai', 'OpenAI API 官方定价页', 'https://openai.com/api/pricing/', true, 24),
  ('anthropic', 'Anthropic Claude 官方定价页', 'https://docs.anthropic.com/en/docs/about-claude/pricing', true, 24),
  ('gemini', 'Google Gemini API 定价页', 'https://ai.google.dev/gemini-api/docs/pricing', true, 24)
ON CONFLICT (vendor, pricing_url) DO NOTHING;

CREATE TABLE IF NOT EXISTS pricing_change_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES pricing_watch_sources(id) ON DELETE CASCADE,
  vendor text NOT NULL,
  previous_hash text,
  new_hash text NOT NULL,
  diff_summary text NOT NULL,
  excerpt_snippet text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_by_id text,
  resolved_at timestamptz,
  resolution_note text
);

CREATE INDEX IF NOT EXISTS pricing_change_alerts_status_idx
  ON pricing_change_alerts (status, detected_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS pricing_change_alerts_source_hash_idx
  ON pricing_change_alerts (source_id, new_hash);

CREATE TABLE IF NOT EXISTS pricing_reprice_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor text NOT NULL,
  model_pattern text NOT NULL,
  request_kind text NOT NULL,
  effective_from timestamptz NOT NULL,
  effective_until timestamptz,
  currency text NOT NULL,
  new_pricing_json jsonb NOT NULL,
  affected_unclosed_count integer NOT NULL DEFAULT 0,
  unclosed_delta_micro bigint NOT NULL DEFAULT 0,
  locked_period_count integer NOT NULL DEFAULT 0,
  locked_delta_micro bigint NOT NULL DEFAULT 0,
  refreshed_periods_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  alert_id uuid REFERENCES pricing_change_alerts(id) ON DELETE SET NULL,
  note text NOT NULL DEFAULT '',
  created_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pricing_reprice_batches_created_idx
  ON pricing_reprice_batches (created_at DESC);
