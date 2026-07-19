# Sign + publish an already-built installer (skip rebuild).
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$keyPath = (Resolve-Path (Join-Path $Root ".tauri\mesh.key")).Path
$config = Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version
$installer = Join-Path $Root "src-tauri\target\release\bundle\nsis\Mesh_${version}_x64-setup.exe"
$sigFile = "$installer.sig"

function Get-EnvFileValue([string]$Key) {
    $path = Join-Path $Root ".env"
    if (-not (Test-Path $path)) { return $null }
    foreach ($line in Get-Content $path) {
        $trimmed = $line.Trim()
        if ($trimmed.StartsWith("#") -or -not $trimmed.Contains("=")) { continue }
        $parts = $trimmed.Split("=", 2)
        if ($parts[0].Trim() -eq $Key) {
            return $parts[1].Trim().Trim('"').Trim("'")
        }
    }
    return $null
}

function Get-SigningPassword {
    $fromEnv = Get-EnvFileValue "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"
    if ($null -ne $fromEnv) { return $fromEnv }
    if ([Environment]::UserInteractive) {
        $entered = Read-Host "Mesh signing key password (Enter if generated with --ci and no password)"
        if ($null -eq $entered) { return "" }
        return $entered
    }
    return ""
}

if (-not (Test-Path $installer)) {
    throw "Installer not found: $installer. Run npm run release first."
}

$signPassword = Get-SigningPassword
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
$env:TAURI_SIGNING_PRIVATE_KEY_PATH = $keyPath
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $signPassword

if (-not (Test-Path $sigFile)) {
    Write-Host "Signing $installer..."
    python (Join-Path $Root "scripts\sign_installer.py") --installer $installer --root $Root --password $signPassword
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host "Publishing OTA v$version..."
python (Join-Path $Root "scripts\publish_ota.py") --installer $installer --version $version --sig-file $sigFile
exit $LASTEXITCODE
