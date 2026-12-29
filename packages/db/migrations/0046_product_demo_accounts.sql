CREATE TABLE IF NOT EXISTS enterprise_product_demo_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  label text NOT NULL,
  base_url text NOT NULL,
  login_url text,
  allowed_hosts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  username_encrypted text NOT NULL,
  username_hint text NOT NULL,
  password_encrypted text NOT NULL,
  storage_state_encrypted text,
  login_hints_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  last_login_status text NOT NULL DEFAULT 'never',
  last_login_message text,
  last_verified_at timestamptz,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS enterprise_product_demo_accounts_ent_idx
  ON enterprise_product_demo_accounts (enterprise_id, created_at DESC);
