-- REQ-044: Full-platform data lifecycle archive and soft-delete columns
-- Idempotent migration safe to run repeatedly on existing deployments.

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS deleted_by_user_id uuid REFERENCES users(id);
