#!/usr/bin/env python3
"""Sign a Mesh installer with the Tauri minisign key (Windows-safe paths)."""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="Sign Mesh NSIS installer")
    parser.add_argument("--installer", required=True, help="Path to .exe installer")
    parser.add_argument("--root", required=True, help="Mesh repo root")
    parser.add_argument("--password", default="", help="Signing key password (empty for --ci keys)")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    installer = Path(args.installer).resolve()
    key_path = root / ".tauri" / "mesh.key"

    if not installer.is_file():
        print(f"Installer not found: {installer}", file=sys.stderr)
        return 1
    if not key_path.is_file():
        print(f"Missing signing key: {key_path}", file=sys.stderr)
        return 1

    env = os.environ.copy()
    env["TAURI_SIGNING_PRIVATE_KEY_PATH"] = str(key_path)
    env["TAURI_SIGNING_PRIVATE_KEY_PASSWORD"] = args.password
    env.pop("TAURI_SIGNING_PRIVATE_KEY", None)

    print(f"Signing {installer}...")
    result = subprocess.run(
        ["npx", "tauri", "signer", "sign", str(installer)],
        cwd=str(root),
        env=env,
        shell=os.name == "nt",
        timeout=600,
    )
    sig_path = Path(f"{installer}.sig")
    if result.returncode != 0:
        return result.returncode
    if not sig_path.is_file():
        print("Signing finished but .sig file is missing", file=sys.stderr)
        return 1
    print(f"Signature written to {sig_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
