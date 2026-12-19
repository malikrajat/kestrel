# Building Kestrel

> **Current Windows packaging (2026-12-15):** NSIS has been replaced by **MSIX** for Microsoft Store
> and direct distribution. Build it with `pnpm msix` (or `node scripts/build-msix.mjs --skip-build`),
> validate Store readiness with `pnpm verify:store`, and follow
> [`docs/release/microsoft-store.md`](microsoft-store.md). Tauri now targets **MSI** on Windows
> (`tauri.windows.conf.json`, local/offline fallback) and **AppImage + deb + rpm** on Linux
> (`tauri.linux.conf.json`). The Phase 1 NSIS measurements below are kept as historical records.

## Prerequisites

| Platform | Requirements |
|---|---|
| Windows 11 x64 | Node ≥ 22.13 + pnpm 11, Rust stable (MSVC toolchain), WebView2 runtime (preinstalled on current Windows 11; installer uses the download bootstrapper) |
| Linux (Ubuntu 24.04 / Fedora) | Node ≥ 22.13 + pnpm 11, Rust stable, `libwebkit2gtk-4.1-dev` (Fedora: `webkit2gtk4.1-devel`), `libgtk-3-dev`, `libsoup-3.0-dev`, `librsvg2-dev`, `patchelf`, `libayatana-appindicator3-dev` (or `libappindicator3-dev`), `build-essential`, `rpm` (for rpm bundle), `file`, `wget` |

## Commands

```bash
pnpm install --frozen-lockfile
pnpm --filter @kestrel/desktop build        # frontend dist/ (required before cargo builds that embed assets)

# Dev
pnpm tauri:dev                                  # starts Vite (1420) + Tauri window
pnpm dev                                        # browser-only UI at http://127.0.0.1:1420 with mock IPC

# Standalone executable (no installer)
pnpm build:exe                                    # target/release/kestrel.exe (Windows) / kestrel (Linux)
pnpm start                                        # launch the built executable (extra args forwarded: pnpm start -- --portable)

# Installers
pnpm --filter @kestrel/desktop tauri build      # Windows: MSI fallback; Linux: AppImage + deb + rpm
pnpm msix                                         # Windows: build release exe + pack MSIX (Store)
pnpm verify:store                                 # validate MSIX/Store readiness inputs

# Faster inner-loop native debug shell
cargo build -p kestrel-desktop
```

`src-tauri/tauri.conf.json` sets `beforeBuildCommand: pnpm build:web`, so the Tauri CLI rebuilds the frontend
automatically. `scripts/build-msix.mjs` runs the frontend build and `cargo build --release -p kestrel-desktop
--features custom-protocol` itself unless `--skip-build` is passed.

## Current Windows artifacts (MSIX + MSI fallback)

- NSIS EXE setup (primary desktop release / auto-update asset): `target/release/bundle/nsis/Kestrel_<version>_x64-setup.exe`
- MSIX: `target/release/bundle/msix/Kestrel_<version4>_<arch>.msix` (+ `.sha256` and `build-info.json`)
- MSI fallback: `target/release/bundle/msi/Kestrel_<version>_x64_en-US.msi`

See [`microsoft-store.md`](microsoft-store.md) for identity configuration, local signing, Partner Center
submission, privacy policy hosting and the Store validation checklist. NSIS is no longer built.

## Phase 1 NSIS/MSI artifacts (historical, superseded)

Measured 2026-12-15 on the reference Windows host (release profile: `lto = true`, `opt-level = "s"`, `strip = true`,
`panic = "abort"`):

| Artifact | Path | Size |
|---|---|---|
| NSIS setup | `target/release/bundle/nsis/Kestrel_0.1.0_x64-setup.exe` | 1.65 MiB |
| MSI | `target/release/bundle/msi/Kestrel_0.1.0_x64_en-US.msi` | 2.39 MiB |
| Executable | `target/release/kestrel.exe` | 4.53 MB (stripped) |

