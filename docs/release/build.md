# Building Kestrel

> **Current Windows packaging (2026-12-26):** Kestrel builds three Windows artifacts:
> **MSIX** for Microsoft Store and Store-style distribution (`pnpm msix` or
> `node scripts/build-msix.mjs --skip-build`, validated with `pnpm verify:store`),
> the **NSIS setup `.exe`** for direct downloads and the auto-updater (`pnpm dist:win`,
> silent install/update `/S /UPDATE /R`), and **MSI** as the local/offline fallback.
> Tauri's default Windows target is MSI (`tauri.windows.conf.json`); NSIS is built via
> explicit `--bundles nsis,msi` in the release scripts. Linux uses
> `tauri.linux.conf.json` (AppImage + deb + rpm); macOS uses `tauri.macos.conf.json`
> (universal `.app` + `.dmg`). Phase 1 installer measurements below are historical baselines.

## Prerequisites

| Platform | Requirements |
|---|---|
| Windows 11 x64 | Node ≥ 22.13 + pnpm 11, Rust stable (MSVC toolchain), WebView2 runtime (preinstalled on current Windows 11; installer uses the download bootstrapper) |
| Linux (Ubuntu 24.04 / Fedora) | Node ≥ 22.13 + pnpm 11, Rust stable, `libwebkit2gtk-4.1-dev` (Fedora: `webkit2gtk4.1-devel`), `libgtk-3-dev`, `libsoup-3.0-dev`, `librsvg2-dev`, `patchelf`, `libayatana-appindicator3-dev` (or `libappindicator3-dev`), `build-essential`, `rpm` (for rpm bundle), `file`, `wget` |
| macOS 11+ (MacBook/Mac, Apple Silicon + Intel universal) | macOS with Xcode Command Line Tools (`xcode-select --install`), Node ≥ 22.13 + pnpm 11, Rust stable via rustup; `pnpm dist:mac` installs both `aarch64-apple-darwin` and `x86_64-apple-darwin` targets automatically. Optional signing/notarization: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`. |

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
pnpm dist:win                                    # Windows: NSIS setup EXE (direct download/auto-update)
pnpm dist:win:msi                                # Windows: MSI fallback
pnpm dist:win:all                                # Windows: NSIS setup + MSI
pnpm msix                                        # Windows: build release exe + pack MSIX (Store)
pnpm verify:store                                # validate MSIX/Store readiness inputs
pnpm verify:packaging                            # validate Linux/Flatpak/Snap metadata + RPM post-remove hook
pnpm verify:security                             # static security audit (27 checks, incl. signed update manifest)
pnpm dist:mac                                    # macOS universal .app + .dmg (arm64 + x86_64)
pnpm dist:mac:app                                # macOS universal .app only
pnpm dist:mac:dmg                                # macOS universal .dmg only

# Faster inner-loop native debug shell
cargo build -p kestrel-desktop
```

`src-tauri/tauri.conf.json` sets `beforeBuildCommand: pnpm build:web`, so the Tauri CLI rebuilds the frontend
automatically. `scripts/build-msix.mjs` runs the frontend build and `cargo build --release -p kestrel-desktop
--features custom-protocol` itself unless `--skip-build` is passed. The script also honors `CARGO_TARGET_DIR`
when locating/building the release executable and accepts `--exe <path>` (or `KESTREL_RELEASE_EXE`) to pack a
prebuilt executable — useful when a running Kestrel locks `target/release/kestrel.exe` (for example
`CARGO_TARGET_DIR=target/rebuild-release pnpm --filter @kestrel/desktop build` then
`cargo build --release -p kestrel-desktop --features custom-protocol`, followed by
`node scripts/build-msix.mjs --exe target/rebuild-release/release/kestrel.exe`). MSIX output always stays under
`target/release/bundle/msix`.

## macOS universal packaging

`tauri.macos.conf.json` configures the macOS bundle (native Overlay title bar with traffic lights, minimum macOS 11.0, `.app` + `.dmg` targets, `icons/icon.icns` generated from the original PNG icon by `python scripts/generate_icns.py`, DMG layout). Build on a Mac with:

```bash
pnpm install --frozen-lockfile
pnpm dist:mac
```

