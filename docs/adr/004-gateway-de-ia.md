# ADR-004: Gateway de IA próprio

- Status: aceito (2026-12-17)

## Decisão

Toda chamada a modelo passa por um gateway interno: troca de modelo, limite e custo por tenant, fallback e registro em `ai_runs`. Implementado na fase do AI Service Desk.

## Alternativa descartada

Cada módulo chamar o provedor direto.

## Revisar quando

Nunca: é a base do controle de custo.
