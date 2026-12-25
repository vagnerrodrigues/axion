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
# Versão no Console > Sistema: o hash do commit. Fica gravada no .env.prod para que um
# `up -d` fora deste script (reinício, tarefa de logon) não suba a API com versão vazia.
export APP_VERSION="$(git rev-parse --short HEAD)"
sed -i '/^APP_VERSION=/d' .env.prod
echo "APP_VERSION=$APP_VERSION" >> .env.prod
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker image prune -f >/dev/null
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
# Confere pela porta do host; sem resposta, reinicia o proxy (encaminhamento de porta perdido).
env_value() { sed -n "s/^$1=//p" .env.prod | tail -1 | tr -d '"\r '; }
public="$(env_value PUBLIC_URL)"; public="${public%/}"
ca="$(mktemp)"; trap 'rm -f "$ca"' EXIT
if [[ "$public" == https://* ]]; then
  # Em HTTPS o proxy só atende o endereço público, e o certificado é conferido nele.
  url="$public/v1/health"
else
  port="$(env_value HTTP_PORT)"; url="http://localhost:${port:-80}/v1/health"
fi
check() {
  local trust=()
  # A CA própria do Caddy vale só para esta checagem; a verificação de TLS continua ligada.
  if [ "$(env_value CADDYFILE)" = Caddyfile.https ]; then
    docker compose -f docker-compose.prod.yml --env-file .env.prod cp proxy:/data/caddy/pki/authorities/local/root.crt "$ca" >/dev/null 2>&1 || return 1
    trust=(--cacert "$ca")
  fi
  curl -fsS -m 5 --noproxy '*' "${trust[@]}" "$url" >/dev/null 2>&1
}
healthy() { for _ in $(seq "$1"); do check && return 0; sleep 5; done; return 1; }
if ! healthy 24; then
  for round in 1 2; do
    echo "Sem resposta em $url. Reiniciando o proxy (tentativa $round)..."
    docker compose -f docker-compose.prod.yml --env-file .env.prod restart proxy
    healthy 12 && break
    [ "$round" = 2 ] && { echo "AXION não respondeu em $url. Veja 'docker compose logs api proxy'." >&2; exit 1; }
  done
fi
echo "AXION no ar: $url"
