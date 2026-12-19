#!/usr/bin/env bash
# Atualiza o AXION no servidor: baixa o código novo, reconstrói e sobe.
# As migrações rodam sozinhas (serviço "migrate") antes da API subir.
set -euo pipefail
cd "$(dirname "$0")/.."
git pull --ff-only
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker image prune -f >/dev/null
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
