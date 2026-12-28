-- REQ-055: 可扩展公司事件反馈总线持久化表（保留 0039 历史表不做破坏性 DROP）

CREATE TABLE IF NOT EXISTS company_feedback_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  target_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  domain_pack text NOT NULL DEFAULT 'marketing_company',
  category text NOT NULL,
  event_code text NOT NULL,
  severity text NOT NULL DEFAULT 'info',
  mood text NOT NULL DEFAULT 'work',
  title text NOT NULL,
  summary text NOT NULL,
  target_href text,
  dedupe_key text,
  metrics_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS company_feedback_events_ent_created_idx
  ON company_feedback_events (enterprise_id, created_at DESC);

CREATE INDEX IF NOT EXISTS company_feedback_events_ent_cat_created_idx
  ON company_feedback_events (enterprise_id, category, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS company_feedback_events_ent_dedupe_uidx
  ON company_feedback_events (enterprise_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;
