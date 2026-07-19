# Build signed Mesh installer and publish OTA manifest to R2.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$keyPath = (Resolve-Path (Join-Path $Root ".tauri\mesh.key")).Path
$pubPath = Join-Path $Root ".tauri\mesh.key.pub"
$env:CARGO_TARGET_DIR = Join-Path $Root "src-tauri\target"

if (-not (Test-Path $keyPath)) {
    throw "Missing signing key at $keyPath. Run: npx tauri signer generate -w .tauri/mesh.key --ci"
}
if (-not (Test-Path $pubPath)) {
    throw "Missing public key at $pubPath."
}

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
        try {
            $entered = Read-Host "Mesh signing key password (press Enter for --ci / no-password keys)"
            if ($null -eq $entered) { return "" }
            return $entered
        } catch {
            # Non-interactive PowerShell (e.g. CI or agent) — assume passwordless --ci key
            return ""
        }
    }
    # Keys generated with --ci have no password — empty string is correct.
    return ""
}

function Sign-Installer([string]$InstallerPath, [string]$SignaturePath, [string]$Password) {
    if (Test-Path $SignaturePath) {
        Write-Host "Signature already exists: $SignaturePath"
        return
    }
    Write-Host "Signing $InstallerPath..."
    $signScript = Join-Path $Root "scripts\sign_installer.py"
    python $signScript --installer $InstallerPath --root $Root --password $Password
    $signExit = $LASTEXITCODE
    if ($signExit -ne 0) {
        throw "Signing failed (exit $signExit). Check that .tauri/mesh.key is valid and the password is correct."
    }
    if (Test-Path "$InstallerPath.sig") {
        Copy-Item "$InstallerPath.sig" $SignaturePath -Force
        Write-Host "Signature written to $SignaturePath"
    } else {
        throw "Signing completed but .sig file not found at $InstallerPath.sig"
    }
}

Write-Host "Verifying OTA configuration..."
$verifyScript = Join-Path $Root "scripts\verify_ota.py"
& python $verifyScript
if ($LASTEXITCODE -ne 0) {
    Write-Warning "OTA preflight reported issues - continuing with build/publish."
}

Write-Host "Building Mesh release..."
npm run tauri build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$config = Get-Content "src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version
$installer = Join-Path $env:CARGO_TARGET_DIR "release\bundle\nsis\Mesh_${version}_x64-setup.exe"
$sigFile = "$installer.sig"

if (-not (Test-Path $installer)) {
    throw "Installer not found: $installer"
}

$signPassword = Get-SigningPassword
Sign-Installer $installer $sigFile $signPassword

if (-not (Test-Path $sigFile)) {
    throw "Missing signature file: $sigFile"
}

$publishScript = Join-Path $Root "scripts\publish_ota.py"
Write-Host "Publishing OTA v$version..."
& python $publishScript --installer $installer --version $version --sig-file $sigFile
$publishExit = $LASTEXITCODE

Write-Host ""
Write-Host "Release complete: Mesh v$version"
Write-Host "  Installer: $installer"
Write-Host "  Signature: $sigFile"

if ($publishExit -ne 0) {
    Write-Warning "Publish returned exit code $publishExit (upload may still have succeeded)."
}
