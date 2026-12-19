-- Console da plataforma: operadores do AXION (acima dos tenants).
-- A leitura entre tenants passa SÓ por funções SECURITY DEFINER que conferem o operador;
-- o papel axion_app continua sem BYPASSRLS e sem acesso direto aos dados de outros tenants.

ALTER TABLE tenants
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  ADD COLUMN suspended_at timestamptz,
  ADD CONSTRAINT tenants_suspension_consistent CHECK ((status = 'suspended') = (suspended_at IS NOT NULL));

-- Sem tenant_id: lista global, mantida pelo dono do schema (migrate, via PLATFORM_ADMIN_EMAILS).
CREATE TABLE platform_admins (
  identity_id uuid PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON platform_admins TO axion_app;

CREATE FUNCTION is_platform_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM platform_admins WHERE identity_id = app_identity_id()) $$;

CREATE FUNCTION platform_tenants()
RETURNS TABLE (id uuid, name text, slug text, status text, created_at timestamptz, suspended_at timestamptz,
               members bigint, admins bigint, tickets bigint, open_tickets bigint, tickets_30d bigint,
               ai_runs_30d bigint, last_activity timestamptz)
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
    (SELECT max(a.created_at) FROM audit_events a WHERE a.tenant_id = t.id AND a.created_at > now() - interval '90 days')
  FROM tenants t ORDER BY t.created_at DESC;
END $$;

CREATE FUNCTION platform_tenant_admins(p_tenant uuid)
RETURNS TABLE (identity_id uuid, name text, email text, mfa boolean, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT i.id, i.name, i.email::text, i.mfa_enabled_at IS NOT NULL, m.created_at
  FROM memberships m JOIN identities i ON i.id = m.identity_id
  WHERE m.tenant_id = p_tenant AND m.role = 'admin' AND m.deactivated_at IS NULL ORDER BY i.name;
END $$;

CREATE FUNCTION platform_set_tenant_status(p_tenant uuid, p_status text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  UPDATE tenants SET status = p_status, suspended_at = CASE WHEN p_status = 'suspended' THEN now() END
   WHERE id = p_tenant;
  IF p_status = 'suspended' THEN
    -- Suspender derruba as sessões abertas nesse tenant.
    UPDATE sessions SET revoked_at = now() WHERE tenant_id = p_tenant AND revoked_at IS NULL;
  END IF;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION is_platform_admin(), platform_tenants(), platform_tenant_admins(uuid), platform_set_tenant_status(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION is_platform_admin(), platform_tenants(), platform_tenant_admins(uuid), platform_set_tenant_status(uuid, text) TO axion_app;
