-- SLA por cliente (ADR-054). Ordem de escolha no chamado: contrato → cliente → padrão da organização.
ALTER TABLE client_orgs
  ADD COLUMN sla_policy_id uuid,
  ADD CONSTRAINT client_orgs_sla_policy_fk FOREIGN KEY (tenant_id, sla_policy_id)
    REFERENCES sla_policies (tenant_id, id) ON DELETE SET NULL (sla_policy_id);
CREATE INDEX client_orgs_sla_policy ON client_orgs (tenant_id, sla_policy_id) WHERE sla_policy_id IS NOT NULL;
