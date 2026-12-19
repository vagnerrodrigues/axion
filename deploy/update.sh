#!/usr/bin/env bash
# Atualiza o AXION no servidor: baixa o código novo, reconstrói e sobe.
# As migrações rodam sozinhas (serviço "migrate") antes da API subir.
set -euo pipefail
cd "$(dirname "$0")/.."
git pull --ff-only
# Chave de cifra (MFA): gera uma vez se o .env.prod ainda não tiver.
if ! grep -Eq '^APP_ENCRYPTION_KEY=[0-9a-fA-F]{64}' .env.prod; then
  sed -i '/^APP_ENCRYPTION_KEY=/d' .env.prod
  echo "APP_ENCRYPTION_KEY=$(openssl rand -hex 32)" >> .env.prod
  echo "APP_ENCRYPTION_KEY gerada no .env.prod (guarde junto com o backup)."
fi
# Versão no Console > Sistema: o hash do commit (a variável do shell vale mais que o .env.prod).
export APP_VERSION="$(git rev-parse --short HEAD)"
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker image prune -f >/dev/null
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
