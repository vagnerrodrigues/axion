-- Todo tipo que o sistema conhece passa a ter um tipo cadastrado (ADR-033). A 0041 criou só Problema e Requisição, e o que
-- chegava como dúvida ou mudança (IA, assistente, chamados antigos) ficava sem tipo. Os novos nascem só da equipe: o portal segue
-- com Problema e Requisição até a organização marcar o contrário.

CREATE OR REPLACE FUNCTION tenant_default_ticket_types(p_tenant uuid, p_locale text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  -- Só o que falta: um comportamento que já tem tipo, ou um nome já usado, fica como a organização deixou.
  INSERT INTO ticket_types (tenant_id, name, base_type, portal, sort_order)
  SELECT p_tenant, CASE WHEN p_locale LIKE 'en%' THEN d.en WHEN p_locale LIKE 'es%' THEN d.es ELSE d.pt END, d.base::ticket_type, d.portal,
    d.pos + (SELECT coalesce(max(sort_order) + 1, 0) FROM ticket_types WHERE tenant_id = p_tenant)
  FROM (VALUES
    (0, 'incident',        true,  'Problema',   'Problem',    'Problema'),
    (1, 'service_request', true,  'Requisição', 'Request',    'Solicitud'),
    (2, 'question',        false, 'Dúvida',     'Question',   'Consulta'),
    (3, 'change',          false, 'Mudança',    'Change',     'Cambio'),
    (4, 'problem',         false, 'Causa raiz', 'Root cause', 'Causa raíz')
  ) AS d(pos, base, portal, pt, en, es)
  WHERE NOT EXISTS (SELECT 1 FROM ticket_types k WHERE k.tenant_id = p_tenant AND k.base_type = d.base::ticket_type)
  ON CONFLICT DO NOTHING;
$$;

SELECT tenant_default_ticket_types(id, default_locale::text) FROM tenants;

-- Chamados sem tipo ganham o primeiro ativo do mesmo comportamento, sem contar como alteração (como na 0041).
ALTER TABLE tickets DISABLE TRIGGER USER;
UPDATE tickets t SET type_id = k.id
FROM (SELECT DISTINCT ON (tenant_id, base_type) tenant_id, base_type, id FROM ticket_types WHERE status = 'active'
      ORDER BY tenant_id, base_type, sort_order, name) k
WHERE t.type_id IS NULL AND k.tenant_id = t.tenant_id AND k.base_type = t.type;
ALTER TABLE tickets ENABLE TRIGGER USER;
