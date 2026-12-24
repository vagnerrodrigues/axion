-- Tempo em cada status do chamado. Ver docs/adr/031-tempo-por-status.md.
-- Cada linha é um trecho: o chamado ficou neste status, com esta equipe e este responsável, de entered_at a left_at.
-- Só o gatilho escreve; a aplicação lê. Numeração: 0030 a 0039 ficam para a IA própria.

CREATE TABLE ticket_status_spans (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL,
  ticket_id   uuid NOT NULL,
  status      ticket_status NOT NULL,
  team_id     uuid,
  assignee_id uuid,
  entered_at  timestamptz NOT NULL,
  left_at     timestamptz,                    -- null = trecho atual
  is_entry    boolean NOT NULL DEFAULT true,  -- false = mesmo status, só trocou equipe ou responsável
  estimated   boolean NOT NULL DEFAULT false, -- reconstruído do histórico antigo sem horário exato
  CHECK (left_at IS NULL OR left_at >= entered_at),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, team_id) REFERENCES teams (tenant_id, id) ON DELETE SET NULL (team_id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (assignee_id)
);
CREATE UNIQUE INDEX ticket_status_spans_current ON ticket_status_spans (tenant_id, ticket_id) WHERE left_at IS NULL;
CREATE INDEX ticket_status_spans_ticket ON ticket_status_spans (tenant_id, ticket_id, entered_at);
CREATE INDEX ticket_status_spans_period ON ticket_status_spans (tenant_id, entered_at, left_at);
CREATE INDEX ticket_status_spans_team ON ticket_status_spans (tenant_id, team_id) WHERE team_id IS NOT NULL;
CREATE INDEX ticket_status_spans_assignee ON ticket_status_spans (tenant_id, assignee_id) WHERE assignee_id IS NOT NULL;
ALTER TABLE ticket_status_spans ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_status_spans FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_status_spans_tenant ON ticket_status_spans USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT ON ticket_status_spans TO axion_app;

-- Fecha o trecho atual e abre o próximo. O horário nunca anda para trás.
CREATE FUNCTION ticket_span_open(p_ticket tickets, p_status ticket_status, p_at timestamptz, p_entry boolean, p_estimated boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_at timestamptz := p_at;
BEGIN
  SELECT greatest(p_at, s.entered_at) INTO v_at FROM ticket_status_spans s
   WHERE s.tenant_id = p_ticket.tenant_id AND s.ticket_id = p_ticket.id AND s.left_at IS NULL;
  v_at := coalesce(v_at, p_at);
  UPDATE ticket_status_spans SET left_at = v_at WHERE tenant_id = p_ticket.tenant_id AND ticket_id = p_ticket.id AND left_at IS NULL;
  INSERT INTO ticket_status_spans (tenant_id, ticket_id, status, team_id, assignee_id, entered_at, is_entry, estimated)
  VALUES (p_ticket.tenant_id, p_ticket.id, p_status, p_ticket.team_id, p_ticket.assignee_id, v_at, p_entry, p_estimated);
END $$;
REVOKE ALL ON FUNCTION ticket_span_open(tickets, ticket_status, timestamptz, boolean, boolean) FROM PUBLIC;

CREATE FUNCTION tickets_status_spans() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- No expurgo da organização a cascata ainda mexe em chamados que já vão sumir.
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = NEW.tenant_id) THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM ticket_span_open(NEW, NEW.status, NEW.created_at, true, false);
  ELSIF (NEW.status, NEW.team_id, NEW.assignee_id) IS DISTINCT FROM (OLD.status, OLD.team_id, OLD.assignee_id) THEN
    PERFORM ticket_span_open(NEW, NEW.status, clock_timestamp(), NEW.status <> OLD.status, false);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tickets_status_spans AFTER INSERT OR UPDATE OF status, team_id, assignee_id ON tickets
  FOR EACH ROW EXECUTE FUNCTION tickets_status_spans();

