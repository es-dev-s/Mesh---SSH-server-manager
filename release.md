# Mesh OTA release guide

This document is for **AI agents and developers** shipping a new Mesh desktop release. Follow it end-to-end to avoid the signing hangs, R2 upload mistakes, and version drift issues discovered during the v0.1.10 release.

**Latest published version:** `0.1.11`

---

## What OTA is in this repo

Mesh uses **Tauri updater** + **Cloudflare R2**:

| Piece | Location |
|-------|----------|
| Updater config (baked into app) | `src-tauri/tauri.conf.json` → `plugins.updater` |
| Public manifest URL (baked at build) | `.env` → `R2_UPDATE_MANIFEST_URL` |
| Signing key (never commit) | `.tauri/mesh.key` + `.tauri/mesh.key.pub` |
| Publish credentials (never commit) | `.env` → `R2_*` vars |
| Full release script | `scripts/release.ps1` |
| Publish-only (no rebuild) | `scripts/publish_only.ps1` |
| Preflight checks | `scripts/verify_ota.py` |
| Upload manifest + installer | `scripts/publish_ota.py` |
| Sign installer (Windows-safe) | `scripts/sign_installer.py` |

Installed apps poll `R2_UPDATE_MANIFEST_URL` (e.g. `https://pub-xxx.r2.dev/latest.json`), download the `.exe` URL from that manifest, and verify the minisign signature against the pubkey in `tauri.conf.json`.

---

## Prerequisites (one-time)

### 1. Signing key

```powershell
npx tauri signer generate -w .tauri/mesh.key --ci
```

- `--ci` creates a **passwordless** key (recommended for agents/CI).
- Copy the printed public key into:
  - `.env` → `TAURI_UPDATER_PUBKEY=...`
  - `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`

**Never generate a new key pair for an existing user base.** Old installs only trust the original pubkey. A new key requires every user to reinstall manually.

### 2. `.env` (local only — never commit)

Copy from `.env.example` and fill in:

```env
TAURI_UPDATER_PUBKEY=<minisign public key>
R2_UPDATE_MANIFEST_URL=https://pub-xxxx.r2.dev/latest.json
R2_ACCOUNT_ID=<cloudflare account id>
R2_ACCESS_KEY_ID=<r2 api token id>
R2_SECRET_ACCESS_KEY=<r2 api token secret>
R2_BUCKET=mesh-releases
# optional:
# R2_MANIFEST_KEY=latest.json
# R2_PUBLIC_BASE_URL=https://pub-xxxx.r2.dev
# TAURI_SIGNING_PRIVATE_KEY_PASSWORD=   # only if key is encrypted
```

### 3. R2 public access

Clients download updates over **HTTPS without auth**. The bucket must allow public r2.dev access:

**Cloudflare dashboard → R2 → `mesh-releases` → Settings → Public Access → enable r2.dev**

If public access is off, `verify_ota.py` reports `HTTP 403` and **installed apps cannot check for updates**, even when upload via R2 API succeeds.

### 4. Preflight

```powershell
python scripts/verify_ota.py
```

Fix any `[fail]` lines before publishing. A public-manifest 403 is expected until R2 public access is enabled; R2 credential checks should still pass.

---

## Release checklist (every version)

### Step 1 — Bump version in **three** files

All must match (semver, e.g. `0.1.11`):

1. `src-tauri/tauri.conf.json` → `"version"`
2. `src-tauri/Cargo.toml` → `version =`
3. `package.json` → `"version"`

Missing one causes wrong installer names, wrong manifest version, or updater confusion.

### Step 2 — Build, sign, publish

```powershell
.\scripts\release.ps1
```

This script:

1. Runs `python scripts/verify_ota.py` (warns on failure, continues)
2. Runs `npm run tauri build`
3. Signs `src-tauri\target\release\bundle\nsis\Mesh_<version>_x64-setup.exe`
4. Runs `python scripts/publish_ota.py` to upload installer + `latest.json`

Expected success output includes:

```
Uploaded s3://mesh-releases/Mesh_<version>_x64-setup.exe
Uploaded s3://mesh-releases/latest.json
[ok] R2 manifest verified: version <version>, platforms: windows-x86_64
[ok] Public manifest reachable: HTTP 200, version <version>
```

