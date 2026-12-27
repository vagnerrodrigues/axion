-- Indicadores: painéis montados pela equipe, com quem pode ver e qual abre por padrão em cada papel.
-- Ver docs/adr/050-indicadores.md.
CREATE TABLE dashboards (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  owner_id    uuid NOT NULL,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 240),
  visibility  text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'shared', 'org')),
  widgets     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(widgets) = 'array'),
  filters     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
CREATE TRIGGER dashboards_updated_at BEFORE UPDATE ON dashboards FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Compartilhamento: cada linha libera o painel para uma equipe OU um papel.
CREATE TABLE dashboard_shares (
  tenant_id    uuid NOT NULL,
  dashboard_id uuid NOT NULL,
  team_id      uuid,
  role         member_role,
  CHECK (num_nonnulls(team_id, role) = 1),
  UNIQUE NULLS NOT DISTINCT (tenant_id, dashboard_id, team_id, role),
  FOREIGN KEY (tenant_id, dashboard_id) REFERENCES dashboards (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams (tenant_id, id) ON DELETE CASCADE
);

-- Um painel padrão por papel em cada organização.
CREATE TABLE dashboard_role_defaults (
  tenant_id    uuid NOT NULL,
  role         member_role NOT NULL,
  dashboard_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, role),
  FOREIGN KEY (tenant_id, dashboard_id) REFERENCES dashboards (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['dashboards', 'dashboard_shares', 'dashboard_role_defaults'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO axion_app', t);
  END LOOP;
END $$;
