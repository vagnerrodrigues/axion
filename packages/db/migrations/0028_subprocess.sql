-- Etapa que inicia outro processo e espera ele terminar. Ver docs/adr/027-subprocessos.md.
ALTER TABLE flow_jobs DROP CONSTRAINT flow_jobs_kind_check;
ALTER TABLE flow_jobs ADD CONSTRAINT flow_jobs_kind_check CHECK (kind IN ('action', 'timer', 'task', 'message', 'approval', 'call'));

-- Etapa que abriu este caso. A mesma etapa pode ter mais de um, se o primeiro foi cancelado e ela foi retomada.
ALTER TABLE flow_instances ADD COLUMN parent_job_id uuid;
ALTER TABLE flow_instances ADD FOREIGN KEY (tenant_id, parent_job_id) REFERENCES flow_jobs (tenant_id, id) ON DELETE SET NULL (parent_job_id);
CREATE INDEX flow_instances_parent ON flow_instances (tenant_id, parent_job_id, id DESC) WHERE parent_job_id IS NOT NULL;
