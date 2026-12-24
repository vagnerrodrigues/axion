-- AXION Flow persistido: definição, versões publicadas, execuções, etapas e fila. Ver docs/adr/014-flow-execucao.md.
-- O motor BPMN (packages/flow) é puro; aqui fica o estado dele e a fila que o faz andar.

-- ---------- Avisos dentro do produto (sino). O Flow é o primeiro a usar. ----------
CREATE TABLE notifications (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  identity_id  uuid NOT NULL,
  kind         text NOT NULL CHECK (length(kind) <= 60),       -- flow.notify | flow.task | flow.task_overdue | flow.failed
  title        text NOT NULL CHECK (length(title) <= 200),
  body         text CHECK (length(body) <= 2000),
  link         text CHECK (link ~ '^/[^/\\]' AND length(link) <= 300), -- só caminho interno do produto
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
CREATE INDEX notifications_inbox ON notifications (tenant_id, identity_id, created_at DESC);
CREATE INDEX notifications_unread ON notifications (tenant_id, identity_id) WHERE read_at IS NULL;

-- ---------- Destinos de webhook de saída: cadastrados por gestor, o fluxo só escolhe da lista ----------
CREATE TABLE webhook_endpoints (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  url            text NOT NULL CHECK (length(url) <= 2000),
  secret_sealed  text NOT NULL,                                -- AES-256-GCM com APP_ENCRYPTION_KEY
  enabled        boolean NOT NULL DEFAULT true,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);
CREATE TRIGGER webhook_endpoints_updated_at BEFORE UPDATE ON webhook_endpoints FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------- Definição ----------
CREATE TABLE flows (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  description        text CHECK (length(description) <= 2000),
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  draft_xml          text NOT NULL CHECK (length(draft_xml) <= 500000),
  -- Cópia do gatilho da versão ativa, para achar os fluxos de um evento sem abrir o XML.
  trigger_type       text,
  trigger_config     jsonb NOT NULL DEFAULT '{}'::jsonb,
  active_version_id  uuid,
  template_key       text,
  rev                integer NOT NULL DEFAULT 1,               -- trava otimista do rascunho
  created_by         uuid,
  updated_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by),
  FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (updated_by),
  CHECK (status <> 'active' OR (active_version_id IS NOT NULL AND trigger_type IS NOT NULL))
);
CREATE INDEX flows_trigger ON flows (tenant_id, trigger_type) WHERE status = 'active';
CREATE TRIGGER flows_updated_at BEFORE UPDATE ON flows FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Versão publicada não muda: a execução em andamento termina na versão em que começou.
CREATE TABLE flow_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  flow_id         uuid NOT NULL,
  version         integer NOT NULL CHECK (version > 0),
  xml             text NOT NULL,
  trigger_type    text NOT NULL,
  trigger_config  jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_by    uuid,
  published_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, flow_id, version),
  FOREIGN KEY (tenant_id, flow_id) REFERENCES flows (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, published_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (published_by)
);
ALTER TABLE flows ADD FOREIGN KEY (tenant_id, active_version_id) REFERENCES flow_versions (tenant_id, id);

