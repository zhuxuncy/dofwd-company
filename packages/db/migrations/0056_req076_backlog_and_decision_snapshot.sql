-- REQ-076: Operating backlog queue & cycle decision snapshot

ALTER TABLE operating_cycles
  ADD COLUMN IF NOT EXISTS decision_snapshot_json jsonb;

CREATE TABLE IF NOT EXISTS operating_backlog_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL REFERENCES operating_goals(id) ON DELETE CASCADE,
  title text NOT NULL,
  notes text NOT NULL DEFAULT '',
  channel text,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'consumed', 'archived')),
  consumed_by_cycle_id uuid REFERENCES operating_cycles(id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS operating_backlog_items_ent_goal_status_idx
  ON operating_backlog_items (enterprise_id, goal_id, status, created_at DESC);
