-- Estação de atendimento: apontamento gerado por mensagem e leitura da conversa pelo solicitante.

-- 1) Apontamento ligado à mensagem que o gerou (no máximo um por mensagem: evita duplicidade).
--    FK composta (tenant_id, message_id): FK comum ignoraria a RLS.
ALTER TABLE time_entries ADD COLUMN message_id uuid;
ALTER TABLE time_entries ADD CONSTRAINT time_entries_message_fk
  FOREIGN KEY (tenant_id, message_id) REFERENCES ticket_messages (tenant_id, id);
CREATE UNIQUE INDEX time_entries_message ON time_entries (tenant_id, message_id) WHERE message_id IS NOT NULL;

-- Apontamentos já gravados junto com a mensagem (mesmo texto, mesma pessoa, mesmo instante) ganham o vínculo.
-- Fora de períodos fechados: a trava de período (0012) não deixa alterar esses registros.
UPDATE time_entries e SET message_id = m.id
FROM ticket_messages m
WHERE e.message_id IS NULL AND e.ticket_id = m.ticket_id AND e.tenant_id = m.tenant_id
  AND e.identity_id = m.author_id AND e.description = left(m.body, 2000)
  AND abs(extract(epoch FROM e.created_at - m.created_at)) < 5
  AND NOT EXISTS (SELECT 1 FROM time_entries x WHERE x.tenant_id = m.tenant_id AND x.message_id = m.id)
  AND NOT EXISTS (SELECT 1 FROM contract_periods p WHERE p.tenant_id = e.tenant_id AND p.contract_id = e.contract_id
                    AND e.work_date BETWEEN p.period_start AND p.period_end);

-- 2) Última leitura da conversa por pessoa (portal do cliente marca ao abrir o chamado).
--    Dá o "Lida às" das respostas da equipe sem mexer em tickets (versão e updated_at intactos).
CREATE TABLE ticket_reads (
  tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  ticket_id    uuid NOT NULL,
  identity_id  uuid NOT NULL,
  last_read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, ticket_id, identity_id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE ticket_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY ticket_reads_tenant ON ticket_reads USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());
GRANT SELECT, INSERT, UPDATE ON ticket_reads TO axion_app;
