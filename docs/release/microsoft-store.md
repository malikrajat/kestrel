# Microsoft Store & MSIX submission guide (Kestrel)

Kestrel ships on Windows as an **MSIX** package for the Microsoft Store, alongside an **NSIS setup
`.exe`** for direct desktop downloads/auto-updates and a **MSI** local/offline fallback. MSIX packaging is
implemented by `scripts/build-msix.mjs` (using the Windows SDK `makeappx.exe`) and validated by
`scripts/verify-msix.mjs`. The Tauri default config targets MSI; release scripts explicitly build NSIS
(`pnpm dist:win`) and pack the Store MSIX (`pnpm msix`).

## What is already prepared

| Item | Location |
|---|---|
| Store identity / manifest values | `apps/desktop/msix/store.config.json` |
| Manifest template (full-trust Win32 + capabilities) | `apps/desktop/msix/AppxManifest.xml.template` |
| Tile assets (50, 44, 150, 310×150, 310×310, 71, splash, 1240×600 promo) | `apps/desktop/msix/Assets/` |
| Asset generator (Pillow) | `scripts/generate_msix_assets.py` |
| MSIX packaging script | `scripts/build-msix.mjs` |
| Readiness validation script | `scripts/verify-msix.mjs` |
| Store listing copy and declarations | `apps/desktop/msix/store-listing.json` |
| Privacy policy (host this publicly) | `docs/legal/privacy.md` |
| Declared capabilities | `internetClient`, `rescap:runFullTrust` |
| Tauri bundle targets | Windows default: `msi` fallback (`pnpm dist:win` explicitly builds NSIS setup + MSI); Linux: `appimage`, `deb`, `rpm`; macOS: `app`, `dmg` |

## One-time setup for the Store

1. **Create / open a Microsoft Partner Center account** (individual or company) and complete tax/payout
   and identity verification. Register for the **Microsoft Store** program.
2. **Reserve the app name "Kestrel"** (Apps and features → New product → App or game → MSIX or PWA).
   Partner Center shows **Product identity**:
   - `Package/Identity/Name` → copy to `identityName` in `apps/desktop/msix/store.config.json`
     (e.g. `RajatMalik.Kestrel` or the generated `XXXX.Kestrel` value — use exactly what Partner Center gives you).
   - `Package/Identity/Publisher` → copy to `publisher` (it looks like `CN=xxxxxxxx-xxxx-...`).
   - `Package/Identity/PublisherDisplayName` → `publisherDisplayName`.
   - `Package/Properties/DisplayName` → keep `Kestrel`.
   - `Package/Properties/ApplicationId` → `Kestrel` (or update `applicationId`).
   Also copy the generated `Package Family Name` somewhere for your records.
3. **Host the privacy policy** at `privacyPolicyUrl` (`https://kestrel.rajatmalik.dev/privacy`).
   Publish the content of `docs/legal/privacy.md` there (or change the URL in `store.config.json` and
   `store-listing.json` to a public URL, e.g. a public GitHub repo raw/blob URL). The Store requires a
   publicly reachable HTTPS privacy policy URL.
