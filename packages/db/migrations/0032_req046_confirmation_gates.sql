-- REQ-046 Phase 3: Unified L3 human confirmation gates & secret entry modal requests.

CREATE TABLE IF NOT EXISTS dsh_confirmation_gates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  thread_id uuid REFERENCES dsh_chat_session_bindings(id) ON DELETE SET NULL,
  dsh_session_id text NOT NULL,
  requested_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action_type text NOT NULL CHECK (
    action_type IN (
      'campaign_approve',
      'campaign_reject',
      'campaign_publish',
      'evidence_revoke',
      'memory_approve',
      'memory_revoke',
      'budget_update',
      'emergency_stop',
      'secret_entry_modal'
    )
  ),
  title text NOT NULL,
  summary text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected', 'expired')),
  decided_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text,
  result_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS dsh_confirmation_gates_ent_thread_idx
  ON dsh_confirmation_gates (enterprise_id, thread_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS dsh_confirmation_gates_ent_sid_idx
  ON dsh_confirmation_gates (enterprise_id, dsh_session_id, status, created_at DESC);