`scripts/build-macos-universal.mjs` installs the `aarch64-apple-darwin` and
`x86_64-apple-darwin` Rust targets when missing, runs Tauri with
`--target universal-apple-darwin --bundles app,dmg`, and verifies the resulting
binary with `lipo -archs` (must report both `x86_64` and `arm64`). Outputs:

- `target/universal-apple-darwin/release/bundle/macos/Kestrel.app`
- `target/universal-apple-darwin/release/bundle/dmg/Kestrel_<version>_universal.dmg`
- `target/universal-apple-darwin/release/kestrel` (universal Mach-O binary)

`pnpm dist:mac:app` and `pnpm dist:mac:dmg` build a single bundle type. The
script refuses to run on Windows/Linux because linking and DMG creation require
macOS tooling. Optional Apple signing/notarization reads standard Tauri
`APPLE_*` environment variables/secrets in the release workflow; unsigned local
builds work without certificates. See `docs/qa/macos-verification.md` for the
verified scope and real-hardware manual QA list.

## Current Windows artifacts (MSIX + NSIS direct setup + MSI fallback)

- NSIS EXE setup (primary desktop release / auto-update asset): `target/release/bundle/nsis/Kestrel_<version>_x64-setup.exe`
- MSIX (Microsoft Store and Store-style distribution): `target/release/bundle/msix/Kestrel_<version4>_<arch>.msix` (+ `.sha256` and `build-info.json`)
- MSI fallback (local/offline/enterprise): `target/release/bundle/msi/Kestrel_<version>_x64_en-US.msi`

See [`microsoft-store.md`](microsoft-store.md) for identity configuration, local signing, Partner Center
submission, privacy policy hosting and the Store validation checklist. Direct desktop installs use the
NSIS setup; CI/release builds all three Windows artifacts, with the default Tauri config targeting MSI
and explicit CLI flags adding NSIS/MSIX.

**2026-12-29 v2.1.0 rebuild (minor version bump + header/command-bar fixes):** `pnpm build:exe` built
`target/release/kestrel.exe` **16,638,976 bytes** (FileVersion/ProductVersion **2.1.0**) and `pnpm dist:win`
(`tauri build --bundles nsis`) produced `target/release/bundle/nsis/Kestrel_2.1.0_x64-setup.exe`
**6,360,469 bytes (6.07 MiB)** SHA-256
`01806dda6d02d92afe71d9ab1b3245680dad8f7dc6447eff5827c73340028918` (FileVersion/ProductVersion 2.1.0),
copied with `.sha256` to `artifacts/windows/Kestrel_2.1.0_x64-setup.exe`. `docs/release/sbom.cdx.json`
regenerated for 2.1.0 (654 components: rust=592, npm=62, unknown=0). MSIX/MSI/Linux bundles were not rebuilt
in this step.

**2026-12-26 v2.0.0 rebuild (major version bump):** `pnpm --filter @kestrel/desktop tauri build --bundles nsis`
was run with `CARGO_TARGET_DIR=target/rebuild-release` (Tauri resolves it under
`apps/desktop/src-tauri/target/rebuild-release`, avoiding the then-running PID 17512 on
`target/release/kestrel.exe`). Results copied to the standard release locations after the process exited:
`target/release/kestrel.exe` **16,325,632 bytes** (FileVersion/ProductVersion **2.0.0**),
`target/rebuild-release/release/kestrel.exe` (same binary), and
`artifacts/windows/Kestrel_2.0.0_x64-setup.exe` **6,237,979 bytes (5.95 MiB)** SHA-256
`23241bca415f11d1c390b234fcdb15c33b477307aeaa3ff863929032233a702f` (+ `.sha256`; FileVersion/ProductVersion 2.0.0).
`docs/release/sbom.cdx.json` regenerated for 2.0.0 (654 components: rust=592, npm=62, unknown=0). The MSIX, MSI,
Linux bundles and Flatpak were not rebuilt for 2.0.0 in this step.

**Earlier 2026-12-26 rebuild (1.7.0 working tree):** because a running Kestrel process held
`target/release/kestrel.exe`, the release executable was built into `target/rebuild-release` via
`CARGO_TARGET_DIR` (`cargo build --release -p kestrel-desktop --features custom-protocol`, after
`pnpm --filter @kestrel/desktop build`) and packed with
`node scripts/build-msix.mjs --exe target/rebuild-release/release/kestrel.exe`. Result:
`target/rebuild-release/release/kestrel.exe` 16,287,232 bytes;
`target/release/bundle/msix/Kestrel_1.7.0.0_x64.msix` **8,258,735 bytes (7.88 MiB)** SHA-256
`a8b0c7b34e161f495452e91a1eaf21f0aade194cb8b8a24718c31f0946e2c30d` (unsigned Store upload package using
the default development identity); `pnpm verify:store` passed all 64 checks. The running user process was
not touched; `target/release/kestrel.exe` itself remains the older binary until the process is closed.