4. **Confirm support and website URLs** (`https://kestrel.rajatmalik.dev`) are public.
5. **Capture Store screenshots** from the installed Windows 11 build and save them under
   `docs/store/screenshots/` using the filenames in `store-listing.json`. Requirements: PNG, at least
   1366×768 (1920×1080 recommended), at least 1 and up to 10 screenshots; also capture a 300×300
   Store icon if Partner Center asks (the package's `StoreLogo.png` already contains the 50×50 logo).
6. **Developer-mode sideload testing (optional, local only).** For testing outside the Store:
   - Create a self-signed code-signing certificate whose subject matches `publisher`
     (e.g. `New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Rajat Malik" -CertStoreLocation Cert:\CurrentUser\My`),
     export it to a PFX or note its thumbprint, and trust it in `Cert:\CurrentUser\TrustedPeople`.
   - Build and sign: `pnpm msix -- --skip-build --sign --thumbprint <SHA1>` (or set
     `KESTREL_MSIX_PFX` / `KESTREL_MSIX_PFX_PASSWORD`).
   - Install: `Add-AppxPackage .\target\release\bundle\msix\Kestrel_<version>_x64.msix`.
   - Uninstall: `Get-AppxPackage *Kestrel* | Remove-AppxPackage`.
   For Store submission you do **not** need to sign: Partner Center re-signs submitted packages.

## Building the MSIX

Prerequisites: Windows 10/11 with Windows 11 SDK (`makeappx.exe` / `signtool.exe` under
`Windows Kits\10\bin` or set `MAKEAPPX_PATH`), Node 22+ with pnpm 11, Rust stable MSVC, and `pnpm install`.

```powershell
pnpm verify:store          # validate identity, manifest, assets, docs and bundle config
pnpm msix                  # build frontend + release exe, then pack target/release/bundle/msix
# or reuse an existing release exe (e.g. in CI after `tauri build --bundles msi`):
pnpm msix -- --skip-build
```

Outputs in `target/release/bundle/msix/`:

- `Kestrel_<major>.<minor>.<patch>.0_<arch>.msix` — upload this file to Partner Center.
- `Kestrel_..._x64.msix.sha256` — checksum file.
- `build-info.json` — identity, version, size and SHA-256 (used by `verify:store`).
- `stage/` — staging folder containing `kestrel.exe`, `AppxManifest.xml`, `Assets/`.

Optional environment overrides for CI: `KESTREL_MSIX_IDENTITY`, `KESTREL_MSIX_PUBLISHER`,
`KESTREL_MSIX_PUBLISHER_DISPLAY_NAME`. Use `--arch arm64` only if you ship an Arm64 build
(Windows x64 is Tier 1; Arm64 is best-effort per D-14). Version numbers come from
`apps/desktop/src-tauri/tauri.conf.json` and are converted to a 4-part MSIX version
(`1.0.0` → `1.0.0.0`). Every Store submission must use a higher version than the previous one.

## Submitting to Partner Center

1. Run `pnpm verify:store` and `pnpm msix`; confirm the script reports no errors and note the SHA-256.
2. In Partner Center → your product → **Packages**, upload the `.msix` from
   `target/release/bundle/msix/` (unsigned is expected). Wait for validation to pass. If Partner Center
   reports an identity mismatch, re-check `identityName` and `publisher` against Product identity and
   rebuild with `pnpm msix -- --skip-build`.
3. **Store listing**: paste the copy from `apps/desktop/msix/store-listing.json` (short description
   ≤ 270 chars, full description ≤ 10,000 chars, category Developer tools / Utilities, support URL,
   website URL, privacy policy URL), upload the screenshots and promo art if requested.
4. **Properties**: category, subcategory, age rating questionnaire (IARC; no user content, ads,
   social or data collection — expected Everyone / 3+), supported languages (English), system
   requirements (Windows 11 build 22000+, x64, 4 GB RAM recommended, DirectX 11 GPU recommended).
5. **Pricing and availability**: Free; choose markets.
6. **Restricted capabilities**: `runFullTrust` requires a justification — use the
   `permissionsJustification` / `declaredCapabilities` text from `store-listing.json`.
   `internetClient` is not restricted, but note it is used only for update checks and user-clicked links.
7. **Submission options / notes for certification**: point testers to Settings → About & Updates to
   see GitHub update detection, mention there are no accounts or sign-in and all data stays local.
   Submit to the Store.

After certification, the Store signs and publishes the package; Store installs receive updates through
the Microsoft Store automatically. Kestrel detects MSIX/Store installs (executable under
`WindowsApps`) and the About panel/toast directs users to **Open Microsoft Store** instead of
self-updating a read-only package.

## Updating an already published Store app

1. Bump the version in `apps/desktop/src-tauri/tauri.conf.json` (and workspace/package versions as
   usual), update `whatsNew` in `store-listing.json` and release notes.
2. Rebuild/re-verify: `pnpm verify:store && pnpm msix`.
3. Upload the new MSIX in Partner Center → Packages (it must have a higher version), update the
   "What's new" field, and submit.

## GitHub Releases (for desktop MSI / Linux / direct MSIX downloads)

The in-app updater checks the public GitHub Releases API for the repository configured in
Settings → About & Updates (default `malikrajat/kestrel`). Publish releases with a semver tag
(`v1.0.0`, or `v1.0.0-beta.1` for the Beta channel) and attach the build artifacts, e.g.:

- `Kestrel_1.0.0.0_x64.msix` (preferred on Windows)
- `Kestrel_1.0.0_x64_en-US.msi` (Windows fallback)
- `Kestrel_1.0.0_amd64.AppImage`, `.deb`, `.rpm` (Linux)

GitHub automatically reports a `digest` (`sha256:...`) for uploaded assets; Kestrel verifies both
the exact byte size and that digest before launching an installer. The tag version must be higher
than the running app version. Never move or reuse a tag. Pushing a `v*` tag runs
`.github/workflows/release.yml`, which builds and attaches all of the Windows and Linux assets above
to a GitHub Release automatically (also runnable manually via workflow_dispatch for dry builds).

## MSIX validation checklist (run before every submission)

- [ ] `pnpm verify:store` passes.
- [ ] `identityName`, `publisher` and `publisherDisplayName` match Partner Center Product identity.
- [ ] `privacyPolicyUrl` is live over HTTPS and matches `docs/legal/privacy.md`.
- [ ] Version is greater than the last submitted version.
- [ ] Package installs and launches on a clean Windows 11 VM (signed dev package or Store flight).
- [ ] Settings → About & Updates shows "Installed from the Microsoft Store" and the Store update flow.
- [ ] All four screenshots exist and are 1366×768 or larger.
- [ ] `runFullTrust` justification pasted; `internetClient` note included.
- [ ] SHA-256 recorded from `build-info.json`.

## Packaging policy (Store MSIX vs direct NSIS setup + MSI)

Microsoft Store submission requires MSIX. Store/distribution policy:

- **MSIX** via `scripts/build-msix.mjs` is the Microsoft Store and Store-style package (Store re-signs
  submissions; sideloading needs a trusted signing certificate).
- **NSIS setup `.exe`** via `pnpm dist:win` (`tauri build --bundles nsis,msi`) remains the primary direct
  desktop/auto-update installer for users who do not install from the Store; it supports silent
  `/S /UPDATE /R` updates that preserve user data.
- **MSI** via Tauri (`tauri build --bundles msi`) is the local/offline/enterprise fallback. CI and the
  release workflow build NSIS + MSI + MSIX together so all channels stay covered.
- **Linux**: AppImage/deb/rpm via `tauri.linux.conf.json`.
- **macOS**: universal `.app` + `.dmg` via `pnpm dist:mac` and `tauri.macos.conf.json`.
