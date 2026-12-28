-- REQ-017: Model usage monitoring, split-currency cost ledger, budgets, settlements & balance snapshots

ALTER TABLE model_requests
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS provider_scope text NOT NULL DEFAULT 'platform',
  ADD COLUMN IF NOT EXISTS vendor text NOT NULL DEFAULT 'custom',
  ADD COLUMN IF NOT EXISTS request_kind text NOT NULL DEFAULT 'chat',
  ADD COLUMN IF NOT EXISTS project_code text,
  ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cache_read_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_write_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reasoning_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS image_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS media_duration_sec integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS audio_chars integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS latency_ms integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS billing_currency text,
  ADD COLUMN IF NOT EXISTS cost_micro_cny bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pricing_source text NOT NULL DEFAULT 'unpriced',
  ADD COLUMN IF NOT EXISTS pricing_snapshot_json jsonb;

ALTER TABLE model_requests
  ALTER COLUMN cost_micro_usd TYPE bigint USING cost_micro_usd::bigint;

CREATE INDEX IF NOT EXISTS model_requests_user_created_idx
  ON model_requests (user_id, created_at);
CREATE INDEX IF NOT EXISTS model_requests_scope_created_idx
  ON model_requests (provider_scope, created_at);
CREATE INDEX IF NOT EXISTS model_requests_ent_campaign_idx
  ON model_requests (enterprise_id, campaign_id);
CREATE INDEX IF NOT EXISTS model_requests_billing_idx
  ON model_requests (status, provider_scope, billing_currency, created_at);

-- Backfill provider_scope & vendor for historical rows created before REQ-017 (idempotent).
UPDATE model_requests mr
SET
  provider_scope = mp.scope,
  vendor = mp.vendor
FROM model_providers mp
WHERE mr.provider_id = mp.id
  AND mr.vendor = 'custom'
  AND mp.vendor <> 'custom';

CREATE TABLE IF NOT EXISTS model_reference_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor text NOT NULL,
  model_pattern text NOT NULL,
  request_kind text NOT NULL DEFAULT 'chat',
  currency text NOT NULL,
  pricing_json jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  updated_by_id text NOT NULL DEFAULT 'system',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS model_reference_prices_unique_idx
  ON model_reference_prices (vendor, model_pattern, request_kind);