-- Passos que faltam entre dois status, com o melhor horário disponível no próprio chamado. A auditoria antiga não
-- registrava as mudanças automáticas (assumir, primeira resposta, resposta do cliente, aprovação recusada).
CREATE FUNCTION ticket_span_infer(p_ticket tickets, p_from ticket_status, p_to ticket_status, p_after timestamptz, p_before timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_at timestamptz; v_from ticket_status := p_from;
BEGIN
  IF v_from = 'new' AND p_to <> 'new' THEN
    SELECT min(x.at) INTO v_at FROM (
      SELECT p_ticket.first_responded_at AS at
      UNION ALL
      SELECT a.created_at FROM audit_events a
       WHERE a.tenant_id = p_ticket.tenant_id AND a.target_type = 'ticket' AND a.target_id = p_ticket.id::text
         AND a.action = 'ticket.updated' AND a.metadata #>> '{changes,assigneeId,to}' IS NOT NULL
    ) x WHERE x.at >= p_after AND x.at <= p_before;
    IF v_at IS NOT NULL THEN PERFORM ticket_span_open(p_ticket, 'open', v_at, true, false); v_from := 'open'; END IF;
  END IF;
  IF v_from = p_to THEN RETURN; END IF;
  v_at := NULL;
  IF p_to = 'open' THEN
    SELECT min(a.created_at) INTO v_at FROM audit_events a
     WHERE a.tenant_id = p_ticket.tenant_id AND a.target_type = 'ticket' AND a.target_id = p_ticket.id::text
       AND a.action = 'ticket.message_added' AND a.metadata ->> 'via' = 'portal' AND a.created_at > p_after AND a.created_at <= p_before;
  ELSIF p_to = 'cancelled' THEN
    SELECT min(a.created_at) INTO v_at FROM audit_events a
     WHERE a.tenant_id = p_ticket.tenant_id AND a.target_type = 'ticket' AND a.target_id = p_ticket.id::text
       AND a.action = 'ticket.approval_rejected' AND a.created_at >= p_after;
  ELSIF p_to IN ('resolved', 'closed') AND p_ticket.resolved_at >= p_after AND p_ticket.resolved_at <= p_before THEN
    IF p_to = 'closed' AND v_from <> 'resolved' AND p_ticket.closed_at > p_ticket.resolved_at THEN
      PERFORM ticket_span_open(p_ticket, 'resolved', p_ticket.resolved_at, true, false);
    END IF;
    v_at := CASE WHEN p_to = 'closed' THEN coalesce(p_ticket.closed_at, p_ticket.resolved_at) ELSE p_ticket.resolved_at END;
  ELSIF p_to = 'closed' AND p_ticket.closed_at >= p_after THEN
    v_at := p_ticket.closed_at;
  ELSIF p_to IN ('pending_customer', 'pending_vendor', 'on_hold') THEN
    v_at := p_ticket.sla_paused_at;
  END IF;
  PERFORM ticket_span_open(p_ticket, p_to, least(coalesce(v_at, p_before), now()), true, v_at IS NULL);
END $$;
REVOKE ALL ON FUNCTION ticket_span_infer(tickets, ticket_status, ticket_status, timestamptz, timestamptz) FROM PUBLIC;

-- Refaz os trechos de um chamado a partir da auditoria. Equipe e responsável são os atuais: o passado deles não é reconstruído.
CREATE FUNCTION ticket_spans_rebuild(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t tickets; ev record; cur ticket_status; at timestamptz;
BEGIN
  SELECT * INTO t FROM tickets WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  DELETE FROM ticket_status_spans WHERE tenant_id = t.tenant_id AND ticket_id = t.id;
  -- Aberto já com responsável nasce em atendimento.
  cur := CASE WHEN t.assignee_id IS NOT NULL AND EXISTS (SELECT 1 FROM audit_events a WHERE a.tenant_id = t.tenant_id AND a.target_type = 'ticket'
                AND a.target_id = t.id::text AND a.action = 'ticket.created')
              AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.tenant_id = t.tenant_id AND a.target_type = 'ticket'
                AND a.target_id = t.id::text AND a.metadata #> '{changes,assigneeId}' IS NOT NULL) AND t.status <> 'new' THEN 'open' ELSE 'new' END;
  at := t.created_at;
  PERFORM ticket_span_open(t, cur, at, true, false);
  FOR ev IN
    SELECT a.created_at, (a.metadata #>> '{changes,status,from}')::ticket_status AS f, (a.metadata #>> '{changes,status,to}')::ticket_status AS s
      FROM audit_events a
     WHERE a.tenant_id = t.tenant_id AND a.target_type = 'ticket' AND a.target_id = t.id::text
       AND a.metadata #>> '{changes,status,to}' IS NOT NULL
     ORDER BY a.created_at, a.id
  LOOP
    CONTINUE WHEN ev.f = ev.s;
    IF ev.f <> cur THEN PERFORM ticket_span_infer(t, cur, ev.f, at, ev.created_at); END IF;
    PERFORM ticket_span_open(t, ev.s, ev.created_at, true, false);
    cur := ev.s; at := ev.created_at;
  END LOOP;
  IF cur <> t.status THEN PERFORM ticket_span_infer(t, cur, t.status, at, t.updated_at); END IF;
END $$;
REVOKE ALL ON FUNCTION ticket_spans_rebuild(uuid) FROM PUBLIC;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM tickets LOOP PERFORM ticket_spans_rebuild(r.id); END LOOP;
END $$;

-- Chamados que o defeito corrigido no ADR-030 deixou com o relógio de SLA parado: em atendimento, mas pausados.
-- Religa o relógio e empurra o prazo pelo tempo que ele ficou mesmo aguardando. Sem gatilhos: não é uma ação de ninguém.
ALTER TABLE tickets DISABLE TRIGGER USER;
UPDATE tickets t SET
  sla_paused_minutes = t.sla_paused_minutes + (extract(epoch FROM w.waited) / 60)::int,
  resolution_due_at = CASE WHEN t.resolution_breached OR t.resolution_due_at < t.sla_paused_at THEN t.resolution_due_at ELSE t.resolution_due_at + w.waited END,
  sla_paused_at = NULL
FROM (SELECT k.id, greatest(s.entered_at - k.sla_paused_at, interval '0') AS waited
        FROM tickets k JOIN ticket_status_spans s ON s.tenant_id = k.tenant_id AND s.ticket_id = k.id AND s.left_at IS NULL
       WHERE k.status IN ('new', 'open') AND k.sla_paused_at IS NOT NULL) w
WHERE w.id = t.id;
ALTER TABLE tickets ENABLE TRIGGER USER;
