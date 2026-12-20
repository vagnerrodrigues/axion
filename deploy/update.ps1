# Atualiza o AXION num servidor Windows (Docker Desktop): baixa o codigo novo, reconstroi e sobe.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
# Comandos externos nao disparam o ErrorActionPreference: confere o codigo de saida de cada um.
function Invoke-Step([string]$Name, [scriptblock]$Cmd) {
  & $Cmd
  if ($LASTEXITCODE -ne 0) { throw "$Name falhou (codigo $LASTEXITCODE). Nada foi trocado se o erro foi no build." }
}
Invoke-Step "git pull" { git pull --ff-only }
# Chave de cifra (MFA): gera uma vez se o .env.prod ainda nao tiver.
$envFile = Join-Path (Get-Location) ".env.prod"
if (-not (Select-String -Path $envFile -Pattern '^APP_ENCRYPTION_KEY=[0-9a-fA-F]{64}' -Quiet)) {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $key = -join ($bytes | ForEach-Object { '{0:x2}' -f $_ })
  $lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^APP_ENCRYPTION_KEY=' }) + "APP_ENCRYPTION_KEY=$key"
  [System.IO.File]::WriteAllLines($envFile, $lines)
  Write-Host "APP_ENCRYPTION_KEY gerada no .env.prod (guarde junto com o backup)."
}
# Versao no Console > Sistema: o hash do commit. Fica gravada no .env.prod para que um
# `up -d` fora deste script (tarefa "AXION Start" no logon) nao suba a API com versao vazia.
$env:APP_VERSION = (git rev-parse --short HEAD)
$lines = @(Get-Content $envFile | Where-Object { $_ -notmatch '^APP_VERSION=' }) + "APP_VERSION=$($env:APP_VERSION)"
[System.IO.File]::WriteAllLines($envFile, $lines)
Invoke-Step "build" { docker compose -f docker-compose.prod.yml --env-file .env.prod build }
Invoke-Step "up" { docker compose -f docker-compose.prod.yml --env-file .env.prod up -d }
docker image prune -f | Out-Null
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
# Confere pela porta do host; se o Docker Desktop perdeu o encaminhamento, reinicia o proxy.
& (Join-Path $PSScriptRoot "ensure-up.ps1") -SkipUp
