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
| `deploy/update.sh` / `update.ps1` | `git pull` + rebuild + up (Linux / Windows) |
| `deploy/init-env.ps1` | gera o `.env.prod` com senhas aleatórias (Windows) |
| `deploy/backup.ps1` / `restore.ps1` | backup diário (pg_dump + anexos `-attachments.tgz`, retenção) e restauração (Windows) |
| `deploy/ensure-up.ps1` | espera o Docker, sobe a stack e confere `/v1/health` pela porta do host; sem resposta, reinicia o proxy (Docker Desktop às vezes perde o encaminhamento da porta). Chamado pelo `update.ps1` e pela tarefa "AXION Start" |
| `deploy/register-tasks.ps1` | agenda backup diário e subida no logon (Windows, admin) |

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

## Servidor Windows

Funciona com Docker Desktop usando o backend WSL2 (containers Linux). Confira com
`docker info --format "{{.OSType}}"`: tem que responder `linux`. No PowerShell:

```powershell
git clone https://github.com/vagnerrodrigues/axion.git
cd axion
.\deploy\init-env.ps1 -PublicUrl http://<ip-do-servidor>
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

- `.gitattributes` força LF nos scripts que rodam no container, mesmo com `core.autocrlf=true`.
- Se a porta 80 estiver ocupada (IIS, por exemplo), use `-HttpPort 8080` e acesse `http://<ip>:8080`.
- Libere a porta no firewall do Windows (PowerShell como administrador):
  `New-NetFirewallRule -DisplayName "AXION" -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow`
- Para atualizar: `.\deploy\update.ps1`. Se o PowerShell bloquear scripts, rode antes
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- Backup e auto-start (PowerShell como administrador):
  `.\deploy\register-tasks.ps1 -BackupDir E:\AXION-backups -BackupTime 03:00`.
  Backup avulso: `.\deploy\backup.ps1 -Dir E:\AXION-backups`. Restaurar (apaga os dados atuais):
  `.\deploy\restore.ps1 -File E:\AXION-backups\axion-AAAA-MM-DD_HHMM.dump`.
  Guarde os backups em outro disco que não o do WSL e, de tempos em tempos, copie para fora da máquina.
- Para os containers voltarem sozinhos após reiniciar o Windows, deixe o Docker Desktop
  configurado para iniciar com o login (Settings > General).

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

## Banco de dados

Modelo, regras, ajustes do Postgres, PgBouncer e caminho de escala: [docs/database.md](database.md).
Dados de demonstração (organização `axion-demo`, rode uma vez):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod --profile seed run --rm seed
```

## Limites desta versão

- HTTP puro, pensado para rede local. Para expor na internet, aponte um domínio e troque
  `:80` por `seu.dominio.com` no `Caddyfile` (o Caddy emite o certificado sozinho) e
  publique a porta 443.
- `migrate` define a senha do papel `axion_app` a partir de `APP_DB_PASSWORD`. Em ambiente
  gerenciado (RDS etc.), provisione o papel fora daqui.

## Modelo da busca semântica

O serviço `embeddings` (llama.cpp + BGE-M3) roda no próprio servidor. Na primeira subida ele baixa o modelo do
Hugging Face (635 MB) para o volume `axion_models`; depois não precisa mais de internet. Usa até 2 GB de memória
(`EMBEDDINGS_MEMORY`) e 4 threads (`EMBEDDINGS_THREADS`). Enquanto o modelo não responde, a busca funciona só por
palavras e a tela Conhecimento mostra "Aguardando o modelo de busca". Acompanhar: `docker compose ... logs -f embeddings`.
O volume não entra no backup: os vetores estão no banco e o modelo é baixado de novo.

## Anexos dos chamados

Ficam no volume `attachments` do serviço `api` (`/data/attachments`). O `backup.ps1` gera, junto do dump,
`axion-<data>-attachments.tgz`. Para restaurar os anexos:

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.prod cp E:\AXION-backups\axion-<data>-attachments.tgz api:/tmp/att.tgz
docker compose -f docker-compose.prod.yml --env-file .env.prod exec api tar -xzf /tmp/att.tgz -C /data
```
