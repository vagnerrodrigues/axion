-- Solicitações de nova organização (cadastro público com aprovação no Console da plataforma).
-- Global (sem tenant_id): a pessoa ainda não tem organização. Quem pediu vê só o próprio pedido;
-- o operador lê e decide por funções SECURITY DEFINER.
CREATE TABLE tenant_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_id       uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  organization_name text NOT NULL CHECK (length(organization_name) BETWEEN 2 AND 120),
  locale            locale_code NOT NULL DEFAULT 'pt-BR',
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by        uuid REFERENCES identities(id),
  decided_at        timestamptz,
  created_tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
-- Um pedido aberto por pessoa.
CREATE UNIQUE INDEX tenant_requests_one_pending ON tenant_requests (identity_id) WHERE status = 'pending';

ALTER TABLE tenant_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_requests_own_read ON tenant_requests FOR SELECT USING (identity_id = app_identity_id());
CREATE POLICY tenant_requests_create ON tenant_requests FOR INSERT WITH CHECK (status = 'pending' AND decided_at IS NULL AND created_tenant_id IS NULL);
GRANT SELECT, INSERT ON tenant_requests TO axion_app;

CREATE FUNCTION platform_tenant_requests(p_status text)
RETURNS TABLE (id uuid, organization_name text, locale locale_code, status text, created_at timestamptz, decided_at timestamptz,
               requester_id uuid, requester_name text, requester_email text, created_tenant_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT r.id, r.organization_name, r.locale, r.status, r.created_at, r.decided_at, i.id, i.name, i.email::text, r.created_tenant_id
  FROM tenant_requests r JOIN identities i ON i.id = r.identity_id
  WHERE p_status IS NULL OR r.status = p_status
  ORDER BY r.created_at DESC LIMIT 500;
END $$;

-- Fecha o pedido. Só muda se ainda estiver pendente (duas aprovações simultâneas não criam duas organizações).
CREATE FUNCTION platform_decide_tenant_request(p_id uuid, p_status text, p_tenant uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'invalid status'; END IF;
  UPDATE tenant_requests SET status = p_status, decided_at = now(), decided_by = app_identity_id(), created_tenant_id = p_tenant
   WHERE id = p_id AND status = 'pending';
  RETURN FOUND;
END $$;

-- Lê um pedido pendente para aprovar (o operador ainda não está no contexto da organização nova).
CREATE FUNCTION platform_pending_request(p_id uuid)
RETURNS TABLE (identity_id uuid, organization_name text, locale locale_code)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT is_platform_admin() THEN RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT r.identity_id, r.organization_name, r.locale FROM tenant_requests r WHERE r.id = p_id AND r.status = 'pending';
END $$;

REVOKE ALL ON FUNCTION platform_tenant_requests(text), platform_decide_tenant_request(uuid, text, uuid), platform_pending_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_tenant_requests(text), platform_decide_tenant_request(uuid, text, uuid), platform_pending_request(uuid) TO axion_app;
