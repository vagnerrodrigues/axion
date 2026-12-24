-- Processos com formulário: fluxos que começam por uma pessoa e vivem sem chamado. Ver docs/adr/022-processos-e-formularios.md.
-- O formulário fica no desenho (axion:config) e os dados do caso no estado da execução; aqui entram o tipo do fluxo e a identidade do caso.
ALTER TABLE flows ADD COLUMN kind text NOT NULL DEFAULT 'automation' CHECK (kind IN ('process', 'automation'));

ALTER TABLE itsm_counters DROP CONSTRAINT itsm_counters_kind_check;
ALTER TABLE itsm_counters ADD CONSTRAINT itsm_counters_kind_check CHECK (kind IN ('problem', 'change', 'release', 'process'));

ALTER TABLE flow_instances
  ADD COLUMN number bigint,                                     -- só casos de processo
  ADD COLUMN title  text CHECK (length(title) <= 300);
CREATE UNIQUE INDEX flow_instances_number ON flow_instances (tenant_id, number) WHERE number IS NOT NULL;
CREATE INDEX flow_instances_starter ON flow_instances (tenant_id, started_by, id DESC) WHERE started_by IS NOT NULL;
-- Quem participou de um caso pode vê-lo.
CREATE INDEX flow_jobs_instance_people ON flow_jobs (tenant_id, instance_id) WHERE kind = 'task';
CREATE TRIGGER flow_instances_number BEFORE INSERT ON flow_instances FOR EACH ROW
  WHEN (NEW.trigger_type = 'form.submitted') EXECUTE FUNCTION itsm_assign_number('process');
