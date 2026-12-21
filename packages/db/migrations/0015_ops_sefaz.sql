-- AXION Ops / Observabilidade, primeiro monitor: disponibilidade dos web services da NF-e (portal nacional da SEFAZ).
-- O dado é público e igual para todas as organizações, então as tabelas de coleta são globais (sem tenant_id).
-- Só a função ops_sefaz_record grava nelas; a aplicação apenas lê.

-- Cada coleta do portal (com ou sem sucesso). Guardada por 30 dias, para saber se o monitor está vivo.
CREATE TABLE ops_sefaz_polls (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  polled_at         timestamptz NOT NULL DEFAULT now(),
  -- "Última Verificação" informada pelo próprio portal (horário de Brasília convertido).
  source_checked_at timestamptz,
  ok                boolean NOT NULL,
  error             text CHECK (length(error) <= 500),
  duration_ms       integer,
  -- Tempo médio por autorizador, como o portal mostra ({"SP": "120"}).
  avg_times         jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX ops_sefaz_polls_time ON ops_sefaz_polls (polled_at DESC);

-- Histórico por autorizador e serviço em períodos contínuos de mesmo estado (verde/amarelo/vermelho).
-- Um período aberto termina em last_seen_at para o cálculo: tempo sem coleta não conta como disponível.
CREATE TABLE ops_sefaz_periods (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  authorizer   text NOT NULL CHECK (authorizer ~ '^[A-Z-]{2,10}$'),
  service      text NOT NULL CHECK (service ~ '^[a-z_]{2,40}$'),
  status       text NOT NULL CHECK (status IN ('green', 'yellow', 'red', 'unknown')),
  started_at   timestamptz NOT NULL,
  ended_at     timestamptz,
  last_seen_at timestamptz NOT NULL,
  CHECK (ended_at IS NULL OR ended_at >= started_at),
  CHECK (last_seen_at >= started_at)
);
CREATE UNIQUE INDEX ops_sefaz_periods_open ON ops_sefaz_periods (authorizer, service) WHERE ended_at IS NULL;
CREATE INDEX ops_sefaz_periods_recent ON ops_sefaz_periods (started_at DESC);
CREATE INDEX ops_sefaz_periods_ended ON ops_sefaz_periods (ended_at DESC) WHERE ended_at IS NOT NULL;

-- Dado público: qualquer sessão lê. Sem política de escrita para a aplicação (grava só a função abaixo).
ALTER TABLE ops_sefaz_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops_sefaz_periods ENABLE ROW LEVEL SECURITY;
CREATE POLICY ops_sefaz_polls_read ON ops_sefaz_polls FOR SELECT USING (true);
CREATE POLICY ops_sefaz_periods_read ON ops_sefaz_periods FOR SELECT USING (true);
GRANT SELECT ON ops_sefaz_polls, ops_sefaz_periods TO axion_app;

-- Registra uma coleta. p_rows = [{"authorizer":"SP","service":"authorization","status":"green"}, ...].
-- Fecha o período quando o estado muda, quando o serviço some da tabela do portal ou quando houve
-- um buraco de mais de 20 minutos sem coleta (o buraco fica sem dado, em vez de virar "verde").
-- Devolve as transições: [{"authorizer","service","from","to"}].
CREATE FUNCTION ops_sefaz_record(p_polled_at timestamptz, p_source_checked_at timestamptz, p_ok boolean, p_error text,
                                 p_duration_ms integer, p_avg_times jsonb, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  r record;
  cur ops_sefaz_periods%ROWTYPE;
  had boolean;
  changes jsonb := '[]'::jsonb;
  gap constant interval := interval '20 minutes';
BEGIN
  IF p_polled_at > now() + interval '1 minute' THEN RAISE EXCEPTION 'polled_at in the future' USING ERRCODE = '22023'; END IF;
  -- Réplicas da API podem coletar ao mesmo tempo: uma de cada vez.
  PERFORM pg_advisory_xact_lock(727275);
  INSERT INTO ops_sefaz_polls (polled_at, source_checked_at, ok, error, duration_ms, avg_times)
  VALUES (p_polled_at, p_source_checked_at, p_ok, left(p_error, 500), p_duration_ms, coalesce(p_avg_times, '{}'::jsonb));

  IF p_ok AND jsonb_typeof(p_rows) = 'array' THEN
    FOR r IN SELECT DISTINCT ON (x.authorizer, x.service) x.authorizer, x.service, x.status
             FROM jsonb_to_recordset(p_rows) AS x(authorizer text, service text, status text) LOOP
      SELECT * INTO cur FROM ops_sefaz_periods p
       WHERE p.authorizer = r.authorizer AND p.service = r.service AND p.ended_at IS NULL FOR UPDATE;
      had := FOUND; -- FOUND muda a cada UPDATE/INSERT abaixo
      IF had AND p_polled_at <= cur.last_seen_at THEN
        CONTINUE; -- coleta fora de ordem: ignora
      ELSIF had AND cur.status = r.status AND p_polled_at - cur.last_seen_at <= gap THEN
        UPDATE ops_sefaz_periods SET last_seen_at = p_polled_at WHERE id = cur.id;
      ELSE
        IF had THEN
          UPDATE ops_sefaz_periods
             SET ended_at = CASE WHEN p_polled_at - cur.last_seen_at > gap THEN cur.last_seen_at ELSE p_polled_at END
           WHERE id = cur.id;
        END IF;
        INSERT INTO ops_sefaz_periods (authorizer, service, status, started_at, last_seen_at)
        VALUES (r.authorizer, r.service, r.status, p_polled_at, p_polled_at);
        IF NOT had OR cur.status IS DISTINCT FROM r.status THEN
          changes := changes || jsonb_build_object('authorizer', r.authorizer, 'service', r.service,
                                                   'from', CASE WHEN had THEN cur.status END, 'to', r.status);
        END IF;
      END IF;
    END LOOP;
    -- Serviço que saiu da tabela do portal: encerra no último momento visto.
    UPDATE ops_sefaz_periods p SET ended_at = p.last_seen_at
     WHERE p.ended_at IS NULL AND NOT EXISTS (
       SELECT 1 FROM jsonb_to_recordset(p_rows) AS x(authorizer text, service text)
        WHERE x.authorizer = p.authorizer AND x.service = p.service);
  END IF;

  DELETE FROM ops_sefaz_polls WHERE polled_at < now() - interval '30 days';
  DELETE FROM ops_sefaz_periods WHERE ended_at < now() - interval '400 days';
  RETURN changes;
END $$;
REVOKE ALL ON FUNCTION ops_sefaz_record(timestamptz, timestamptz, boolean, text, integer, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_sefaz_record(timestamptz, timestamptz, boolean, text, integer, jsonb, jsonb) TO axion_app;

-- Página pública de status da organização (o cliente final acompanha sem login).
CREATE TABLE ops_status_pages (
  tenant_id  uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  slug       text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  enabled    boolean NOT NULL DEFAULT false,
  title      text CHECK (length(title) <= 120),
  -- UFs em que os clientes emitem NF-e: filtram a página pública e o padrão da tela interna. Vazio = todas.
  ufs        text[] NOT NULL DEFAULT '{}' CHECK (ufs <@ ARRAY['AC','AL','AM','AP','BA','CE','DF','ES','GO','MA','MG','MS','MT','PA','PB',
                                                            'PE','PI','PR','RJ','RN','RO','RR','RS','SC','SE','SP','TO']::text[]),
  updated_by uuid REFERENCES identities(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ops_status_pages_slug ON ops_status_pages (slug);
ALTER TABLE ops_status_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops_status_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY ops_status_pages_tenant ON ops_status_pages
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON ops_status_pages TO axion_app;

-- Leitura pública pelo endereço: só páginas ligadas de organizações ativas, e só o necessário para exibir.
CREATE FUNCTION ops_public_status_page(p_slug text)
RETURNS TABLE (title text, org_name text, ufs text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(nullif(s.title, ''), t.name), t.name, s.ufs
    FROM ops_status_pages s JOIN tenants t ON t.id = s.tenant_id
   WHERE s.slug = lower(p_slug) AND s.enabled AND t.status = 'active'
$$;
REVOKE ALL ON FUNCTION ops_public_status_page(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_public_status_page(text) TO axion_app;
