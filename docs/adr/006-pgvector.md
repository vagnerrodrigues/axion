# ADR-006: pgvector no próprio Postgres para RAG

- Status: aceito (2026-12-17)

## Decisão

Embeddings ficam no Postgres e herdam a mesma RLS das demais tabelas.

## Alternativa descartada

Banco vetorial dedicado.

## Revisar quando

Passar de alguns milhões de trechos indexados.
