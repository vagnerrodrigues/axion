-- Chamado resolvido está encerrado para o cliente (ADR-053): quem ainda tem o problema abre outro, ligado ao anterior.
ALTER TABLE tickets ADD COLUMN related_ticket_id uuid;
ALTER TABLE tickets ADD CONSTRAINT tickets_related_fk
  FOREIGN KEY (tenant_id, related_ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE SET NULL (related_ticket_id);
ALTER TABLE tickets ADD CONSTRAINT tickets_related_not_self CHECK (related_ticket_id <> id);
CREATE INDEX tickets_related ON tickets (tenant_id, related_ticket_id) WHERE related_ticket_id IS NOT NULL;

-- A pesquisa de satisfação sai assim que o atendimento acaba (resolvido), sem esperar o fechamento automático.
ALTER TABLE notification_settings ALTER COLUMN csat_on SET DEFAULT 'resolved';
UPDATE notification_settings SET csat_on = 'resolved' WHERE csat_on = 'closed';