-- ---------- Eventos: nascem na transação que mudou o chamado (caixa de saída) ----------
CREATE TABLE flow_events (
  id              uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  type            text NOT NULL,
  ticket_id       uuid NOT NULL,
  flow_id         uuid,                                        -- só para este fluxo (aviso de SLA)
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Mudança feita por um fluxo: de qual, e quantos fluxos em cadeia já houve (trava de laço).
  origin_flow_id  uuid,
  depth           smallint NOT NULL DEFAULT 0,
  dedupe_key      text,
  attempts        smallint NOT NULL DEFAULT 0,
  run_after       timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  error           text CHECK (length(error) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dedupe_key),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, flow_id) REFERENCES flows (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX flow_events_due ON flow_events (run_after) WHERE processed_at IS NULL;

-- ---------- Execução ----------
CREATE TABLE flow_instances (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  flow_id      uuid NOT NULL,
  version_id   uuid NOT NULL,
  ticket_id    uuid,
  event_id     uuid,
  trigger_type text NOT NULL,
  started_by   uuid,                                           -- pessoa, quando foi iniciado à mão
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  state        jsonb NOT NULL,                                 -- InstanceState do motor
  depth        smallint NOT NULL DEFAULT 0,
  error        text CHECK (length(error) <= 500),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, flow_id, event_id),                       -- o mesmo evento não inicia o fluxo duas vezes
  FOREIGN KEY (tenant_id, flow_id) REFERENCES flows (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, version_id) REFERENCES flow_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, started_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (started_by),
  CHECK ((status IN ('running', 'failed')) = (finished_at IS NULL))
);
CREATE INDEX flow_instances_flow ON flow_instances (tenant_id, flow_id, id DESC);
CREATE INDEX flow_instances_ticket ON flow_instances (tenant_id, ticket_id, id DESC);
CREATE INDEX flow_instances_open ON flow_instances (tenant_id, status, id DESC) WHERE status IN ('running', 'failed');
-- Um fluxo por vez em cada chamado: evento que chega com ele ainda em andamento não abre outro.
CREATE UNIQUE INDEX flow_instances_one_running ON flow_instances (tenant_id, flow_id, ticket_id) WHERE status = 'running';

