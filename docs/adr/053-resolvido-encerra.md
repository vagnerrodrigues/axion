# ADR-053 — Resolvido encerra o atendimento para o cliente

**Contexto.** Chamado resolvido aceitava mensagem do cliente (que reabria) e o fechado podia ser reaberto pelo cliente em 7 dias
(ADR-030). A pesquisa de satisfação só saía no fechamento, que pode vir dias depois ou nunca.

**Decisão.**
- Resolvido, fechado e cancelado não recebem mensagem pública nem anexo, do cliente ou da equipe. Nota interna e horas continuam.
- O cliente não reabre. Se o problema continua, abre um chamado novo ligado ao anterior (`tickets.related_ticket_id`, migração 0061).
- Reabrir é ação explícita da equipe (botão "Reabrir chamado" ou troca de status).
- A CSAT sai quando o chamado é resolvido (padrão; "só ao fechar" segue configurável) e ignora o intervalo mínimo entre e-mails,
  que passa a valer só para a NPS. Continua uma pesquisa por chamado.

Substitui a parte de reabertura pelo cliente da ADR-030.
