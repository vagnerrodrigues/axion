-- Assistente de IA em linguagem natural: conversas privadas de cada pessoa da equipe.
-- A RLS exige tenant E identidade: nem outro membro da mesma organização lê a conversa.
-- Ver docs/adr/011-assistente-linguagem-natural.md.

CREATE TYPE ai_message_role AS ENUM ('user', 'assistant');

CREATE TABLE ai_conversations (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  identity_id  uuid NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, identity_id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
CREATE INDEX ai_conversations_recent ON ai_conversations (tenant_id, identity_id, updated_at DESC);

CREATE TABLE ai_messages (
  id               uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL,
  identity_id      uuid NOT NULL,                     -- dona da conversa (a FK garante que é a mesma)
  role             ai_message_role NOT NULL,
  content          text NOT NULL,
  -- resposta: ferramentas consultadas, registros citáveis e situação (ok | failed | refused)
  meta             jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_id           uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id, identity_id) REFERENCES ai_conversations (tenant_id, id, identity_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, run_id) REFERENCES ai_runs (tenant_id, id)
);
CREATE INDEX ai_messages_conversation ON ai_messages (tenant_id, conversation_id, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_conversations', 'ai_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id() AND identity_id = app_identity_id())
                    WITH CHECK (tenant_id = app_tenant_id() AND identity_id = app_identity_id())', t || '_owner', t);
  END LOOP;
END $$;

-- A pessoa pode apagar a própria conversa (as mensagens vão junto); mensagem não é editada.
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_conversations TO axion_app;
GRANT SELECT, INSERT ON ai_messages TO axion_app;

-- O que a aprovação produziu (ex.: número do chamado aberto pela proposta do assistente).
ALTER TABLE ai_approvals ADD COLUMN result jsonb;
