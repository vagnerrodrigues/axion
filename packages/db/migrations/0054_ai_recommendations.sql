-- Recomendações da Central da IA: o que a organização decidiu sobre cada uma. A recomendação em si
-- é calculada dos dados; aqui só fica a decisão, e a auditoria guarda o histórico. Ver docs/adr/045-acompanhamento.md.
CREATE TABLE ai_recommendations (
  tenant_id      uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  key            text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  status         text NOT NULL CHECK (status IN ('approved', 'rejected', 'postponed', 'task', 'forwarded')),
  -- Quantas ocorrências havia na hora: se crescer, a recomendação volta a aparecer.
  evidence_count integer NOT NULL,
  postpone_until timestamptz,
  ticket_id      uuid,
  decided_by     uuid,
  decided_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE SET NULL (ticket_id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships (tenant_id, identity_id) ON DELETE SET NULL (decided_by)
);
ALTER TABLE ai_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_recommendations FORCE ROW LEVEL SECURITY;
CREATE POLICY ai_recommendations_tenant ON ai_recommendations USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON ai_recommendations TO axion_app;
