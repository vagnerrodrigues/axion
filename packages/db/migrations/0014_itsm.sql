-- ITSM: catálogo de serviços com formulário e aprovação, problemas ligados a incidentes,
-- mudanças com aprovação e janela, releases. Tudo por organização (RLS forçado).

-- Numeração por organização e por tipo (PRB-1, CHG-1, REL-1), no mesmo modelo dos chamados.
CREATE TABLE itsm_counters (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('problem', 'change', 'release')),
  last_number bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, kind)
);
ALTER TABLE itsm_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE itsm_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY itsm_counters_tenant ON itsm_counters USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON itsm_counters TO axion_app;

CREATE FUNCTION itsm_assign_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number IS NULL OR NEW.number = 0 THEN
    INSERT INTO itsm_counters AS c (tenant_id, kind, last_number) VALUES (NEW.tenant_id, TG_ARGV[0], 1)
      ON CONFLICT (tenant_id, kind) DO UPDATE SET last_number = c.last_number + 1
      RETURNING c.last_number INTO NEW.number;
  END IF;
  RETURN NEW;
END $$;

-- ---- Catálogo de serviços ---------------------------------------------------
-- fields: [{ key, label, type: text|textarea|number|date|select|checkbox, required, options[] }]
CREATE TABLE catalog_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description       text,
  category_id       uuid,
  default_priority  ticket_priority NOT NULL DEFAULT 'medium',
  default_team_id   uuid,
  fields            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fields) = 'array'),
  requires_approval boolean NOT NULL DEFAULT false,
  approver_id       uuid,
  status            record_status NOT NULL DEFAULT 'active',
  sort_order        int NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (NOT requires_approval OR approver_id IS NOT NULL),
  FOREIGN KEY (tenant_id, category_id) REFERENCES service_categories (tenant_id, id) ON DELETE SET NULL (category_id),
  FOREIGN KEY (tenant_id, default_team_id) REFERENCES teams (tenant_id, id) ON DELETE SET NULL (default_team_id),
  FOREIGN KEY (tenant_id, approver_id) REFERENCES memberships (tenant_id, identity_id)
);
CREATE TRIGGER catalog_items_updated_at BEFORE UPDATE ON catalog_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_items FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_items_tenant ON catalog_items USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON catalog_items TO axion_app;

-- Requisição = chamado do tipo service_request ligado ao item; respostas em custom_fields.
ALTER TABLE tickets ADD COLUMN catalog_item_id uuid,
  ADD COLUMN approval_status text NOT NULL DEFAULT 'none' CHECK (approval_status IN ('none', 'pending', 'approved', 'rejected')),
  ADD FOREIGN KEY (tenant_id, catalog_item_id) REFERENCES catalog_items (tenant_id, id) ON DELETE SET NULL (catalog_item_id);
CREATE INDEX tickets_catalog_item ON tickets (tenant_id, catalog_item_id) WHERE catalog_item_id IS NOT NULL;

CREATE TABLE ticket_approvals (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ticket_id   uuid NOT NULL,
  approver_id uuid NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  comment     text CHECK (length(comment) <= 2000),
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, ticket_id, approver_id),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, approver_id) REFERENCES memberships (tenant_id, identity_id)
);
CREATE INDEX ticket_approvals_pending ON ticket_approvals (tenant_id, approver_id) WHERE status = 'pending';
ALTER TABLE ticket_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_approvals_tenant ON ticket_approvals USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON ticket_approvals TO axion_app;
GRANT UPDATE (status, comment, decided_at) ON ticket_approvals TO axion_app;

-- ---- Problemas --------------------------------------------------------------
CREATE TABLE problems (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number      bigint NOT NULL DEFAULT 0 CHECK (number > 0),
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'known_error', 'resolved', 'closed')),
  priority    ticket_priority NOT NULL DEFAULT 'medium',
  owner_id    uuid,
  root_cause  text,
  workaround  text,
  resolved_at timestamptz,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  -- erro conhecido sem contorno documentado não ajuda a central
  CHECK (status <> 'known_error' OR length(coalesce(workaround, '')) > 0),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (owner_id)
);
CREATE TRIGGER problems_number BEFORE INSERT ON problems FOR EACH ROW EXECUTE FUNCTION itsm_assign_number('problem');
CREATE TRIGGER problems_updated_at BEFORE UPDATE ON problems FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE problems ENABLE ROW LEVEL SECURITY;
ALTER TABLE problems FORCE ROW LEVEL SECURITY;
CREATE POLICY problems_tenant ON problems USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON problems TO axion_app;

