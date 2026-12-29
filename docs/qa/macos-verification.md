# macOS (universal) port — implementation & verification (2026-12-26)

Owner request: make Kestrel available for MacBook/Mac as a **universal** app
(Apple Silicon `arm64` + Intel `x86_64` in one binary/installer) with the same
features and options as Windows and Linux, and update `package.json` commands so
the build can be run directly.

## What was added

| Area | Implementation |
|---|---|
| New platform crate | `crates/kestrel-platform-macos/` (Tauri-free) mirroring the normalized API surface of `kestrel-platform-linux`: `MacPlatform` (`PlatformIntegration`), icons/thumbnails (Quick Look `qlmanage` + `sips` + `image` decode/scale), Open With (scans `/Applications`, `/System/Applications`, `~/Applications` `.app` bundles), normalized context menu (Open, Open With…, Show in Finder, Get Info), AppKit `NSPasteboard` file-URL clipboard, volume identity (`st_dev`), Trash (`~/.Trash` + `/Volumes/*/.Trashes/<uid>` with Put Back metadata in Application Support), `dev:ino` identity, `~/Templates`, `com.kestrel.*` xattrs, `.webloc` + symlink aliases (broken/loop/update), `diskutil`/`hdiutil` drives and mounting, DiskArbitration/IOKit `IOMedia`/`DADiskCopyDescription` discovery (with `diskutil list/info` fallback), `diskutil`/`hdiutil` mounting, Disk Utility delegation, Finder `mount volume` network connections with Keychain, Bonjour `dns-sd`/`smbutil` discovery, iCloud Drive / `~/Library/CloudStorage` / Dropbox / Google Drive / Nextcloud cloud-root detection, `security` Keychain secrets, `osascript` notifications, `defaults` appearance/accent, Spotlight (`mdfind`) + Recoll connectors, Terminal/iTerm2/Warp/kitty/Alacritty/WezTerm detection and launching, `~/Applications/Kestrel.app` launcher link, read-only `diskutil` plist volume discovery with raw `/dev/disk*`/`/dev/rdisk*` scanning and `osascript ... with administrator privileges` helpers. Optional NTFS read-write integration (external **macFUSE + `ntfs-3g`** only, not bundled): helper detection, disabled-with-install-hint state when absent, Drive Properties “Mount read-write with ntfs-3g…” / “Remount read-write with ntfs-3g…” tool that unmounts macOS’s read-only mount and remounts at `/Volumes/<name>` via administrator authorization, plus `umount` fallback for FUSE mounts on unmount/eject. |
| Core | macOS layout in `AppPaths` (`~/Library/Application Support/Kestrel`, `~/Library/Caches/Kestrel`, `~/Library/Logs/Kestrel`); macOS standard folders (`~/Movies` for videos); `macos-style` as the default keyboard preset on macOS; Trash ISO helpers enabled for macOS; `libc` target dependency for macOS. |
| Ops engine | Trash dispatch to `kestrel-platform-macos` on macOS; `free_space_available` via `statvfs` on macOS; copy fallback on non-Linux Unix; macOS Trash isolation (`HOME`) in engine tests. |
| Desktop shell (`apps/desktop/src-tauri`) | `cfg(target_os = "macos")` wiring for `platform_bridge`, `commands` (clipboard, volume key, templates, portable metadata, native `drag` crate drag-out), `links_bridge`, `operation_elevation`, `phase14`, `phase15` (`host_platform = "macos"`), `content_store`, `updates` (universal `.dmg`/`.pkg` assets + macOS launch), `developer` (macOS editor paths), `phase12` custom-action terminal via Terminal.app/`osascript`, separate macOS window construction (native Overlay title bar + traffic lights). |
| Tauri/bundling | `tauri.macos.conf.json` (native Overlay title bar, `.app` + `.dmg` targets, `.icns` icon, minimum macOS 11.0, DMG layout); generated `icons/icon.icns` via `scripts/generate_icns.py` (PNG ICNS chunks, no Xcode needed); `scripts/build-macos-universal.mjs`; `package.json` scripts `dist:mac`, `dist:mac:universal`, `dist:mac:app`, `dist:mac:dmg`. |
| Frontend | Title bar leaves space for native traffic lights and hides Windows-style window buttons on macOS; Applications folder opens `/Applications` on macOS; symlink extraction option enabled on POSIX (Linux + macOS); macOS-specific network dialog copy (Keychain); i18n strings updated for macOS support; default macOS-style preset from the backend. |
| CI / release | `.github/workflows/ci.yml` adds `macos-latest` to the Rust matrix plus a `package-macos` job running `pnpm dist:mac` and `lipo -archs` verification; `release.yml` adds `build-macos` (universal DMG, optional Apple signing/notary env) and publishes `.dmg` assets; `scripts/release-checksums.mjs` covers `.dmg`/`.pkg` and the `target/universal-apple-darwin/release/bundle` directory. |

## Universal build command

On macOS (MacBook/Mac) with Xcode Command Line Tools, Rust (rustup) and pnpm:

```bash
pnpm install --frozen-lockfile
pnpm dist:mac          # universal .app + .dmg
pnpm dist:mac:app      # universal .app only
pnpm dist:mac:dmg      # universal .dmg only
```

`scripts/build-macos-universal.mjs`:

