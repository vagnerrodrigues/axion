# ADR-014: Execução do AXION Flow: fila no Postgres, eventos por gatilho e IA sempre com aprovação

Status: aceito (2026-12-24). Completa o [ADR-009](009-axion-flow-bpmn.md), que escolheu BPMN 2.0 com motor próprio.

## Contexto
O motor (`packages/flow`) existia e passava nos testes, mas nada no produto o chamava: sem tabelas, gatilhos nem telas.

## Decisão
1. **Fila no Postgres, não no BullMQ.** O ADR-009 citava BullMQ. Fica o mesmo padrão da triagem (ADR-012): o evento
   nasce na transação que mudou o chamado, então não há evento perdido nem fantasma, e o Redis não vira ponto de falha.
   O worker roda dentro da API (`FLOW_WORKER=off` desliga) e várias réplicas dividem o trabalho (`SKIP LOCKED`).
2. **Eventos por gatilho no banco** (`tickets`, `ticket_messages`). Cobre tela, portal, catálogo, assistente e o próprio
   fluxo sem depender de cada caminho lembrar de avisar. Organização sem fluxo ativo não gera linha.
3. **O XML é a única fonte.** Gatilho, ação e tarefa ficam em atributos `axion:` do BPMN. Publicar valida, congela uma
   versão (imutável) e liga o fluxo. O que já está rodando termina na versão em que começou.
4. **Ação interna e avanço na mesma transação**: valem uma vez só, mesmo se o processo cair. IA e webhook rodam fora da
   transação e podem se repetir após queda; o webhook manda sempre o mesmo `X-Axion-Delivery` para o destino descartar.
5. **IA propõe, pessoa decide, sem exceção** no fluxo (ADR-010). Não há opção para dispensar a aprovação. Quem aprova
   pode revisar o texto e é o autor da resposta.
6. **Travas de laço**: um fluxo não se redispara com o que ele mesmo mudou, cadeia de no máximo 5 fluxos, no máximo
   1.000 etapas por execução e uma execução em andamento por fluxo e chamado.
7. **Webhook só para destino cadastrado por gestor**, assinado (HMAC-SHA256) e sem alcançar rede interna. O IP é conferido
   na mesma resolução usada para conectar. `WEBHOOK_ALLOW_PRIVATE=on` libera destinos na LAN para servidor próprio.

## Falhas
Erro temporário: 5 tentativas (30 s, 2 min, 8 min, 32 min). Depois, ou em erro definitivo (equipe vazia, HTTP 4xx, limite
da IA), a execução para em `failed`, a gestão recebe aviso e pode retomar da etapa que falhou ou cancelar.

## SLA
- `flow_sla_sweep` roda a cada minuto e marca os estouros de SLA. Antes nada fazia isso: os campos `*_breached` ficavam
  sempre falsos. Marcar estouro não muda a versão do chamado, para não dar conflito em quem está editando.
- **SLA por etapa**: `dueIn` na tarefa de pessoa, em horário de atendimento da política do chamado (ou corrido). Ao
  estourar, avisa ou escala para a gestão.

## Fora do escopo
Eventos de borda, subprocesso, script e gateway inclusivo: o validador recusa. "Esperar resposta ou X dias" é um evento de
mensagem com `axion:timeout`, que segue com `steps.<nó>.timedOut = true`.
