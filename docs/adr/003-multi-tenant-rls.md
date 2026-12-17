# ADR-003: Banco compartilhado com tenant_id e Row-Level Security

- Status: aceito (2026-12-17)

## Decisão

Toda tabela de tenant tem RLS ENABLE + FORCE e política por `app.tenant_id`, definido por transação em `withContext`. A API usa o papel `axion_app` sem BYPASSRLS. Identidades e sessões são globais porque uma pessoa pode pertencer a vários tenants. Teste-guarda no CI impede tabela nova sem RLS.

## Alternativa descartada

Schema ou banco por tenant.

## Revisar quando

Cliente enterprise exigir isolamento físico.
