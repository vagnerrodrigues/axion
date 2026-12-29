-- ---------- AXION Sign: assinatura eletrônica de documentos (ADR-055) ----------

CREATE TABLE sign_documents (
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id            uuid PRIMARY KEY DEFAULT uuid_v7(),
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  message       text CHECK (length(message) <= 2000),
  file_name     text NOT NULL CHECK (length(file_name) <= 200),
  storage_key   text NOT NULL,
  sha256        text NOT NULL CHECK (length(sha256) = 64),
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  page_count    integer NOT NULL CHECK (page_count > 0),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'completed', 'refused', 'cancelled')),
  sequential    boolean NOT NULL DEFAULT false,
  refusable     boolean NOT NULL DEFAULT true,
  require_code  boolean NOT NULL DEFAULT false,   -- código por e-mail antes de assinar
  deadline_at   timestamptz,
  client_org_id uuid,
  ticket_id     uuid,
  created_by    uuid,
  verify_code   text NOT NULL UNIQUE,             -- conferência pública do documento assinado
  signed_key    text,
  signed_sha256 text CHECK (length(signed_sha256) = 64),
  sent_at       timestamptz,
  completed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((status = 'completed') = (signed_sha256 IS NOT NULL)),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id) ON DELETE SET NULL (client_org_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE SET NULL (ticket_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX sign_documents_list ON sign_documents (tenant_id, created_at DESC);
CREATE INDEX sign_documents_ticket ON sign_documents (tenant_id, ticket_id) WHERE ticket_id IS NOT NULL;

CREATE TABLE sign_signers (
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id                uuid PRIMARY KEY DEFAULT uuid_v7(),
  document_id       uuid NOT NULL,
  position          smallint NOT NULL,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email             citext NOT NULL CHECK (length(email) <= 254),
  action            text NOT NULL DEFAULT 'sign' CHECK (action IN ('sign', 'approve', 'witness')),
  token_hash        text NOT NULL UNIQUE,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'signed', 'refused')),
  invited_at        timestamptz,
  viewed_at         timestamptz,
  signed_at         timestamptz,
  refused_at        timestamptz,
  refuse_reason     text CHECK (length(refuse_reason) <= 1000),
  signed_name       text CHECK (length(signed_name) <= 200),
  tax_id            text CHECK (length(tax_id) <= 20),
  signature_type    text CHECK (signature_type IN ('drawn', 'typed')),
  signature_data    text CHECK (length(signature_data) <= 250000),
  ip                inet,
  user_agent        text CHECK (length(user_agent) <= 400),
  code_hash         text,
  code_expires_at   timestamptz,
  code_sent_at      timestamptz,
  code_attempts     smallint NOT NULL DEFAULT 0,
  email_verified_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (document_id, email),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sign_documents (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX sign_signers_document ON sign_signers (tenant_id, document_id, position);

-- Trilha de evidências: só entra; cada linha carrega o hash da anterior.
CREATE TABLE sign_events (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  document_id uuid NOT NULL,
  signer_id   uuid,
  seq         integer NOT NULL,
  type        text NOT NULL CHECK (length(type) <= 40),
  ip          inet,
  user_agent  text CHECK (length(user_agent) <= 400),
  data        jsonb NOT NULL DEFAULT '{}',
  prev_hash   text NOT NULL,
  hash        text NOT NULL,
  created_at  timestamptz NOT NULL,
  UNIQUE (document_id, seq),
  FOREIGN KEY (tenant_id, document_id) REFERENCES sign_documents (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, signer_id) REFERENCES sign_signers (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE sign_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sign_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY sign_documents_tenant ON sign_documents USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
-- Só rascunho pode ser apagado.
CREATE POLICY sign_documents_delete_draft ON sign_documents AS RESTRICTIVE FOR DELETE USING (status = 'draft');
ALTER TABLE sign_signers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sign_signers FORCE ROW LEVEL SECURITY;
CREATE POLICY sign_signers_tenant ON sign_signers USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
ALTER TABLE sign_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sign_events FORCE ROW LEVEL SECURITY;
CREATE POLICY sign_events_tenant ON sign_events USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

REVOKE ALL ON sign_documents, sign_signers, sign_events FROM axion_app;
GRANT SELECT, INSERT, DELETE ON sign_documents TO axion_app;
GRANT UPDATE (title, message, status, sequential, refusable, require_code, deadline_at, client_org_id, ticket_id, signed_key, signed_sha256, sent_at, completed_at) ON sign_documents TO axion_app;
GRANT SELECT, INSERT ON sign_signers TO axion_app;
GRANT UPDATE (token_hash, status, invited_at, viewed_at, signed_at, refused_at, refuse_reason, signed_name, tax_id, signature_type, signature_data, ip, user_agent, code_hash, code_expires_at, code_sent_at, code_attempts, email_verified_at) ON sign_signers TO axion_app;
GRANT SELECT, INSERT ON sign_events TO axion_app;

-- Links públicos: acham a organização antes de haver contexto de tenant.
CREATE FUNCTION sign_by_token(p_hash text) RETURNS TABLE (signer_id uuid, document_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.document_id, s.tenant_id FROM sign_signers s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' WHERE s.token_hash = p_hash
$$;
CREATE FUNCTION sign_by_code(p_code text) RETURNS TABLE (document_id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.tenant_id FROM sign_documents d JOIN tenants t ON t.id = d.tenant_id AND t.status = 'active'
   WHERE d.verify_code = p_code AND d.status <> 'draft'
$$;
REVOKE ALL ON FUNCTION sign_by_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION sign_by_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sign_by_token(text) TO axion_app;
GRANT EXECUTE ON FUNCTION sign_by_code(text) TO axion_app;
