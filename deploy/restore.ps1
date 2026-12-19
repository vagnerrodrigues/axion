# Restaura um backup feito pelo backup.ps1. APAGA os dados atuais do banco.
# Uso: .\deploy\restore.ps1 -File D:\Projetos.IA\axion-backups\axion-2026-12-19_0300.dump
param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
if (-not (Test-Path $File)) { throw "Arquivo nao encontrado: $File" }
$answer = Read-Host "Isto substitui TODOS os dados atuais do AXION por $File. Digite RESTAURAR para continuar"
if ($answer -ne "RESTAURAR") { Write-Host "Cancelado."; exit 1 }
$compose = @("compose","-f","docker-compose.prod.yml","--env-file",".env.prod")
& docker @compose stop api web
& docker @compose cp $File postgres:/tmp/restore.dump
& docker @compose exec -T postgres pg_restore -U axion_owner -d axion --clean --if-exists --no-owner --role=axion_owner /tmp/restore.dump
$code = $LASTEXITCODE
& docker @compose exec -T postgres rm -f /tmp/restore.dump
& docker @compose start api web
if ($code -ne 0) { Write-Warning "pg_restore terminou com codigo $($code): confira a saida acima." } else { Write-Host "Restaurado de $File" }
