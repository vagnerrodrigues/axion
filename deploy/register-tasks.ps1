# Agenda no Windows (rode no PowerShell como Administrador):
#   - AXION Backup: todo dia no horario escolhido, roda backup.ps1
#   - AXION Start: no logon, espera o Docker Desktop e garante a stack no ar
param([string]$BackupTime = "03:00", [string]$BackupDir = "", [int]$KeepDays = 14)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ps = "powershell.exe"
$backupArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$root\deploy\backup.ps1`" -KeepDays $KeepDays"
if ($BackupDir) { $backupArgs += " -Dir `"$BackupDir`"" }
$user = "$env:USERDOMAIN\$env:USERNAME"
# Docker Desktop roda na sessao do usuario: as tarefas rodam como ele, com ele logado.
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName "AXION Backup" -Force -Principal $principal -Settings $settings `
  -Action (New-ScheduledTaskAction -Execute $ps -Argument $backupArgs -WorkingDirectory $root) `
  -Trigger (New-ScheduledTaskTrigger -Daily -At $BackupTime) | Out-Null
$startCmd = "-NoProfile -ExecutionPolicy Bypass -Command `"for(`$i=0;`$i -lt 60;`$i++){ docker info *> `$null; if(`$LASTEXITCODE -eq 0){break}; Start-Sleep 10 }; Set-Location '$root'; docker compose -f docker-compose.prod.yml --env-file .env.prod up -d`""
Register-ScheduledTask -TaskName "AXION Start" -Force -Principal $principal -Settings $settings `
  -Action (New-ScheduledTaskAction -Execute $ps -Argument $startCmd -WorkingDirectory $root) `
  -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user) | Out-Null
Write-Host "Tarefas 'AXION Backup' ($BackupTime) e 'AXION Start' (no logon) registradas para $user."
