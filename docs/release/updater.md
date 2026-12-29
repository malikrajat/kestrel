# Release notifications, channels and updates

Implemented in `apps/desktop/src-tauri/src/updates.rs` + `stores/updates.ts` +
`components/shell/AboutPanel.tsx`. Kestrel checks **GitHub Releases** for the
repository configured in **Settings → About & Updates** (default
`malikrajat/kestrel`, editable without rebuilding; leave empty to disable
network checks).

## Behaviour

- **On every app launch** (when `updates.updateChecksEnabled` and
  `updates.autoCheck` are on) the shell asks GitHub for the latest release once
  the UI is ready. The check is non-blocking and errors stay silent (logged
  locally) unless the user explicitly pressed **Check for updates now**.
- **When a newer version is published** (SemVer greater than the running
  version; never downgrades) an update popup appears. Detecting an update
  **never starts a background download**: Kestrel waits for an explicit click
  before requesting the installer asset. A sticky toast shows the available
  version with **Download update** and **What's new** actions.
  - *Desktop/portable builds:* the popup shows the new version and release
    notes with **Update now**. Clicking either **Download update** (toast) or
    **Update now** (popup) starts the download; **Update now** verifies the
    installer and installs it in one action, while the toast's download flow
    offers **Install & restart** when verification finishes. On Windows the
    NSIS setup runs silently with `/S /UPDATE /R`, keeping user data and
    relaunching the updated app.
  - *Microsoft Store/MSIX builds* (executable under `WindowsApps`): the popup
    says the update is available in the Microsoft Store and offers
    **Open Microsoft Store** (`ms-windows-store://downloadsandupdates`).
    Store-installed read-only packages are never self-updated.
  - The old `updates.autoDownload` setting was retired for offline-first
    hardening; legacy values in existing settings files are ignored.
- **Upgrades preserve user data:** settings, bookmarks, favorites, tags/tag
  assignments, comments, folder customization, view memory, Smart Folders,
  recents and tabs live outside the install directory. On first launch after
  upgrading from the earlier `Explorer 2` (0.2.0) layout, Kestrel migrates the
  legacy `Explorer2` / `explorer2` config and data directories into `Kestrel` /
  `kestrel` without overwriting newer changes (see
  `apps/desktop/src-tauri/src/migration.rs`).
- **About & Updates panel** shows the developer (Rajat Malik · rajatmalik.dev),
  repository links, version/build SHA, install type (Store vs desktop), update
  status with release notes, channel, the automatic startup-check switch,
  repository editor, “Check for updates now”, “Open logs folder” and
  “Export diagnostics”. Downloads and installs always require an explicit
  click.

## Channels

| Channel | GitHub endpoint | Notes |
|---|---|---|
| `stable` (default) | `https://api.github.com/repos/{owner}/{repo}/releases/latest` | GitHub excludes drafts and pre-releases. |
| `beta` (opt-in) | `https://api.github.com/repos/{owner}/{repo}/releases?per_page=20` | Picks the highest SemVer release, including `-beta.N` / `-rc.N` pre-releases. |

`docs/release/channels.json` documents the channel defaults. Update eligibility
uses the `semver` crate; tags may be `v1.0.0`, `1.0.0`, `v1.0.1-beta.1`, etc.
Draft releases are ignored. A tag version must be **higher** than the running
app version.

Publishing: pushing a version tag such as `v1.0.0` or `v1.0.0-beta.1` runs
`.github/workflows/release.yml`, which builds the Windows NSIS setup `.exe`
(primary direct/auto-update asset) + MSI fallback + MSIX, Linux
AppImage/deb/rpm bundles and the macOS universal `.dmg` (with optional
`.pkg` fallback), then publishes them as a GitHub Release (prerelease tags are
marked pre-release for the Beta channel). The app detects that release on its
next startup (or manual check).

## Asset selection

The first compatible asset is picked by platform and architecture:

