#!/usr/bin/env python3
"""Builds `apps/desktop/src-tauri/icons/icon.icns` from the generated PNG icons.

The ICNS container is assembled directly from PNG chunks (icp4..ic14) so it
works on every build host without macOS `iconutil`/Xcode. All sizes are derived
from the existing 512 px `icon.png` (rendered by `generate_icons.py`).
"""

from __future__ import annotations

import os
import struct

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICON_DIR = os.path.join(ROOT, "apps", "desktop", "src-tauri", "icons")
SOURCE = os.path.join(ICON_DIR, "icon.png")
OUTPUT = os.path.join(ICON_DIR, "icon.icns")

# (ICNS type, square pixel size)
CHUNKS = [
    (b"icp4", 16),
    (b"icp5", 32),
    (b"icp6", 64),
    (b"ic07", 128),
    (b"ic08", 256),
    (b"ic09", 512),
    (b"ic10", 1024),
    (b"ic11", 32),
    (b"ic12", 64),
    (b"ic13", 256),
    (b"ic14", 512),
]


def main() -> None:
    with Image.open(SOURCE) as image:
        base = image.convert("RGBA")
    rendered: dict[int, bytes] = {}
    for _kind, size in CHUNKS:
        if size in rendered:
            continue
        target = base if base.size == (size, size) else base.resize((size, size), Image.LANCZOS)
        from io import BytesIO

        buffer = BytesIO()
        target.save(buffer, format="PNG", optimize=True)
        rendered[size] = buffer.getvalue()
    body = bytearray()
    for kind, size in CHUNKS:
        data = rendered[size]
        body += kind + struct.pack(">I", len(data) + 8) + data
    icns = b"icns" + struct.pack(">I", len(body) + 8) + bytes(body)
    with open(OUTPUT, "wb") as handle:
        handle.write(icns)
    print(f"Wrote {OUTPUT} ({len(icns)} bytes, {len(CHUNKS)} chunks)")


if __name__ == "__main__":
    main()
