# Deploy em servidor próprio (Docker)

Sobe o AXION inteiro em uma máquina Linux com Docker: Postgres (pgvector), Redis,
migrações, API NestJS, web Next.js e um proxy Caddy na porta 80.

```
navegador ──► :80 proxy (Caddy) ──► /v1/*  → api:4000 ──► postgres / redis
                                └─► resto  → web:3000
```

Tudo sai pela mesma origem, então não há CORS nem URL da API embutida no build do front.
Postgres e Redis não ficam expostos fora do Docker.

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `Dockerfile` | alvos `api` (também roda `migrate`) e `web` (Next standalone) |
| `docker-compose.prod.yml` | a stack completa |
| `deploy/Caddyfile` | roteamento do proxy |
| `deploy/env.prod.example` | modelo do `.env.prod` (senhas, IP, porta) |
| `deploy/update.sh` | `git pull` + rebuild + up |

## Primeira subida

Pré-requisitos no servidor: Docker com o plugin `compose` (`docker compose version`) e `git`.
O build baixa pacotes do npm e a fonte Inter do Google, então o servidor precisa de internet.

```bash
git clone https://github.com/vagnerrodrigues/axion.git
cd axion
cp deploy/env.prod.example .env.prod
# edite .env.prod: senhas (openssl rand -hex 24) e PUBLIC_URL=http://<ip-do-servidor>
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

O primeiro build leva alguns minutos. Depois, abra `http://<ip-do-servidor>` e use
"Crie sua organização" para o primeiro acesso.

## Operação

```bash
./deploy/update.sh                                                         # atualizar
docker compose -f docker-compose.prod.yml --env-file .env.prod ps          # status
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f api # logs
docker compose -f docker-compose.prod.yml --env-file .env.prod down        # parar (mantém os dados)
```

Os dados ficam nos volumes `axion_pgdata` e `axion_redisdata`. `down -v` apaga tudo.

Backup do banco:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec -T postgres \
  pg_dump -U axion_owner axion | gzip > axion-$(date +%F).sql.gz
```

## Limites desta versão

- HTTP puro, pensado para rede local. Para expor na internet, aponte um domínio e troque
  `:80` por `seu.dominio.com` no `Caddyfile` (o Caddy emite o certificado sozinho) e
  publique a porta 443.
- `migrate` define a senha do papel `axion_app` a partir de `APP_DB_PASSWORD`. Em ambiente
  gerenciado (RDS etc.), provisione o papel fora daqui.
