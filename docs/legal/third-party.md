# Third-party notices and license inventory (1.04)

Kestrel itself is licensed under **MIT** (`LICENSE`). This file tracks the license posture of
bundled dependencies and assets. It is updated when dependencies change (run
`python scripts/license_report.py` and `cargo deny check licenses`).

## Summary (measured 2026-12-26, lockfiles committed)

### Rust (Cargo.lock, `cargo metadata --locked`)

- **592 external crates** in the resolved graph (including target-specific crates for Windows and Linux; Phase 7 added `kestrel-preview`, `tiff` via `image`, and `sevenz-rust2` header-listing features; Phase 8 added `kestrel-search` using bundled SQLite FTS5 trigram through `rusqlite`, `flate2` for PDF stream inflation, and `time` for local-calendar date filters; Phase 11 added `kestrel-archive` with `zip` AES-256 crypto (`aes`/`cbc`/`hmac`/`pbkdf2`/`sha1`/`zip`), `sevenz-rust2` `compress`+`aes256`, `tar`, `flate2` gzip and `parking_lot`; Phase 12 added `kestrel-transfer` using pinned `rustls` 0.23.46 + `tokio-rustls` 0.26.4 (`ring` provider) for Nearby Transfer TLS, and `rcgen` 0.14 for ephemeral self-signed certificates with its `x509-parser`/`asn1-rs`/`der-parser`/`oid-registry` stack; Phase 15 added `kestrel-volume` + `kestrel-volume-helper` and the permissive pure-Rust filesystem stack below).
- License expressions are permissive or weak-copyleft-compatible; no GPL/AGPL-only crates are present:
  - 243 x `MIT OR Apache-2.0`, 152 x `MIT`, 52 x `Apache-2.0 OR MIT`, 21 x `MIT/Apache-2.0`, 3 x `Apache-2.0/MIT`, 1 x `Apache-2.0 OR ISC OR MIT`, 1 x `Apache-2.0 / MIT`, 1 x `Apache-2.0 AND MIT`
  - 20 x `Unicode-3.0` (Unicode data crates such as `unicode-ident`, `icu_*`)
  - 18 x `Zlib OR Apache-2.0 OR MIT`, 2 x `Zlib`, 2 x `MIT OR Zlib OR Apache-2.0`, 4 x `MIT OR Apache-2.0 OR Zlib` (compression crates)
  - 5 x `MPL-2.0` (weak copyleft, file-level; allowed with notice - see `deny.toml`)
  - 5 x `Unlicense OR MIT`, 2 x `Unlicense/MIT`, 1 x `0BSD OR MIT OR Apache-2.0`, 2 x `CC0-1.0 OR MIT-0 OR Apache-2.0`, 1 x `CC0-1.0`
  - 5 x `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT`, 1 x `Apache-2.0 WITH LLVM-exception`, 6 x `Apache-2.0`
  - 6 x `ISC` (incl. `rustls-webpki` and `untrusted`), 1 x `Apache-2.0 AND ISC` (`ring`)
  - 3 x `BSD-3-Clause`, 2 x `BSD-3-Clause OR Apache-2.0`, 2 x `BSD-3-Clause OR MIT OR Apache-2.0`, 1 x `BSD-3-Clause AND MIT`, 1 x `BSD-3-Clause/MIT`, 2 x `BSD-2-Clause OR Apache-2.0 OR MIT`
  - 2 x `MIT OR Apache-2.0 OR LGPL-2.1-or-later` (we use the MIT/Apache option)
  - 1 x `(MIT OR Apache-2.0) AND Unicode-3.0`
- No crates with an `UNKNOWN`/missing license field were found by `scripts/license_report.py`.
- Optional external **7-Zip** (`7z`/`7zz`) is not bundled; when installed by the user it is used only as a read-only RAR adapter.
- **Phase 15 helper engines:** APFS/HFS+ read decoding runs in a separate `kestrel-volume-helper` process
  (same executable branch `--volume-read-helper`) using permissive pure-Rust crates (`hadris-apfs` MIT,
  `hfsplus` MIT); no GPL/LGPL code is linked into any MIT crate. The optional BitLocker/LUKS unlock helpers,
  ext4/HFS+ write helpers and any GPL helper engines are **not shipped** in this build — the protocol,
  capability flags and typed helper-unavailable errors are present and gated. If GPL/LGPL helper builds are ever
  added they must remain separate executables over the typed protocol with source/notice offers recorded here.

Key runtime crates:

| Crate | Used for | License |
|---|---|---|
| `tauri` 2.13.1 / `tauri-build` 2.8.1 / `tauri-plugin-window-state` 2.5.1 | App shell, bundling, window-state persistence | MIT OR Apache-2.0 |
| `windows` 0.62.2 | Win32/COM shell integration (icons, context menus) | MIT OR Apache-2.0 |
| `tokio` 1.54.2, `tracing*`, `parking_lot` 0.13 | Async runtime, logging, locks | MIT |
| `serde` / `serde_json` | IPC + settings JSON | MIT OR Apache-2.0 |
| `zip` 9.9.0 (with `deflate` + `aes-crypto`, `zlib-rs`/`flate2` stack) | Diagnostics archive, ZIP preview listing, OOXML/ODF extraction, Phase 11 ZIP archive browsing/compression incl. AES-256 and ZipCrypto read | MIT |
| `rusqlite` 0.44 (bundled SQLite with FTS5) | Search index (`index.db`), FTS5 trigram names/content | MIT |
| `flate2` 1.1.11 | PDF FlateDecode stream inflation (Phase 8), TAR.GZ/gzip decompression and compression (Phase 11) | MIT OR Apache-2.0 |
| `time` 0.3.55 | Local-calendar date filters and ISO date parsing | MIT OR Apache-2.0 |
| `image` 0.25.10 (+ `tiff` 0.11.3) | Built-in image decode/rotate/thumbnail fallback | MIT OR Apache-2.0 / MIT |
| `sevenz-rust2` 0.28.0 (`compress`+`util`+`aes256`) | 7z header listing preview (Phase 7) and Phase 11 7z browsing/compression incl. AES-256 | Apache-2.0 |
| `tar` 0.4.47 | TAR/TAR.GZ archive browsing and creation (Phase 11) | MIT OR Apache-2.0 |
| `aes`, `cbc`, `hmac`, `pbkdf2`, `sha1`, `zeroize` (via `zip` AES crypto) | ZIP AES-256 encryption/key derivation (Phase 11, read+write) | MIT OR Apache-2.0 |
| `rustls` 0.23.46 + `tokio-rustls` 0.26.4 (`ring` provider) | Nearby Transfer TLS 1.2/1.3 encrypted LAN transport (Phase 12; rustls upgraded 0.23.37 → 0.23.46 in Phase 13.04 to resolve RustSec advisories RUSTSEC-2026-0285/-0346/-0348/-0349) | Apache-2.0 OR ISC OR MIT / MIT OR Apache-2.0 |
| `rcgen` 0.14.12 | Ephemeral self-signed certificates for Nearby Transfer pairing (Phase 12) | MIT OR Apache-2.0 |
| `ring` 0.17.14 | TLS crypto primitives for Nearby Transfer via rustls/rcgen (Phase 12) | Apache-2.0 AND ISC |
| `hadris-fat`, `hadris-fat-raw` 3.0.0-rc.5 | FAT12/16/32 + exFAT read/write volume driver (Phase 15) | MIT |
| `hadris-ntfs` 3.0.0-rc.5 | NTFS read-only volume driver (Phase 15) | MIT |
| `hadris-iso`, `hadris-iso-raw` 3.0.0-rc.5 | ISO 9660 (Joliet/Rock Ridge) read-only volume driver | MIT |
| `hadris-udf`, `hadris-udf-raw` 3.0.0-rc.5 | UDF read-only volume driver (and UDF test fixture writer, dev-only) | MIT |
| `hadris-fs`, `hadris-storage`, `hadris-io`, `hadris-common`, `hadris-macros` 3.0.0-rc.5 | Shared hadris filesystem/storage traits used by the volume drivers | MIT |
| `hadris-apfs` 3.0.0-rc.5 (`encryption`, `compression` features) | APFS read-only helper engine (pure decoder; optional FileVault code path pending manual QA) | MIT |
| `hfsplus` 0.6.1 | HFS+/HFSX read-only helper engine (`testutil` feature dev-only for synthetic test images) | MIT |
| `ext4-view` 1.0.0 | ext2/3/4 read-only volume driver | MIT OR Apache-2.0 |
| `zeroize` 1.9.2 | Clears helper/unlock password buffers from memory after use | MIT OR Apache-2.0 |
| `uuid` 1.29 | Request/item IDs | Apache-2.0 OR MIT |
| `tempfile` 3.27 (dev/test) | Temp-directory tests | MIT OR Apache-2.0 |
| `gtk` 0.19 / `gdk-pixbuf` 0.22 (Linux only, via `kestrel-platform-linux`) | Freedesktop icon decode/scale + native GTK drag-out | MIT |
| `plist` 1.10.5 (via `kestrel-platform-macos`) | Parses `diskutil` XML property lists and `.webloc` files | MIT |
| `objc2` 0.6.5 / `objc2-foundation` 0.3.2 / `objc2-app-kit` 0.3.2 (macOS only, via `kestrel-platform-macos`) | Native AppKit `NSPasteboard` file-URL clipboard | MIT |
| `drag` 2.2.0 (macOS target only, via `kestrel-desktop`) | Native macOS AppKit drag-out (NSDraggingSession) | Apache-2.0 OR MIT |
| `icon.icns` (`apps/desktop/src-tauri/icons/icon.icns`, generated by `scripts/generate_icns.py`) | Built from the project's original `icon.png` (no Apple assets) | MIT (project) |

