# ADR-032: Chamado precisa de responsável para a equipe interagir

Status: aceito (2026-12-24)

## Contexto
O Vagner definiu que ninguém da equipe interage num chamado sem responsável. O sistema pergunta se a pessoa assume; se ela não quer, só lê.
Com responsável definido, os demais continuam podendo interagir sem assumir.

## Decisão
1. **A regra está na API.** Sem responsável, responder, anotar, anexar, apontar, editar ou excluir horas e alterar o chamado (inclusive o
   status) devolvem 409 `assignee_required`. A tela pergunta antes, mas não é ela que garante.
2. **Encaminhar é livre:** definir a pessoa ou a fila não exige responsável, senão a coordenação não conseguiria distribuir.
3. **Assumir** é `POST /v1/tickets/:id/assume`. A linha é travada: se duas pessoas aceitam ao mesmo tempo, fica com a primeira, e a segunda
   recebe 409 `already_assigned` com o nome. Ela pode seguir interagindo. A atribuição vai para a auditoria com `assumed: true`.
4. **Fora da regra:** cliente no portal, fluxos, aprovações de requisição e a aceitação da sugestão da triagem, que classifica a fila antes de haver dono.
5. Pedido feito pelo assistente e token de API seguem a mesma regra de quem os usa.

## Consequências
- Retirar o responsável volta a travar o chamado para a equipe.
