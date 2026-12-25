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

function Get-EnvValue([string]$Name) {
  $line = Select-String -Path ".env.prod" -Pattern "^$Name=(.+)$" | Select-Object -Last 1
  if ($line) { return $line.Matches[0].Groups[1].Value.Trim().Trim('"') }
  return ""
}
$public = (Get-EnvValue "PUBLIC_URL").TrimEnd("/")
$https = $public.StartsWith("https://")
if ($https) {
  # Em HTTPS o proxy so atende o endereco publico, e o certificado e conferido nele.
  $url = "$public/v1/health"
} else {
  $port = Get-EnvValue "HTTP_PORT"
  if (-not $port) { $port = "80" }
  $url = "http://localhost:$port/v1/health"
}
$ca = Join-Path ([System.IO.Path]::GetTempPath()) "axion-caddy-root.crt"

# A CA propria do Caddy (Caddyfile.https) vale so para esta checagem: nada e instalado nem desligado.
# O arquivo so existe depois do primeiro acesso, por isso a copia e tentada a cada volta.
function Test-Https {
  $trust = @()
  if ((Get-EnvValue "CADDYFILE") -eq "Caddyfile.https") {
    Remove-Item $ca -ErrorAction SilentlyContinue
    $ErrorActionPreference = "Continue"
    docker compose @compose cp proxy:/data/caddy/pki/authorities/local/root.crt $ca 2>&1 | Out-Null
    if (-not (Test-Path $ca)) { return $false }
    # A CA local nao publica lista de revogacao; sem isto o curl do Windows recusa.
    $trust = @("--cacert", $ca, "--ssl-revoke-best-effort")
  }
  $ErrorActionPreference = "Continue"
  $code = curl.exe --silent --noproxy "*" --max-time 5 @trust --output "$ca.out" --write-out "%{http_code}" $url
  return "$code" -eq "200"
}

function Test-Health([int]$Tries) {
  for ($i = 1; $i -le $Tries; $i++) {
    try {
      if ($https) {
        if (Test-Https) { return $true }
      } else {
        $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
        if ($r.StatusCode -eq 200) { return $true }
      }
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
