-- REQ-019: Real human member invitations, fine-grained permissions, and dual-review toggle

ALTER TABLE enterprises
  ADD COLUMN IF NOT EXISTS dual_review_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE enterprise_memberships
  ADD COLUMN IF NOT EXISTS permissions_json jsonb,
  ADD COLUMN IF NOT EXISTS invited_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Backfill legacy memberships strictly from their existing role so existing accounts keep identical access.
UPDATE enterprise_memberships
SET permissions_json = '["product:edit","campaign:create","campaign:review","analytics:view","budget:manage","members:manage","governance:stop"]'::jsonb
WHERE permissions_json IS NULL AND role IN ('owner', 'admin');

UPDATE enterprise_memberships
SET permissions_json = '["product:edit","campaign:create","analytics:view"]'::jsonb
WHERE permissions_json IS NULL AND role NOT IN ('owner', 'admin');

CREATE TABLE IF NOT EXISTS enterprise_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  kind text NOT NULL,
  target_email text,
  token_hash text UNIQUE,
  preset_label text NOT NULL DEFAULT '',
  permissions_json jsonb NOT NULL,
  max_uses integer NOT NULL DEFAULT 1,
  used_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  accepted_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS enterprise_invitations_ent_status_idx
  ON enterprise_invitations (enterprise_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS enterprise_invitations_email_status_idx
  ON enterprise_invitations (target_email, status);