### Step 3 — Confirm on R2

```powershell
python scripts/verify_ota.py
```

Or fetch manifest via authenticated API (works even when public URL is 403):

```powershell
python -c "from scripts.verify_ota import *; import json,urllib.request; env=load_dotenv(ROOT/'.env'); h=f\"{env['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com\"; p=f\"/{env['R2_BUCKET']}/latest.json\"; r=urllib.request.Request(f'https://{h}{p}', headers=aws_v4_headers(method='GET',host=h,path=p,access_key=env['R2_ACCESS_KEY_ID'],secret_key=env['R2_SECRET_ACCESS_KEY'])); print(json.dumps(json.loads(urllib.request.urlopen(r).read()), indent=2))"
```

### Step 4 — Smoke-test OTA

1. Install an **older** Mesh build (or current production build).
2. Restart the app — updater should offer the new version.
3. Accept update → passive NSIS install → app restarts on new version.

---

## Publish without rebuild

If the NSIS installer is already built and only sign + upload is needed:

```powershell
.\scripts\publish_only.ps1
```

Requires the installer at:

`src-tauri\target\release\bundle\nsis\Mesh_<version>_x64-setup.exe`

---

## Manual fallback (when `release.ps1` fails mid-way)

Use this if the build succeeded but signing or publish failed.

### A. Sign installer (always use `scripts/sign_installer.py` on Windows)

**Do not** run `npx tauri signer sign` directly in PowerShell for large installers — it can hang. **Do not** use inline `python -c` with Windows paths (`\U` breaks strings). Use:

```powershell
cd C:\path\to\Mesh
python scripts\sign_installer.py `
  --installer "src-tauri\target\release\bundle\nsis\Mesh_0.1.11_x64-setup.exe" `
  --root "."
```

Omit `--password` for `--ci` keys. Confirm `.sig` exists beside the `.exe`.

### B. Publish to R2

```powershell
python scripts/publish_ota.py `
  --installer "src-tauri\target\release\bundle\nsis\Mesh_0.1.10_x64-setup.exe" `
  --version 0.1.10 `
  --sig-file "src-tauri\target\release\bundle\nsis\Mesh_0.1.10_x64-setup.exe.sig"
```

---

## Known issues and fixes (v0.1.10 release lessons)

### 1. PowerShell `npx tauri signer sign` hangs

| Symptom | Fix |
|---------|-----|
| Stuck at `Signing without password.` for minutes | `release.ps1` now signs via **Python `subprocess.run`** with `TAURI_SIGNING_PRIVATE_KEY_PATH`, not inline key content |
| Agent/CI killed with exit `-1` | Same — use Python signing path above |
| Small probe signs in verify but full exe hangs in PS | PowerShell pipeline + `npx` without captured stdout causes the hang |

**Rule for agents:** on Windows, never call `npx tauri signer sign` bare in PowerShell for release artifacts. Use `scripts/release.ps1` or the Python one-liner in § Manual fallback A.

### 2. Wrong signing env var

| Approach | Result |
|----------|--------|
| `TAURI_SIGNING_PRIVATE_KEY=<file contents>` in PowerShell | Unreliable; can hang or break on multiline keys |
| `TAURI_SIGNING_PRIVATE_KEY_PATH=.tauri/mesh.key` via Python | **Works reliably** |

### 3. `Read-Host` blocks non-interactive agents

| Symptom | Fix |
|---------|-----|
| Release waits forever for password prompt | Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=` in `.env` (empty for `--ci` keys) |
| CI has no TTY | `Get-SigningPassword` in `release.ps1` falls back to empty string |

### 4. R2 upload succeeds but clients get 403

| Symptom | Meaning |
|---------|---------|
| `[ok] R2 credentials: ... latest.json exists` | Upload via API works |
| `[fail] Public manifest: HTTP 403` | r2.dev public access disabled |
| `publish_ota.py` prints `[warn] Public manifest not reachable` but exits 0 | Upload verified via R2 API; enable public access for clients |

