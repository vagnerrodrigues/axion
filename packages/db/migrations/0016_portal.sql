-- Portal do cliente: a pessoa (contato de uma empresa) recebe convite e cria a própria senha.
-- O convite aponta para o contato; ao aceitar, o contato fica ligado à identidade (client_contacts.identity_id).

ALTER TABLE invitations ADD COLUMN contact_id uuid;
ALTER TABLE invitations ADD CONSTRAINT invitations_contact_fk
  FOREIGN KEY (tenant_id, contact_id) REFERENCES client_contacts (tenant_id, id) ON DELETE CASCADE;
-- Convite de portal é sempre de solicitante.
ALTER TABLE invitations ADD CONSTRAINT invitations_contact_requester CHECK (contact_id IS NULL OR role = 'requester');

-- Uma identidade é no máximo uma pessoa por organização.
CREATE UNIQUE INDEX client_contacts_tenant_identity ON client_contacts (tenant_id, identity_id) WHERE identity_id IS NOT NULL;

-- O preview/aceite do convite (função SECURITY DEFINER, sem tenant no contexto) passa a devolver o contato.
DROP FUNCTION invitation_by_token(text);
CREATE FUNCTION invitation_by_token(p_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, tenant_name text, email citext, role member_role,
               expires_at timestamptz, accepted_at timestamptz, revoked_at timestamptz, contact_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i.tenant_id, t.name, i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at, i.contact_id
  FROM invitations i JOIN tenants t ON t.id = i.tenant_id
  WHERE i.token_hash = p_hash
$$;
REVOKE ALL ON FUNCTION invitation_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION invitation_by_token(text) TO axion_app;
