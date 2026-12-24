# ADR-030: Fechamento, reabertura e relógio de SLA do chamado

Status: aceito (2026-12-24)

## Contexto
O Vagner pediu que chamado fechado não aceite mais complemento e que possa ser reaberto. A API já recusava mensagem do cliente em
chamado fechado, mas não havia como ele reabrir, a equipe ainda conseguia responder e cada caminho mudava o status do seu jeito: alguns
esqueciam o relógio de SLA ou o histórico.

## Decisão
| Status | Cliente escreve | Equipe responde ao cliente | Nota interna e horas | Volta a atender |
|---|---|---|---|---|
| Resolvido | sim, e isso devolve o chamado para Em atendimento | sim | sim | mensagem do cliente ou a equipe |
| Fechado | não (409 `ticket_closed`) | não (409 `ticket_closed`) | sim | cliente em até 7 dias, com motivo; equipe a qualquer momento |
| Cancelado | não (409 `ticket_closed`) | não (409 `ticket_closed`) | sim | só a equipe |

1. **Resolvido e Fechado são coisas diferentes.** Resolvido é a solução entregue, esperando o cliente confirmar. Fechado é o fim.
2. **Reabrir pelo portal** (`POST /v1/portal/tickets/:id/reopen`) exige o motivo, que vira mensagem na conversa. O prazo é `REOPEN_DAYS`, em
   `portal.ts`, contado do fechamento. Depois dele o cliente abre outro chamado. Ler e baixar anexos continua liberado sempre.
3. **Horas depois de fechado continuam permitidas**, porque o apontamento atrasado é rotina. Quem trava horas é o período do contrato (409 `period_closed`).
4. **Toda troca de status passa por `TicketsService.statusPatch`** e grava `changes.status` na auditoria, também quando é automática.
5. **O relógio de SLA para** em aguardando, em espera, resolvido, fechado e cancelado. Ao voltar, os prazos andam os minutos **úteis** parados,
   no calendário da política. Antes andavam o tempo corrido, e uma espera de fim de semana dava dois dias de folga. `sla_paused_minutes` passa a ser em minutos úteis.
6. **Chamado do portal entra no contrato ativo do cliente** quando só existe um. Com dois ou mais, fica sem contrato e a equipe escolhe na tela.

## Consequências
- Prazo já estourado não é perdoado por pausa nem por reabertura.
- Fluxo automático ainda pode escrever em chamado fechado (ex.: pedir avaliação), pois não é conversa de pessoas.
- Não há fechamento automático de chamado resolvido há muitos dias.
