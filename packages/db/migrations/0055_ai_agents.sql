-- Especialistas da IA: instruções que entram só quando o assunto bate. Não dão permissão nova.
-- Ver docs/adr/046-evolucao.md.
CREATE TABLE ai_agents (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  instructions text NOT NULL CHECK (length(instructions) BETWEEN 1 AND 1500),
  keywords     text[] NOT NULL CHECK (cardinality(keywords) BETWEEN 1 AND 20),
  modules      text[] NOT NULL CHECK (cardinality(modules) >= 1 AND modules <@ ARRAY['staff', 'portal', 'triage']),
  active       boolean NOT NULL DEFAULT true,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_agents FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_agents_tenant ON ai_agents USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_agents TO axion_app;
