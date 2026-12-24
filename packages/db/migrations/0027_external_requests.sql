-- Processo iniciado por quem é de fora: portal do cliente ou link público, com acompanhamento. Ver docs/adr/026-inicio-por-portal-e-link.md.
CREATE TABLE flow_access (
  flow_id      uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  portal       boolean NOT NULL DEFAULT false,
  link         boolean NOT NULL DEFAULT false,
  link_key     text NOT NULL UNIQUE CHECK (length(link_key) BETWEEN 20 AND 64), -- vai no endereço que a organização divulga
  show_steps   boolean NOT NULL DEFAULT false,                -- mostra ao cliente o nome das etapas
  message      text CHECK (length(message) <= 500),           -- recado depois do envio
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, flow_id),
  FOREIGN KEY (tenant_id, flow_id) REFERENCES flows (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by)
);
ALTER TABLE flow_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_access FORCE ROW LEVEL SECURITY;
CREATE POLICY flow_access_tenant ON flow_access USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON flow_access TO axion_app;

-- Quem pediu, quando não é da equipe: o nome fica no caso, como foi informado.
ALTER TABLE flow_instances
  ADD COLUMN origin            text NOT NULL DEFAULT 'team' CHECK (origin IN ('team', 'portal', 'link')),
  ADD COLUMN requester_name    text CHECK (length(requester_name) <= 160),
  ADD COLUMN requester_email   text CHECK (length(requester_email) <= 320),
  ADD COLUMN requester_company text CHECK (length(requester_company) <= 200),
  ADD COLUMN track_hash        text UNIQUE,                    -- só o hash: o endereço de acompanhamento é a credencial
  ADD CHECK (track_hash IS NULL OR origin = 'link');
CREATE INDEX flow_instances_link ON flow_instances (tenant_id, flow_id, started_at) WHERE origin = 'link';

-- Tarefa que espera uma resposta de quem pediu.
ALTER TABLE flow_jobs ADD COLUMN external boolean NOT NULL DEFAULT false;

-- Arquivo enviado sem conta só vale no processo em que foi enviado.
ALTER TABLE flow_files ADD COLUMN flow_id uuid;
ALTER TABLE flow_files ADD FOREIGN KEY (tenant_id, flow_id) REFERENCES flows (tenant_id, id) ON DELETE CASCADE;
CREATE INDEX flow_files_public ON flow_files (tenant_id, created_at) WHERE flow_id IS NOT NULL;

-- Únicas passagens sem sessão: do segredo do endereço para a organização. Devolvem só ids; o resto roda com RLS.
CREATE FUNCTION flow_link_resolve(p_key text) RETURNS TABLE (tenant_id uuid, flow_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT a.tenant_id, a.flow_id FROM flow_access a JOIN tenants t ON t.id = a.tenant_id AND t.status = 'active'
   WHERE a.link_key = p_key AND a.link
$$;
-- Vale até 90 dias depois do fim do caso.
CREATE FUNCTION flow_track_resolve(p_hash text) RETURNS TABLE (tenant_id uuid, instance_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.tenant_id, i.id FROM flow_instances i JOIN tenants t ON t.id = i.tenant_id AND t.status = 'active'
   WHERE i.track_hash = p_hash AND (i.finished_at IS NULL OR i.finished_at > now() - interval '90 days')
$$;
REVOKE ALL ON FUNCTION flow_link_resolve(text), flow_track_resolve(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION flow_link_resolve(text), flow_track_resolve(text) TO axion_app;
