-- REQ-049: Reliability, unified metrics, L4 memory provenance, immutable custom skill snapshots & ticket revision binding

-- 1. L4 experience memory provenance fields
ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS origin_kind text NOT NULL DEFAULT 'manual';

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS generation_request_id text;

ALTER TABLE experience_memories
  ADD COLUMN IF NOT EXISTS sample_snapshot_json jsonb;

-- 2. Immutable custom skill version snapshots (rollback & audit)
CREATE TABLE IF NOT EXISTS enterprise_custom_skill_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  custom_skill_id uuid NOT NULL REFERENCES enterprise_custom_skills(id) ON DELETE CASCADE,
  version integer NOT NULL,
  parent_version integer,
  name text NOT NULL,
  trigger_hint text NOT NULL DEFAULT '',
  instructions text NOT NULL,
  output_format text NOT NULL DEFAULT '',
  guard_checklist_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  skill_md text,
  files_manifest_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  change_note text NOT NULL DEFAULT '',
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS enterprise_custom_skill_snapshots_skill_ver_idx
  ON enterprise_custom_skill_snapshots (custom_skill_id, version);

CREATE INDEX IF NOT EXISTS enterprise_custom_skill_snapshots_ent_skill_idx
  ON enterprise_custom_skill_snapshots (enterprise_id, custom_skill_id);

-- 3. Support ticket repair revision & customer retest proof binding
ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS repair_revision integer NOT NULL DEFAULT 0;

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS qa_verified_revision integer;

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS customer_proof_ref text;

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS retest_verification_mode text NOT NULL DEFAULT 'pending';

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS retest_verified_revision integer;
