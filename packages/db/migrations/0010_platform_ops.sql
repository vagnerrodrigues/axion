-- Central de administração, bloco 2: auditoria do operador, avisos/manutenção e saúde do sistema.

-- Ações do operador que não pertencem a uma organização (avisos, solicitações recusadas...). Append-only.
CREATE TABLE platform_audit_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    uuid REFERENCES identities(id),
  action      text NOT NULL,
  target_type text,
  target_id   text,
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          inet,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_events_created ON platform_audit_events (created_at DESC);
CREATE TRIGGER platform_audit_events_no_update BEFORE UPDATE OR DELETE ON platform_audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
ALTER TABLE platform_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_audit_read ON platform_audit_events FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_audit_write ON platform_audit_events FOR INSERT
  WITH CHECK (is_platform_admin() AND actor_id = app_identity_id());
GRANT SELECT, INSERT ON platform_audit_events TO axion_app;

-- Avisos para todas as organizações (informação, atenção, janela de manutenção).
CREATE TABLE platform_announcements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('info', 'warning', 'maintenance')),
  -- Texto por idioma: {"pt-BR": "...", "en": "...", "es": "..."}; pt-BR obrigatório.
  message      jsonb NOT NULL CHECK (jsonb_typeof(message) = 'object' AND length(coalesce(message->>'pt-BR', '')) > 0),
  starts_at    timestamptz NOT NULL DEFAULT now(),
  ends_at      timestamptz,
  created_by   uuid REFERENCES identities(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  CHECK (ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX platform_announcements_active ON platform_announcements (starts_at) WHERE ended_at IS NULL;
ALTER TABLE platform_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_announcements FORCE ROW LEVEL SECURITY;
-- Todos leem (inclusive a tela de login); só operador cria ou encerra.
CREATE POLICY announcements_read ON platform_announcements FOR SELECT USING (true);
CREATE POLICY announcements_insert ON platform_announcements FOR INSERT WITH CHECK (is_platform_admin() AND created_by = app_identity_id());
CREATE POLICY announcements_update ON platform_announcements FOR UPDATE USING (is_platform_admin()) WITH CHECK (is_platform_admin());
GRANT SELECT, INSERT ON platform_announcements TO axion_app;
GRANT UPDATE (ended_at) ON platform_announcements TO axion_app;

-- Auditoria global: ações do operador em qualquer organização + as de plataforma; p_all inclui tudo de todas.
CREATE FUNCTION platform_audit(p_all boolean, p_limit integer)
RETURNS TABLE (scope text, tenant_id uuid, tenant_name text, actor_type text, actor_name text, action text,
               target_type text, target_id text, metadata jsonb, ip inet, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT * FROM (
    SELECT 'tenant'::text, a.tenant_id, t.name, a.actor_type::text, i.name, a.action, a.target_type, a.target_id, a.metadata, a.ip, a.created_at
    FROM audit_events a JOIN tenants t ON t.id = a.tenant_id LEFT JOIN identities i ON i.id = a.actor_id
    WHERE a.created_at > now() - interval '90 days' AND (p_all OR a.metadata->>'platform' = 'true')
    UNION ALL
    SELECT 'platform'::text, NULL::uuid, NULL::text, 'user'::text, i.name, p.action, p.target_type, p.target_id, p.metadata, p.ip, p.created_at
    FROM platform_audit_events p LEFT JOIN identities i ON i.id = p.actor_id
    WHERE p.created_at > now() - interval '90 days'
  ) x ORDER BY 11 DESC LIMIT least(greatest(p_limit, 1), 500);
END $$;

-- Saúde do banco e números gerais da plataforma.
CREATE FUNCTION platform_health() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN jsonb_build_object(
    'postgres', current_setting('server_version'),
    'dbBytes', pg_database_size(current_database()),
    'connections', (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()),
    'maxConnections', current_setting('max_connections')::int,
    'migrations', (SELECT count(*) FROM schema_migrations),
    'lastMigration', (SELECT name FROM schema_migrations ORDER BY name DESC LIMIT 1),
    'lastMigrationAt', (SELECT max(applied_at) FROM schema_migrations),
    'tenants', (SELECT count(*) FROM tenants),
    'activeTenants', (SELECT count(*) FROM tenants WHERE status = 'active'),
    'identities', (SELECT count(*) FROM identities),
    'activeSessions', (SELECT count(*) FROM sessions WHERE revoked_at IS NULL AND expires_at > now()),
    'tickets24h', (SELECT count(*) FROM tickets WHERE created_at > now() - interval '24 hours'),
    'aiRuns24h', (SELECT count(*) FROM ai_runs WHERE created_at > now() - interval '24 hours'),
    'aiFailed24h', (SELECT count(*) FROM ai_runs WHERE created_at > now() - interval '24 hours' AND status <> 'succeeded'),
    'audit24h', (SELECT count(*) FROM audit_events WHERE created_at > now() - interval '24 hours')
  );
END $$;

REVOKE ALL ON FUNCTION platform_audit(boolean, integer), platform_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_audit(boolean, integer), platform_health() TO axion_app;