The installers are **unsigned development builds**; Authenticode signing and the signed updater are Phase 13 (D-15).

> **Feature note:** `apps/desktop/src-tauri/Cargo.toml` defines `custom-protocol = ["tauri/custom-protocol"]`.
> The Tauri CLI enables it when bundling; if you build the release exe manually, pass
> `cargo build --release -p kestrel-desktop --features custom-protocol` so the built frontend is embedded instead
> of the dev server URL.

Runtime smoke results (Windows 11 x64, release exe, isolated `KESTREL_HOME`):

1. Process stays alive; WebView2 child tree starts; `config/settings.json` and `logs/kestrel.log.YYYY-MM-DD` are
   created; shell-ready in 0.45–1.43 s across four launches.
2. **Install/uninstall verified:** NSIS setup `/S` exits 0, installs `%LOCALAPPDATA%\Kestrel\{kestrel.exe,
   uninstall.exe}`, creates Start Menu `Kestrel.lnk` and HKCU uninstall key; `uninstall.exe /S` exits 0 and removes
   the directory, shortcut and registry key.
3. Native QA scripts in `scripts/qa/` verify real OS drag-out (app → Explorer) and drag-in (Explorer → app) on an
   interactive desktop (`windows_drag_out.ps1`, `windows_drag_in.ps1`).

## Linux packaging

The same `tauri.conf.json` configures `appimage`, `deb` and `rpm` bundles. On Linux, run:

```bash
pnpm --filter @kestrel/desktop tauri build --bundles appimage,deb,rpm
```

Rebuilt and verified in WSL2 Ubuntu 24.04 on 2026-12-17 (Node 24.24 + pnpm 11.5.1, cargo 1.100.1) with
the Phase 13 AppStream metadata and license mappings:

| Artifact | Size | SHA-256 |
|---|---:|---|
| `Kestrel_0.1.0_amd64.AppImage` | 86,063,608 bytes (82.07 MiB) | `663d56b8b58894d9cf4db4669fd3923feaf901bc9e2e32ad6eaf0f88a2af7ac5` |
| `Kestrel_0.1.0_amd64.deb` | 7,336,794 bytes (7.00 MiB) | `fcd55c48010856f681693f7e95710959f30c9d42f1807ead4e12b66f2778f2c3` |
| `Kestrel-0.1.0-1.x86_64.rpm` | 7,341,520 bytes (7.00 MiB) | `0fffb97fdf729cdeb513429af1c8d643ad70829a9d3527543fb9c50c205e5d72` |

Copies of the bundles are in `artifacts/linux/` (gitignored). The rebuilt bundles supersede the Phase 1
artifacts (77.44/2.37/2.38 MiB) and include `app.kestrel.desktop.metainfo.xml` in all three formats
(`/usr/share/metainfo/`), MIT `copyright`/`LICENSE`, icons and `Kestrel.desktop`. Validation on the rebuilt
packages: `appstreamcli validate --no-net` successful, `desktop-file-validate` clean for the deb and AppImage
desktop files, `dpkg -i`/`dpkg -r` clean with no leftover files in a fresh Ubuntu 24.04 WSL instance,
reinstall-over-existing (`dpkg -i` again) clean, and RPM root install/remove verifies all files (note: the RPM
file mapping does not own the implicit parent directory, so `/usr/share/licenses/kestrel` remains as an empty
directory after removal). The installed deb binary and the AppImage both reached `Kestrel shell ready` under
WSLg with `GDK_BACKEND=wayland` and `GDK_BACKEND=x11`. The `.github/workflows/ci.yml` `package` job builds the
same three bundles on `ubuntu-latest` and uploads them as CI artifacts.

## Flatpak and Snap (Phase 14.09 reference templates)

Reference packaging templates were added in Phase 14 under `packaging/`:

- `packaging/flatpak/app.kestrel.desktop.yml` (+ `.desktop` entry and Flatpak-specific AppStream metainfo)
- `packaging/snap/snapcraft.yaml` (+ `gui/kestrel.desktop` and `gui/kestrel.png`)

