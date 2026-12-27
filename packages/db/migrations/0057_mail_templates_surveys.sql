-- ---------- E-mails da plataforma, templates editáveis e pesquisas CSAT/NPS (ADR-049) ----------

-- Fila de e-mail: além de quem tem vínculo, aceita destinatário externo (convite, contato sem acesso ao portal).
ALTER TABLE email_outbox
  ALTER COLUMN identity_id DROP NOT NULL,
  ADD COLUMN to_email  citext,
  ADD COLUMN to_name   text CHECK (length(to_name) <= 200),
  ADD COLUMN to_locale text CHECK (length(to_locale) <= 10),
  ADD CONSTRAINT email_outbox_recipient CHECK (identity_id IS NOT NULL OR to_email IS NOT NULL);
-- O segredo do link sai da linha depois do envio.
GRANT UPDATE (data) ON email_outbox TO axion_app;

CREATE OR REPLACE FUNCTION email_outbox_claim(p_window integer, p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid, identity_id uuid, attempts smallint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM email_outbox o WHERE o.status IN ('sent', 'failed', 'skipped') AND o.created_at < now() - interval '30 days';
  WITH due AS (
    SELECT q.tenant_id, coalesce(q.identity_id, q.id) AS who FROM email_outbox q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
     WHERE q.status IN ('pending', 'sending') AND q.run_after <= now()
     GROUP BY q.tenant_id, coalesce(q.identity_id, q.id)
    HAVING min(q.created_at) <= now() - make_interval(secs => greatest(p_window, 0))
     ORDER BY min(q.created_at) LIMIT least(greatest(p_limit, 1), 50)
  )
  UPDATE email_outbox o SET status = 'sending', attempts = o.attempts + 1, run_after = now() + interval '5 minutes'
   WHERE o.id IN (
     SELECT q.id FROM email_outbox q JOIN due d ON d.tenant_id = q.tenant_id AND d.who = coalesce(q.identity_id, q.id)
      WHERE q.status IN ('pending', 'sending') AND q.run_after <= now() FOR UPDATE OF q SKIP LOCKED)
  RETURNING o.id, o.tenant_id, o.identity_id, o.attempts
$$;

-- ---------- Templates por organização (sem linha = texto padrão do código) ----------
CREATE TABLE notification_templates (
  tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  event       text NOT NULL CHECK (length(event) <= 40),
  locale      text NOT NULL CHECK (locale IN ('pt-BR', 'en', 'es')),
  subject     text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  updated_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event, locale)
);
ALTER TABLE notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_templates_tenant ON notification_templates USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_templates TO axion_app;