| Platform | Preference order |
|---|---|
| Windows x64 | `.exe` (NSIS setup) → `.msi` → `.msix` → `.msixbundle` (arm64 assets ignored; x64/amd64 names preferred) |
| Linux x64 | `.AppImage` → `.deb` → `.rpm` |
| macOS (universal) | `.dmg` (universal preferred) → `.pkg` (x64/arm64 fallback; universal asset preferred) |

Windows desktop installs prefer the NSIS setup `.exe`; Store-packaged builds
(executable under `WindowsApps`) never self-update and open Microsoft Store
instead. Publish release assets with matching names, for example
`Kestrel_2.0.0_x64-setup.exe`, `Kestrel_2.0.0.0_x64.msix`,
`Kestrel_2.0.0_x64_en-US.msi`, `Kestrel_2.0.0_amd64.AppImage`, `.deb`, `.rpm`,
and `Kestrel_2.0.0_universal.dmg` (macOS).

## Download and integrity verification

1. The asset URL must be `https://github.com/<configured owner/repo>/releases/download/...`
   (checked again server-side before download; other hosts are rejected).
2. Downloads stream to a `.part` temp file under
   `%LOCALAPPDATA%\Kestrel\updates\<version>\` (Linux XDG data dir), capped at
   512 MiB, with progress events (`update-download-progress`) shown in the
   About panel.
3. The downloaded byte count must match the asset size; when GitHub publishes a
   `sha256:` asset `digest` (automatic for releases uploaded today), the SHA-256
   is verified. Mismatches discard the temp file and surface an integrity error;
   older releases without a digest are accepted on HTTPS + exact size and logged
   as a warning.
4. Launching the installer is a separate explicit command (`install_update`)
   that only accepts files inside the app's `updates/` folder and known
   installer extensions: `.msix`/`.msixbundle` open Windows App Installer;
   `.msi` runs `msiexec /i ... /passive`; `.exe` runs with `/S /UPDATE /R`
   (silent update-in-place and relaunch); Linux AppImage is made executable
   and launched; `.deb`/`.rpm` open the desktop handler; macOS `.dmg`/`.pkg`
   open through the default macOS handler (Finder/DiskImageMounter/Installer)
   and cannot self-install in place. Right before launch
   the file's byte count and SHA-256 are re-checked against the in-memory
   record saved when Kestrel downloaded it; a swapped or missing record is
   blocked and must be downloaded again.

## Signed update manifests (Phase 13.09 pipeline)

When Kestrel is built with `KESTREL_UPDATE_PUBLIC_KEY` (Ed25519 public key as
base64/hex raw 32 bytes or base64/hex SPKI DER), update checks additionally
require and enforce `update-manifest.json` (contract in
[`update-manifest.schema.json`](update-manifest.schema.json)):

1. The release must publish `update-manifest.json`; its `manifestSignature` is
   a base64 Ed25519 signature over the **canonical manifest body** — all fields
   except `manifestSignature`, serialized as compact JSON with lexicographically
   sorted object keys (same algorithm in `scripts/update-manifest.mjs` and
   `apps/desktop/src-tauri/src/update_signing.rs`). A missing or invalid
   manifest fails the check closed; there is no unsigned fallback when a key is
   compiled in.
2. The manifest's `version` must match the release tag, its `channel` must match
   the release channel (`stable`/`beta`), and the host platform key
   (`windows-x86_64`, `windows-aarch64`, `linux-x86_64`, `linux-aarch64`,
   `macos-universal` with `macos-x86_64`/`macos-aarch64` fallback) supplies the
   download URL, `sizeBytes`, `sha256` and detached `signature`.
3. After download Kestrel verifies the exact size + SHA-256 and then verifies the
   detached Ed25519 `signature` over the raw 32-byte SHA-256 digest. Any
   mismatch discards the file and surfaces an integrity error;
   `UpdateDownloadResult.signatureVerified` reports whether artifact signature
   verification ran. Signed assets are also rejected when a build has no key
   configured (fail closed), while keyless development builds retain the GitHub
   `digest` + size fallback.
4. Release automation: all build jobs export `UPDATE_PUBLIC_KEY` as
   `KESTREL_UPDATE_PUBLIC_KEY`; `publish-github-release` runs
   `scripts/update-manifest.mjs --artifacts artifacts --out artifacts/update-manifest.json`
   with `UPDATE_SIGNING_KEY`, verifies it with `UPDATE_PUBLIC_KEY`, and uploads
   `update-manifest.json` with the other assets. Key generation:
   `node scripts/generate-update-key.mjs` (prints public key + private PKCS#8
   base64 for `UPDATE_SIGNING_KEY`/`UPDATE_PUBLIC_KEY` GitHub secrets — never
   commit the private key). The real owner signing key is an external
   prerequisite; until it is configured releases remain unsigned and the
   manifest signing step is skipped with a warning.

Local signing/verification:

```bash
UPDATE_SIGNING_KEY=<base64 PKCS#8 or raw 32-byte seed> \
  node scripts/update-manifest.mjs --artifacts target/release/bundle \
  --out target/release/bundle/update-manifest.json