**Status: templates only, not built or validated in the Phase 14 workspace.** Neither `flatpak-builder` nor
`snapcraft` is installed on the verification hosts, so `appstreamcli validate --no-net` and real install/launch
checks were **not** run for these two formats. The YAML files were syntax-parsed and the existing
AppImage/deb/rpm packages (including AppStream validation) remain the verified Linux formats.

Flatpak build outline (from the repository root, on a Linux host with `flatpak`/`flatpak-builder` and Flathub
remotes configured):

```bash
flatpak-builder --force-clean --user --install-deps-from=flathub \
  --repo=repo build-dir packaging/flatpak/app.kestrel.desktop.yml
flatpak build-bundle repo Kestrel.flatpak app.kestrel.desktop
```

The manifest targets `org.gnome.Platform`/`org.gnome.Sdk` 46 with the Freedesktop 24.08 `rust-stable` and
`node20` SDK extensions, fetches pnpm dependencies at build time (network allowed in `build-options`), builds
the frontend and release binary inside the sandbox, and installs the binary, desktop file, Flatpak-specific
metainfo (`launchable` = `app.kestrel.desktop.desktop`) and icons. It requests `--filesystem=host` (a file
manager needs host file access), GVFS runtime paths, portals and sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` for
WebKitGTK sandbox startup. Caveats: the SDK/runtime version pair and Node/corepack availability inside the
SDK must be checked on a real Flatpak build; distribution-quality builds should vendor pnpm dependencies or
use `flatpak-node-generator` for offline reproducibility; host shell verbs, Open in Terminal and system file
manager integration may still be limited by Flatpak sandboxing.

Snap build outline (on Ubuntu 24.04 so glibc matches `core24`):

```bash
pnpm install --frozen-lockfile
pnpm --filter @kestrel/desktop build
cargo build --release -p kestrel-desktop --features custom-protocol
mkdir -p snap && cp packaging/snap/snapcraft.yaml snap/
cp -r packaging/snap/gui snap/
snapcraft pack --destructive-mode
```

The manifest uses the `gnome` extension, stages the prebuilt `target/release/kestrel` binary and WebKitGTK/
GTK/AppIndicator runtime packages, and ships `snap/gui/kestrel.desktop` + icon. Caveats: build the binary on
the same Ubuntu base as `core24`; `snapcraft` may require `--destructive-mode` in containers/WSL; desktop
portals, removable media and host shell namespaces need interactive testing under strict confinement.

## ARM64 builds (Phase 14.09 guidance)

Per decision D-14, x64 is Tier 1 for v1.0; Windows Arm64 is best-effort and Linux Arm64 remains source-build
only unless promoted. No Arm64 release artifact was built or hardware-tested in this environment; the guidance
below is the supported build path and requires an ARM64 Windows machine/toolchain to verify.

Windows Arm64 (best-effort):

```powershell
rustup target add aarch64-pc-windows-msvc
pnpm --filter @kestrel/desktop build
cargo build --release -p kestrel-desktop --features custom-protocol --target aarch64-pc-windows-msvc
node scripts/build-msix.mjs --arch arm64 --skip-build
```

`scripts/build-msix.mjs` resolves `target/aarch64-pc-windows-msvc/release/kestrel.exe` and passes
`--target aarch64-pc-windows-msvc` when it performs the build itself, while keeping MSIX output under
`target/release/bundle/msix/Kestrel_<version4>_arm64.msix` (the AppxManifest `ProcessorArchitecture` is set
from `--arch`). Tauri's MSI bundle for Arm64 uses the Tauri CLI/cargo target directly
(`pnpm --filter @kestrel/desktop tauri build --target aarch64-pc-windows-msvc --bundles msi`) and needs the
ARM64 Visual Studio build tools + WebView2 ARM64 runtime on the target. Local `arm64` MSIX packing still needs
the Windows SDK `makeappx.exe` (x64 tooling can pack arm64 packages) and Microsoft Store/Partner Center
submission remains external.

Linux Arm64 (source builds only, not guaranteed):

```bash
# Native ARM64 Ubuntu 24.04 builder (recommended; cross-compiling WebKitGTK/Tauri is non-trivial):
pnpm install --frozen-lockfile
pnpm --filter @kestrel/desktop tauri build --bundles appimage,deb,rpm
```

If cross-compiling from x64, install an `aarch64-unknown-linux-gnu` Rust target and ARM64 sysroot/cross
toolchain and pass `--target aarch64-unknown-linux-gnu` to cargo/Tauri; WebKitGTK/GTK development libraries
for arm64 must be available to `pkg-config`. Flatpak/Snap manifests above can target `aarch64` on an ARM64
builder once their base builds are validated.

## Icons and Store tile assets

Kestrel's original kestrel folder/wing icons are generated by `python scripts/generate_icons.py` into `apps/desktop/src-tauri/icons/`
(`16x16` … `512x512` PNGs, `128x128@2x.png`, `icon.ico` with 16–256 px PNG entries, `icon.png`). Re-run the script
after changing the artwork in the same file; no external assets are downloaded. The same artwork ships as the in-app `KestrelLogo` SVG.

MSIX / Microsoft Store tile assets in `apps/desktop/msix/Assets/` are generated from `icon.png` by
`python scripts/generate_msix_assets.py` (requires Pillow; generated PNGs are checked in).

## Known packaging gaps

- Microsoft Store identity must be copied from Partner Center into `apps/desktop/msix/store.config.json`
  before submitting; Store/Partner Center re-signs packages. Local sideload testing can sign with
  `pnpm msix -- --skip-build --sign --thumbprint <sha1>`.
- Authenticode signing for non-Store MSI/EXE artifacts and Linux package signing are wired into
  `.github/workflows/release.yml` behind certificate/GPG secrets (`docs/release/rollback.md`); real
  certificates remain an owner/external prerequisite. Windows release builds skip signing and warn when
  no certificate is configured. Owner decision 2026-12-17: temporary self-signed signing validation was
  skipped; release artifacts remain unsigned development builds until real owner credentials/Store
  identity/updater key are provisioned. Linux AppImage/deb/rpm include AppStream metainfo
  (`apps/desktop/src-tauri/linux/app.kestrel.desktop.metainfo.xml`) and the MIT license.
- `pnpm checksums` writes SHA-256 sums for all built installers and copies the SBOM next to the bundles;
  `pnpm generate:sbom` regenerates `docs/release/sbom.cdx.json`; `pnpm verify:security` runs the static
  security audit.
- ARM64 builds follow D-14 (best-effort Windows Arm64 via `--arch arm64`/`--target aarch64-pc-windows-msvc`;
  Linux Arm64 not guaranteed for v1.0). See "ARM64 builds (Phase 14.09 guidance)" above; no ARM64 artifact or
  hardware run is verified yet.
- Flatpak and Snap packages are Phase 14 reference templates under `packaging/` and have not been built or
  install-tested; AppImage/deb/rpm remain the verified Linux bundles.
- WebView2 offline installer bundle is not shipped (Windows 11 ships the runtime; download bootstrapper used).
- MSI silent install/uninstall is not automated locally (Tauri WiX MSI built as fallback); the Store/MSIX
  package is validated by `makeappx` and `pnpm verify:store`. A clean Windows 11 VM install/upgrade/uninstall
  and auto-update-from-previous-beta/rollback matrix still requires an elevated Hyper-V/VM environment and
  published release; clean Ubuntu 24.04 WSL install/reinstall/uninstall was verified 2026-12-17.
- RPM uninstall leaves the empty `/usr/share/licenses/kestrel` directory (Tauri's RPM `files` mapping lists
  only the license file, not its implicit parent directory); all installed files are removed.