**Fix:** enable r2.dev on the bucket (see Prerequisites §3). Upload alone is not enough.

### 5. `publish_ota.py` used to fail after successful upload

Previously returned exit code `1` when public URL returned 403, even though R2 had the new manifest.

**Fix (v0.1.10+):** script verifies manifest via **authenticated R2 GET**, returns `0` on success, and only **warns** if the public URL is unreachable.

### 6. Version mismatch across files

| Symptom | Fix |
|---------|-----|
| Installer named `Mesh_0.1.9_...` but manifest says `0.1.10` | Bump all three version files before build |
| Updater does not offer new version | New build must be **greater** than installed version |

### 7. `createUpdaterArtifacts: false`

`tauri.conf.json` has `"createUpdaterArtifacts": false`. Tauri does **not** auto-sign during build. Signing is always a separate step in `release.ps1` — do not skip it.

### 8. Updater pubkey drift

If `TAURI_UPDATER_PUBKEY` in `.env` ≠ `plugins.updater.pubkey` in `tauri.conf.json`, updates download but **signature verification fails**.

After changing the key, rebuild the app so the baked pubkey matches.

---

## File map after a successful release

```
src-tauri/target/release/bundle/nsis/
  Mesh_<version>_x64-setup.exe       # signed installer
  Mesh_<version>_x64-setup.exe.sig   # minisign signature (uploaded in manifest)

R2 bucket (mesh-releases):
  Mesh_<version>_x64-setup.exe       # public download URL in manifest
  latest.json                        # Tauri updater manifest
```

Example `latest.json`:

```json
{
  "version": "0.1.10",
  "notes": "Mesh 0.1.10",
  "pub_date": "2026-07-06T02:55:31Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<base64 minisign signature>",
      "url": "https://pub-xxxx.r2.dev/Mesh_0.1.10_x64-setup.exe"
    }
  }
}
```

---

## Quick reference for AI agents

```
TASK: Ship Mesh OTA vX.Y.Z

1. Edit version → tauri.conf.json, Cargo.toml, package.json (all X.Y.Z)
2. python scripts/verify_ota.py          # fix fails except note public 403
3. .\scripts\release.ps1                 # build + sign + publish
4. If sign hangs → use Manual fallback A (Python subprocess)
5. If publish fails → Manual fallback B
6. python scripts/verify_ota.py          # confirm R2 + public URL
7. Report: version, manifest URL, any remaining 403 warning
```

**Do not:**

- Commit `.env`, `.tauri/mesh.key`, or `.sig` files
- Regenerate signing keys without explicit user approval
- Force-push or amend unrelated git history
- Skip version bump in all three files
- Call bare `npx tauri signer sign` in PowerShell for release builds

---

## Troubleshooting

| Error | Likely cause | Action |
|-------|--------------|--------|
| `Missing signing key at .tauri/mesh.key` | Key not generated | Run `npx tauri signer generate -w .tauri/mesh.key --ci` |
| `Signing probe timed out` | Wrong password / encrypted key | Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in `.env` |
| `cannot decrypt .tauri/mesh.key` | Password mismatch | Use original password or `--ci` key |
| `Installer not found` | Build failed or wrong version in path | Run `npm run tauri build`, check version strings |
| `Missing R2 credentials in .env` | Incomplete `.env` | Fill `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` |
| Public manifest HTTP 403 | R2 public access off | Enable r2.dev on bucket |
| Updater: signature verification failed | Pubkey mismatch or unsigned installer | Re-sign with correct key; align pubkey in config |
| `SSH command failed: status 127` after deploy | Fixed in v0.1.10 (`ssh/script.rs` wrap_bash) | Ship new OTA; user must install update |

---

## Related code changes (v0.1.10)

These are **app fixes** shipped in the same OTA, not release-pipeline fixes:

- **`src-tauri/src/ssh/script.rs`** — `wrap_bash()` helper; base64-wrapped bash avoids `sh -lc '...'` quote breaks
- **`enrich_with_pm2_ports`** — was piping PM2 names as shell commands (127 errors); now uses `wrap_bash` + `printf`
- **`restart_pm2_process`** — same quoting fix

Rust changes require a **new release build** to reach users via OTA.
