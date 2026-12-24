-- Biblioteca de formulários e cadastros. Ver docs/adr/025-formularios-e-cadastros.md.
CREATE TABLE forms (
  id                uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  description       text CHECK (length(description) <= 2000),
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  draft             jsonb NOT NULL,                             -- FormSpec do pacote @axion/flow
  rev               integer NOT NULL DEFAULT 1,
  active_version_id uuid,
  last_number       bigint NOT NULL DEFAULT 0,                  -- numeração dos registros deste formulário
  created_by        uuid,
  updated_by        uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by),
  CHECK (status <> 'active' OR active_version_id IS NOT NULL)
);
CREATE INDEX forms_list ON forms (tenant_id, name) WHERE status <> 'archived';
-- Numerar um registro não conta como mexer no formulário.
CREATE TRIGGER forms_updated_at BEFORE UPDATE OF name, description, draft, status ON forms FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Versão publicada não muda: é o que cada registro e cada caso usou.
CREATE TABLE form_versions (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  form_id      uuid NOT NULL,
  version      integer NOT NULL CHECK (version > 0),
  spec         jsonb NOT NULL,
  published_by uuid,
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, form_id, version),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, published_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (published_by)
);
ALTER TABLE forms ADD FOREIGN KEY (tenant_id, active_version_id) REFERENCES form_versions (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE form_records (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  form_id      uuid NOT NULL,
  version_id   uuid NOT NULL,
  number       bigint NOT NULL,
  title        text NOT NULL CHECK (length(title) <= 300),
  data         jsonb NOT NULL,
  search       text NOT NULL DEFAULT '',                        -- tudo que dá para buscar, em minúsculas
  unique_value text CHECK (length(unique_value) <= 300),        -- valor do campo que não pode repetir
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  rev          integer NOT NULL DEFAULT 1,
  instance_id  uuid,                                            -- caso que criou o registro
  created_by   uuid,
  updated_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, form_id, number),
  FOREIGN KEY (tenant_id, form_id) REFERENCES forms (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, version_id) REFERENCES form_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES flow_instances (tenant_id, id) ON DELETE SET NULL (instance_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by)
);
CREATE INDEX form_records_list ON form_records (tenant_id, form_id, status, number DESC);
CREATE INDEX form_records_title ON form_records (tenant_id, form_id, lower(title));
CREATE UNIQUE INDEX form_records_unique ON form_records (tenant_id, form_id, unique_value) WHERE unique_value IS NOT NULL AND status = 'active';
-- Um processo que grava o mesmo cadastro duas vezes atualiza o registro que ele criou.
CREATE UNIQUE INDEX form_records_instance ON form_records (tenant_id, instance_id, form_id) WHERE instance_id IS NOT NULL;
CREATE TRIGGER form_records_updated_at BEFORE UPDATE OF data, status ON form_records FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Histórico do registro: só insere e lê.
CREATE TABLE form_record_events (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  record_id   uuid NOT NULL,
  event       text NOT NULL CHECK (event IN ('created', 'updated', 'archived', 'restored')),
  changes     jsonb NOT NULL DEFAULT '{}'::jsonb,               -- { campo: [antes, depois] }
  instance_id uuid,
  actor_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, record_id) REFERENCES form_records (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, instance_id) REFERENCES flow_instances (tenant_id, id) ON DELETE SET NULL (instance_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (actor_id)
);
CREATE INDEX form_record_events_record ON form_record_events (tenant_id, record_id, id DESC);

-- Formulário com aprovação roda num processo que o AXION desenha e mantém.
ALTER TABLE flows ADD COLUMN form_id uuid;
ALTER TABLE flows ADD FOREIGN KEY (tenant_id, form_id) REFERENCES forms (tenant_id, id) ON DELETE CASCADE;
CREATE UNIQUE INDEX flows_form ON flows (tenant_id, form_id) WHERE form_id IS NOT NULL;

-- Caso que propõe mudar um registro: um por vez.
ALTER TABLE flow_instances ADD COLUMN record_id uuid;
ALTER TABLE flow_instances ADD FOREIGN KEY (tenant_id, record_id) REFERENCES form_records (tenant_id, id) ON DELETE SET NULL (record_id);
CREATE UNIQUE INDEX flow_instances_record ON flow_instances (tenant_id, record_id) WHERE record_id IS NOT NULL AND status IN ('running', 'failed');

-- Arquivo de registro: pode vir do caso ou direto do cadastro.
ALTER TABLE flow_files ADD COLUMN record_id uuid;
ALTER TABLE flow_files ADD FOREIGN KEY (tenant_id, record_id) REFERENCES form_records (tenant_id, id) ON DELETE CASCADE;
CREATE INDEX flow_files_record ON flow_files (tenant_id, record_id) WHERE record_id IS NOT NULL;
DROP INDEX flow_files_orphan;
CREATE INDEX flow_files_orphan ON flow_files (created_at) WHERE instance_id IS NULL AND record_id IS NULL;
GRANT UPDATE (record_id) ON flow_files TO axion_app;
CREATE OR REPLACE FUNCTION flow_files_purge(p_limit integer) RETURNS TABLE (storage_key text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM flow_files f WHERE f.id IN (
    SELECT o.id FROM flow_files o WHERE o.instance_id IS NULL AND o.record_id IS NULL AND o.created_at < now() - interval '1 day' ORDER BY o.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING f.storage_key
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['forms', 'form_versions', 'form_records', 'form_record_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON forms, form_records TO axion_app;
GRANT SELECT, INSERT ON form_versions, form_record_events TO axion_app;
