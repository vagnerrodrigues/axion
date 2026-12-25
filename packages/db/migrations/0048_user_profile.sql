-- ---------- Perfil e preferências pessoais (ADR-038) ----------
-- Tudo é da pessoa (identidade global); telefone, cargo e empresa continuam em client_contacts.
ALTER TABLE identities
  ADD COLUMN avatar_key        text CHECK (length(avatar_key) <= 200),   -- chave no armazenamento de anexos
  ADD COLUMN avatar_updated_at timestamptz,
  ADD COLUMN theme             text NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light', 'system')),
  -- Só o que a pessoa mudou; o que falta vale o padrão do código.
  ADD COLUMN notify_prefs      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(notify_prefs) = 'object' AND length(notify_prefs::text) <= 2000);

-- Sessões ativas: de onde cada uma veio e quando foi usada pela última vez.
ALTER TABLE sessions
  ADD COLUMN user_agent   text CHECK (length(user_agent) <= 400),
  ADD COLUMN ip           inet,
  ADD COLUMN last_seen_at timestamptz;
CREATE INDEX IF NOT EXISTS sessions_identity_active ON sessions (identity_id) WHERE revoked_at IS NULL;
