-- REQ-056: Integrate web search routing into enterprise_model_defaults as the 7th capability.
-- Additive and idempotent; existing 6-purpose model defaults remain untouched.

ALTER TABLE enterprise_model_defaults
  ADD COLUMN IF NOT EXISTS web_search_mode text NOT NULL DEFAULT 'auto'
    CHECK (web_search_mode IN ('auto', 'provider', 'native_model', 'disabled')),
  ADD COLUMN IF NOT EXISTS web_search_provider_id uuid
    REFERENCES web_search_providers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS web_search_model_provider_id uuid
    REFERENCES model_providers(id) ON DELETE SET NULL;
