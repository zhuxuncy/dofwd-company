-- REQ-070: Rolling parallel cycle scheduling, multi-swimlane tracking, and token usage attribution.

ALTER TABLE operating_goals
  ADD COLUMN IF NOT EXISTS rolling_interval_days INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS max_concurrent_cycles INTEGER NOT NULL DEFAULT 2;

ALTER TABLE operating_goals
  DROP CONSTRAINT IF EXISTS operating_goals_rolling_interval_chk;
ALTER TABLE operating_goals
  ADD CONSTRAINT operating_goals_rolling_interval_chk
  CHECK (rolling_interval_days >= 0 AND rolling_interval_days <= 30);

ALTER TABLE operating_goals
  DROP CONSTRAINT IF EXISTS operating_goals_max_concurrent_cycles_chk;
ALTER TABLE operating_goals
  ADD CONSTRAINT operating_goals_max_concurrent_cycles_chk
  CHECK (max_concurrent_cycles >= 1 AND max_concurrent_cycles <= 3);

ALTER TABLE operating_cycles
  ADD COLUMN IF NOT EXISTS phase TEXT NOT NULL DEFAULT 'producing',
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS parent_cycle_id UUID REFERENCES operating_cycles(id) ON DELETE SET NULL;

ALTER TABLE operating_cycles
  DROP CONSTRAINT IF EXISTS operating_cycles_phase_chk;
ALTER TABLE operating_cycles
  ADD CONSTRAINT operating_cycles_phase_chk
  CHECK (phase IN ('producing', 'observing', 'completed'));

CREATE INDEX IF NOT EXISTS operating_cycles_ent_phase_idx
  ON operating_cycles (enterprise_id, phase, status);

ALTER TABLE operating_nodes
  ADD COLUMN IF NOT EXISTS token_usage_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Backfill existing historical cycle phases safely for seamless upgrade compatibility.
UPDATE operating_cycles
SET phase = 'completed'
WHERE status = 'completed' AND phase <> 'completed';

UPDATE operating_cycles c
SET
  phase = 'observing',
  published_at = COALESCE(
    c.published_at,
    (
      SELECT NULLIF(n.watch_condition_json->>'publishedAt', '')::timestamptz
      FROM operating_nodes n
      WHERE n.cycle_id = c.id AND n.status = 'watching'
      ORDER BY n.updated_at DESC
      LIMIT 1
    ),
    c.updated_at
  )
WHERE c.status = 'active'
  AND c.phase = 'producing'
  AND EXISTS (
    SELECT 1 FROM operating_nodes n
    WHERE n.cycle_id = c.id
      AND n.status = 'watching'
      AND n.watch_condition_json->>'type' = 'await_observation_window'
  );
