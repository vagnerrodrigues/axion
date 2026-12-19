-- Central de administração: plano, limites, módulos e notas por organização; redefinição de senha por link.

ALTER TABLE tenants
  ADD COLUMN plan text NOT NULL DEFAULT 'trial' CHECK (plan IN ('trial', 'starter', 'pro', 'enterprise')),
  ADD COLUMN trial_ends_at timestamptz,
  ADD COLUMN max_users integer CHECK (max_users IS NULL OR max_users > 0),
  ADD COLUMN ai_daily_runs integer CHECK (ai_daily_runs IS NULL OR ai_daily_runs >= 0),
  -- Módulos ligados. Chave ausente = padrão do módulo (ver apps/api/src/platform/modules.ts).
  ADD COLUMN modules jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(modules) = 'object'),
  ADD COLUMN platform_notes text;

-- Organizações que já existem continuam sem prazo (plano "pro" sem limites), para nada parar de funcionar.
UPDATE tenants SET plan = 'pro';
-- Novas nascem em trial de 30 dias.
ALTER TABLE tenants ALTER COLUMN trial_ends_at SET DEFAULT now() + interval '30 days';

-- O admin da organização só altera os próprios dados básicos; plano, limites, módulos e status só pelo Console.
REVOKE UPDATE ON tenants FROM axion_app;
GRANT UPDATE (name, default_locale, timezone, currency) ON tenants TO axion_app;

-- Links de redefinição de senha (gerados pelo operador; depois, pelo "esqueci a senha").
CREATE TABLE password_resets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  created_by  uuid REFERENCES identities(id),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_resets FORCE ROW LEVEL SECURITY;
-- Sem política: o papel da app não lê nem grava direto; só pelas funções abaixo.

