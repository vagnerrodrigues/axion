# AXION

> **Software proprietário — todos os direitos reservados.** Ver [LICENSE](LICENSE). Não é permitido usar, copiar,
> distribuir ou oferecer como serviço sem autorização por escrito.

**Autonomous Operations Platform** — the intelligence behind every operation.

Monorepo da plataforma. Leia [AGENTS.md](AGENTS.md) para estrutura, regras e comandos, e
[docs/adr](docs/adr) para as decisões de arquitetura.

## Rodando local

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

- Web: http://localhost:3000 (redireciona para /pt-BR, /en ou /es)
- API: http://localhost:4000/v1/health

## Rodando em um servidor (Docker)

Stack completa (Postgres, Redis, migrações, API, web e proxy na porta 80) com um comando.
Passo a passo em [docs/deploy.md](docs/deploy.md).

## API de autenticação (v1)

| Método | Rota | O que faz |
| --- | --- | --- |
| POST | /v1/auth/signup | Cria tenant + admin e devolve sessão |
| POST | /v1/auth/discover | Diz o método de login do e-mail (senha; SSO depois) |
| POST | /v1/auth/login | Login por senha; devolve `ok` ou `select_tenant` |
| POST | /v1/auth/select-tenant | Escolhe o tenant da sessão |
| GET | /v1/auth/me | Identidade, tenant e papel |
| POST | /v1/auth/logout | Revoga a sessão |

Sessão = token opaco no header `Authorization: Bearer`, guardado só como hash SHA-256.
