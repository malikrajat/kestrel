#!/usr/bin/env python3
"""Generates Kestrel's original application icon set.

Pure standard library (no Pillow). Shapes are drawn from signed-distance
functions in normalized [0, 1] coordinates so the same concept renders crisply
at every size. The mark blends a Windows-style folder tab (warm kestrel gold)
with a Finder-like blue folder front and a bold white kestrel "K" wing.

Output: RGBA PNGs at 16/24/32/48/64/128/256/512 px, `icon.png` (512 px) and a
multi-size `icon.ico` (PNG-compressed entries) for Windows.
"""

from __future__ import annotations

import math
import os
import struct
import sys
import zlib

OUT_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "apps",
    "desktop",
    "src-tauri",
    "icons",
)


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge0 == edge1:
        return 0.0 if x < edge0 else 1.0
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def sd_rounded_box(px: float, py: float, cx: float, cy: float, hw: float, hh: float, r: float) -> float:
    qx = abs(px - cx) - hw + r
    qy = abs(py - cy) - hh + r
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    return outside + inside - r


def sd_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    denom = bax * bax + bay * bay
    h = clamp((pax * bax + pay * bay) / denom) if denom else 0.0
    return math.hypot(pax - bax * h, pay - bay * h)


def mix(a: tuple[float, float, float], b: tuple[float, float, float], t: float) -> tuple[float, float, float]:
    t = clamp(t)
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)


def over(dst: list[float], src: tuple[float, float, float], alpha: float) -> list[float]:
    a = clamp(alpha)
    return [
        dst[0] + (src[0] - dst[0]) * a,
        dst[1] + (src[1] - dst[1]) * a,
        dst[2] + (src[2] - dst[2]) * a,
    ]