CREATE FUNCTION platform_tenant_detail(p_tenant uuid)
RETURNS TABLE (id uuid, name text, slug text, status text, created_at timestamptz, suspended_at timestamptz,
  default_locale locale_code, timezone text, currency char(3), plan text, trial_ends_at timestamptz, max_users integer,
  ai_daily_runs integer, modules jsonb, platform_notes text, members bigint, open_invitations bigint, tickets bigint,
  open_tickets bigint, clients bigint, ai_runs_today bigint, hours_month numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.slug, t.status, t.created_at, t.suspended_at, t.default_locale, t.timezone, t.currency, t.plan,
    t.trial_ends_at, t.max_users, t.ai_daily_runs, t.modules, t.platform_notes,
    (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.deactivated_at IS NULL),
    (SELECT count(*) FROM invitations i WHERE i.tenant_id = t.id AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()),
    (SELECT count(*) FROM tickets k WHERE k.tenant_id = t.id),
    (SELECT count(*) FROM tickets k WHERE k.tenant_id = t.id AND k.status NOT IN ('resolved', 'closed', 'cancelled')),
    (SELECT count(*) FROM client_orgs c WHERE c.tenant_id = t.id),
    (SELECT count(*) FROM ai_runs r WHERE r.tenant_id = t.id AND r.created_at > now() - interval '24 hours'),
    (SELECT coalesce(sum(e.minutes), 0) / 60.0 FROM time_entries e WHERE e.tenant_id = t.id AND e.work_date >= date_trunc('month', now())::date)
  FROM tenants t WHERE t.id = p_tenant;
END $$;

CREATE FUNCTION platform_update_tenant(p_tenant uuid, p jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  UPDATE tenants SET
    name           = CASE WHEN p ? 'name' THEN p->>'name' ELSE name END,
    default_locale = CASE WHEN p ? 'defaultLocale' THEN (p->>'defaultLocale')::locale_code ELSE default_locale END,
    timezone       = CASE WHEN p ? 'timezone' THEN p->>'timezone' ELSE timezone END,
    plan           = CASE WHEN p ? 'plan' THEN p->>'plan' ELSE plan END,
    trial_ends_at  = CASE WHEN p ? 'trialEndsAt' THEN (p->>'trialEndsAt')::timestamptz ELSE trial_ends_at END,
    max_users      = CASE WHEN p ? 'maxUsers' THEN (p->>'maxUsers')::integer ELSE max_users END,
    ai_daily_runs  = CASE WHEN p ? 'aiDailyRuns' THEN (p->>'aiDailyRuns')::integer ELSE ai_daily_runs END,
    modules        = CASE WHEN p ? 'modules' THEN modules || (p->'modules') ELSE modules END,
    platform_notes = CASE WHEN p ? 'notes' THEN p->>'notes' ELSE platform_notes END
  WHERE id = p_tenant;
  RETURN FOUND;
END $$;

CREATE FUNCTION platform_tenant_members(p_tenant uuid)
RETURNS TABLE (identity_id uuid, name text, email text, role text, deactivated_at timestamptz, mfa boolean,
               created_at timestamptz, last_login timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT i.id, i.name, i.email::text, m.role::text, m.deactivated_at, i.mfa_enabled_at IS NOT NULL, m.created_at,
    (SELECT max(s.created_at) FROM sessions s WHERE s.identity_id = i.id AND s.tenant_id = p_tenant)
  FROM memberships m JOIN identities i ON i.id = m.identity_id WHERE m.tenant_id = p_tenant
  ORDER BY m.deactivated_at NULLS FIRST, i.name LIMIT 1000;
END $$;

CREATE FUNCTION platform_tenant_audit(p_tenant uuid, p_limit integer)
RETURNS TABLE (id bigint, actor_type text, actor_name text, action text, target_type text, target_id text, metadata jsonb, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT a.id, a.actor_type::text, i.name, a.action, a.target_type, a.target_id, a.metadata, a.created_at
  FROM audit_events a LEFT JOIN identities i ON i.id = a.actor_id
  WHERE a.tenant_id = p_tenant AND a.created_at > now() - interval '180 days'
  ORDER BY a.created_at DESC LIMIT least(greatest(p_limit, 1), 500);
END $$;

-- Suporte: zera o MFA de um membro da organização (a pessoa religa no próximo acesso).
CREATE FUNCTION platform_reset_mfa(p_tenant uuid, p_identity uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = p_tenant AND identity_id = p_identity) THEN RETURN false; END IF;
  UPDATE identities SET mfa_secret = NULL, mfa_pending_secret = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
    mfa_recovery_hashes = '{}' WHERE id = p_identity;
  UPDATE sessions SET revoked_at = now() WHERE identity_id = p_identity AND revoked_at IS NULL;
  RETURN true;
END $$;

-- Suporte: link de redefinição de senha (24 h) para um membro da organização.
CREATE FUNCTION platform_create_password_reset(p_tenant uuid, p_identity uuid, p_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = p_tenant AND identity_id = p_identity) THEN RETURN false; END IF;
  UPDATE password_resets SET used_at = now() WHERE identity_id = p_identity AND used_at IS NULL;
  INSERT INTO password_resets (identity_id, token_hash, created_by, expires_at)
    VALUES (p_identity, p_hash, app_identity_id(), now() + interval '24 hours');
  RETURN true;
END $$;

-- Público: consome o link (uso único) e devolve de quem é. Não revela nada se inválido.
CREATE FUNCTION password_reset_consume(p_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid;
BEGIN
  UPDATE password_resets SET used_at = now()
   WHERE token_hash = p_hash AND used_at IS NULL AND expires_at > now()
  RETURNING identity_id INTO v;
  RETURN v;
END $$;

CREATE FUNCTION password_reset_peek(p_hash text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.email::text FROM password_resets r JOIN identities i ON i.id = r.identity_id
   WHERE r.token_hash = p_hash AND r.used_at IS NULL AND r.expires_at > now()
$$;

REVOKE ALL ON FUNCTION platform_tenant_detail(uuid), platform_update_tenant(uuid, jsonb), platform_tenant_members(uuid),
  platform_tenant_audit(uuid, integer), platform_reset_mfa(uuid, uuid), platform_create_password_reset(uuid, uuid, text),
  password_reset_consume(text), password_reset_peek(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_tenant_detail(uuid), platform_update_tenant(uuid, jsonb), platform_tenant_members(uuid),
  platform_tenant_audit(uuid, integer), platform_reset_mfa(uuid, uuid), platform_create_password_reset(uuid, uuid, text),
  password_reset_consume(text), password_reset_peek(text) TO axion_app;

-- Lista com plano e trial.
DROP FUNCTION platform_tenants();
CREATE FUNCTION platform_tenants()
RETURNS TABLE (id uuid, name text, slug text, status text, created_at timestamptz, suspended_at timestamptz,
               members bigint, admins bigint, tickets bigint, open_tickets bigint, tickets_30d bigint,
               ai_runs_30d bigint, last_activity timestamptz, plan text, trial_ends_at timestamptz, max_users integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.slug, t.status, t.created_at, t.suspended_at,
    (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.deactivated_at IS NULL),
    (SELECT count(*) FROM memberships m WHERE m.tenant_id = t.id AND m.deactivated_at IS NULL AND m.role = 'admin'),
    (SELECT count(*) FROM tickets k WHERE k.tenant_id = t.id),
    (SELECT count(*) FROM tickets k WHERE k.tenant_id = t.id AND k.status NOT IN ('resolved', 'closed', 'cancelled')),
    (SELECT count(*) FROM tickets k WHERE k.tenant_id = t.id AND k.created_at > now() - interval '30 days'),
    (SELECT count(*) FROM ai_runs r WHERE r.tenant_id = t.id AND r.created_at > now() - interval '30 days'),
    (SELECT max(a.created_at) FROM audit_events a WHERE a.tenant_id = t.id AND a.created_at > now() - interval '90 days'),
    t.plan, t.trial_ends_at, t.max_users
  FROM tenants t ORDER BY t.created_at DESC;
END $$;
REVOKE ALL ON FUNCTION platform_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_tenants() TO axion_app;
