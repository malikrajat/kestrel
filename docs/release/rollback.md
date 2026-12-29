# Release channels, staged rollout and rollback plan (Phase 13.09)

Kestrel updates are delivered from **GitHub Releases** (`updates.rs`) and, for Microsoft Store
installs, through the Store. This document defines how releases are staged and rolled back and which
signing keys are required for a fully signed v1.0.0 release.

## Channels and staged rollout

| Channel | Release shape | Audience / staging |
|---|---|---|
| `beta` | GitHub pre-release tag `vX.Y.Z-beta.N` (or `-rc.N`) | Opt-in via Settings → About & Updates → channel `Beta`; published first for 3–7 days with checksum/SBOM assets; smoke tests run on clean Windows 11 + Linux VMs before promoting. |
| `stable` | Normal GitHub Release tag `vX.Y.Z` | Promoted only after beta has no open P0/P1 bugs and owner sign-off. `v1.0.0-rc.N` tags stay pre-release until accepted. |
| Microsoft Store | MSIX submission | Store handles staged rollout percentages and certification; Store-installed builds never self-update (they open the Store). |

- Every release tag runs `.github/workflows/release.yml`, whose `verify` gate first checks the
  tag matches all declared versions (`package.json`, `Cargo.toml`, `tauri.conf.json`), runs the
  static security audit, dependency audits, frontend/Rust tests and Playwright smoke tests. Build
  jobs then build Windows NSIS EXE setup + MSI fallback + MSIX, Linux AppImage/deb/rpm and the
  universal macOS DMG, regenerate the SBOM (`SOURCE_DATE_EPOCH`/commit timestamp for reproducible
  output), and write per-platform `checksums-<platform>.sha256` and `sbom-<platform>.cdx.json`
  assets. Missing signing secrets fail the release job unless a manual `workflow_dispatch` run
  explicitly sets `allow_unsigned=true` (which never publishes). `publish-github-release` requires
  the update signing keys, signs/verifies `update-manifest.json`, creates a draft GitHub Release,
  uploads every asset, and only then flips the release to published.
- The app only offers an update when the release tag's SemVer is strictly newer than the running
  version (`semver` crate); pre-releases are ignored on the stable channel and considered on beta.
- Update downloads are host/repository allowlisted (`api.github.com`, `github.com/<owner>/<repo>`),
  streamed to a `.part` file with a 512 MiB cap, and verified against the GitHub asset size + SHA-256
  digest (when published); the Install action is explicit and only accepts installer files inside the
  app's `updates/` folder with known extensions.

## Rollback

1. **Stop the rollout:** edit the GitHub Release — mark the bad release as a pre-release/draft or
   delete it from the Releases UI. Clients on stable/beta stop seeing it as a candidate because
   `/releases/latest` and the release list no longer offer a newer stable/beta version. Microsoft Store
   rollouts can be halted in Partner Center.
2. **Publish a fixed higher version** (recommended; SemVer clients never downgrade automatically). The
   update manifest schema includes `rollbackFrom` and `mandatory` for a future self-hosted signed feed.
3. **Emergency downgrade (manual):** users can install the previous signed MSIX/MSI/AppImage/deb/rpm
   from the retained GitHub Release assets (checksums + `.asc` signatures verify provenance); Store
   users use Store “Get”/reinstall. Settings/tags/session data are forward-compatible and backups are
   kept (`settings.backup.json`, SQLite WAL).
4. **Post-rollback:** record the incident and root cause in the release notes/decision log; keep the
   withdrawn artifacts and checksums archived for audit; verify a clean install and upgrade from the
   last known-good build before re-promoting.

## Signing requirements and CI secrets

| Target | What is signed | Required secret(s) / procedure | Status |
|---|---|---|---|
| Windows EXE + MSI fallback | Authenticode with SHA-256 + RFC 3161 timestamping | `WINDOWS_CERT_PFX_BASE64`, `WINDOWS_CERT_PASSWORD` (EV/OV code-signing cert); imported into `Cert:\CurrentUser\My`; release workflow passes `certificateThumbprint` + `timestampUrl` to Tauri and packs MSIX with `signtool /tr http://timestamp.digicert.com /td sha256` | Hook implemented; certificate is an owner/external prerequisite. Unsigned local builds remain for development. |
| MSIX (sideload) / Microsoft Store | Package signature; Store submissions are re-signed by Microsoft | Optional local/CI `signtool` via `pnpm msix -- --sign --thumbprint <sha1>` or PFX; Store identity values live in `apps/desktop/msix/store.config.json` | Store config ready; real Store identity/certificate external. |
| Linux AppImage/deb/rpm | Detached GPG signatures over artifacts + `checksums.sha256` | `LINUX_GPG_PRIVATE_KEY`, `LINUX_GPG_PASSPHRASE`, `LINUX_GPG_KEY_ID`; release workflow signs when present; RPM `postRemoveScript` removes the empty `/usr/share/licenses/kestrel` directory on uninstall (verified 2026-12-26) | Hook implemented; GPG key is an owner/external prerequisite. |
| Update/signing feed | Detached Ed25519 signature over the canonical manifest + per-artifact signature over each raw SHA-256 digest | `docs/release/update-manifest.schema.json`; `scripts/update-manifest.mjs` signs/verifies `update-manifest.json`; `scripts/generate-update-key.mjs` generates the keypair; `KESTREL_UPDATE_PUBLIC_KEY` build env embeds the public key into `update_signing.rs`; secrets `UPDATE_PUBLIC_KEY` + `UPDATE_SIGNING_KEY` drive release workflow sign/verify/upload; SHA-256 digest + size verification stays active on GitHub Releases | Pipeline implemented and unit/integration-tested 2026-12-26 (including fail-closed missing/tampered manifest and Node↔Rust canonical parity); real Ed25519 signing key/certificate remains owner-provided. Owner decision 2026-12-17: temporary self-signed signing validation skipped. |

## SBOM, checksums and licenses

- `pnpm generate:sbom` writes CycloneDX 1.5 `docs/release/sbom.cdx.json` (599 components: Rust + npm
  production).
- `pnpm checksums` writes `target/release/bundle/checksums.sha256` and copies the SBOM beside the
  bundles. Multi-platform release jobs pass `--platform windows|linux|macos`, producing unique
  `checksums-<platform>.sha256` and `sbom-<platform>.cdx.json` assets so the merged GitHub Release
  upload never overwrites another platform. `pnpm generate:sbom --offline` avoids network fetches,
  while the default `cargo metadata --locked` can fetch missing crates on fresh CI runners; the
  SBOM timestamp uses `SOURCE_DATE_EPOCH` or the last git commit time.
- Dependency vulnerability/audit checks: `cargo audit` (0 vulnerabilities after upgrading `rustls` to
  0.23.46; 3 transitive unmaintained warnings documented), `pnpm audit --prod` (0 vulnerabilities).
