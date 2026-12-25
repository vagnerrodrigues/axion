-- Raias com responsável, equipe como dona de tarefa, repasse e arquivos nos formulários. Ver docs/adr/023-raias-aprovacoes-e-tarefas.md.
ALTER TABLE flow_jobs ADD COLUMN assignee_team_id uuid;
ALTER TABLE flow_jobs ADD FOREIGN KEY (tenant_id, assignee_team_id) REFERENCES teams (tenant_id, id) ON DELETE SET NULL (assignee_team_id);
CREATE INDEX flow_jobs_team ON flow_jobs (tenant_id, assignee_team_id) WHERE assignee_team_id IS NOT NULL AND status = 'waiting';
CREATE INDEX flow_jobs_completed_by ON flow_jobs (tenant_id, completed_by, finished_at DESC) WHERE kind = 'task' AND status = 'done';

ALTER TABLE flow_steps DROP CONSTRAINT flow_steps_event_check;
ALTER TABLE flow_steps ADD CONSTRAINT flow_steps_event_check CHECK (event IN ('entered', 'completed', 'failed', 'retried', 'overdue', 'cancelled', 'reassigned'));

-- Arquivo de formulário: sobe antes do envio e só passa a ser do caso quando o formulário é aceito.
CREATE TABLE flow_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  instance_id  uuid,
  file_name    text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 300),
  content_type text NOT NULL CHECK (length(content_type) <= 200),
  size_bytes   bigint NOT NULL CHECK (size_bytes > 0),
  storage_key  text NOT NULL,
  sha256       char(64) NOT NULL,
  uploaded_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES flow_instances (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (uploaded_by)
);
CREATE INDEX flow_files_instance ON flow_files (tenant_id, instance_id) WHERE instance_id IS NOT NULL;
CREATE INDEX flow_files_orphan ON flow_files (created_at) WHERE instance_id IS NULL;
ALTER TABLE flow_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_files FORCE ROW LEVEL SECURITY;
CREATE POLICY flow_files_tenant ON flow_files USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON flow_files TO axion_app;
GRANT UPDATE (instance_id) ON flow_files TO axion_app;

-- Enviado e nunca usado: some do banco depois de um dia e devolve a chave para apagar do disco.
CREATE FUNCTION flow_files_purge(p_limit integer) RETURNS TABLE (storage_key text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM flow_files f WHERE f.id IN (
    SELECT o.id FROM flow_files o WHERE o.instance_id IS NULL AND o.created_at < now() - interval '1 day' ORDER BY o.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING f.storage_key
$$;
REVOKE ALL ON FUNCTION flow_files_purge(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION flow_files_purge(integer) TO axion_app;
