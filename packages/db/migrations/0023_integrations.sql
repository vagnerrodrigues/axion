-- Integrações: tokens de API, webhook de entrada por fluxo e assinatura de eventos. Ver docs/adr/021-integracoes.md.

-- ---------- Token de API: age em nome de quem criou, só nos escopos escolhidos. Guarda o hash, nunca o token. ----------
CREATE TABLE api_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  identity_id   uuid NOT NULL,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  hint          text NOT NULL CHECK (length(hint) <= 20),       -- fim do token, para reconhecer na lista
  token_hash    text NOT NULL UNIQUE,
  scopes        text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 20),
  expires_at    timestamptz,
  last_used_at  timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, identity_id) REFERENCES memberships (tenant_id, identity_id) ON DELETE CASCADE
);
CREATE INDEX api_tokens_list ON api_tokens (tenant_id, created_at DESC);

-- ---------- Webhook de entrada: um endereço secreto por fluxo ----------
CREATE TABLE flow_hooks (
  flow_id       uuid PRIMARY KEY,
  tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  hint          text NOT NULL CHECK (length(hint) <= 20),
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  FOREIGN KEY (tenant_id, flow_id) REFERENCES flows (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (created_by)
);

-- ---------- Assinatura de eventos: o destino escolhe o que recebe; cada envio fica registrado ----------
ALTER TABLE webhook_endpoints ADD COLUMN events text[] NOT NULL DEFAULT '{}'
  CHECK (events <@ ARRAY['ticket.created', 'ticket.status_changed', 'ticket.updated', 'ticket.message_added', 'sla.breached']);

CREATE TABLE webhook_deliveries (
  id               uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  endpoint_id      uuid NOT NULL,
  event            text NOT NULL,                               -- um dos eventos acima, ou "ping" (teste)
  ticket_id        uuid,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'delivered', 'failed')),
  attempts         smallint NOT NULL DEFAULT 0,
  run_after        timestamptz DEFAULT now(),
  response_status  integer,
  error            text CHECK (length(error) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES webhook_endpoints (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'queued') = (finished_at IS NULL))
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (run_after) WHERE status = 'queued';
CREATE INDEX webhook_deliveries_log ON webhook_deliveries (tenant_id, endpoint_id, id DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['api_tokens', 'flow_hooks', 'webhook_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())', t || '_tenant', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON api_tokens TO axion_app;
GRANT UPDATE (revoked_at) ON api_tokens TO axion_app;           -- escopo e dono não mudam depois de criado
GRANT SELECT, INSERT, UPDATE, DELETE ON flow_hooks TO axion_app;
GRANT SELECT, INSERT, UPDATE ON webhook_deliveries TO axion_app;

-- O evento do Desk também vira envio para quem assinou, na mesma transação da mudança.
CREATE OR REPLACE FUNCTION flow_emit(p_tenant uuid, p_type text, p_ticket uuid, p_payload jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  INSERT INTO webhook_deliveries (tenant_id, endpoint_id, event, ticket_id, payload)
  SELECT e.tenant_id, e.id, p_type, p_ticket, p_payload FROM webhook_endpoints e
   WHERE e.tenant_id = p_tenant AND e.enabled AND p_type = ANY (e.events);

  IF NOT EXISTS (SELECT 1 FROM flows f WHERE f.tenant_id = p_tenant AND f.status = 'active' AND f.trigger_type = p_type)
     AND NOT EXISTS (SELECT 1 FROM flow_jobs j WHERE j.tenant_id = p_tenant AND j.ticket_id = p_ticket AND j.kind = 'message' AND j.status = 'waiting')
  THEN RETURN; END IF;
  INSERT INTO flow_events (tenant_id, type, ticket_id, payload, origin_flow_id, depth)
  VALUES (p_tenant, p_type, p_ticket, p_payload,
          nullif(current_setting('app.flow_id', true), '')::uuid,
          coalesce(nullif(current_setting('app.flow_depth', true), '')::smallint, 0));
END $$;

-- ---------- Passagens sem organização definida: de um segredo para a organização dona dele, e a fila ----------
CREATE FUNCTION api_token_resolve(p_hash text) RETURNS TABLE (id uuid, tenant_id uuid, identity_id uuid, name text, scopes text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE api_tokens a SET last_used_at = now()
   WHERE a.token_hash = p_hash AND a.revoked_at IS NULL AND (a.last_used_at IS NULL OR a.last_used_at < now() - interval '1 minute');
  RETURN QUERY SELECT a.id, a.tenant_id, a.identity_id, a.name, a.scopes FROM api_tokens a
   WHERE a.token_hash = p_hash AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now());
END $$;

CREATE FUNCTION flow_hook_resolve(p_hash text) RETURNS TABLE (tenant_id uuid, flow_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE flow_hooks h SET last_used_at = now() FROM tenants t
   WHERE h.token_hash = p_hash AND t.id = h.tenant_id AND t.status = 'active'
  RETURNING h.tenant_id, h.flow_id
$$;

CREATE FUNCTION webhook_deliveries_claim(p_limit integer) RETURNS TABLE (id uuid, tenant_id uuid, attempts smallint)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE webhook_deliveries d SET attempts = d.attempts + 1, run_after = now() + interval '2 minutes'
   WHERE d.id IN (
     SELECT q.id FROM webhook_deliveries q JOIN tenants t ON t.id = q.tenant_id AND t.status = 'active'
      WHERE q.status = 'queued' AND q.run_after <= now()
      ORDER BY q.run_after, q.id LIMIT least(greatest(p_limit, 1), 50) FOR UPDATE OF q SKIP LOCKED)
  RETURNING d.id, d.tenant_id, d.attempts
$$;

CREATE FUNCTION webhook_deliveries_purge() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM webhook_deliveries WHERE finished_at < now() - interval '30 days'
$$;

REVOKE ALL ON FUNCTION api_token_resolve(text), flow_hook_resolve(text), webhook_deliveries_claim(integer), webhook_deliveries_purge() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION api_token_resolve(text), flow_hook_resolve(text), webhook_deliveries_claim(integer), webhook_deliveries_purge() TO axion_app;
