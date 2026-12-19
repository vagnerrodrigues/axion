# Atualiza o AXION num servidor Windows (Docker Desktop): baixa o codigo novo, reconstroi e sobe.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
git pull --ff-only
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker image prune -f | Out-Null
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