-- Incidentes (chamados) ligados ao problema.
CREATE TABLE problem_tickets (
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  problem_id uuid NOT NULL,
  ticket_id  uuid NOT NULL,
  linked_by  uuid,
  linked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, problem_id, ticket_id),
  FOREIGN KEY (tenant_id, problem_id) REFERENCES problems (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX problem_tickets_ticket ON problem_tickets (tenant_id, ticket_id);
ALTER TABLE problem_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY problem_tickets_tenant ON problem_tickets USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, DELETE ON problem_tickets TO axion_app;

-- ---- Releases ---------------------------------------------------------------
CREATE TABLE releases (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number       bigint NOT NULL DEFAULT 0 CHECK (number > 0),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  version      text CHECK (length(version) <= 60),
  description  text,
  status       text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'released', 'cancelled')),
  planned_date date,
  released_at  timestamptz,
  owner_id     uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (owner_id)
);
CREATE TRIGGER releases_number BEFORE INSERT ON releases FOR EACH ROW EXECUTE FUNCTION itsm_assign_number('release');
CREATE TRIGGER releases_updated_at BEFORE UPDATE ON releases FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE releases FORCE ROW LEVEL SECURITY;
CREATE POLICY releases_tenant ON releases USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON releases TO axion_app;

-- ---- Mudanças ---------------------------------------------------------------
CREATE TABLE changes (
  id                  uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  number              bigint NOT NULL DEFAULT 0 CHECK (number > 0),
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  description         text,
  type                text NOT NULL DEFAULT 'normal' CHECK (type IN ('standard', 'normal', 'emergency')),
  risk                text NOT NULL DEFAULT 'medium' CHECK (risk IN ('low', 'medium', 'high')),
  status              text NOT NULL DEFAULT 'draft' CHECK (status IN (
                        'draft', 'pending_approval', 'approved', 'rejected', 'scheduled', 'in_progress', 'completed', 'failed', 'cancelled')),
  owner_id            uuid,
  client_org_id       uuid,
  problem_id          uuid,
  release_id          uuid,
  planned_start       timestamptz,
  planned_end         timestamptz,
  actual_start        timestamptz,
  actual_end          timestamptz,
  implementation_plan text,
  rollback_plan       text,
  test_plan           text,
  closure_notes       text,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end > planned_start),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (owner_id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id) ON DELETE SET NULL (client_org_id),
  FOREIGN KEY (tenant_id, problem_id) REFERENCES problems (tenant_id, id) ON DELETE SET NULL (problem_id),
  FOREIGN KEY (tenant_id, release_id) REFERENCES releases (tenant_id, id) ON DELETE SET NULL (release_id)
);
CREATE INDEX changes_window ON changes (tenant_id, planned_start) WHERE status IN ('approved', 'scheduled', 'in_progress');
CREATE TRIGGER changes_number BEFORE INSERT ON changes FOR EACH ROW EXECUTE FUNCTION itsm_assign_number('change');
CREATE TRIGGER changes_updated_at BEFORE UPDATE ON changes FOR EACH ROW EXECUTE FUNCTION set_updated_at();
ALTER TABLE changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE changes FORCE ROW LEVEL SECURITY;
CREATE POLICY changes_tenant ON changes USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON changes TO axion_app;

CREATE TABLE change_approvals (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  change_id   uuid NOT NULL,
  approver_id uuid NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  comment     text CHECK (length(comment) <= 2000),
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, change_id, approver_id),
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, change_id) REFERENCES changes (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, approver_id) REFERENCES memberships (tenant_id, identity_id)
);
CREATE INDEX change_approvals_pending ON change_approvals (tenant_id, approver_id) WHERE status = 'pending';
ALTER TABLE change_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE change_approvals FORCE ROW LEVEL SECURITY;
CREATE POLICY change_approvals_tenant ON change_approvals USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
-- reenvio após rejeição apaga as decisões antigas (ficam na auditoria)
GRANT SELECT, INSERT, DELETE ON change_approvals TO axion_app;
GRANT UPDATE (status, comment, decided_at) ON change_approvals TO axion_app;
