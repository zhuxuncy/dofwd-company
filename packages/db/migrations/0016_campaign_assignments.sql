-- REQ-024: Human task assignment & reassignment alerts on campaigns

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS assignee_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewer_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assignment_alert text;

CREATE INDEX IF NOT EXISTS campaigns_ent_assignee_idx
  ON campaigns (enterprise_id, assignee_user_id);

CREATE INDEX IF NOT EXISTS campaigns_ent_reviewer_idx
  ON campaigns (enterprise_id, reviewer_user_id);
