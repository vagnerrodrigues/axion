-- Modo treinamento: conversa em que o administrador testa a IA no lugar de um solicitante (ADR-039).
-- A conversa continua privada de quem treina (RLS por identidade); a coluna só a separa das conversas normais.
ALTER TABLE ai_conversations ADD COLUMN training_contact_id uuid;
ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_training_contact_fk
  FOREIGN KEY (tenant_id, training_contact_id) REFERENCES client_contacts (tenant_id, id) ON DELETE CASCADE;

-- Contexto da IA: o que a organização conta sobre o próprio ambiente (ERP, addons, termos). Vai em toda conversa.
CREATE TABLE ai_context (
  tenant_id   uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  erp         text NOT NULL DEFAULT '',
  addons      text NOT NULL DEFAULT '',
  glossary    text NOT NULL DEFAULT '',
  about       text NOT NULL DEFAULT '',
  internal    text NOT NULL DEFAULT '',          -- só a conversa da equipe recebe
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by)
);
ALTER TABLE ai_context ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_context FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_context_tenant ON ai_context USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON ai_context TO axion_app;

-- Cada gravação do contexto vira uma versão (só se acrescenta: serve para conferir e voltar atrás).
CREATE TABLE ai_context_versions (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  data        jsonb NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX ai_context_versions_recent ON ai_context_versions (tenant_id, created_at DESC);

-- Chat de ensino: um só por organização, entre quem administra e a IA. O que ela propõe guardar espera uma pessoa.
CREATE TABLE ai_teach_messages (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  author_id   uuid,
  role        ai_message_role NOT NULL,
  content     text NOT NULL,
  proposal    jsonb,
  status      text CHECK (status IN ('pending', 'saved', 'discarded')),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, author_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (author_id)
);
CREATE INDEX ai_teach_messages_recent ON ai_teach_messages (tenant_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_context_versions', 'ai_teach_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON ai_context_versions TO axion_app;
GRANT SELECT, INSERT, UPDATE ON ai_teach_messages TO axion_app;
