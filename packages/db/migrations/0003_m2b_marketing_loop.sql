-- M2-B: Marketing loop (campaigns, workflow_tasks, channel_actions, review_verdicts, ledger_entries, campaign_conversions)

CREATE TABLE IF NOT EXISTS campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  slug text NOT NULL,
  title text NOT NULL,
  channel text NOT NULL,
  adapter_mode text NOT NULL,
  target_audience text NOT NULL,
  brief text NOT NULL,
  cited_evidence_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  cited_evidence_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
  positioning_json jsonb,
  copy_headline text,
  copy_body text,
  growth_notes text,
  author_actor_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision_no integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft',
  veto_active boolean NOT NULL DEFAULT false,
  veto_reason text,
  last_rejected_revision_no integer NOT NULL DEFAULT 0,
  last_rejected_copy_hash text,
  budget_units integer NOT NULL DEFAULT 1,
  budget_reservation_id uuid,
  published_url text,
  external_post_id text,
  published_at timestamptz,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS campaigns_ent_slug_idx
  ON campaigns (enterprise_id, slug);
CREATE INDEX IF NOT EXISTS campaigns_ent_status_idx
  ON campaigns (enterprise_id, status);

CREATE TABLE IF NOT EXISTS workflow_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  task_type text NOT NULL,
  dedup_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  generation integer NOT NULL DEFAULT 1,
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  lease_owner text,
  lease_expires_at timestamptz,
  step_state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error text,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_tasks_ent_dedup_idx
  ON workflow_tasks (enterprise_id, dedup_key);
CREATE INDEX IF NOT EXISTS workflow_tasks_ent_status_idx
  ON workflow_tasks (enterprise_id, status);

CREATE TABLE IF NOT EXISTS channel_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  adapter_mode text NOT NULL,
  channel text NOT NULL,
  action_key text NOT NULL,
  executor_actor_id uuid,
  status text NOT NULL,
  export_payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  receipt_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_url text,
  external_post_id text,
  actual_spend_units integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS channel_actions_ent_key_idx
  ON channel_actions (enterprise_id, action_key);
CREATE INDEX IF NOT EXISTS channel_actions_ent_camp_idx
  ON channel_actions (enterprise_id, campaign_id);

CREATE TABLE IF NOT EXISTS review_verdicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  revision_no integer NOT NULL,
  reviewer_actor_id uuid NOT NULL REFERENCES actors(id),
  reviewer_kind text NOT NULL,
  decision text NOT NULL,
  rationale text NOT NULL,
  preserves_veto boolean NOT NULL DEFAULT false,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_verdicts_ent_camp_created_idx
  ON review_verdicts (enterprise_id, campaign_id, created_at);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  action_id uuid NOT NULL REFERENCES channel_actions(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  project_code text NOT NULL,
  accountant_actor_id uuid NOT NULL REFERENCES actors(id),
  entry_kind text NOT NULL,
  reverses_entry_id uuid,
  spend_units integer NOT NULL,
  attributed_conversions integer NOT NULL DEFAULT 0,
  net_value_units integer NOT NULL DEFAULT 0,
  evidence_note text NOT NULL,
  created_by_user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_orig_unique_idx
  ON ledger_entries (enterprise_id, action_id)
  WHERE entry_kind = 'original';
CREATE UNIQUE INDEX IF NOT EXISTS ledger_entries_rev_unique_idx
  ON ledger_entries (enterprise_id, reverses_entry_id)
  WHERE reverses_entry_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ledger_entries_ent_created_idx
  ON ledger_entries (enterprise_id, created_at);

CREATE TABLE IF NOT EXISTS campaign_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  visitor_key text NOT NULL,
  contact_name text NOT NULL,
  contact_email text NOT NULL,
  organization text,
  consent_accepted boolean NOT NULL,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  first_task_completed boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_conversions_camp_visitor_idx
  ON campaign_conversions (campaign_id, visitor_key);
CREATE INDEX IF NOT EXISTS campaign_conversions_ent_camp_idx
  ON campaign_conversions (enterprise_id, campaign_id);
