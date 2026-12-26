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
| `deploy/ensure-up.ps1` | espera o Docker, sobe a stack e confere `/v1/health` pela porta do host; sem resposta, reinicia o proxy (Docker Desktop às vezes perde o encaminhamento da porta). Registra tudo em `axion-start.log`, na pasta acima do repositório. Chamado pelo `update.ps1` e pela tarefa "AXION Start" |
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
- Se a subida no logon falhar, veja `axion-start.log` (ao lado da pasta do repositório; vira `axion-start.log.1` ao passar de 1 MB).
  Uma linha `AVISO: a execucao anterior nao registrou o fim` indica janela fechada, logoff ou reinício no meio da subida.
  A tarefa roda com a janela oculta; quem a registrou antes precisa rodar o `register-tasks.ps1` de novo.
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

## Modelo de IA

A IA é da própria plataforma (ADR-015): a API fala com um servidor de modelo em `AI_LOCAL_URL`, em qualquer host. Sem esse
endereço, a IA fica desligada. Nenhum texto sai para provedor externo.

### Neste servidor, em CPU
No `.env.prod`, troque a linha `AI_PROVIDER=mock` por estas e rode o `update.ps1`:

```
COMPOSE_PROFILES=llm
AI_LOCAL_URL=http://llm:8080
AI_PROVIDER=local
```

- Na primeira subida, o serviço `llm` baixa o S5-nano (2,8 GB) para o volume `axion_models`. Confira o disco antes. Até terminar,
  a tela avisa que a IA está fora do ar e o portal mostra o formulário de chamado.
- Memória: usa de 5 a 6 GB, com teto de 7 GB (`LLM_MEMORY`). No Docker Desktop, o WSL2 costuma ficar com metade da memória da máquina:
  em um servidor de 16 GB, aumente para 12 GB no `.wslconfig` antes de ligar.
- `LLM_THREADS` (padrão 6): use o número de núcleos físicos, menos os que o banco e a API precisam.
- Atende 2 conversas ao mesmo tempo; as outras esperam. `LLM_CTX` dividido por `LLM_PARALLEL` tem de ser igual a `AI_LOCAL_CONTEXT`.
- Ao subir, a API manda o modelo ler as instruções. Em CPU, isso leva de um a três minutos, e nesse tempo as respostas demoram mais.
- Acompanhar: `docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f llm`.

### Com placa NVIDIA
Exige driver NVIDIA **570 ou mais novo** no Windows/host (a imagem usa CUDA 12.8) e os contêineres enxergando a placa. Confira os dois antes:

```powershell
nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv
docker run --rm --gpus all --entrypoint nvidia-smi ghcr.io/ggml-org/llama.cpp:server-cuda -L
```

Para uma placa de 6 GB (testado numa GTX 1660, driver 621.47), no `.env.prod`:

```
COMPOSE_PROFILES=llm-gpu,voice
AI_PROVIDER=local
AI_LOCAL_URL=http://llm:8080
LLM_CTX=16384
LLM_PARALLEL=1
```

- Sem voz, use só `COMPOSE_PROFILES=llm-gpu`. Voz e escuta continuam na CPU.
- `LLM_PARALLEL=1`: uma resposta por vez, as outras esperam na fila. `LLM_CTX / LLM_PARALLEL` continua igual a `AI_LOCAL_CONTEXT` (16384).
- Trocando de CPU para placa, remova o contêiner antigo antes de rodar o `update.ps1`, senão os dois ficam no ar:
  `docker compose -f docker-compose.prod.yml --env-file .env.prod --profile llm rm -sf llm`.
- Para voltar para a CPU: `COMPOSE_PROFILES=llm,voice`, remova o `llm-gpu` (`--profile llm-gpu rm -sf llm-gpu`) e rode o `update.ps1`.
- O modelo cabe nos 6 GB com folga pequena (3,7 GB em uso na medição). O que não couber fica na CPU.

### Em outra máquina ou na nuvem
Suba lá qualquer servidor no formato da API da OpenAI e, no `.env.prod` do AXION, deixe `COMPOSE_PROFILES` sem `llm` e informe
`AI_LOCAL_URL`, `AI_LOCAL_MODEL` e `AI_LOCAL_API_KEY`. Exemplo com llama.cpp:

```bash
docker run -d --restart unless-stopped -p 8080:8080 -v models:/models -e LLAMA_CACHE=/models -e HF_HOME=/models \
  -e LLAMA_API_KEY="$CHAVE" ghcr.io/ggml-org/llama.cpp:server \
  --hf-repo maritaca-ai/S5-nano-GGUF:Q4_K_M --no-mmproj --alias S5-nano --jinja --ctx-size 32768 --parallel 2
```

As conversas passam por esse caminho: use rede privada ou HTTPS, sempre com chave, e nunca deixe a porta aberta na internet.

| Onde | Custo aproximado | Quando |
|---|---|---|
| Servidor atual, GTX 1660 de 6 GB | sem custo extra | em uso: uma resposta por vez |
| Servidor atual, CPU | sem custo extra | reserva, se a placa não estiver disponível |
| AWS São Paulo, `c7i.2xlarge` (8 vCPU, 16 GB, sem placa) | US$ 0,55/h, ~US$ 402/mês | poucos usuários ao mesmo tempo |
| AWS São Paulo, `g4dn.xlarge` (placa T4 de 16 GB) | US$ 0,894/h, ~US$ 653/mês | produção: resposta rápida e modelo maior |
| Placa alugada por hora (RunPod, A5000 de 24 GB) | US$ 0,27/h, ~US$ 197/mês | mais barato; confira o país antes, por causa da LGPD |

Preços sob demanda consultados em dezembro de 2026, mês de 730 horas, sem disco nem tráfego.

### O que foi medido
S5-nano Q4_K_M no servidor atual, em 26/12/2026:

| | CPU | GTX 1660 6 GB |
|---|---|---|
| Escrita (tokens/s) | 9,0 / 9,2 / 4,2 | ~52, estável |
| Prompt de 25 tokens | 0,9 a 1,6 s | 193 a 264 ms |
| Prompt de 2.521 tokens | não medido | 10,4 s (243 tokens/s) |
| Memória de vídeo | não usa | 3,7 de 6,1 GB |
| RAM do contêiner do modelo | 4,6 GB | 2,9 GB |

Antes disso, S5-nano Q4_K_M em 4 núcleos de nuvem, sem placa: lê cerca de 50 tokens por segundo e escreve 4 a 5. Resposta simples: 5 a 30 s.
Resposta que consulta a base ou os chamados: 45 s a mais de 2 min. O texto aparece enquanto é escrito, em geral a partir de 2 a 5 s.
Outro servidor muda esses números: meça antes de decidir a máquina.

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