### npm / pnpm (production dependencies of `@kestrel/desktop`)

- **62 production packages** (pnpm `licenses list --prod`):
  - 59 x MIT - React 19, Zustand, TanStack Virtual, Radix UI primitives, clsx, tailwind-merge, etc.
  - 1 x `Apache-2.0 OR MIT` - `@tauri-apps/api`
  - 1 x `Apache-2.0` - `pdfjs-dist` 6.5.438 (bundled local PDF.js + worker; see `PDFJS-LICENSE.txt`)
  - 1 x 0BSD - `tslib`
- Build/test-only devDependencies: Vite (MIT), TypeScript (Apache-2.0), `@vitejs/plugin-react` (MIT),
  Tailwind CSS + `@tailwindcss/vite` (MIT), Vitest (MIT), Testing Library (MIT), jsdom (MIT),
  Playwright (Apache-2.0), `@axe-core/playwright` (MPL-2.0, dev-only accessibility testing Added Phase
  13.01), Biome (MIT OR Apache-2.0), `@tauri-apps/cli` (MIT OR Apache-2.0).

### Assets

| Asset | Source | License / notice |
|---|---|---|
| App icon set (`apps/desktop/src-tauri/icons/*`, generated by `scripts/generate_icons.py`) | Original geometric artwork created for this project | MIT (project) |
| Shell/action icons (`apps/desktop/src/components/icons.tsx`) | Original inline SVG glyphs created for this project | MIT (project) |
| Fonts | None bundled - system UI font stack only | n/a |
| Fluent UI System Icons | **Not yet bundled**; planned for Phase 2 with MIT notice file | MIT (when adopted) |
| PDF.js (`pdfjs-dist` 6.5.438, bundled locally via Vite incl. worker) | Mozilla PDF.js (npm package, no CDN) | Apache-2.0 (`docs/legal/PDFJS-LICENSE.txt`) |

No Microsoft or Apple proprietary icons, fonts, bitmaps or other assets are bundled.

## Enforcement and automation

- `deny.toml` at the repository root configures `cargo-deny` (licenses allow-list, advisories, bans, sources).
- `.github/workflows/ci.yml` runs `cargo deny check` (via `EmbarkStudios/cargo-deny-action`) and
  `pnpm audit --audit-level high` on every push/PR.
- Dependabot (`.github/dependabot.yml`) opens weekly update PRs for Cargo, npm and GitHub Actions.
- A CycloneDX 1.5 SBOM is generated with `pnpm generate:sbom` into `docs/release/sbom.cdx.json`
  (654 components: 592 Rust + 62 npm production packages) and uploaded with release artifacts; SHA-256
  checksums are produced by `pnpm checksums`. `pnpm verify:security` validates capability/CSP/plugin
  policy; vulnerability scans run via `cargo audit` (0 vulnerabilities after the rustls 0.23.46 update;
  3 transitive unmaintained GTK `zbus`/`zvariant` warnings documented) and `pnpm audit --prod` (0
  advisories). `docs/security/threat-model.md` records the security review; `docs/legal/privacy.md`
  is the privacy policy linked from About/Store.
- The in-app **About** panel lists the product website (kestrel.rajatmalik.dev), MIT license, developer (Rajat Malik · rajatmalik.dev) and
  third-party notices link; installers include the LICENSE and notices.

## Local commands

```bash
python scripts/license_report.py     # summary of current Cargo + npm licenses
cargo deny check                     # requires cargo-deny installed (or run in CI)
pnpm audit --audit-level high
```
