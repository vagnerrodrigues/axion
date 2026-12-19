# ADR-009: AXION Flow com BPMN 2.0 e motor próprio

- Status: aceito (2026-12-19)

## Decisão

O AXION Flow orquestra processos com BPMN 2.0 como formato (XML versionado por tenant).
A execução é feita por um motor próprio em TypeScript sobre Postgres e BullMQ, cobrindo um
subconjunto do padrão: eventos de início e fim, tarefa humana, tarefa de serviço, tarefa de agente
de IA (com aprovação e auditoria), gateways exclusivo e paralelo, timer e mensagem.
No MVP entram o motor, as tabelas com RLS e os fluxos internos de escalonamento de SLA e
aprovação de ação de IA. O editor visual (provavelmente bpmn-js) vem depois do piloto.

## Alternativa descartada

Camunda 8 (Zeebe): desde a 8.6 o uso em produção exige licença comercial.

## Revisar quando

O subconjunto BPMN necessário crescer além do que um time pequeno consegue manter, ou se a
marca obrigatória do bpmn-js prejudicar a experiência do editor.
