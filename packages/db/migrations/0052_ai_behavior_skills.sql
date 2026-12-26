-- Personalidade, instruções e habilidades da IA por organização. Ver docs/adr/043.

-- Como a IA responde. scope: global, um módulo (staff, portal, triage) ou um tipo de atendimento (type:incident).
CREATE TABLE ai_behavior (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  scope       text NOT NULL CHECK (scope IN ('global', 'staff', 'portal', 'triage', 'type:incident', 'type:service_request', 'type:question', 'type:problem', 'type:change')),
  settings    jsonb NOT NULL,
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, scope),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by)
);

-- Ajuste por habilidade. Sem linha = ligada, sem instrução extra. Só restringe: não dá permissão que o papel não tem.
CREATE TABLE ai_skill_settings (
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  skill         text NOT NULL,
  enabled       boolean NOT NULL DEFAULT true,
  managers_only boolean NOT NULL DEFAULT false,
  instructions  text NOT NULL DEFAULT '' CHECK (length(instructions) <= 600),
  updated_by    uuid,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, skill),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by)
);

-- Histórico das duas coisas acima, só de acréscimo. published = false é rascunho (testável, ainda não vale).
CREATE TABLE ai_config_versions (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('behavior', 'skill')),
  key         text NOT NULL,
  version     integer NOT NULL,
  data        jsonb NOT NULL,
  published   boolean NOT NULL,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, key, version),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_behavior', 'ai_skill_settings', 'ai_config_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON ai_behavior, ai_skill_settings TO axion_app;
GRANT SELECT, INSERT ON ai_config_versions TO axion_app;
