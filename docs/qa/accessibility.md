# Phase 13.01 — Accessibility audit and remediation

- **Date:** 2026-12-17
- **Scope:** `KESTREL-PLAN.md` item 13.01 and Section 5.7 accessibility baseline.
- **Automated harness:** `@axe-core/playwright` 4.14.1 (WCAG 2.0/2.1/2.2 A + AA tags) in `apps/desktop/e2e/a11y.spec.ts`; keyboard walkthroughs and forced-colors/reduced-motion/zoom checks in the same spec; existing Vitest primitives/a11y tests.

## Automated axe-core results

`pnpm --filter @kestrel/desktop exec playwright test e2e/a11y.spec.ts` — **6 tests passed, 0 axe violations**:

| Surface | Light | Dark |
|---|---|---|
| Home hub (sidebar, command bar, title/tab strip, status bar) | Pass | Pass |
| Documents — Icons, Tiles, Content, List, Details, Columns, Gallery views | Pass (all 7) | Gallery + Details pass |
| Overflow menu, item context menu, Quick Look, Job Center | Pass | — |
| Settings dialog — Appearance, General, Views, Sidebar, Tags, Preview, Search, Integrations, Cloud & Network, Actions, Nearby Transfer, Toolbar, Advanced, About & Updates | Pass (all 14 sections) | Pass |
| Help dialog (shortcuts, guide, parity tabs) | Pass | — |
| First-run onboarding dialog | Pass | — |

Baseline violations found and fixed (no rules disabled or suppressed):

1. **Color contrast (tokens).** `--text-tertiary` failed on light surfaces (2.9–3.5:1) and dark elevated surfaces (4.29:1). Changed to `#5f6673` (≥4.75:1 on all light surfaces) and `#9aa1ae` (≥4.79:1 on all dark surfaces). The brand swatch `--accent-default` stays `#0a7cff`; interactive `--accent` is derived with `color-mix` (light: 70% brand + black, ≥4.8:1 with white text and on soft tints; dark: 65% accent + white, ≥4.5:1 on accent-soft surfaces) and solid fills use `--accent-on` (`#ffffff` light / `#0b1220` dark). Tag swatches keep `--accent-contrast` for arbitrary tag colors.
2. **Interactive target size (WCAG 2.2 AA 24×24).** `IconButton` could flex-shrink to icon width in the crowded search bar (`12px`/`4.9px` wide) — fixed with `shrink-0`. Increased 24px minimums for tab close buttons, drive tree expanders, sibling/column menu triggers, breadcrumbs and search match toggle.
3. **ARIA grid structure.** Details rows/headers now expose `gridcell`; Tiles rows gained `row` wrappers (and gridcell group headers); Content rows/headers wrap content in a gridcell; Icons/Content/Details/Tiles group headers include a gridcell. List view is a `listbox` of `option` rows; Columns is a focusable region whose columns are `listbox`es of `option` rows; Gallery is a focusable region with a filmstrip `listbox` of `option` items; Gallery hub bucket headers carry a gridcell.
4. **Nested interactive controls / required tab children.** Window tabs previously used `role="tab"` containing a close button and were mixed with the New Tab button under `role="tablist"`. Window tabs are now toolbar-style buttons with `aria-pressed` plus a sibling 24×24 close button (both individually focusable) grouped under `role="group" aria-label="Tabs"`. Dialog tablists (Help) remain ARIA tabs with `aria-controls`, `aria-labelledby` tabpanel, roving tabindex and ArrowLeft/Right/Home/End navigation.
5. **`aria-hidden-focus`.** Radix `Menu`/`ContextMenu` are now non-modal by default so opening a menu no longer `aria-hidden`s the rest of the app while its focusable controls remain behind it.
6. **Accessible-name mismatch.** Search match-mode toggle's accessible name now contains its visible text (`Match mode: All/Any`). Help content is a keyboard-focusable `tabpanel` (`scrollable-region-focusable`).
7. **Focus restoration.** `Dialog` now captures the opener when opening and explicitly restores focus after Escape/Close/unmount; the e2e walkthrough confirms Settings restores focus to the toolbar Settings button and Help/Quick Look/context menu restore focus to the file view (`details-view`).

## Keyboard and focus walkthrough (e2e verified)

- First Tab stops are **Skip to sidebar** / **Skip to main content**; activating moves focus to `#main-content`.
- Settings dialog opened from the keyboard traps Tab focus inside the dialog (25 Tab presses stay inside) and Escape closes it restoring focus to the trigger.
- F1 opens the shortcut overlay; ArrowRight/End move tabs with roving `tabindex`, panel switches, Escape restores focus to the file view.
- Shift+F10 opens the item context menu with focus on the first menu item; Escape closes and returns focus to the grid.
- Space opens Quick Look; focus is inside the dialog; Escape closes and restores focus to the details grid.
- Existing tests cover F6/Shift+F6 region cycling with announcements, Enter/F2 inline rename, Delete/Backspace/cut/copy/paste shortcuts, arrow/Home/End/PageUp/PageDown selection, type-ahead (IME-safe), and Escape clearing selection.

## Non-color indicators

- Selection exposes `aria-selected`/`aria-pressed`/`aria-current`; column sort exposes `aria-sort`; tag dots render as `role="img"` with the tag-name list as `aria-label` and text labels in Get Info/Tag editor; toasts use `role="status"`/`role="alert"` plus tone text and icons; cut items gain a strikethrough under forced colors; link broken badges and cloud statuses contain text labels, not color alone.
- Error states use `role="alert"` (`Banner tone="danger"`); progress/jobs expose numeric percent text and progressbar labels.

## Forced colors, reduced motion, scaling

- `@media (forced-colors: active)` maps borders to `CanvasText`, focus/drop outlines to `Highlight`, removes shadows (tokens + global CSS), and renders `.kbd`/skeleton placeholders without custom color/animation. `[data-high-contrast="true"]` follows the OS high-contrast flag passed from the platform bridge.
- Reduced motion: `applyTheme` sets `data-reduced-motion="reduce"` from settings or `prefers-reduced-motion`; CSS zeroes animation/transition durations (`0.001ms`) and scroll behavior. Verified by emulating `reducedMotion: "reduce"` (computed transition/animation durations < 0.01s).
- 200% UI scale: test runs at a 640×400 viewport (equivalent to 200% scale on the 1280×800 reference) and verifies the Settings dialog stays inside the viewport with no horizontal overflow/clipped footer. Text size is user-adjustable 75–150% through `--font-scale` and persists in settings.

## Residual / manual QA (not automatable here)

- **Windows Narrator/NVDA (UIA):** interactive screen-reader pass over navigation, all 7 views, selection, drag-drop alternatives, Quick Look, search, Get Info, dialogs, Job Center and shell menus must be performed on the Windows 11 desktop with Narrator and/or NVDA. Automated axe + ARIA roles/labels/names/states and live-region announcements cover the contract, but real UIA speech output is manual.
- **Linux Orca/AT-SPI:** WSL2 has no accessible desktop bus; interactive Orca/AT-SPI walkthrough on Ubuntu GNOME and KDE is manual. WebKitGTK's AT-SPI bridge is known to expose less complete roles/relations than Chromium/Windows UIA (documented as a platform limitation; app-level semantics still verified in Chromium mock e2e + Rust).
- **OS high-contrast themes, touch and IME hardware:** real forced-colors theme switching in Windows Settings, physical touch targets, and CJK IME composition remain in the Appendix D manual release QA checklist (tracked in `docs/qa/test-matrix.md`).