def render(size: int) -> bytes:
    buf = bytearray(size * size * 4)
    s = float(size)
    aa = 1.15 / s
    for y in range(size):
        v = (y + 0.5) / s
        for x in range(size):
            u = (x + 0.5) / s

            # Tile background: generous rounded square (taskbar-size friendly).
            d_tile = sd_rounded_box(u, v, 0.5, 0.5, 0.465, 0.465, 0.215)
            tile_alpha = 1.0 - smoothstep(-aa, aa, d_tile)
            if tile_alpha <= 0.0:
                continue

            # Deep kestrel-slate gradient with a soft top-left light.
            grad = clamp((v - 0.035) / 0.93)
            bg = mix((22.0, 66.0, 98.0), (7.0, 24.0, 44.0), grad)
            bg = mix(bg, (54.0, 114.0, 158.0), 0.24 * clamp(1.0 - v * 2.4) * clamp(1.2 - u))
            # Subtle rim light along the upper edge.
            d_rim = sd_rounded_box(u, v, 0.5, 0.5, 0.435, 0.435, 0.19)
            rim_band = (1.0 - smoothstep(-aa, aa, d_rim)) * smoothstep(0.35, 0.08, v)
            bg = mix(bg, (125.0, 196.0, 232.0), rim_band * 0.26)

            # Folder shadow behind the front panel.
            d_shadow = sd_rounded_box(u, v, 0.5, 0.605, 0.355, 0.24, 0.08)
            shadow_alpha = 1.0 - smoothstep(-aa, aa, d_shadow)
            if shadow_alpha > 0.0:
                bg = over(bg, (3.0, 12.0, 25.0), shadow_alpha * 0.36)

            # Folder back tab: warm kestrel-gold (a nod to Windows folders).
            d_tab = sd_rounded_box(u, v, 0.335, 0.325, 0.19, 0.085, 0.05)
            d_tab_cut = sd_rounded_box(u, v, 0.335, 0.445, 0.205, 0.12, 0.05)
            d_tab_final = max(d_tab, -d_tab_cut)
            tab_alpha = 1.0 - smoothstep(-aa, aa, d_tab_final)
            if tab_alpha > 0.0:
                tab_col = mix((255.0, 219.0, 112.0), (240.0, 156.0, 28.0), clamp((v - 0.245) / 0.16))
                bg = over(bg, tab_col, tab_alpha)

            # Folder body: large Finder-inspired azure panel.
            d_body = sd_rounded_box(u, v, 0.5, 0.585, 0.355, 0.225, 0.078)
            body_alpha = 1.0 - smoothstep(-aa, aa, d_body)
            if body_alpha > 0.0:
                body_col = mix((126.0, 217.0, 255.0), (25.0, 112.0, 230.0), clamp((v - 0.36) / 0.45))
                body_col = mix(body_col, (28.0, 151.0, 226.0), clamp((u - 0.5) * 0.35))
                bg = over(bg, body_col, body_alpha)
                # Soft top bevel on the folder front.
                d_bevel = sd_rounded_box(u, v, 0.5, 0.59, 0.33, 0.202, 0.055)
                bevel_band = (1.0 - smoothstep(-aa, aa, d_bevel)) * smoothstep(0.42, 0.40, v)
                if bevel_band > 0.0:
                    bg = over(bg, (219.0, 246.0, 255.0), bevel_band * 0.34)

                # Kestrel wing mark: a bold white "K" built from three swept
                # feather strokes (vertical body + upper/lower wings).
                stroke = 0.046
                d_spine = sd_segment(u, v, 0.405, 0.462, 0.405, 0.708) - stroke
                d_wing_top = sd_segment(u, v, 0.422, 0.590, 0.672, 0.446) - stroke
                d_wing_bottom = sd_segment(u, v, 0.422, 0.582, 0.672, 0.716) - stroke
                d_mark = min(d_spine, d_wing_top, d_wing_bottom)
                mark_alpha = 1.0 - smoothstep(-aa, aa, d_mark)
                if mark_alpha > 0.0:
                    bg = over(bg, (255.0, 255.0, 255.0), mark_alpha * 0.98)

                # Small golden kestrel-eye accent tucked into the wing notch.
                d_eye = sd_rounded_box(u, v, 0.565, 0.582, 0.036, 0.036, 0.036)
                eye_alpha = 1.0 - smoothstep(-aa, aa, d_eye)
                if eye_alpha > 0.0:
                    bg = over(bg, (255.0, 205.0, 84.0), eye_alpha * 0.95)

            idx = (y * size + x) * 4
            buf[idx] = int(clamp(bg[0] / 255.0) * 255.0 + 0.5)
            buf[idx + 1] = int(clamp(bg[1] / 255.0) * 255.0 + 0.5)
            buf[idx + 2] = int(clamp(bg[2] / 255.0) * 255.0 + 0.5)
            buf[idx + 3] = int(clamp(tile_alpha) * 255.0 + 0.5)
    return bytes(buf)


def png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def encode_png(size: int, rgba: bytes) -> bytes:
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)  # filter: None
        raw.extend(rgba[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + png_chunk(b"IEND", b"")
    )


def encode_ico(entries: list[tuple[int, bytes]]) -> bytes:
    header = struct.pack("<HHH", 0, 1, len(entries))
    directory = bytearray()
    offset = 6 + 16 * len(entries)
    blobs = bytearray()
    for size, png in entries:
        dim = 0 if size >= 256 else size
        directory.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset))
        blobs.extend(png)
        offset += len(png)
    return header + bytes(directory) + bytes(blobs)


def main() -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    rendered: dict[int, bytes] = {}
    for size in (16, 24, 32, 48, 64, 128, 256, 512):
        rgba = render(size)
        rendered[size] = rgba
        png = encode_png(size, rgba)
        name = "icon.png" if size == 512 else f"{size}x{size}.png"
        with open(os.path.join(OUT_DIR, name), "wb") as f:
            f.write(png)
        print(f"wrote {name} ({len(png)} bytes)")
    # @2x variants expected by Tauri's Linux bundle config.
    with open(os.path.join(OUT_DIR, "128x128@2x.png"), "wb") as f:
        f.write(encode_png(256, rendered[256]))
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    ico = encode_ico([(s, encode_png(s, rendered[s])) for s in ico_sizes])
    with open(os.path.join(OUT_DIR, "icon.ico"), "wb") as f:
        f.write(ico)
    print(f"wrote icon.ico ({len(ico)} bytes, sizes {ico_sizes})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
