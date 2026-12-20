# Backup do banco do AXION (pg_dump em formato custom, comprimido).
# Uso: .\deploy\backup.ps1 [-Dir D:\backups\axion] [-KeepDays 14]
# Agendado pelo register-tasks.ps1 para rodar todo dia.
param([string]$Dir = (Join-Path $PSScriptRoot "..\..\axion-backups"), [int]$KeepDays = 14)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$Dir = (Resolve-Path $Dir).Path
$file = Join-Path $Dir ("axion-{0:yyyy-MM-dd_HHmm}.dump" -f (Get-Date))
$tmp = "$file.partial"
# -T: sem TTY, para o binario sair intacto. -Fc: formato custom (pg_restore).
$p = Start-Process docker -ArgumentList @("compose","-f","docker-compose.prod.yml","--env-file",".env.prod","exec","-T","postgres","pg_dump","-U","axion_owner","-d","axion","-Fc") `
  -RedirectStandardOutput $tmp -NoNewWindow -Wait -PassThru
if ($p.ExitCode -ne 0 -or (Get-Item $tmp).Length -lt 1024) {
  Remove-Item $tmp -ErrorAction SilentlyContinue
  throw "pg_dump falhou (codigo $($p.ExitCode))"
}
Move-Item $tmp $file
# Anexos dos chamados (volume "attachments" da api), no mesmo lote do dump.
$att = $file -replace '\.dump$', '-attachments.tgz'
$a = Start-Process docker -ArgumentList @("compose","-f","docker-compose.prod.yml","--env-file",".env.prod","exec","-T","api","tar","-cz","-C","/data","attachments") `
  -RedirectStandardOutput $att -NoNewWindow -Wait -PassThru
if ($a.ExitCode -ne 0) { Remove-Item $att -ErrorAction SilentlyContinue; Write-Warning "Backup dos anexos falhou (codigo $($a.ExitCode))" }
# A chave APP_ENCRYPTION_KEY esta no .env.prod: sem ela o MFA do banco restaurado nao funciona.
Copy-Item ".env.prod" (Join-Path $Dir "env.prod.latest") -Force
Get-ChildItem $Dir -File -Filter "axion-*" | Where-Object { $_.Extension -in ".dump", ".tgz" -and $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item
Write-Host "Backup ok: $file ($([math]::Round((Get-Item $file).Length / 1KB)) KB)"
