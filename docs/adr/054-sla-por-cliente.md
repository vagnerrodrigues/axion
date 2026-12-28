# ADR-054 — SLA por cliente

**Contexto.** O SLA era o do contrato ou o padrão da organização, e só o padrão podia ser criado pela tela.

**Decisão.**
- A empresa cliente pode ter uma política própria (`client_orgs.sla_policy_id`, migração 0062).
- Ordem de escolha no chamado: contrato → cliente → padrão.
- Políticas são criadas e editadas na tela de SLA (admin e gestor). Só admin e gestor definem o SLA de um cliente ou contrato.
- Mudar a política ou o SLA do cliente não refaz os prazos de chamados já abertos. Eles são recalculados quando o chamado muda
  de prioridade, contrato ou empresa (vale a configuração do momento).