1. installs `aarch64-apple-darwin` and `x86_64-apple-darwin` with `rustup target add` when missing;
2. runs `pnpm --filter @kestrel/desktop tauri build --target universal-apple-darwin --bundles app,dmg` with `MACOSX_DEPLOYMENT_TARGET=11.0` by default;
3. verifies with `lipo -archs` that the built binary contains both `x86_64` and `arm64`;
4. prints the produced `.app`/`.dmg` paths under `target/universal-apple-darwin/release/bundle/`.

The command refuses to run on non-macOS hosts with a clear message (the Rust
linker and Tauri bundler require macOS/Xcode tooling).

## Verification performed on this host (Windows 11 + WSL2 Ubuntu 24.04)

- `cargo check --target aarch64-apple-darwin -p kestrel-platform-macos -p kestrel-core -p kestrel-ops` — clean (compiles the real macOS implementations including objc2/AppKit clipboard, zbus-free platform crate, Trash/volume/network code). `x86_64-apple-darwin` shares the same `cfg(target_os = "macos")` code paths.
- `cargo test -p kestrel-platform-macos --lib` — **23 passed** at initial port; **25 passed on Windows / 27 passed in WSL** after the 2026-12-26 follow-up (pure parsers: direct DiskArbitration/IOKit grouping + fallback content, diskutil plist list/info, mount output, dns-sd, smbutil, `.webloc`, network URI/volume candidates, AppleScript/shell escaping, accent colors/booleans, cloud placeholder detection, metadata naming, platform capabilities, terminal detection, error paths, NTFS helper availability detection and mount-point/device matching validation).
- **2026-12-26 follow-up:** `crates/kestrel-platform-macos/src/disk_arb.rs` now enumerates `IOMedia` services via IOKit and reads disk/volume metadata (media/volume name, content/volume kind, size, whole/leaf, removable/ejectable, writable/read-only, internal, bus protocol, volume/media UUID, mount path) through DiskArbitration `DADiskCopyDescription`, feeding the same `DiskutilDisk`/`DiskutilInfo` shape with a `diskutil list/info` CLI fallback. `cargo check --target aarch64-apple-darwin -p kestrel-platform-macos -p kestrel-core -p kestrel-ops` and `cargo clippy --target aarch64-apple-darwin ... --all-targets -- -D warnings` pass (pre-existing macOS-target clippy warnings in `mac_impl.rs` fixed). Real-Mac hardware QA remains pending; this is compile-checked/grouping-tested only. An attempt in the second 2026-12-26 follow-up to `cargo check --target aarch64-apple-darwin -p kestrel-desktop` from the Windows host was blocked by the missing Apple cross C compiler (`cc-rs: failed to find tool "cc"`), not by a source error; desktop-app Mac compilation still needs macOS/Xcode tooling.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace` — clean/passed on Windows 11 and in WSL2 Ubuntu 24.04 (including new macOS crate tests and updated updates/trash tests).
- `pnpm exec biome check .`, `pnpm --filter @kestrel/desktop typecheck`, `pnpm --filter @kestrel/desktop test` (50 files / 296 tests), `pnpm --filter @kestrel/desktop build` — clean/passed.
- Direct cross-compilation of Tauri itself (`kestrel-desktop`) on Windows is not possible because C/Objective-C dependencies (`objc2-exception-helper`, `libsqlite3-sys`) need a macOS compiler/SDK; the macOS-only desktop code is small and compile-reviewed. On macOS CI (`macos-latest`) or a Mac, `pnpm dist:mac` compiles and bundles everything.

## Residual manual QA on real Mac hardware

These cannot be executed on the Windows/WSL development host and remain manual
checks for a MacBook/Mac:

- Launch the unsigned universal `.app`/`.dmg` on both Apple Silicon and Intel (or run `lipo -archs` and Rosetta/Intel check), confirm Finder window, traffic lights/Overlay title bar, tabs and drag-out to Finder.
- Real Finder clipboard copy/paste both directions (files, multiple selection), Trash move/restore/Empty Trash with Finder-visible `~/.Trash`, permission prompts.
- Quick Look thumbnails/icons on real files, `open -a` / Open With list, `.webloc` opening in Safari.
- Real disk discovery (`diskutil list/info`/DiskArbitration/IOKit enumeration agreeing), `diskutil` mount/unmount/eject on a real USB drive, `hdiutil` DMG/ISO mount, admin volume scan/broker authorization prompt, Disk Utility launch.
- Optional NTFS read-write helper on a real Mac: with macFUSE + `ntfs-3g` absent the NTFS tool is disabled with the install hint and the drive stays read-only; with both installed, “Remount read-write with ntfs-3g…” prompts for administrator authorization, remounts the NTFS volume read-write at `/Volumes/<name>`, allows create/copy/rename/delete, and ejects cleanly (including the `umount` fallback). Also verify a Windows-created dirty/hibernated NTFS drive is refused (or mounts read-only) with a clear error, and validate an alternative third-party NTFS driver path.
- Finder network mount (`smb://`/`afp://`/`nfs://`/`dav://`) with and without credentials, macOS Keychain remember/delete, Bonjour discovery, iCloud Drive/CloudStorage cloud-root detection.
- Apple Developer signing/notarization (`APPLE_*` secrets in release workflow) and Gatekeeper acceptance on a clean Mac; VoiceOver pass and macOS-style default keymap onboarding.
