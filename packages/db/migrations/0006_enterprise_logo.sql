-- Optional enterprise brand logo stored privately in object storage under enterprises/{id}/brand/

ALTER TABLE enterprises
  ADD COLUMN IF NOT EXISTS logo_object_key text,
  ADD COLUMN IF NOT EXISTS logo_mime_type text,
  ADD COLUMN IF NOT EXISTS logo_updated_at timestamptz;