## Phase 1 installer artifacts (historical baseline)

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

Rebuilt and verified in WSL2 Ubuntu 24.04 on 2026-12-26 (Node 24.24 + pnpm 11.5.1, cargo 1.100.1) with
the updated AppStream metadata, license mappings and RPM post-remove cleanup:

| Artifact | Size | SHA-256 |
|---|---:|---|
| `Kestrel_1.7.0_amd64.AppImage` | 87,624,184 bytes (83.56 MiB) | `80970854c33c07b97238402fa32ce308ccfd14b4293d25fbb4e347ffdf2690c9` |
| `Kestrel_1.7.0_amd64.deb` | 9,076,244 bytes (8.66 MiB) | `df274e28b9adc1014145dc29b4d98700abe270230757dde17c6a5d4a918ab2e7` |
| `Kestrel-1.7.0-1.x86_64.rpm` | 9,082,469 bytes (8.66 MiB) | `ed34b073a6cb5dfcb357824f0d7f1f5018422c9c356952fedcdc0c70314eed82` |

The rebuilt bundles include `app.kestrel.desktop.metainfo.xml` in all three formats (`/usr/share/metainfo/`),
MIT `copyright`/`LICENSE`, icons and `Kestrel.desktop`. Validation on the rebuilt packages:
`appstreamcli validate --no-net` successful for the canonical and Flatpak metainfo files and the extracted
AppImage metainfo, `desktop-file-validate` clean (only `FileManager` category hints) for the Flatpak/Snap/extracted
desktop entries, `dpkg -i`/`dpkg -r` clean with no leftover files, and RPM root install/remove clean — the new
`rpm.postRemoveScript` (`apps/desktop/src-tauri/linux/rpm-post-remove.sh`) removes the empty
`/usr/share/licenses/kestrel` directory, verified via `rpm -qp --scripts` and a root install/uninstall in WSL2
(`LICENSE_DIR_REMOVED_CLEAN`, no other leftovers). `pnpm verify:packaging` runs static packaging-metadata checks
(34 checks). The `.github/workflows/ci.yml` `package` job builds the same three bundles on `ubuntu-latest` and
uploads them as CI artifacts. Graphical launch smoke under WSLg (`Kestrel shell ready`, Wayland + X11) was verified
for the earlier bundle build; this non-UI follow-up repeated packaging/metadata/install validation only.

## Flatpak and Snap (Phase 14.09)

Reference packaging templates were added in Phase 14 under `packaging/`:

- `packaging/flatpak/app.kestrel.desktop.yml` (+ `.desktop` entry and Flatpak-specific AppStream metainfo)
- `packaging/snap/snapcraft.yaml` (+ `gui/kestrel.desktop` and `gui/kestrel.png`)

**Status (2026-12-26 second follow-up): Flatpak is built, bundled, installed and launch-checked locally
(WSL2 Ubuntu 24.04); Snap remains metadata-validated only.** `yaml.safe_load` passes for both manifests
and workflow YAML; `appstreamcli validate --no-net` passes for the canonical and Flatpak metainfo (and the
installed Flatpak metainfo); `desktop-file-validate` reports only category hints for the Flatpak/Snap
desktop files (Snap `Icon=kestrel` matches the `snap/gui/kestrel.png` asset, and the Snap `summary` is
quoted after fixing a YAML parse error in the template). `pnpm verify:packaging` cross-checks these
templates and metadata copy.

**Flatpak build/validation (2026-12-26, WSL2 Ubuntu 24.04):**

