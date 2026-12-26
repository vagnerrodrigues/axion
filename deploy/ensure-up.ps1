# Garante a stack no ar e acessivel pela porta do host (usado pelo update.ps1 e pela tarefa "AXION Start").
# O Docker Desktop as vezes para de encaminhar a porta do host para o proxy depois de recriar
# containers ("Empty reply from server" por fora, tudo 200 por dentro). Reiniciar o proxy resolve.
# Tudo vai tambem para o log (padrao: axion-start.log na pasta acima do repositorio).
param([switch]$SkipUp, [int]$WaitDockerSeconds = 600, [string]$LogFile = "")
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $root
$compose = @("-f", "docker-compose.prod.yml", "--env-file", ".env.prod")
if (-not $LogFile) { $LogFile = Join-Path (Split-Path $root -Parent) "axion-start.log" }

# Falha ao gravar o log (disco cheio, arquivo aberto) nunca derruba a subida.
function Write-Log([string]$Message) {
  Write-Host $Message
  try {
    Add-Content -Path $LogFile -Encoding UTF8 -Value ("{0:yyyy-MM-dd HH:mm:ss} [{1}] {2}" -f (Get-Date), $PID, $Message) -ErrorAction Stop
  } catch { }
}

# No Windows PowerShell 5.1, com "Stop", qualquer linha do docker no stderr redirecionado vira erro fatal
# (o progresso do compose sai pelo stderr). Por isso o "Continue" so aqui; quem decide e o $LASTEXITCODE.
function Invoke-Docker([string[]]$DockerArgs) {
  $ErrorActionPreference = "Continue"
  & docker @DockerArgs 2>&1 | ForEach-Object { Write-Log "  $_" }
}
function Test-Docker {
  $ErrorActionPreference = "Continue"
  $global:LASTEXITCODE = 1
  docker info 2>&1 | Out-Null
  return $LASTEXITCODE -eq 0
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

try {
  if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) { Move-Item $LogFile "$LogFile.1" -Force }
  $last = Select-String -Path $LogFile -Pattern "\] (INICIO|FIM) " | Select-Object -Last 1
} catch { $last = $null }

$status = "interrompido"
try {
  Write-Log "INICIO SkipUp=$SkipUp"
  if ($last -and $last.Line -match "\] INICIO ") {
    Write-Log "AVISO: a execucao anterior nao registrou o fim (janela fechada, logoff ou reinicio)."
  }

  $deadline = (Get-Date).AddSeconds($WaitDockerSeconds)
  if (-not (Test-Docker)) {
    Write-Log "Aguardando o Docker (ate $WaitDockerSeconds s)..."
    do {
      if ((Get-Date) -gt $deadline) { throw "Docker nao respondeu em $WaitDockerSeconds s." }
      Start-Sleep 10
    } until (Test-Docker)
  }
  Write-Log "Docker respondeu."

  if (-not $SkipUp) {
    Invoke-Docker (@("compose") + $compose + @("up", "-d"))
    if ($LASTEXITCODE -ne 0) { throw "up -d falhou (codigo $LASTEXITCODE)." }
  }

  # Primeira tentativa: ate ~2 min (migracao e API subindo).
  $up = Test-Health 24
  for ($round = 1; (-not $up) -and $round -le 2; $round++) {
    Write-Log "Sem resposta em $url. Reiniciando o proxy (tentativa $round)..."
    Invoke-Docker (@("compose") + $compose + @("restart", "proxy"))
    $up = Test-Health 12
  }
  if (-not $up) {
    Invoke-Docker (@("compose") + $compose + @("ps"))
    Invoke-Docker (@("compose") + $compose + @("logs", "--tail", "30", "api", "proxy"))
    throw "AXION nao respondeu em $url."
  }
  Write-Log "AXION no ar: $url"
  $status = "ok"
} catch {
  $status = "erro"
  Write-Log "ERRO: $($_.Exception.Message)"
  throw
} finally {
  # Ctrl+C passa por aqui como "interrompido". Fechar a janela mata o processo e a linha FIM nao sai.
  Write-Log "FIM status=$status"
}
exit 0
