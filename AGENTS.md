# AXION — regras do repositório

AXION é uma Autonomous Operations Platform (SaaS multi-tenant). O MVP é um service desk com IA
governada para prestadores de serviço de TI. Visão e decisões: ver `docs/`.

## Estrutura

- `apps/web` — Next.js 16 (App Router) + next-intl. Rotas sempre em `app/[locale]/...`.
- `apps/api` — NestJS 12 (ESM), rotas em `/v1`.
- `packages/db` — Drizzle + migrações SQL em `packages/db/migrations` + testes de isolamento.
- `packages/flow` — motor BPMN do AXION Flow, catálogo de gatilhos e ações, modelos prontos (ADR-009 e 014), formulários de processo (ADR-022).
- `packages/ui` — tokens do design system (`@axion/ui/tokens.css`).
- `packages/config` — tsconfig base.

## Regras que não se negociam

1. **Multi-tenant:** toda tabela com `tenant_id` precisa de RLS `ENABLE` + `FORCE` + política.
   O teste `packages/db/test/rls-guard.test.ts` quebra o CI se faltar.
   Referência entre tabelas de tenant é FK composta `(tenant_id, x_id)` (FK comum ignora RLS);
   pessoa atribuída referencia `memberships (tenant_id, identity_id)`. Ver `docs/database.md`.
2. **Acesso a dados de tenant só via `withContext(db, { tenantId, identityId }, fn)`.** A API conecta
   com o papel `axion_app` (sem BYPASSRLS). `DATABASE_URL` (dono) é só para migrações.
3. **Auditoria append-only:** ações relevantes de pessoas, agentes de IA e sistema chamam
   `AuditService.record(tx, ...)` na mesma transação. Nunca UPDATE/DELETE em `audit_events`.
4. **i18n desde o dia 1:** nenhum texto de interface fixo no código. Toda chave existe em
   `apps/web/messages/{pt-BR,en,es}.json` (checado por `scripts/check-messages.mjs`).
5. **Segredos** só por variável de ambiente; nunca no código. Ver `.env.example`.
6. **Nada é "pronto" sem teste.** Migração nova = teste de isolamento cobrindo a tabela.

## Comandos

```bash
cp .env.example .env
pnpm install
pnpm infra:up        # Postgres (pgvector) + Redis via Docker
pnpm db:migrate
pnpm dev             # web :3000, api :4000
pnpm test            # isolamento entre tenants, auth e i18n
```
