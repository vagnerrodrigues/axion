# Atualiza o AXION num servidor Windows (Docker Desktop): baixa o codigo novo, reconstroi e sobe.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
# Comandos externos nao disparam o ErrorActionPreference: confere o codigo de saida de cada um.
function Invoke-Step([string]$Name, [scriptblock]$Cmd) {
  & $Cmd
  if ($LASTEXITCODE -ne 0) { throw "$Name falhou (codigo $LASTEXITCODE). Nada foi trocado se o erro foi no build." }
}
Invoke-Step "git pull" { git pull --ff-only }
Invoke-Step "build" { docker compose -f docker-compose.prod.yml --env-file .env.prod build }
Invoke-Step "up" { docker compose -f docker-compose.prod.yml --env-file .env.prod up -d }
docker image prune -f | Out-Null
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