INSERT INTO model_reference_prices (vendor, model_pattern, request_kind, currency, pricing_json, note)
VALUES
  ('deepseek', 'deepseek-chat', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":2,"outputPerMillion":3,"cacheReadPerMillion":0.2,"source":"official"}'::jsonb, 'DeepSeek 对话默认参考价（每百万 Token）'),
  ('deepseek', 'deepseek-reasoner', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":2,"outputPerMillion":3,"cacheReadPerMillion":0.2,"source":"official"}'::jsonb, 'DeepSeek 深度推理参考价（每百万 Token）'),
  ('deepseek', 'deepseek-flash', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":1,"outputPerMillion":2,"cacheReadPerMillion":0.1,"source":"official"}'::jsonb, 'DeepSeek Flash 参考价（每百万 Token）'),
  ('qwen', 'qwen-plus', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":0.8,"outputPerMillion":2,"cacheReadPerMillion":0.16,"source":"official"}'::jsonb, '通义千问 Plus 参考价（每百万 Token）'),
  ('qwen', 'qwen-max', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":2.4,"outputPerMillion":9.6,"cacheReadPerMillion":0.48,"source":"official"}'::jsonb, '通义千问 Max 参考价（每百万 Token）'),
  ('qwen', 'qwen-turbo', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":0.3,"outputPerMillion":0.6,"source":"official"}'::jsonb, '通义千问 Turbo 参考价（每百万 Token）'),
  ('qwen', 'qwen-flash', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":0.15,"outputPerMillion":1.5,"source":"official"}'::jsonb, '通义千问 Flash 参考价（每百万 Token）'),
  ('qwen', 'qwen-image-*', 'image', 'CNY', '{"currency":"CNY","inputPerMillion":0,"outputPerMillion":0,"perImage":0.2,"source":"official"}'::jsonb, '通义千问生图参考价（每张）'),
  ('qwen', 'wan2.*-t2i', 'image', 'CNY', '{"currency":"CNY","inputPerMillion":0,"outputPerMillion":0,"perImage":0.2,"source":"official"}'::jsonb, '万相文生图参考价（每张）'),
  ('qwen', 'wanx*', 'image', 'CNY', '{"currency":"CNY","inputPerMillion":0,"outputPerMillion":0,"perImage":0.2,"source":"official"}'::jsonb, '万相旧版生图参考价（每张）'),
  ('qwen', 'wan2.*-t2v', 'video', 'CNY', '{"currency":"CNY","inputPerMillion":0,"outputPerMillion":0,"perSecond":0.35,"source":"official"}'::jsonb, '万相文生视频预留参考价（每秒）'),
  ('openai', 'gpt-4o', 'chat', 'USD', '{"currency":"USD","inputPerMillion":2.5,"outputPerMillion":10,"cacheReadPerMillion":1.25,"source":"official"}'::jsonb, 'OpenAI GPT-4o 参考价（每百万 Token）'),
  ('openai', 'gpt-4o-mini', 'chat', 'USD', '{"currency":"USD","inputPerMillion":0.15,"outputPerMillion":0.6,"cacheReadPerMillion":0.075,"source":"official"}'::jsonb, 'OpenAI GPT-4o mini 参考价（每百万 Token）'),
  ('openai', 'gpt-5*', 'chat', 'USD', '{"currency":"USD","inputPerMillion":1.25,"outputPerMillion":10,"cacheReadPerMillion":0.125,"source":"official"}'::jsonb, 'OpenAI GPT-5 系列参考价（每百万 Token）'),
  ('openai', 'gpt-image-*', 'image', 'USD', '{"currency":"USD","inputPerMillion":0,"outputPerMillion":0,"perImage":0.04,"source":"official"}'::jsonb, 'OpenAI GPT Image 参考价（每张）'),
  ('openai', 'dall-e-3', 'image', 'USD', '{"currency":"USD","inputPerMillion":0,"outputPerMillion":0,"perImage":0.04,"source":"official"}'::jsonb, 'OpenAI DALL-E 3 参考价（每张）'),
  ('anthropic', 'claude-sonnet-4*', 'chat', 'USD', '{"currency":"USD","inputPerMillion":3,"outputPerMillion":15,"cacheReadPerMillion":0.3,"cacheWritePerMillion":3.75,"source":"official"}'::jsonb, 'Claude Sonnet 4 参考价（每百万 Token）'),
  ('anthropic', 'claude-opus-4*', 'chat', 'USD', '{"currency":"USD","inputPerMillion":15,"outputPerMillion":75,"cacheReadPerMillion":1.5,"cacheWritePerMillion":18.75,"source":"official"}'::jsonb, 'Claude Opus 4 参考价（每百万 Token）'),
  ('anthropic', 'claude-haiku-*', 'chat', 'USD', '{"currency":"USD","inputPerMillion":0.8,"outputPerMillion":4,"cacheReadPerMillion":0.08,"cacheWritePerMillion":1,"source":"official"}'::jsonb, 'Claude Haiku 参考价（每百万 Token）'),
  ('gemini', 'gemini-2.5-flash', 'chat', 'USD', '{"currency":"USD","inputPerMillion":0.3,"outputPerMillion":2.5,"cacheReadPerMillion":0.075,"source":"official"}'::jsonb, 'Gemini 2.5 Flash 参考价（每百万 Token）'),
  ('gemini', 'gemini-2.5-pro', 'chat', 'USD', '{"currency":"USD","inputPerMillion":1.25,"outputPerMillion":10,"cacheReadPerMillion":0.31,"source":"official"}'::jsonb, 'Gemini 2.5 Pro 参考价（每百万 Token）'),
  ('gemini', 'imagen-3*', 'image', 'USD', '{"currency":"USD","inputPerMillion":0,"outputPerMillion":0,"perImage":0.03,"source":"official"}'::jsonb, 'Imagen 3 参考价（每张）'),
  ('kimi', 'kimi-k2*', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":4,"outputPerMillion":16,"cacheReadPerMillion":1,"source":"official"}'::jsonb, 'Kimi K2 系列参考价（每百万 Token）'),
  ('minimax', 'MiniMax-M2*', 'chat', 'CNY', '{"currency":"CNY","inputPerMillion":2.1,"outputPerMillion":8.4,"cacheReadPerMillion":0.21,"source":"official"}'::jsonb, 'MiniMax M2 系列参考价（每百万 Token）'),
  ('minimax', 'MiniMax-Hailuo-*', 'video', 'CNY', '{"currency":"CNY","inputPerMillion":0,"outputPerMillion":0,"perSecond":0.33,"source":"official"}'::jsonb, 'MiniMax 海螺视频预留参考价（每秒）')
ON CONFLICT (vendor, model_pattern, request_kind) DO NOTHING;

CREATE TABLE IF NOT EXISTS spend_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL,
  target_key text NOT NULL,
  enterprise_apply_scope text NOT NULL DEFAULT 'all',
  monthly_cny_warn_micro bigint,
  monthly_cny_cap_micro bigint,
  monthly_usd_warn_micro bigint,
  monthly_usd_cap_micro bigint,
  block_on_cap boolean NOT NULL DEFAULT true,
  platform_model_disabled boolean NOT NULL DEFAULT false,
  updated_by_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS spend_budgets_scope_target_idx
  ON spend_budgets (scope_type, target_key);

CREATE TABLE IF NOT EXISTS billing_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_key text NOT NULL UNIQUE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  summary_json jsonb NOT NULL,
  reconciliations_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  generated_by_id text NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  locked_by_id text,
  locked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vendor_balance_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  vendor text NOT NULL,
  currency text NOT NULL,
  total_balance_micro bigint NOT NULL,
  granted_balance_micro bigint NOT NULL DEFAULT 0,
  topped_up_balance_micro bigint NOT NULL DEFAULT 0,
  raw_json jsonb,
  fetched_by_id text NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS vendor_balance_snapshots_provider_idx
  ON vendor_balance_snapshots (provider_id, fetched_at DESC);
