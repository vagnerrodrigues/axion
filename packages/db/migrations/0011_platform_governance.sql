-- Central de administração, bloco 3: papéis de operador, acesso de suporte com consentimento e exclusão (LGPD).

-- ---- Papéis de operador ----
-- owner: tudo, inclusive operadores e exclusão definitiva; admin: gestão de organizações;
-- support: leitura + ações de suporte; viewer: só leitura. Quem vem de PLATFORM_ADMIN_EMAILS é owner (source env).
ALTER TABLE platform_admins
  ADD COLUMN role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'support', 'viewer')),
  ADD COLUMN source text NOT NULL DEFAULT 'env' CHECK (source IN ('env', 'console')),
  ADD COLUMN added_by uuid REFERENCES identities(id);

CREATE FUNCTION platform_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT role FROM platform_admins WHERE identity_id = app_identity_id() $$;

CREATE FUNCTION platform_operators()
RETURNS TABLE (identity_id uuid, name text, email text, role text, source text, mfa boolean, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT p.identity_id, i.name, i.email::text, p.role, p.source, i.mfa_enabled_at IS NOT NULL, p.created_at
    FROM platform_admins p JOIN identities i ON i.id = p.identity_id ORDER BY p.created_at;
END $$;

-- Retorna: ok | not_found (sem conta com esse e-mail) | exists | forbidden
CREATE FUNCTION platform_add_operator(p_email text, p_role text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v uuid;
BEGIN
  IF coalesce(platform_role(), '') <> 'owner' THEN RETURN 'forbidden'; END IF;
  SELECT id INTO v FROM identities WHERE lower(email::text) = lower(p_email);
  IF v IS NULL THEN RETURN 'not_found'; END IF;
  INSERT INTO platform_admins (identity_id, role, source, added_by) VALUES (v, p_role, 'console', app_identity_id())
    ON CONFLICT DO NOTHING;
  RETURN CASE WHEN FOUND THEN 'ok' ELSE 'exists' END;
END $$;

-- Retorna: ok | not_found | forbidden | locked (veio do ambiente ou é a própria pessoa)
CREATE FUNCTION platform_set_operator(p_identity uuid, p_role text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s text;
BEGIN
  IF coalesce(platform_role(), '') <> 'owner' THEN RETURN 'forbidden'; END IF;
  SELECT source INTO s FROM platform_admins WHERE identity_id = p_identity;
  IF s IS NULL THEN RETURN 'not_found'; END IF;
  IF s = 'env' OR p_identity = app_identity_id() THEN RETURN 'locked'; END IF;
  IF p_role IS NULL THEN DELETE FROM platform_admins WHERE identity_id = p_identity;
  ELSE UPDATE platform_admins SET role = p_role WHERE identity_id = p_identity; END IF;
  RETURN 'ok';
END $$;

-- ---- Acesso de suporte com consentimento ----
CREATE TABLE support_access_grants (
  id          uuid PRIMARY KEY DEFAULT uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  granted_by  uuid NOT NULL,
  reason      text,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  revoked_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, granted_by) REFERENCES memberships (tenant_id, identity_id)
);
CREATE INDEX support_access_grants_tenant ON support_access_grants (tenant_id, created_at DESC);
ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_access_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY support_access_grants_tenant ON support_access_grants
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT ON support_access_grants TO axion_app;
GRANT UPDATE (revoked_at, revoked_by) ON support_access_grants TO axion_app;

-- Sessão de suporte: sessão do operador dentro da organização, presa a uma autorização.
ALTER TABLE sessions ADD COLUMN support_grant_id uuid;

-- Operador vê se existe autorização vigente na organização (sem acesso aos dados dela).
CREATE FUNCTION platform_support_grant(p_tenant uuid)
RETURNS TABLE (id uuid, expires_at timestamptz, reason text, granted_by_name text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT g.id, g.expires_at, g.reason, i.name, g.created_at
    FROM support_access_grants g JOIN identities i ON i.id = g.granted_by
   WHERE g.tenant_id = p_tenant AND g.revoked_at IS NULL AND g.expires_at > now()
   ORDER BY g.expires_at DESC LIMIT 1;
END $$;

-- ---- Exclusão da organização (LGPD) ----
ALTER TABLE tenants
  ADD COLUMN deletion_requested_at timestamptz,
  ADD COLUMN deletion_requested_by uuid REFERENCES identities(id);

-- Agenda (organização precisa estar suspensa) ou cancela a exclusão.
CREATE FUNCTION platform_schedule_deletion(p_tenant uuid, p_schedule boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st text;
BEGIN
  IF coalesce(platform_role(), '') NOT IN ('owner', 'admin') THEN RETURN 'forbidden'; END IF;
  SELECT status INTO st FROM tenants WHERE id = p_tenant;
  IF st IS NULL THEN RETURN 'not_found'; END IF;
  IF p_schedule AND st <> 'suspended' THEN RETURN 'not_suspended'; END IF;
  UPDATE tenants SET deletion_requested_at = CASE WHEN p_schedule THEN now() END,
                     deletion_requested_by = CASE WHEN p_schedule THEN app_identity_id() END
   WHERE id = p_tenant;
  RETURN 'ok';
END $$;

-- A auditoria só pode ser apagada junto com a organização, pela função de expurgo.
CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME LIKE 'audit_events%'
     AND (to_jsonb(OLD)->>'tenant_id') = current_setting('axion.purging_tenant', true) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only';
END $$;

-- Expurgo definitivo: só owner, só depois de 7 dias da exclusão agendada. Devolve o nome para a auditoria da plataforma.
CREATE FUNCTION platform_purge_tenant(p_tenant uuid, p_confirm_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t record;
BEGIN
  IF coalesce(platform_role(), '') <> 'owner' THEN RETURN 'forbidden'; END IF;
  SELECT name, status, deletion_requested_at INTO t FROM tenants WHERE id = p_tenant;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF t.name <> p_confirm_name THEN RETURN 'name_mismatch'; END IF;
  IF t.deletion_requested_at IS NULL OR t.deletion_requested_at > now() - interval '7 days' THEN
    RETURN 'grace_period';
  END IF;
  PERFORM set_config('axion.purging_tenant', p_tenant::text, true);
  DELETE FROM tenants WHERE id = p_tenant;
  PERFORM set_config('axion.purging_tenant', '', true);
  RETURN 'ok';
END $$;

CREATE FUNCTION platform_tenant_lifecycle(p_tenant uuid)
RETURNS TABLE (deletion_requested_at timestamptz, deletion_requested_by text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT t.deletion_requested_at, i.name FROM tenants t LEFT JOIN identities i ON i.id = t.deletion_requested_by WHERE t.id = p_tenant;
END $$;

REVOKE ALL ON FUNCTION platform_tenant_lifecycle(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_tenant_lifecycle(uuid) TO axion_app;
REVOKE ALL ON FUNCTION platform_role(), platform_operators(), platform_add_operator(text, text), platform_set_operator(uuid, text),
  platform_support_grant(uuid), platform_schedule_deletion(uuid, boolean), platform_purge_tenant(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_role(), platform_operators(), platform_add_operator(text, text), platform_set_operator(uuid, text),
  platform_support_grant(uuid), platform_schedule_deletion(uuid, boolean), platform_purge_tenant(uuid, text) TO axion_app;