-- Ponto de espera do motor (um por token): ação a executar, timer, tarefa de pessoa, mensagem ou aprovação da IA.
CREATE TABLE flow_jobs (
  id             uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  instance_id    uuid NOT NULL,
  ticket_id      uuid,
  token_id       text NOT NULL,
  node_id        text NOT NULL,
  node_name      text,
  kind           text NOT NULL CHECK (kind IN ('action', 'timer', 'task', 'message', 'approval')),
  task_type      text,
  status         text NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled')),
  -- queued: quando pode rodar. running: até quando a reserva vale. waiting: prazo da espera (null = sem prazo).
  run_after      timestamptz,
  attempts       smallint NOT NULL DEFAULT 0,
  message_name   text,
  -- Tarefa de pessoa: papel OU pessoa, opções de decisão e SLA da etapa.
  assignee_role  member_role,
  assignee_id    uuid,
  instructions   text,
  outcomes       jsonb,
  due_at         timestamptz,
  overdue_at     timestamptz,
  approval_id    uuid,
  output         jsonb,
  error          text CHECK (length(error) <= 500),
  completed_by   uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, instance_id, token_id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES flow_instances (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (assignee_id),
  FOREIGN KEY (tenant_id, completed_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (completed_by),
  FOREIGN KEY (tenant_id, approval_id) REFERENCES ai_approvals (tenant_id, id) ON DELETE SET NULL (approval_id),
  CHECK ((status IN ('done', 'cancelled')) = (finished_at IS NOT NULL))
);
CREATE INDEX flow_jobs_due ON flow_jobs (run_after) WHERE status IN ('queued', 'running', 'waiting') AND run_after IS NOT NULL;
CREATE INDEX flow_jobs_overdue ON flow_jobs (due_at) WHERE status = 'waiting' AND due_at IS NOT NULL AND overdue_at IS NULL;
CREATE INDEX flow_jobs_tasks ON flow_jobs (tenant_id, created_at DESC) WHERE kind = 'task' AND status = 'waiting';
CREATE INDEX flow_jobs_waiting_ticket ON flow_jobs (tenant_id, ticket_id) WHERE kind = 'message' AND status = 'waiting';
CREATE INDEX flow_jobs_approval ON flow_jobs (tenant_id, approval_id) WHERE approval_id IS NOT NULL;

-- Histórico da execução: só insere e lê.
CREATE TABLE flow_steps (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  seq          bigint GENERATED ALWAYS AS IDENTITY,            -- ordem exata dentro do mesmo milissegundo
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  instance_id  uuid NOT NULL,
  node_id      text,
  node_name    text,
  node_type    text,
  event        text NOT NULL CHECK (event IN ('entered', 'completed', 'failed', 'retried', 'overdue', 'cancelled')),
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_id     uuid,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, instance_id) REFERENCES flow_instances (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (actor_id)
);
CREATE INDEX flow_steps_instance ON flow_steps (tenant_id, instance_id, seq);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notifications', 'webhook_endpoints', 'flows', 'flow_versions', 'flow_events', 'flow_instances', 'flow_jobs', 'flow_steps'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON notifications TO axion_app;
GRANT UPDATE (read_at) ON notifications TO axion_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON webhook_endpoints TO axion_app;
GRANT SELECT, INSERT, UPDATE ON flows, flow_events, flow_instances, flow_jobs TO axion_app;
GRANT SELECT, INSERT ON flow_versions, flow_steps TO axion_app;

-- ---------- Captura de eventos do Desk ----------
-- Gatilho no banco cobre todo caminho de escrita (tela, portal, catálogo, IA, fluxo) sem depender de quem chama.
-- Organização sem fluxo ativo não gera linha nenhuma.
CREATE FUNCTION flow_emit(p_tenant uuid, p_type text, p_ticket uuid, p_payload jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM flows f WHERE f.tenant_id = p_tenant AND f.status = 'active' AND f.trigger_type = p_type)
     AND NOT EXISTS (SELECT 1 FROM flow_jobs j WHERE j.tenant_id = p_tenant AND j.ticket_id = p_ticket AND j.kind = 'message' AND j.status = 'waiting')
  THEN RETURN; END IF;
  INSERT INTO flow_events (tenant_id, type, ticket_id, payload, origin_flow_id, depth)
  VALUES (p_tenant, p_type, p_ticket, p_payload,
          nullif(current_setting('app.flow_id', true), '')::uuid,
          coalesce(nullif(current_setting('app.flow_depth', true), '')::smallint, 0));
END $$;

CREATE FUNCTION tickets_flow_events() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE changed jsonb := '{}'::jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM flow_emit(NEW.tenant_id, 'ticket.created', NEW.id, '{}'::jsonb);
    RETURN NULL;
  END IF;
  IF NEW.status <> OLD.status THEN
    PERFORM flow_emit(NEW.tenant_id, 'ticket.status_changed', NEW.id, jsonb_build_object('from', OLD.status, 'to', NEW.status));
  END IF;
  IF NEW.priority <> OLD.priority THEN changed := changed || jsonb_build_object('priority', jsonb_build_object('from', OLD.priority, 'to', NEW.priority)); END IF;
  IF NEW.type <> OLD.type THEN changed := changed || jsonb_build_object('type', jsonb_build_object('from', OLD.type, 'to', NEW.type)); END IF;
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN changed := changed || jsonb_build_object('assigneeId', jsonb_build_object('from', OLD.assignee_id, 'to', NEW.assignee_id)); END IF;
  IF NEW.team_id IS DISTINCT FROM OLD.team_id THEN changed := changed || jsonb_build_object('teamId', jsonb_build_object('from', OLD.team_id, 'to', NEW.team_id)); END IF;
  IF NEW.category_id IS DISTINCT FROM OLD.category_id THEN changed := changed || jsonb_build_object('categoryId', jsonb_build_object('from', OLD.category_id, 'to', NEW.category_id)); END IF;
  IF changed <> '{}'::jsonb THEN
    PERFORM flow_emit(NEW.tenant_id, 'ticket.updated', NEW.id, jsonb_build_object('changes', changed));
  END IF;
  -- Estouro antigo (fila que ficou sem ninguém marcar) é registrado no chamado, mas não dispara fluxo.
  IF NEW.resolution_breached AND NOT OLD.resolution_breached AND NEW.resolution_due_at > now() - interval '1 day' THEN
    PERFORM flow_emit(NEW.tenant_id, 'sla.breached', NEW.id, jsonb_build_object('kind', 'resolution', 'dueAt', NEW.resolution_due_at));
  END IF;
  IF NEW.first_response_breached AND NOT OLD.first_response_breached AND NEW.first_response_due_at > now() - interval '1 day' THEN
    PERFORM flow_emit(NEW.tenant_id, 'sla.breached', NEW.id, jsonb_build_object('kind', 'first_response', 'dueAt', NEW.first_response_due_at));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tickets_flow_events AFTER INSERT OR UPDATE ON tickets FOR EACH ROW EXECUTE FUNCTION tickets_flow_events();

CREATE FUNCTION ticket_messages_flow_events() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE who text;
BEGIN
  -- No portal o cliente grava como 'user': cliente é quem abriu ou a pessoa ligada ao chamado.
  SELECT CASE
    WHEN NEW.author_type = 'contact' OR (NEW.author_type = 'user' AND NEW.author_id IN (t.requester_identity_id, c.identity_id)) THEN 'customer'
    WHEN NEW.author_type = 'user' THEN 'staff' ELSE 'system' END
    INTO who
    FROM tickets t LEFT JOIN client_contacts c ON c.tenant_id = t.tenant_id AND c.id = t.contact_id
   WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.ticket_id;
  PERFORM flow_emit(NEW.tenant_id, 'ticket.message_added', NEW.ticket_id,
    jsonb_build_object('messageId', NEW.id, 'visibility', NEW.visibility, 'from', coalesce(who, 'system')));
  RETURN NULL;
END $$;
CREATE TRIGGER ticket_messages_flow_events AFTER INSERT ON ticket_messages FOR EACH ROW EXECUTE FUNCTION ticket_messages_flow_events();

-- Decisão sobre a proposta da IA devolve o andamento ao fluxo, seja qual for a tela em que foi tomada.
CREATE FUNCTION ai_approvals_flow_resume() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE flow_jobs SET status = 'queued', run_after = now(), attempts = 0,
    output = jsonb_build_object('decision', NEW.status, 'by', NEW.decided_by, 'reason', NEW.reason)
   WHERE tenant_id = NEW.tenant_id AND approval_id = NEW.id AND kind = 'approval' AND status = 'waiting';
  RETURN NULL;
END $$;
CREATE TRIGGER ai_approvals_flow_resume AFTER UPDATE OF status ON ai_approvals FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status <> 'pending') EXECUTE FUNCTION ai_approvals_flow_resume();

-- Marcar estouro não é edição de ninguém: não muda versão nem "atualizado em" (quem está com o chamado
-- aberto não recebe conflito).
CREATE OR REPLACE FUNCTION tickets_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('app.sla_sweep', true) = 'on' THEN RETURN NEW; END IF;
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

-- ---------- Fila: únicas passagens entre organizações. Devolvem só ids; o trabalho roda depois com RLS. ----------
CREATE FUNCTION flow_events_claim(p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid, attempts smallint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH c AS (
    UPDATE flow_events e SET attempts = e.attempts + 1, run_after = now() + interval '2 minutes'
     WHERE e.id IN (
       SELECT q.id FROM flow_events q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
        WHERE q.processed_at IS NULL AND q.run_after <= now()
        ORDER BY q.run_after, q.id LIMIT least(greatest(p_limit, 1), 50) FOR UPDATE OF q SKIP LOCKED)
    RETURNING e.id, e.tenant_id, e.attempts)
  SELECT c.id, c.tenant_id, c.attempts FROM c ORDER BY c.id
$$;

CREATE FUNCTION flow_jobs_claim(p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid, attempts smallint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE flow_jobs j SET status = 'running', attempts = j.attempts + 1, run_after = now() + interval '5 minutes'
   WHERE j.id IN (
     SELECT q.id FROM flow_jobs q
       JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
       JOIN flow_instances i ON i.tenant_id = q.tenant_id AND i.id = q.instance_id AND i.status = 'running'
      WHERE q.status IN ('queued', 'running', 'waiting') AND q.run_after <= now()
      ORDER BY q.run_after LIMIT least(greatest(p_limit, 1), 50) FOR UPDATE OF q SKIP LOCKED)
  RETURNING j.id, j.tenant_id, j.attempts
$$;

-- Etapa de pessoa que passou do SLA: marca uma vez e devolve para avisar.
CREATE FUNCTION flow_tasks_overdue(p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE flow_jobs j SET overdue_at = now()
   WHERE j.id IN (
     SELECT q.id FROM flow_jobs q
       JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
       JOIN flow_instances i ON i.tenant_id = q.tenant_id AND i.id = q.instance_id AND i.status = 'running'
      WHERE q.status = 'waiting' AND q.due_at <= now() AND q.overdue_at IS NULL
      ORDER BY q.due_at LIMIT least(greatest(p_limit, 1), 100) FOR UPDATE OF q SKIP LOCKED)
  RETURNING j.id, j.tenant_id
$$;

-- Relógio de SLA: marca estouros (o que até aqui nada fazia), registra na auditoria e cria os avisos "vai estourar".
CREATE FUNCTION flow_sla_sweep(p_limit integer DEFAULT 500) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  PERFORM set_config('app.sla_sweep', 'on', true), set_config('app.flow_id', '', true), set_config('app.flow_depth', '', true);
  WITH due AS (
    SELECT q.id, coalesce(q.first_responded_at IS NULL AND q.first_response_due_at < now() AND NOT q.first_response_breached, false) AS fr,
           coalesce(q.resolution_due_at < now() AND NOT q.resolution_breached, false) AS rs
      FROM tickets q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
     WHERE q.status IN ('new', 'open')
       AND ((q.first_responded_at IS NULL AND q.first_response_due_at < now() AND NOT q.first_response_breached)
         OR (q.resolution_due_at < now() AND NOT q.resolution_breached))
     LIMIT p_limit FOR UPDATE OF q SKIP LOCKED
  ), upd AS (
    UPDATE tickets k SET first_response_breached = k.first_response_breached OR due.fr, resolution_breached = k.resolution_breached OR due.rs
      FROM due WHERE k.id = due.id
    RETURNING k.tenant_id, k.id, due.fr, due.rs, k.first_response_due_at, k.resolution_due_at
  )
  INSERT INTO audit_events (tenant_id, actor_type, action, target_type, target_id, metadata)
  SELECT u.tenant_id, 'system', 'ticket.sla_breached', 'ticket', u.id::text, jsonb_build_object('kind', x.kind, 'dueAt', x.due)
    FROM upd u CROSS JOIN LATERAL (VALUES ('first_response', u.fr, u.first_response_due_at), ('resolution', u.rs, u.resolution_due_at)) AS x(kind, hit, due)
   WHERE x.hit;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('app.sla_sweep', '', true);

  INSERT INTO flow_events (tenant_id, type, ticket_id, flow_id, payload, dedupe_key)
  SELECT f.tenant_id, 'sla.warning', k.id, f.id, jsonb_build_object('kind', d.kind, 'dueAt', d.due),
         concat_ws(':', 'sla', f.id, k.id, d.kind, extract(epoch FROM d.due)::bigint)
    FROM flows f JOIN tenants t ON t.id = f.tenant_id AND t.status = 'active'
    JOIN tickets k ON k.tenant_id = f.tenant_id AND k.status IN ('new', 'open')
    CROSS JOIN LATERAL (SELECT CASE WHEN f.trigger_config->>'kind' = 'first_response' THEN 'first_response' ELSE 'resolution' END AS kind,
      CASE WHEN f.trigger_config->>'kind' = 'first_response'
        THEN CASE WHEN k.first_responded_at IS NULL THEN k.first_response_due_at END ELSE k.resolution_due_at END AS due) d
   WHERE f.status = 'active' AND f.trigger_type = 'sla.warning'
     AND d.due > now() AND d.due <= now() + make_interval(mins => (f.trigger_config->>'minutesBefore')::int)
  ON CONFLICT (tenant_id, dedupe_key) DO NOTHING;

  DELETE FROM flow_events WHERE processed_at < now() - interval '30 days';
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION flow_events_claim(integer), flow_jobs_claim(integer), flow_tasks_overdue(integer), flow_sla_sweep(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION flow_events_claim(integer), flow_jobs_claim(integer), flow_tasks_overdue(integer), flow_sla_sweep(integer) TO axion_app;
