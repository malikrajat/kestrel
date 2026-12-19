# Phase 13.07 — Localization readiness and copy polish

- **Date:** 2026-12-17
- **Scope:** `KESTREL-PLAN.md` item 13.07. English is the only shipped v1.0 locale (decision D-17); the catalog and helpers are structured for future locales.

## String extraction audit

- All user-facing copy lives in `apps/desktop/src/i18n/en.json` (2,041 leaf keys after cleanup) and is resolved through `t(key, vars)` / `plural()` in `apps/desktop/src/i18n/index.ts`.
- Scanned every non-test `.tsx` component for literal `aria-label`, `title`, `placeholder`, `alt` and JSX text. Formerly hard-coded strings were extracted and localized:
  - `shell.contentRegion` ("Content"), `shell.commandBar` ("Command bar")
  - `common.dismiss` ("Dismiss"), `common.notifications` ("Notifications"), `common.dismissNotification` ("Dismiss notification")
  - `about.repositoryPlaceholder` ("owner/repository")
  - `getInfo.iconPathPlaceholder` ("C:\path\icon.ico"), `getInfo.modePlaceholder` ("0644")
  - `preview.fontSpecimen` ("The quick brown fox jumps over the lazy dog"), `preview.spaceKey` ("Space")
  - `harness.modeLabel`, `harness.nameColumn`, `harness.kindColumn`, `harness.modifiedColumn`, `harness.sizeColumn`, `spike.iconPreviewLabel` (dev views)
- Remaining literals in source are non-copy: `data-testid`/`data-*` attributes, platform identifiers, file extensions/MIME names, sample manifest data, and developer error fallbacks supplied by `AppInfo` from the backend.
- Removed stale pre-release placeholders from the catalog ("Search (arrives in Phase 8)", "Phase 2 connects these locations", phase-short labels, etc.) and rewrote three stale in-app explanations that were still referenced:
  - Desktop background action: "Setting the desktop background is not available from Kestrel."
  - Archive preview fallback: "Archive contents preview. Open the archive or use Extract to browse its contents."
  - Get Info preview tab: "Shows the file icon and basic metadata. Use Preview or Quick Look for the full native preview."
- `index.html` declares `lang="en" dir="ltr"` explicitly.

## Formatting, pluralization and terminology review

- **Numbers/bytes/dates:** every number goes through `formatNumber` (`Intl.NumberFormat`), byte sizes through `formatBytes` (1024-based `Intl.NumberFormat` unit formatting: byte/KB/MB/GB/TB, compact 0–2 fraction digits), dates through `formatDate` (`Intl.DateTimeFormat`), and relative times through `formatRelativeTime` (`Intl.RelativeTimeFormat`). Existing unit tests verify English output, negative/unknown values ("—"), TB formatting and relative-time units (`apps/desktop/src/i18n/index.test.ts`, `lib/pathDisplay.test.ts`).
- **Pluralization:** `plural(count, { one, other })` uses `Intl.PluralRules` and is tested. Where counts vary in dialogs/status strings, existing copy uses neutral `{count} item(s)` forms that read acceptably in English; these keys are marked for migration to `plural()` when a second locale is added (not shipped in v1.0). Singular/plural pairs are already correct for the primary status lines ("1 selected", "{n} of {m} selected", indexed/content counts).
- **Terminology:** consistent copy verified across menus/dialogs/Help: "Move to Trash" (Linux) / "Recycle Bin" only when referring to the Windows shell location; "Get Info", "Quick Look", "Show in Folder", "New Folder With Items", "Make Alias", "Copy as Path", "Nearby Transfer", "Job Center", "Smart Folder", "This PC". No mixing of "folder/directory" in user-facing strings (internal diagnostics may say directory).
- **Error messages:** typed error codes map to actionable friendly copy (`KestrelError::from_io` messages: e.g. DISK_FULL "There is not enough space on the destination drive.", FILE_IN_USE "The file is open in another program.", NETWORK_UNAVAILABLE "The network location is unavailable."); UI renders Retry / Go Up / Choose Another App / Copy Details where applicable. Catalog tests reject empty strings, U+FFFD replacement characters, and stale phase placeholders.
- **Keyboard accelerators/access keys:** desktop app does not use Alt letter mnemonics; shortcut documentation is centralized in Help (F1) for both Windows and macOS-style presets and verified by `lib/keymap.test.ts` + `e2e/a11y.spec.ts`. No duplicate/missing keybindings found in the audit (F2 rename, Enter, Delete, etc. remain consistent with Appendix A).

## RTL layout sanity

- No RTL locale ships in v1.0. Audit of layout classes found physical direction utilities (`left-`/`right-`, `ml-`/`mr-`, `pl-`/`pr-`, `text-left`/`text-right`, `translate-x` chevrons/panels) — approximately 100 occurrences across shell/views/preview. With `dir="rtl"` forced manually the app remains functional but does not mirror (sidebar stays left, icons/chevrons are directional), which is acceptable for the English-only v1.0 release.
- Follow-up for the first RTL locale: adopt logical Tailwind utilities (`ms-`/`me-`, `ps-`/`pe-`, `start-`/`end-`, `text-start`/`text-end`), `rtl:` variants for directional icons, `dir`-aware keyboard Left/Right handling, and a mirrored layout visual baseline. Documented as a deferred localization task, not a v1.0 blocker.
- IME/CJK: type-ahead and rename overlays ignore composing events (`isImeComposing`) and Unicode names/emoji are displayed/tested (`broken_symlink_and_unicode_names_are_represented`, mock fixtures with café/日本語/😀).

## Verification

- `pnpm --filter @kestrel/desktop test -- src/i18n` → 6 tests passed (including new catalog completeness/stale-placeholder checks).
- `pnpm --filter @kestrel/desktop typecheck` → clean.
- Biome check (see Phase 13 verification doc).