UPDATE_PUBLIC_KEY=<base64/hex public key> \
  node scripts/update-manifest.mjs --verify \
  --manifest target/release/bundle/update-manifest.json \
  --artifacts target/release/bundle
```

## Privacy and security

- No telemetry, accounts or identifiers. The only network requests are the
  GitHub API/asset requests above (User-Agent `Kestrel/<version>`) and links
  the user explicitly clicks (host allowlist: `kestrel.rajatmalik.dev`, `rajatmalik.dev`, `github.com`,
  `apps.microsoft.com`, `learn.microsoft.com`).
- Every failure is logged to the rotating local logs (`kestrel.log.*`,
  `ui-errors.log`) with app version and developer contact metadata; nothing is
  uploaded automatically.
- Update checks are gated by `Settings.updates.updateChecksEnabled`; automatic
  startup checks by `Settings.updates.autoCheck`. Downloads and installs always
  require an explicit user click (there is no background auto-download).
- `docs/release/update-manifest.schema.json` is the enforced contract for the
  signed update feed described above (`update_signing.rs` +
  `scripts/update-manifest.mjs`); the GitHub Releases flow remains the active
  transport. Phase 13 added staged beta → stable promotion, rollback procedures,
  SBOM/checksum publishing and conditional Authenticode/GPG signing hooks in the
  release workflow — see [`rollback.md`](rollback.md).
- Release assets now ship with per-platform `checksums-<platform>.sha256` and
  `sbom-<platform>.cdx.json` files (plus signed `.asc` files for Linux); the
  release workflow runs `scripts/security-audit.mjs`, `scripts/generate-sbom.mjs`
  and `scripts/release-checksums.mjs --platform <name>`, requires signing secrets
  unless a manual `workflow_dispatch` explicitly requests `allow_unsigned=true`,
  and creates the GitHub Release as a draft until all uploads verify.

## Manual verification

- Settings → About & Updates → **Check for updates now** reports up-to-date,
  not-configured, disabled, update-available, download progress, download
  failed/retry, ready and installer-launched states.
- Publish a test release with a higher tag in the configured repository and
  restart Kestrel: the startup update popup appears with **What's new** and
  **Update now**, and the toast offers **Download update** — no download
  starts before a click. Clicking **Update now** downloads, verifies, installs
  and relaunches with bookmarks/tags intact.
- `apps/desktop/src-tauri/src/updates.rs` (version/channel rules,
  asset selection, URL validation, integrity verification with a local HTTP
  server, path containment, packaged detection, signed-manifest asset override
  and fail-closed signature policy), `update_signing.rs` (Ed25519 canonical
  manifest/artifact verification) and `apps/desktop/src/stores/updates.test.ts`.
- Signed manifest pipeline round trip: `node --check scripts/update-manifest.mjs`,
  sign a test artifact directory with a throwaway key and verify with
  `--verify`; Rust tests cover the same canonical bytes generated by Node.
