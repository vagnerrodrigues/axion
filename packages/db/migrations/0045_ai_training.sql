-- Treino do modelo próprio (ADR-015): avaliação de cada resposta da IA e orientações da organização.
-- A avaliação guarda uma cópia da pergunta e da resposta: a conversa continua privada (RLS por identidade),
-- e só o que a pessoa avaliou de propósito chega a quem cuida da IA.

CREATE TABLE ai_feedback (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  identity_id  uuid NOT NULL,
  message_id   uuid,                                   -- some se a conversa for apagada; a avaliação fica
  audience     text NOT NULL CHECK (audience IN ('staff', 'portal')),
  helped       boolean NOT NULL,
  correction   text CHECK (length(correction) BETWEEN 1 AND 2000),
  question     text NOT NULL,
  answer       text NOT NULL,
  reviewed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, message_id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, message_id) REFERENCES ai_messages (tenant_id, id) ON DELETE SET NULL (message_id)
);
CREATE INDEX ai_feedback_recent ON ai_feedback (tenant_id, created_at DESC);

CREATE TABLE ai_guidance (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  content      text NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  audience     text NOT NULL CHECK (audience IN ('all', 'staff', 'portal')),
  active       boolean NOT NULL DEFAULT true,
  feedback_id  uuid,                                   -- avaliação que originou a orientação
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, feedback_id) REFERENCES ai_feedback (tenant_id, id) ON DELETE SET NULL (feedback_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
CREATE INDEX ai_guidance_tenant ON ai_guidance (tenant_id, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_feedback', 'ai_guidance'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ai_feedback TO axion_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_guidance TO axion_app;
