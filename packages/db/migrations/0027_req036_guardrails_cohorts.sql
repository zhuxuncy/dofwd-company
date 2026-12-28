-- REQ-036: Multi-platform pre-publish redline guardrails & 1/3/7-day cohort review snapshots
-- Idempotent migration safe to run repeatedly on existing deployments.

ALTER TABLE enterprises
  ADD COLUMN IF NOT EXISTS xhs_overseas_model_guard_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS channel_content_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES creator_channel_accounts(id) ON DELETE CASCADE,
  content_item_id uuid NOT NULL REFERENCES channel_content_items(id) ON DELETE CASCADE,
  platform text NOT NULL,
  snapshot_date date NOT NULL,
  snapshot_at timestamptz NOT NULL DEFAULT now(),
  views integer NOT NULL DEFAULT 0,
  likes integer NOT NULL DEFAULT 0,
  bookmarks integer NOT NULL DEFAULT 0,
  comments integer NOT NULL DEFAULT 0,
  shares integer NOT NULL DEFAULT 0,
  clicks integer NOT NULL DEFAULT 0,
  source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS channel_content_snapshots_ent_item_date_uq
  ON channel_content_snapshots (enterprise_id, content_item_id, snapshot_date);

CREATE INDEX IF NOT EXISTS channel_content_snapshots_ent_item_at_idx
  ON channel_content_snapshots (enterprise_id, content_item_id, snapshot_at);
