-- ---------- Citações (@nome) e e-mail de saída (ADR-037) ----------
-- Fila de e-mails: gravada na mesma transação do que originou o aviso; o envio é feito depois pela API.
CREATE TABLE email_outbox (
  id           uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  identity_id  uuid NOT NULL,                                   -- destinatário (o endereço é lido na hora do envio)
  kind         text NOT NULL CHECK (length(kind) <= 60),        -- mention
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts     smallint NOT NULL DEFAULT 0,
  run_after    timestamptz NOT NULL DEFAULT now(),
  last_error   text CHECK (length(last_error) <= 500),
  sent_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
CREATE INDEX email_outbox_due ON email_outbox (run_after) WHERE status IN ('pending', 'sending');

ALTER TABLE email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY email_outbox_tenant ON email_outbox USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON email_outbox TO axion_app;
GRANT UPDATE (status, run_after, last_error, sent_at) ON email_outbox TO axion_app;

-- Reserva de envio entre organizações. Só sai quem tem aviso esperando há pelo menos p_window segundos,
-- e junto vai tudo o que a mesma pessoa tem pendente (um e-mail só). "sending" vencido volta para a fila.
CREATE FUNCTION email_outbox_claim(p_window integer, p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid, identity_id uuid, attempts smallint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM email_outbox o WHERE o.status IN ('sent', 'failed', 'skipped') AND o.created_at < now() - interval '30 days';
  WITH due AS (
    SELECT q.tenant_id, q.identity_id FROM email_outbox q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
     WHERE q.status IN ('pending', 'sending') AND q.run_after <= now()
     GROUP BY q.tenant_id, q.identity_id
    HAVING min(q.created_at) <= now() - make_interval(secs => greatest(p_window, 0))
     ORDER BY min(q.created_at) LIMIT least(greatest(p_limit, 1), 50)
  )
  UPDATE email_outbox o SET status = 'sending', attempts = o.attempts + 1, run_after = now() + interval '5 minutes'
   WHERE o.id IN (
     SELECT q.id FROM email_outbox q JOIN due d ON d.tenant_id = q.tenant_id AND d.identity_id = q.identity_id
      WHERE q.status IN ('pending', 'sending') AND q.run_after <= now() FOR UPDATE OF q SKIP LOCKED)
  RETURNING o.id, o.tenant_id, o.identity_id, o.attempts
$$;
REVOKE ALL ON FUNCTION email_outbox_claim(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION email_outbox_claim(integer, integer) TO axion_app;
