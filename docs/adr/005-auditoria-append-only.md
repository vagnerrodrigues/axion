# ADR-005: Auditoria append-only com tipo de ator

- Status: aceito (2026-12-17)

## Decisão

`audit_events` registra pessoa, agente de IA ou sistema, sempre na mesma transação da ação. O papel da aplicação só tem INSERT/SELECT e um trigger bloqueia UPDATE/DELETE.

## Alternativa descartada

Log de aplicação comum.

## Revisar quando

Volume exigir armazenamento separado.
