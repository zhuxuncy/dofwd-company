-- REQ-022: Standard Agent Skills package format (SKILL.md + references/templates/scripts metadata)

ALTER TABLE enterprise_custom_skills
  ADD COLUMN IF NOT EXISTS skill_md text;

CREATE TABLE IF NOT EXISTS enterprise_skill_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enterprise_id uuid NOT NULL REFERENCES enterprises(id) ON DELETE CASCADE,
  custom_skill_id uuid NOT NULL REFERENCES enterprise_custom_skills(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('reference', 'template', 'script')),
  relative_path text NOT NULL,
  filename text NOT NULL,
  object_key text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL,
  execution_policy text NOT NULL DEFAULT 'disabled_untrusted'
    CHECK (execution_policy IN ('disabled_untrusted', 'allowlisted_builtin')),
  uploaded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS enterprise_skill_files_skill_path_idx
  ON enterprise_skill_files (custom_skill_id, relative_path);

CREATE INDEX IF NOT EXISTS enterprise_skill_files_ent_skill_idx
  ON enterprise_skill_files (enterprise_id, custom_skill_id);
