-- Classificação do chamado: tipo cadastrável por organização. Ver docs/adr/033-classificacao-do-chamado.md.
-- Categoria, serviço e item já cabem em service_categories (parent_id): o chamado aponta para o nível mais específico.

CREATE TABLE ticket_types (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  description text CHECK (length(description) <= 300),
  base_type   ticket_type NOT NULL,           -- como o sistema trata (fluxos, IA e relatórios leem tickets.type)
  portal      boolean NOT NULL DEFAULT true,  -- o cliente pode escolher ao abrir
  status      record_status NOT NULL DEFAULT 'active',
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX ticket_types_name ON ticket_types (tenant_id, lower(name));
ALTER TABLE ticket_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_types FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_types_tenant ON ticket_types USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON ticket_types TO axion_app;

ALTER TABLE tickets ADD COLUMN type_id uuid,
  ADD FOREIGN KEY (tenant_id, type_id) REFERENCES ticket_types (tenant_id, id) ON DELETE SET NULL (type_id);
CREATE INDEX tickets_type_id ON tickets (tenant_id, type_id) WHERE type_id IS NOT NULL;

-- Toda organização começa com Problema e Requisição, no idioma dela. Depois muda como quiser.
CREATE FUNCTION tenant_default_ticket_types(p_tenant uuid, p_locale text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO ticket_types (tenant_id, name, base_type, sort_order) VALUES
    (p_tenant, CASE WHEN p_locale LIKE 'en%' THEN 'Problem' ELSE 'Problema' END, 'incident', 0),
    (p_tenant, CASE WHEN p_locale LIKE 'en%' THEN 'Request' WHEN p_locale LIKE 'es%' THEN 'Solicitud' ELSE 'Requisição' END, 'service_request', 1);
$$;
REVOKE ALL ON FUNCTION tenant_default_ticket_types(uuid, text) FROM PUBLIC;

CREATE FUNCTION tenants_ticket_types() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM tenant_default_ticket_types(NEW.id, NEW.default_locale::text);
  RETURN NULL;
END $$;
CREATE TRIGGER tenants_ticket_types AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_ticket_types();

SELECT tenant_default_ticket_types(id, default_locale::text) FROM tenants;

-- Chamados antigos ganham o nome novo sem contar como alteração (versão, fluxos e tempo por status não se mexem).
ALTER TABLE tickets DISABLE TRIGGER USER;
UPDATE tickets t SET type_id = k.id FROM ticket_types k WHERE k.tenant_id = t.tenant_id AND k.base_type = t.type;
ALTER TABLE tickets ENABLE TRIGGER USER;
