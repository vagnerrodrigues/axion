-- MFA TOTP (RFC 6238). Segredos cifrados pela aplicação (AES-256-GCM, APP_ENCRYPTION_KEY);
-- o banco só guarda texto cifrado e hashes dos códigos de recuperação.
ALTER TABLE identities
  ADD COLUMN mfa_pending_secret text,
  ADD COLUMN mfa_enabled_at timestamptz,
  ADD COLUMN mfa_last_step bigint,
  ADD COLUMN mfa_recovery_hashes text[] NOT NULL DEFAULT '{}';

-- Segredo ativo só existe com MFA ligado, e vice-versa.
UPDATE identities SET mfa_secret = NULL WHERE mfa_enabled_at IS NULL;
ALTER TABLE identities ADD CONSTRAINT identities_mfa_consistent
  CHECK ((mfa_secret IS NULL) = (mfa_enabled_at IS NULL));

-- Sessão criada pela senha de quem tem MFA fica "pendente" até o código ser conferido.
ALTER TABLE sessions ADD COLUMN mfa_pending boolean NOT NULL DEFAULT false;
