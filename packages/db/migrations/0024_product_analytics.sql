-- REQ-039: Generic product analytics sources, daily snapshots (nullable + JSONB customMetrics), and sync runs

CREATE TABLE IF NOT EXISTS product_analytics_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  name text NOT NULL,
  provider_type text NOT NULL DEFAULT 'custom_webhook'
    CHECK (provider_type IN ('custom_webhook', 'ga4', 'plausible', 'posthog', 'umami')),
  site_url text,
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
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

CREATE INDEX IF NOT EXISTS product_analytics_sources_ent_status_idx
  ON product_analytics_sources (enterprise_id, status);

CREATE TABLE IF NOT EXISTS product_analytics_daily_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES product_analytics_sources(id) ON DELETE CASCADE,
  snapshot_date date NOT NULL,

  -- Website acquisition funnel (all nullable so partial batch pushes merge cleanly)
  visitors integer,
  pageviews integer,
  sessions integer,
  download_views integer,
  download_clicks integer,
  contact_submits integer,
  bounce_rate double precision,

  -- Product growth & retention metrics (nullable as backend releases roll out)
  total_users integer,
  new_registrations integer,
  first_activated integer,
  activation_rate_7d double precision,
  dau integer,
  wau integer,
  mau integer,
  retention_d1 double precision,
  retention_d7 double precision,
  retention_d30 double precision,

  -- Flexible breakdown payloads
  traffic_sources_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  utm_campaigns_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  top_pages_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  custom_metrics_json jsonb NOT NULL DEFAULT '{}'::jsonb,

  ingest_source text NOT NULL CHECK (ingest_source IN ('webhook', 'json_import', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT product_analytics_daily_ent_src_date_uq
    UNIQUE (enterprise_id, source_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS product_analytics_daily_ent_date_idx
  ON product_analytics_daily_snapshots (enterprise_id, snapshot_date DESC);

CREATE TABLE IF NOT EXISTS product_analytics_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES product_analytics_sources(id) ON DELETE CASCADE,
  trigger_source text NOT NULL CHECK (trigger_source IN ('webhook', 'json_import', 'manual')),
  status text NOT NULL CHECK (status IN ('success', 'failed')),
  snapshots_upserted integer NOT NULL DEFAULT 0,
  error_message text,
  triggered_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_analytics_sync_runs_ent_created_idx
  ON product_analytics_sync_runs (enterprise_id, created_at DESC);

CREATE INDEX IF NOT EXISTS product_analytics_sync_runs_src_created_idx
  ON product_analytics_sync_runs (source_id, created_at DESC);
