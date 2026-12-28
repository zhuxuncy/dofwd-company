-- REQ-050: Upgrade dsh_confirmation_gates action_type CHECK constraint for existing DBs where 0037 already ran.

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
