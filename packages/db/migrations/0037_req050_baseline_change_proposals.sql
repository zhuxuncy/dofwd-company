-- REQ-050: Baseline Change Proposals (Plan / Apply separation for L1 product profile & batch L2 evidence)

CREATE TABLE IF NOT EXISTS baseline_change_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  thread_id uuid REFERENCES dsh_chat_session_bindings(id) ON DELETE SET NULL,
  dsh_session_id text,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft',
  base_profile_updated_at timestamptz,
  l1_patch_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_ops_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  diff_preview_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_sha256 text NOT NULL,
  gate_id uuid REFERENCES dsh_confirmation_gates(id) ON DELETE SET NULL,
  applied_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  applied_at timestamptz,
  apply_result_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT baseline_change_proposals_status_chk
    CHECK (status IN ('draft', 'pending_confirmation', 'applied', 'rejected', 'superseded'))
);

CREATE INDEX IF NOT EXISTS baseline_change_proposals_ent_status_idx
  ON baseline_change_proposals (enterprise_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS baseline_change_proposals_ent_thread_idx
  ON baseline_change_proposals (enterprise_id, thread_id, created_at DESC);

-- Extend dsh_confirmation_gates action_type CHECK constraint to cover baseline_change_apply and REQ-047 actions.
ALTER TABLE dsh_confirmation_gates
  DROP CONSTRAINT IF EXISTS dsh_confirmation_gates_action_type_check;

ALTER TABLE dsh_confirmation_gates
  ADD CONSTRAINT dsh_confirmation_gates_action_type_check CHECK (
    action_type IN (
      'baseline_change_apply',
      'campaign_approve',
      'campaign_reject',
      'campaign_publish',
      'evidence_revoke',
      'memory_approve',
      'memory_revoke',
      'budget_update',
      'emergency_stop',
      'secret_entry_modal',
      'ledger_post',
      'ledger_adjust',
      'ticket_qa_signoff'
    )
  );
