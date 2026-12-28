-- REQ-026: Five-platform creator channels dual-track ingestion

CREATE TABLE IF NOT EXISTS creator_channel_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('xiaohongshu', 'douyin', 'x', 'bilibili', 'wechat_oa')),
  display_name text NOT NULL,
  account_handle text,
  external_account_id text,
  ingest_track text NOT NULL CHECK (ingest_track IN ('official_api', 'csv_webhook')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'error')),
  encrypted_credentials text,
  credential_hint text,
  webhook_secret_encrypted text NOT NULL,
  webhook_token_hash text NOT NULL,
  webhook_token_hint text,
  last_sync_at timestamptz,
  last_sync_status text CHECK (last_sync_status IS NULL OR last_sync_status IN ('success', 'failed')),
  last_sync_error text,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS creator_channel_accounts_ent_platform_idx
  ON creator_channel_accounts (enterprise_id, platform);

CREATE INDEX IF NOT EXISTS creator_channel_accounts_ent_status_idx
  ON creator_channel_accounts (enterprise_id, status);

CREATE TABLE IF NOT EXISTS channel_metric_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES creator_channel_accounts(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('xiaohongshu', 'douyin', 'x', 'bilibili', 'wechat_oa')),
  snapshot_date date NOT NULL,
  followers integer NOT NULL DEFAULT 0,
  views integer NOT NULL DEFAULT 0,
  likes integer NOT NULL DEFAULT 0,
  bookmarks integer NOT NULL DEFAULT 0,
  comments integer NOT NULL DEFAULT 0,
  shares integer NOT NULL DEFAULT 0,
  clicks integer NOT NULL DEFAULT 0,
  source text NOT NULL CHECK (source IN ('official_api', 'csv_import', 'json_import', 'webhook')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_metric_snapshots_ent_acc_date_uq UNIQUE (enterprise_id, account_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS channel_metric_snapshots_ent_date_idx
  ON channel_metric_snapshots (enterprise_id, snapshot_date DESC);

CREATE TABLE IF NOT EXISTS channel_content_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES creator_channel_accounts(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('xiaohongshu', 'douyin', 'x', 'bilibili', 'wechat_oa')),
  external_content_id text NOT NULL,
  title text NOT NULL,
  content_url text,
  published_at timestamptz,
  views integer NOT NULL DEFAULT 0,
  likes integer NOT NULL DEFAULT 0,
  bookmarks integer NOT NULL DEFAULT 0,
  comments integer NOT NULL DEFAULT 0,
  shares integer NOT NULL DEFAULT 0,
  clicks integer NOT NULL DEFAULT 0,
  linked_campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL,
  source text NOT NULL CHECK (source IN ('official_api', 'csv_import', 'json_import', 'webhook')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_content_items_ent_acc_ext_uq UNIQUE (enterprise_id, account_id, external_content_id)
);

CREATE INDEX IF NOT EXISTS channel_content_items_ent_platform_views_idx
  ON channel_content_items (enterprise_id, platform, views DESC);

CREATE TABLE IF NOT EXISTS channel_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES creator_channel_accounts(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('xiaohongshu', 'douyin', 'x', 'bilibili', 'wechat_oa')),
  trigger_source text NOT NULL CHECK (trigger_source IN ('official_api', 'csv_import', 'json_import', 'webhook')),
  status text NOT NULL CHECK (status IN ('success', 'failed')),
  snapshots_upserted integer NOT NULL DEFAULT 0,
  contents_upserted integer NOT NULL DEFAULT 0,
  error_message text,
  triggered_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS channel_sync_runs_ent_created_idx
  ON channel_sync_runs (enterprise_id, created_at DESC);

CREATE INDEX IF NOT EXISTS channel_sync_runs_acc_created_idx
  ON channel_sync_runs (account_id, created_at DESC);
