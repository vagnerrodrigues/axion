-- Triagem automática na abertura do chamado. A fila nasce na mesma transação do chamado: se o chamado
-- existe, a triagem dele não se perde (nem com a API reiniciando). Ver docs/adr/012-triagem-automatica.md.

-- Como a organização quer a triagem automática:
--   off            só quando alguém pedir
--   suggest        roda na abertura e deixa a sugestão para aprovar
--   auto_category  idem, e grava a categoria sozinha quando a confiança é alta (prioridade e tipo sempre esperam)
ALTER TABLE tenants ADD COLUMN ai_triage_mode text NOT NULL DEFAULT 'auto_category'
  CHECK (ai_triage_mode IN ('off', 'suggest', 'auto_category'));
GRANT UPDATE (ai_triage_mode) ON tenants TO axion_app;

CREATE TABLE ai_jobs (
  id            uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('ticket_triage')),
  ticket_id     uuid NOT NULL,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'skipped', 'failed')),
  attempts      integer NOT NULL DEFAULT 0,
  -- queued: quando pode rodar. running: até quando a reserva vale (processo que caiu devolve o trabalho).
  run_after     timestamptz NOT NULL DEFAULT now(),
  reason        text CHECK (length(reason) <= 200),
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, ticket_id, kind),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status IN ('queued', 'running')) = (finished_at IS NULL))
);
CREATE INDEX ai_jobs_due ON ai_jobs (run_after) WHERE status IN ('queued', 'running');

ALTER TABLE ai_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_jobs_tenant ON ai_jobs USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON ai_jobs TO axion_app;

-- Única leitura entre organizações: reserva os próximos trabalhos e devolve só os ids. O processamento
-- roda depois no contexto da organização, com RLS. SKIP LOCKED: várias réplicas não pegam o mesmo.
CREATE FUNCTION ai_jobs_claim(p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid, ticket_id uuid, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- Fila velha (IA desligada por um dia): não gasta com chamado que a equipe já tratou.
  UPDATE ai_jobs j SET status = 'skipped', reason = 'expired', finished_at = now()
   WHERE j.status IN ('queued', 'running') AND j.run_after < now() AND j.created_at < now() - interval '24 hours';
  -- Reserva vencida depois da última tentativa.
  UPDATE ai_jobs j SET status = 'failed', reason = 'max_attempts', finished_at = now()
   WHERE j.status = 'running' AND j.run_after < now() AND j.attempts >= 3;

  RETURN QUERY
  UPDATE ai_jobs j SET status = 'running', attempts = j.attempts + 1, run_after = now() + interval '10 minutes'
   WHERE j.id IN (
     SELECT q.id FROM ai_jobs q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
      WHERE q.status IN ('queued', 'running') AND q.run_after <= now()
      ORDER BY q.run_after LIMIT least(greatest(p_limit, 1), 20)
      FOR UPDATE OF q SKIP LOCKED)
  RETURNING j.id, j.tenant_id, j.ticket_id, j.attempts;
END $$;
REVOKE ALL ON FUNCTION ai_jobs_claim(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai_jobs_claim(integer) TO axion_app;
