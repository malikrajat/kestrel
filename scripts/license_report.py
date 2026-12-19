#!/usr/bin/env python3
"""Prints a license inventory summary for Rust and npm dependencies.

Used to maintain docs/legal/third-party.md. This is an informational helper;
CI enforces the allow-list with cargo-deny and pnpm audit.
"""

from __future__ import annotations

import json
import subprocess
import sys
from collections import Counter

ROOT = subprocess.run(
    ["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True
).stdout.strip() or "."


def cargo_licenses() -> None:
    raw = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--locked"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    ).stdout
    meta = json.loads(raw)
    external = [p for p in meta["packages"] if p.get("source")]
    counts = Counter(p.get("license") or "UNKNOWN" for p in external)
    print(f"Rust external packages: {len(external)}")
    for license_expr, count in counts.most_common():
        print(f"  {count:4d}  {license_expr}")
    unknown = sorted({p["name"] for p in external if not p.get("license")})
    if unknown:
        print("  UNKNOWN license crates: " + ", ".join(unknown))


def npm_licenses() -> None:
    proc = subprocess.run(
        ["pnpm", "--filter", "@kestrel/desktop", "licenses", "list", "--prod", "--json"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        shell=sys.platform == "win32",
    )
    if proc.returncode != 0:
        print(f"pnpm licenses list failed (exit {proc.returncode}); skipping npm summary")
        return
    data = json.loads(proc.stdout or "{}")
    total = 0
    print("npm production packages by license:")
    for license_name, entries in sorted(data.items(), key=lambda kv: -len(kv[1])):
        total += len(entries)
        names = ", ".join(sorted(entry.get("name", "?") for entry in entries)[:6])
        more = "" if len(entries) <= 6 else ", …"
        print(f"  {len(entries):4d}  {license_name}: {names}{more}")
    print(f"npm production packages: {total}")


if __name__ == "__main__":
    cargo_licenses()
    npm_licenses()
