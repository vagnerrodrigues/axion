-- AXION · fundação multi-tenant
-- Regra: toda tabela com tenant_id tem RLS ENABLED + FORCED e política por app.tenant_id.
-- O teste test/rls-guard.test.ts falha se alguma tabela nova quebrar essa regra.

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'axion_app') THEN
    CREATE ROLE axion_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO axion_app;

-- Helpers de contexto (definidos por transação via set_config(..., true))
CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE OR REPLACE FUNCTION app_identity_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.identity_id', true), '')::uuid $$;

CREATE TYPE locale_code AS ENUM ('pt-BR', 'en', 'es');
CREATE TYPE member_role AS ENUM ('admin', 'manager', 'coordinator', 'technician', 'requester');
CREATE TYPE actor_type AS ENUM ('user', 'agent', 'system');

-- Identidades são globais: uma pessoa pode pertencer a vários tenants.
CREATE TABLE identities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  name          text NOT NULL,
  password_hash text,
  locale        locale_code NOT NULL DEFAULT 'pt-BR',
  timezone      text NOT NULL DEFAULT 'America/Sao_Paulo',
  mfa_secret    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenants (
  id             uuid PRIMARY KEY,
  name           text NOT NULL,
  slug           text NOT NULL UNIQUE,
  default_locale locale_code NOT NULL DEFAULT 'pt-BR',
  timezone       text NOT NULL DEFAULT 'America/Sao_Paulo',
  currency       char(3) NOT NULL DEFAULT 'BRL',
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  identity_id uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  role        member_role NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, identity_id)
);

-- Sessões: token opaco, só o hash é guardado.
CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL UNIQUE,
  identity_id uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  tenant_id   uuid REFERENCES tenants(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Primeira entidade de negócio: clientes atendidos pelo prestador.
CREATE TABLE client_orgs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       text NOT NULL,
  domain     citext,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, domain)
);

-- Auditoria append-only para pessoas, agentes de IA e sistema.
CREATE TABLE audit_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_type  actor_type NOT NULL,
  actor_id    uuid,
  action      text NOT NULL,
  target_type text,
  target_id   text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_tenant_created ON audit_events (tenant_id, created_at DESC);

CREATE FUNCTION audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END $$;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();

-- RLS
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_access ON tenants
  USING (id = app_tenant_id()
         OR id IN (SELECT m.tenant_id FROM memberships m WHERE m.identity_id = app_identity_id()))
  WITH CHECK (id = app_tenant_id());

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY memberships_access ON memberships
  USING (tenant_id = app_tenant_id() OR identity_id = app_identity_id())
  WITH CHECK (tenant_id = app_tenant_id());

ALTER TABLE client_orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_orgs FORCE ROW LEVEL SECURITY;
CREATE POLICY client_orgs_tenant ON client_orgs
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_events_tenant ON audit_events
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());

-- Permissões do papel de runtime
GRANT SELECT, INSERT, UPDATE ON identities, tenants, sessions TO axion_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships, client_orgs TO axion_app;
GRANT SELECT, INSERT ON audit_events TO axion_app;
