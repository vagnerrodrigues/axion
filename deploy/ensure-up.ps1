# Garante a stack no ar e acessivel pela porta do host (usado pelo update.ps1 e pela tarefa "AXION Start").
# O Docker Desktop as vezes para de encaminhar a porta do host para o proxy depois de recriar
# containers ("Empty reply from server" por fora, tudo 200 por dentro). Reiniciar o proxy resolve.
param([switch]$SkipUp, [int]$WaitDockerSeconds = 600)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
$compose = @("-f", "docker-compose.prod.yml", "--env-file", ".env.prod")

$deadline = (Get-Date).AddSeconds($WaitDockerSeconds)
while ($true) {
  docker info *> $null
  if ($LASTEXITCODE -eq 0) { break }
  if ((Get-Date) -gt $deadline) { throw "Docker nao respondeu em $WaitDockerSeconds s." }
  Start-Sleep 10
}
if (-not $SkipUp) {
  docker compose @compose up -d
  if ($LASTEXITCODE -ne 0) { throw "up -d falhou (codigo $LASTEXITCODE)." }
}

$port = "80"
$line = Select-String -Path ".env.prod" -Pattern '^HTTP_PORT=(\d+)' | Select-Object -First 1
if ($line) { $port = $line.Matches[0].Groups[1].Value }
$url = "http://localhost:$port/v1/health"

function Test-Health([int]$Tries) {
  for ($i = 1; $i -le $Tries; $i++) {
    try {
      $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
      if ($r.StatusCode -eq 200) { return $true }
    } catch { }
    Start-Sleep 5
  }
  return $false
}

# Primeira tentativa: ate ~2 min (migracao e API subindo).
if (Test-Health 24) { Write-Host "AXION no ar: $url"; exit 0 }
for ($round = 1; $round -le 2; $round++) {
  Write-Host "Sem resposta em $url. Reiniciando o proxy (tentativa $round)..."
  docker compose @compose restart proxy
  if (Test-Health 12) { Write-Host "AXION no ar apos reiniciar o proxy: $url"; exit 0 }
}
docker compose @compose ps
throw "AXION nao respondeu em $url. Veja 'docker compose logs api proxy'."
