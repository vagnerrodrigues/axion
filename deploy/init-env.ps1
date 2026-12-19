# Cria o .env.prod com senhas aleatorias. Uso: .\deploy\init-env.ps1 -PublicUrl http://192.168.24.13
param([Parameter(Mandatory = $true)][string]$PublicUrl, [int]$HttpPort = 80)
$ErrorActionPreference = "Stop"
$root = Join-Path $PSScriptRoot ".."
$target = Join-Path $root ".env.prod"
if (Test-Path $target) { throw ".env.prod ja existe. Apague-o antes se quiser gerar de novo (as senhas do banco mudariam)." }
function New-Secret([int]$Size = 24) {
  $bytes = New-Object byte[] $Size
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  -join ($bytes | ForEach-Object { '{0:x2}' -f $_ })
}
$lines = Get-Content (Join-Path $PSScriptRoot "env.prod.example") | ForEach-Object {
  switch -Regex ($_) {
    '^POSTGRES_PASSWORD=' { "POSTGRES_PASSWORD=$(New-Secret)" }
    '^APP_DB_PASSWORD='   { "APP_DB_PASSWORD=$(New-Secret)" }
    '^APP_ENCRYPTION_KEY=' { "APP_ENCRYPTION_KEY=$(New-Secret 32)" }
    '^PUBLIC_URL='        { "PUBLIC_URL=$PublicUrl" }
    '^HTTP_PORT='         { "HTTP_PORT=$HttpPort" }
    default               { $_ }
  }
}
[System.IO.File]::WriteAllLines($target, $lines)
Write-Host ".env.prod criado em $target"