- Manifest fixes for a real build: targets `org.gnome.Platform`/`org.gnome.Sdk` **50** (Freedesktop 25.08
  base) with `org.freedesktop.Sdk.Extension.rust-stable` + `node22` (25.08) and
  `PATH=/usr/lib/sdk/rust-stable/bin:/usr/lib/sdk/node22/bin:/app/bin:/usr/bin`; sets
  `NPM_CONFIG_PREFIX=/app` (the node SDK extension's global npm prefix is read-only) and installs
  `pnpm@11.5.1` globally; the `dir` source now `skip`s `.git`, `.pnpm-store`, `artifacts`, `target`,
  `node_modules`, `apps/desktop/node_modules`, `apps/desktop/dist`, `flatpak-build` and `flatpak-repo`
  so the sandbox source copy stays small.
- Installed `flatpak` 1.14.6 + `flatpak-builder` 1.4.2, added Flathub (`--user`), and built with
  `flatpak-builder --user --force-clean --install-deps-from=flathub --repo=flatpak-repo flatpak-build packaging/flatpak/app.kestrel.desktop.yml`
  → success (app binary 19,047,584 B; installed app 36.9 MB).
- Bundled with `flatpak build-bundle flatpak-repo artifacts/linux/Kestrel_1.7.0_x86_64.flatpak app.kestrel.desktop`:
  **9,834,152 bytes (9.38 MiB)** SHA-256 `141629807fd80d2987befb3ff51984fb47a896eecd411f113c61a21d68fc7aa0`.
- `flatpak install --user --noninteractive --assumeyes --bundle ...` succeeded (Version 1.7.0, runtime
  `org.gnome.Platform/x86_64/50`); `appstreamcli validate --no-net` on the built metainfo succeeded;
  `desktop-file-validate` reported only the `FileManager` category hint.
- Launch smoke under WSLg: `timeout 20s flatpak run --user --env=KESTREL_HOME=... --env=KESTREL_DISABLE_SINGLE_INSTANCE=1 app.kestrel.desktop`
  stayed alive until the timeout killed it (exit 124), created `config/settings.json`, `config/session.json`,
  `data/index.db` and logged `Kestrel shell ready` (only Mesa/EGL software-fallback and missing portal
  settings warnings).
- Still not verified/published: Flathub/store publishing and interactive desktop QA inside the strict
  sandbox (portals/polkit/removable media/GVFS/host shell verbs). Snap build/install/launch remains
  unverified (`snapcraft` unavailable; `snapd` inactive in WSL); AppImage/deb/rpm remain the verified
  release-bundled Linux formats. The canonical Linux metainfo keeps `launchable = Kestrel.desktop`
  (matching deb/rpm/AppImage) while the Flatpak copy uses `app.kestrel.desktop.desktop` (matching the
  Flatpak app-id desktop file).

Flatpak build outline (from the repository root, on a Linux host with `flatpak`/`flatpak-builder` and Flathub
remotes configured):

```bash
flatpak-builder --user --force-clean --install-deps-from=flathub \
  --repo=flatpak-repo flatpak-build packaging/flatpak/app.kestrel.desktop.yml
flatpak build-bundle flatpak-repo artifacts/linux/Kestrel_1.7.0_x86_64.flatpak app.kestrel.desktop
```

The manifest targets `org.gnome.Platform`/`org.gnome.Sdk` 50 with the Freedesktop 25.08 `rust-stable` and
`node22` SDK extensions, fetches pnpm dependencies at build time (network allowed in `build-options`), builds
the frontend and release binary inside the sandbox, and installs the binary, desktop file, Flatpak-specific
metainfo (`launchable` = `app.kestrel.desktop.desktop`) and icons. It requests `--filesystem=host` (a file
manager needs host file access), GVFS runtime paths, portals and sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` for
WebKitGTK sandbox startup. Caveats: the distribution-quality build still fetches pnpm/cargo dependencies at
build time (vendor dependencies or use `flatpak-node-generator` for offline reproducibility); host shell
verbs, Open in Terminal and system file manager integration may still be limited by Flatpak sandboxing.
The canonical `packaging/flatpak/` source copy was built before the same-session Copy/Move picker rounding
changes; packaging/bundle/install/launch behavior is unaffected.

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
below is the supported build path and requires an ARM64 Windows machine/toolchain to verify. **2026-12-26
compile checks:** after `rustup target add aarch64-pc-windows-msvc` and `aarch64-unknown-linux-gnu`,
`cargo check` passed for `kestrel-core`, `kestrel-volume`, `kestrel-fs-local`, `kestrel-metadata`,
`kestrel-archive`, `kestrel-power`, `kestrel-preview`, `kestrel-volume-helper` on both targets, plus
`kestrel-platform-win` + `kestrel-ops` on Windows Arm64 (10 crates; `kestrel-search`/`kestrel-desktop` need the
ARM64 C toolchain/sysroot, and Linux `kestrel-ops` needs an ARM64 GTK cross sysroot). CI now repeats these
compile checks; ARM64 bundle builds/hardware smoke and promotion remain outstanding.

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
- Authenticode signing for non-Store MSI/EXE artifacts, Linux GPG package signing, macOS signing
  and the Ed25519 update manifest are required by `.github/workflows/release.yml` (see
  `docs/release/rollback.md`); missing secrets fail tag builds. A manual `workflow_dispatch` with
  `allow_unsigned=true` may build unsigned development artifacts, but that run is never published.
  Release jobs now start with a version/tag guard and test/security gate, generate per-platform
  `checksums-<platform>.sha256` and `sbom-<platform>.cdx.json` assets, and publish a draft GitHub
  Release only after every asset uploads. Real certificates/keys remain an owner/external
  prerequisite. Owner decision 2026-12-17: temporary self-signed signing validation was skipped;
  release artifacts remain unsigned development builds until real owner credentials/Store
  identity/updater key are provisioned. Linux AppImage/deb/rpm include AppStream metainfo
  (`apps/desktop/src-tauri/linux/app.kestrel.desktop.metainfo.xml`) and the MIT license.
- `pnpm checksums` writes SHA-256 sums for all built installers and copies the SBOM next to the bundles
  (release jobs add `--platform <name>` for collision-free asset names); `pnpm generate:sbom` regenerates
  `docs/release/sbom.cdx.json` (pass `--offline` to forbid network access; timestamp honors
  `SOURCE_DATE_EPOCH` or the commit time); `pnpm verify:security` runs the static security audit;
  `pnpm verify:packaging` validates Linux/Flatpak/Snap metadata mappings and the RPM post-remove script.
  CI runs `scripts/security-audit.mjs`, `cargo --locked`, production and dev dependency audits, and
  least-privilege workflow permissions with SHA-pinned actions.
- Signed update manifests are implemented (`scripts/update-manifest.mjs`, `scripts/generate-update-key.mjs`,
  `apps/desktop/src-tauri/src/update_signing.rs`, release-workflow sign/verify/upload); builds with
  `KESTREL_UPDATE_PUBLIC_KEY` enforce Ed25519 manifest + artifact signatures fail-closed. The real owner
  signing key/secret (`UPDATE_PUBLIC_KEY`/`UPDATE_SIGNING_KEY`) is still an external prerequisite; keyless
  development builds keep the GitHub digest/size fallback. See `docs/release/updater.md`.
- ARM64 builds follow D-14 (best-effort Windows Arm64 via `--arch arm64`/`--target aarch64-pc-windows-msvc`;
  Linux Arm64 not guaranteed for v1.0). See "ARM64 builds (Phase 14.09 guidance)" above; core-crate compile
  checks pass for both targets (CI repeats them), but no ARM64 artifact/bundle or hardware run is verified yet.
- Flatpak is built, bundled, installed and launch-checked locally on WSL2 Ubuntu 24.04 (see the Flatpak
  section; GNOME 50/25.08 runtime, 9,834,152 B bundle); Flathub/store publishing and interactive sandbox
  QA remain outstanding. Snap is still a metadata-validated reference template under `packaging/` — it has
  not been built, install-tested or published (`snapcraft` unavailable, `snapd` inactive in WSL);
  AppImage/deb/rpm remain the verified Linux release bundles.
- WebView2 offline installer bundle is not shipped (Windows 11 ships the runtime; download bootstrapper used).
- MSI silent install/uninstall is not automated locally (Tauri WiX MSI built as fallback); the Store/MSIX
  package is validated by `makeappx` and `pnpm verify:store`. A clean Windows 11 VM install/upgrade/uninstall
  and auto-update-from-previous-beta/rollback matrix still requires an elevated Hyper-V/VM environment and
  published release; clean Ubuntu 24.04 WSL install/reinstall/uninstall was verified 2026-12-17.
- RPM uninstall cleanup is handled by `rpm.postRemoveScript` (`rmdir /usr/share/licenses/kestrel`); a root
  install/remove in WSL2 on 2026-12-26 left no files or directories behind. Real Fedora machine validation
  remains part of the manual matrix.