-- ---------- Regras de envio por organização (sem linha = padrão) ----------
CREATE TABLE notification_settings (
  tenant_id         uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
  disabled_events   text[] NOT NULL DEFAULT '{}' CHECK (cardinality(disabled_events) <= 20),
  csat_enabled      boolean NOT NULL DEFAULT true,
  csat_on           text NOT NULL DEFAULT 'closed' CHECK (csat_on IN ('closed', 'resolved')),
  csat_expiry_days  smallint NOT NULL DEFAULT 14 CHECK (csat_expiry_days BETWEEN 1 AND 90),
  nps_enabled       boolean NOT NULL DEFAULT false,   -- disparo periódico para clientes só ligado de propósito
  nps_every_days    smallint NOT NULL DEFAULT 90 CHECK (nps_every_days BETWEEN 30 AND 365),
  min_interval_days smallint NOT NULL DEFAULT 7 CHECK (min_interval_days BETWEEN 0 AND 90),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY notification_settings_tenant ON notification_settings USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON notification_settings TO axion_app;

-- ---------- Pesquisas ----------
CREATE TABLE surveys (
  id             uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('csat', 'nps')),
  ticket_id      uuid,
  contact_id     uuid,
  identity_id    uuid,                 -- solicitante com conta no portal
  client_org_id  uuid,
  technician_id  uuid,                 -- responsável quando o chamado fechou
  token_hash     text NOT NULL UNIQUE,
  score          smallint,
  comment        text CHECK (length(comment) <= 2000),
  answered_via   text CHECK (answered_via IN ('link', 'portal')),
  answered_at    timestamptz,
  emailed_at     timestamptz,          -- quando entrou na fila de envio (regra de intervalo mínimo)
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (kind = 'nps' OR ticket_id IS NOT NULL),
  CHECK (score IS NULL OR (kind = 'csat' AND score BETWEEN 1 AND 5) OR (kind = 'nps' AND score BETWEEN 0 AND 10)),
  CHECK ((answered_at IS NULL) = (score IS NULL)),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, contact_id) REFERENCES client_contacts (tenant_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, client_org_id) REFERENCES client_orgs (tenant_id, id) ON DELETE SET NULL (client_org_id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (identity_id),
  FOREIGN KEY (tenant_id, technician_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (technician_id)
);
-- Uma pesquisa de satisfação por chamado: reabrir e fechar de novo não repete.
CREATE UNIQUE INDEX surveys_one_csat ON surveys (tenant_id, ticket_id) WHERE kind = 'csat';
CREATE INDEX surveys_answered ON surveys (tenant_id, kind, answered_at DESC);
CREATE INDEX surveys_contact ON surveys (tenant_id, contact_id, created_at DESC);
ALTER TABLE surveys ENABLE ROW LEVEL SECURITY;
ALTER TABLE surveys FORCE ROW LEVEL SECURITY;
CREATE POLICY surveys_tenant ON surveys USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON surveys TO axion_app;
GRANT UPDATE (score, comment, answered_via, answered_at, emailed_at, token_hash, expires_at) ON surveys TO axion_app;

-- Link público: acha a organização pelo segredo, antes de haver contexto de tenant.
CREATE FUNCTION survey_by_token(p_hash text) RETURNS TABLE (id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id, s.tenant_id FROM surveys s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' WHERE s.token_hash = p_hash
$$;
REVOKE ALL ON FUNCTION survey_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION survey_by_token(text) TO axion_app;

-- Organizações com NPS periódico ligado, para o disparo em segundo plano.
CREATE FUNCTION nps_tenants() RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.tenant_id FROM notification_settings s JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active' WHERE s.nps_enabled
$$;
REVOKE ALL ON FUNCTION nps_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION nps_tenants() TO axion_app;

-- ---------- "Esqueci a senha" pela própria pessoa ----------
-- Só para quem tem vínculo ativo; um pedido a cada 2 minutos. Devolve o que o e-mail precisa.
CREATE FUNCTION password_reset_request(p_email text, p_hash text)
RETURNS TABLE (identity_id uuid, tenant_id uuid, tenant_count integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_tenant uuid; v_count integer;
BEGIN
  SELECT i.id INTO v_id FROM identities i WHERE i.email = p_email::citext;
  IF v_id IS NULL THEN RETURN; END IF;
  SELECT count(*)::int, (array_agg(m.tenant_id ORDER BY m.created_at))[1] INTO v_count, v_tenant
    FROM memberships m JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active'
   WHERE m.identity_id = v_id AND m.deactivated_at IS NULL;
  IF v_count = 0 THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM password_resets r WHERE r.identity_id = v_id AND r.used_at IS NULL AND r.created_at > now() - interval '2 minutes') THEN RETURN; END IF;
  UPDATE password_resets r SET used_at = now() WHERE r.identity_id = v_id AND r.used_at IS NULL;
  INSERT INTO password_resets (identity_id, token_hash, expires_at) VALUES (v_id, p_hash, now() + interval '2 hours');
  RETURN QUERY SELECT v_id, v_tenant, v_count;
END $$;
REVOKE ALL ON FUNCTION password_reset_request(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION password_reset_request(text, text) TO axion_app;
