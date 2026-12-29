# Kestrel — priority implementation roadmap and phase playbook

**Date:** 2026-12-27
**Baseline:** Kestrel 2.0.0 (+ Arke-inspired Git context, administrator prompt and README delivered on 2026-12-27)
**Source analysis:** [`docs/arke-comparison.md`](arke-comparison.md)
**Master plan:** [`KESTREL-PLAN.md`](../KESTREL-PLAN.md) · **Working agreement:** [`AGENTS.md`](../AGENTS.md)

This is the **implementation companion** to `docs/arke-comparison.md`. The comparison answers *what Arke does and how Kestrel differs*; this file turns the useful gaps into a prioritised, numbered programme that can be executed one phase or one sub-item at a time. Every item is written so an agent can start it from this file alone: why it matters, what exists today, what it becomes, what to build, how to verify it, and what could go wrong.

> **Clean-room reminder:** Arke is AGPL-3.0-only with additional section 7 terms; Kestrel is MIT. Nothing in these phases copies Arke code, assets, locale text or documentation prose. Arke behaviour is a design reference only.

---

## 0. How to use this playbook

### 0.1 Commands the owner can give

| Owner says | What the agent does |
|---|---|
| **“Start Phase 1”** | Implement every item marked **Core** in Phase 1, in numeric order (`1.1 → 1.2 → 1.3`). Skip **Decision** and **Optional** items. Finish with the full verification suite and a phase hand-off summary. |
| **“Start Phase 2, skip 2.2”** | Implement the Core bundle of Phase 2 except `2.2`; record the skip and continue with the rest. |
| **“Start 1.2”** or **“Start Phase 1.2”** | Implement only that item and all of its sub-steps (`1.2.1`, `1.2.2`, …). Do not pull in sibling items. |
| **“Approve D-4: A”** (or edit the decision register) | Record the choice in §10 and treat the gated item as approved (or dropped) for later phases. |
| **“Implement Phase 1.1 only, stop before 1.2”** | Do exactly that. |
| **“Review Phase 3 plan”** | Re-estimate / challenge scope without writing code. |

### 0.2 Default execution contract

1. **Read first:** `AGENTS.md`, `KESTREL-PLAN.md` (relevant sections + Appendix E), `docs/arke-comparison.md`, this file, and the source files named in the item.
2. **Scope discipline:** only the requested phase/item. Do not promote parked ideas, change unrelated UI defaults, or start later phases.
3. **Baseline before edits:** run the item's targeted tests or capture the “before” measurement/screenshot where the item asks for a comparison.
4. **Implement vertical slices:** backend/DTO → typed IPC command/client → mock → store → UI → i18n → accessibility → tests → docs. Keep `scripts/verify-command-contract.mjs` green whenever IPC changes.
5. **Never bypass product rules:** no telemetry, accounts, silent network calls, self-elevation, background installs, or executing repository-supplied programs. No Arke source copy.
6. **No git commits, amends, pushes or branch changes** unless the owner explicitly asks in the current conversation; leave all changes in the working tree.
7. **Finish every phase/item with:**
   - targeted tests during development, then the verification matrix in §0.4;
   - updated `CHANGELOG.md` `[Unreleased]`, `KESTREL-PLAN.md` Appendix E / 14.10 notes when applicable, user docs (`docs/user-guide.md`, `docs/limitations.md`, README only if user-visible claims change);
   - a hand-off summarising delivered items, files, measurements, skipped/decision items, residual manual QA.
8. **Stop and report** if an item needs a dependency/licence decision, a new privileged surface, a schema break, or an owner-visible default change not covered by an approved Decision ID.

### 0.3 Labels used in this file

| Label | Meaning |
|---|---|
| **Core** | Included automatically when the owner says “Start Phase N”. Must ship with tests/docs. |
| **Decision** | Not started unless the owner approves it through the decision register (§10). |
| **Optional** | Only implemented when named explicitly (“Start 4.6”). Not part of the default phase bundle. |
| **Parked** | In §9; not planned for default execution. |

### 0.4 Quality bar every phase inherits

| Check | Command / requirement |
|---|---|
| Format + lint (JS/TS/JSON/CSS) | `pnpm exec biome check .` |
| Types | `pnpm --filter @kestrel/desktop typecheck` |
| Frontend tests | `pnpm --filter @kestrel/desktop test` |
| Production build | `pnpm --filter @kestrel/desktop build` |
| Playwright e2e | `pnpm --filter @kestrel/desktop test:e2e` (note the documented host-only `Inflate` visual-comparator issue on Node v27 alpha) |
| Rust format / lint / tests | `cargo fmt --all -- --check` · `cargo clippy --workspace --all-targets -- -D warnings` · `cargo test --workspace` |
| Linux parity | Sync to WSL `/home/rajat_malik/kestrel-linux` and run targeted Rust tests + clippy on changed crates (full workspace when practical) |
| IPC contract | `node scripts/verify-command-contract.mjs` when commands/types change |
| Security gates | `pnpm verify:security`, `pnpm audit --prod` / `cargo deny` as relevant when dependencies or endpoints change |
| UI rules | Tokens only (`tokens.css`), strings in `apps/desktop/src/i18n/en.json`, Radix/Dialog primitives with focus restoration, keyboard path + screen-reader label for every new control |
| Dependency rule | New crates/packages only after licence + maintenance + binary-size review; record in `docs/legal/third-party.md` and SBOM |
| Docs rule | User-visible behaviour documented; no feature advertised as shipped until tests pass; known limits written into `docs/limitations.md` |

---

## 1. Priority model: why this order

Priorities are ordered by **end-user value × product-growth leverage ÷ (effort × risk)**, then adjusted for dependencies. “User” means everyday file-manager users, “Growth” means differentiation, word-of-mouth, screenshots/demos, ecosystem or retention.

| Rank | Candidate | User value (1–5) | Growth value (1–5) | Effort | Risk | Phase / default |
|---:|---|---:|---:|---|---|---|
| 1 | Dialog clarity, verb titles and “what happens” blocks | 5 | 3 | S | Low | **1.1 Core** |
| 2 | Quick-name batch rename with collision-safe auto-numbering | 5 | 3 | M | Low | **1.2 Core** |
| 3 | Clipboard text/image → new file | 4 | 3 | M | Medium | **1.3 Core** |
| 4 | Pure-black OLED theme | 4 | 4 | S | Low | **2.1 Core** |
| 5 | Background tint and background image | 4 | 4 | M | Medium | **2.2 Core** |
| 6 | Installed UI font picker | 4 | 4 | M | Low–Med | **2.3 Core** |
| 7 | Text-size presets that scale rows/controls | 5 | 3 | M | Medium | **2.4 Core** |
| 8 | Spacious density preset | 4 | 3 | S | Low | **2.5 Core** |
| — | Change default spacing/toolbar layout | 4 | 3 | M | High | 2.6 **Decision** |
| 9 | Search syntax upgrade (wildcards, exact, shortcuts) | 5 | 3 | M | Medium | **3.1 Core** |
| 10 | “Similar results” fuzzy fallback | 4 | 3 | M | Medium | **3.2 Core** |
| 11 | Photos masonry layout in Gallery hub | 4 | 4 | M | Medium | **3.3 Core** |
| 12 | Trash/Recycle Bin thumbnails, sort, live refresh | 4 | 2 | M | Low–Med | **3.4 Core** |
| 13 | Git untracked + ignored status | 4 | 4 (developers) | M | Low | **4.1 Core** |
| 14 | Conflict quick actions | 4 | 3 | S | Low | **4.3 Core** |
| 15 | Custom commands / Actions v2 | 4 | 3 | M | Low–Med | **4.4 Core** |
| — | Object-accurate staged/committed Git status | 4 | 4 | L | Medium | 4.2 **Decision** |
| — | SVN working-copy context | 2 | 2 | M | Low | 4.5 **Optional** |
| 16 | Shared performance benchmark kit | 2 | 4 | S | Low | **5.1 Core** |
| 17 | Copy engine upgrade (adaptive workers, Windows fast path, SMB hints) | 5 | 5 | L | Medium | **5.2 Core** |
| 18 | Parallel permanent delete | 3 | 2 | M | Medium | **5.3 Core** |
| — | Fast Recycle Bin pilot | 5 | 4 | L | High | 5.4 **Decision** |
| — | In-place ZIP editing | 4 | 3 | L | High | 5.5 **Decision** |
| 19 | Shelf staging area | 4 | 3 | M | Medium | **6.1 Core** |
| 20 | In-window layout editor (drag toolbar/sidebar) | 4 | 4 | M | Low–Med | **6.2 Core** |
| 21 | Per-pane tabs + inline pane compare | 4 | 3 | L | Medium | **6.3 Core** |
| 22 | Context-menu customizer + pinned shell verbs | 4 | 3 | L | Medium | **7.2 Core** |
| 23 | Local automation API for launchers/scripts | 3 | 4 | L | Med–High | **7.1 Core** |
| — | Localization programme | 5 | 5 | L | Low (process) | Parked §9 |
| — | Remote clients, phone/MTP, full-drive MFT service, GPUI rewrite | varies | varies | XL | High | Parked §9 |

### 1.1 Phase map

| Phase | Theme | Default bundle (Core items) | Decision / Optional | Primary user outcome | Primary product outcome |
|---|---|---|---|---|---|
| **1** | Everyday flow & clarity | 1.1 Dialogs · 1.2 Quick-name batch rename · 1.3 Clipboard-as-file | — | Fewer scary/confusing dialogs; rename a batch in one line; paste screenshots/notes into files | Higher perceived polish and trust; screenshot-friendly moments |
| **2** | Visual calm & personalisation | 2.1 OLED · 2.2 Background · 2.3 Font picker · 2.4 Text-size scaling · 2.5 Spacious density | 2.6 Default layout change (Decision) | Cleaner, roomier, personalised look; readable at larger text | Stronger first-impression/demo appeal; accessibility reach |
| **3** | Find, preview & browsing depth | 3.1 Search syntax · 3.2 Similar results · 3.3 Photos masonry · 3.4 Trash view | — | Find anything faster; better photo browsing; trustworthy Trash | Retention; closes high-visibility gaps vs Arke |
| **4** | Developer workflow 2.0 | 4.1 Git untracked/ignored · 4.3 Conflict actions · 4.4 Custom commands v2 | 4.2 Advanced Git status (Decision) · 4.5 SVN (Optional) | Merge/rebase conflicts one click from an editor; richer repo status | Developer word-of-mouth; “file manager for developers” story |
| **5** | File-operation speed & resilience | 5.1 Benchmark kit · 5.2 Copy engine upgrade · 5.3 Parallel permanent delete | 5.4 Fast Recycle Bin (Decision) · 5.5 ZIP editing (Decision) | Measurably faster bulk copies/deletes with honest numbers | Defensible speed claims; benchmark-backed marketing |
| **6** | Multi-folder power | 6.1 Shelf · 6.2 Layout editor · 6.3 Per-pane tabs + inline compare | — | Collect across folders; rearrange the window; compare two folders inline | Power-user retention; matches Arke’s signature workflows |
| **7** | Ecosystem & automation | 7.1 Local automation API · 7.2 Context-menu customizer | — | Launchers/scripts can drive Kestrel; right-click works the user’s way | Integration ecosystem and partner/launcher reach |
| **9** | Parked / later tracks | — | Localization, remote clients, MTP/phone, MFT service, shell takeover, GPUI rewrite | — | Evaluated separately; not implied by “Start Phase N” |

### 1.2 Dependency sketch

```text
Phase 1 (dialogs, quick-name rename, clipboard-as-file)   ← independent, start here
Phase 2 (visual controls)                                 ← independent; 2.6 needs owner approval
Phase 3 (search/browse)                                   ← 3.2 benefits from 3.1 parser; 3.3/3.4 independent
Phase 4 (developer)                                       ← builds on delivered Git context; 4.2 reuses 4.1 fields
Phase 5 (speed)                                           ← 5.2/5.3/5.4 depend on 5.1 benchmark kit
Phase 6 (multi-folder)                                    ← 6.3 reuses folder-compare engine from Power Tools
Phase 7 (ecosystem)                                       ← 7.1 independent; 7.2 reuses menu models of Phase 1
Cross-phase: 2.4 text scaling must be in place before new dialogs/menus land; Phase 1 dialogs use its tokens.
```

---

## 2. Phase 1 — Everyday flow and clarity

**Default bundle:** `1.1`, `1.2`, `1.3` (all Core).
**Phase outcome:** every common destructive/impactful action explains itself; a non-technical user can batch-rename safely; copied text or screenshots become files without leaving Kestrel.
**Estimated effort:** 1 medium–large session; low architectural risk; no new privileged surface.
**Exit gate:** all three items pass acceptance criteria; new tests + full verification matrix; docs updated; no default layout regressions.

---

### 1.1 Dialog clarity, verb-named actions and operation-specific prompts

**Default:** Core
**User value (5/5):** people hesitate at delete/replace/admin dialogs; clear consequences build trust.
**Growth value (3/5):** premium, calm tone is part of the Kestrel identity and reduces support questions.

**Before → After**

| Today | After |
|---|---|
| Many dialogs use generic titles (“Could not complete the item”) and mixed action words (`OK`, `Continue`, `Confirm`). | Every dialog says what happened, what will happen next, and names the action (`Delete 3 items permanently`, `Move to Recycle Bin`, `Replace file`). |
| Destructive dialogs show a count or a path, but not a consistent consequence block. | A shared **What happens next** block lists scope, permanence/undo, and location; single-item details and multi-item counts are consistent. |
| The delivered administrator prompt always says “Administrator permission required”. | Its title names the operation and target: *Copying 3 items to “Program Files” needs administrator permission*; guarantees remain unchanged. |

**Detailed work**

- **1.1.1 Copy rules + shared copy helpers.** Apply Arke’s public copy rules in Kestrel’s own words: sentence case; ellipsis only when a command asks for more input; error copy = what happened + what to do; action verbs on buttons; destructive colour only for destructive actions. Add small pure helpers (for example `dialogActionLabel`, `elevationTitle`) with unit tests instead of ad-hoc strings. Audit `en.json` keys for `common.ok`/generic usages in dialog buttons and replace with verb keys, keeping compatibility where tests or accessibility names rely on existing text.
- **1.1.2 Shared dialog summary primitives.** Extend `components/ui/Dialog.tsx` (or add `components/ui/DialogSummary.tsx`) with two presentational primitives:
  - `ActionSummary`: rows for Action / Items / Location / Effect, using existing tokens and mono truncation for paths.
  - `ConsequenceList`: bullet rows with small success/warning icons for what will change, what cannot be undone, and what is left untouched.
  Apply them to: permanent delete (`OperationOverlays.tsx`), Trash permanent delete / empty Trash (`TrashView.tsx`), cancel running operation, conflict Replace/Skip/Keep Both/Merge (add one-line “effect” under the comparison table without changing button test IDs), Quick Actions overwrite/replace, plugin action confirmation (`PluginActionConfirmDialog.tsx`), custom action confirmation (`ActionConfirmDialog.tsx`), update install prompt (`UpdateAvailableDialog.tsx`), and volume enable-editing/delete dialogs. Do not add new confirmation dialogs where an action is already immediately undoable (Undo toast is the confirmation).
- **1.1.3 Operation-specific elevation title.** In `ElevationConfirmDialog.tsx`, derive the title from `job.kind`, source count and destination/path: copy, move, delete/trash, rename, create, compress, extract, duplicate. Example keys: `Copying {count} items to “{place}” needs administrator permission`; `Deleting “{name}” needs administrator permission`. The description, context card, guarantees, OS-prompt note and test IDs stay intact. Truncate long middle-of-path names safely with an ellipsis utility.

**Acceptance criteria**

- Listed dialogs use the shared summary/consequence pattern; irreversible actions state permanence and item count; buttons name their verb; Cancel remains safe/cancel and Esc still cancels.
- Elevation dialog title names the operation and destination/place for single and multi-item jobs across all supported `OperationKind`s, and falls back to the generic title if data is missing.
- Existing data-testids used by Playwright/unit tests still resolve; changed visible labels update tests intentionally.
- Axe checks pass; focus returns to the opener; screen-reader names include the operation and count.

**Tests / verification**

- New Vitest cases for helpers and `ElevationConfirmDialog` across copy/move/delete/create kinds.
- Update `Phase5.test.tsx`, `Phase15.test.tsx`, `Phase12.test.tsx`, `Phase14.test.tsx`, `TrashView` tests where assertions match old copy; run `e2e/phase5.spec.ts`, `e2e/phase15.spec.ts`, `e2e/arke-adaptations.spec.ts`, `e2e/a11y.spec.ts`.
- Before/after copy table attached to the hand-off (not necessarily screenshots).

**Files / surfaces:** `apps/desktop/src/components/ui/Dialog.tsx`, `components/operations/{OperationOverlays,JobCenter,ElevationConfirmDialog}.tsx`, `components/browser/{TrashView,CopyMoveDialog,QuickActionsDialog,PluginActionConfirmDialog,ActionConfirmDialog}.tsx`, `components/shell/UpdateAvailableDialog.tsx`, `i18n/en.json`, related tests.
**Risk & rollback:** Low. Copy changes can break brittle test strings; update tests deliberately, never add duplicate hidden labels just to satisfy old tests.

---

### 1.2 Quick-name batch rename (one new name, collision-safe numbering)

**Default:** Core
**User value (5/5):** the most common batch rename is “give all these files one base name”; today Kestrel’s powerful template syntax is overkill for that.
**Growth value (3/5):** approachable batch rename is a demo-worthy everyday feature and a clear improvement over Explorer’s F2 limitation.

**Before → After**

| Today | After |
|---|---|
| Batch rename (`Ctrl+Shift+F2`) has **Find / Replace** and **Template** modes; template mode requires tokens (`{name}`, `{n}`, `{nn}`) and pre-existing conflict validation can block taken names. | A third **One name** mode takes a single base name, start number and step; extensions are kept by default; taken names are skipped automatically; a live preview shows every final name before execution. |
| Renaming to an existing name is reported as a conflict to fix manually. | In One-name mode collisions are resolved by numbering (or the user chooses a stricter “stop on conflict” checkbox, default off); nothing is overwritten. |

**Detailed work**

- **1.2.1 Rust engine extension.** In `crates/kestrel-power/src/batch_rename.rs` add request/options for one-name auto-numbering without breaking existing request JSON (serde defaults). Define deterministic rules and document them:
  - Input: base name (validated with the same invalid-character/reserved-name rules), keep extension (default true), numbering format (default `{name} {n}`; optional zero-padding `{nn}`/`{nnn}`), start number (default 1), step (default 1), optional “skip taken names” (default true) vs “conflict if taken”.
  - Extensions: for files keep the original extension (including multi-part extensions as currently handled by `split_file_name`); folders and extensionless files are numbered together; filenames are case-insensitively unique per folder on Windows/macOS targets.
  - Taken-name set = entries already in the folder + names already planned in this batch; the current selection’s own old names count as free once that item moves (preserve existing two-phase execution semantics so swapping/numbering cannot collide).
  - For each item in stable selection/display order, choose the first free `base + formatted number + extension`; if no numbering format is requested (e.g. Template mode), existing conflict warnings stay as they are.
  - Emit per-item status/preview and totals in `BatchRenamePlan`; execution records the same undo record as today.
- **1.2.2 Dialog UX.** Add a third mode button (`data-testid="batch-mode-one-name"`) to `BatchRenameDialog.tsx`:
  - Base name input; live preview/status table; extensions checkbox; numbering start/step; number-style hint; optional “Stop on name conflicts” checkbox (default off = auto-number).
  - Keyboard: initial focus in base name; Enter runs when `renamable > 0`; disabled/empty states explain what to type; preview debounced through existing 120 ms path.
  - Keep Find/Replace and Template behaviour unchanged; existing tests/IDs stay valid.
- **1.2.3 Command palette / shortcut / docs.** Update the batch-rename command description in `SearchCommandPalette.tsx` and `docs/user-guide.md` to mention One name mode. No new shortcut required (`Ctrl+Shift+F2` already opens the dialog).

**Acceptance criteria**

- Selecting files `IMG_001.JPG`, `IMG_002.JPG`, `notes.txt` with base `Holiday` (keep extensions) yields `Holiday 1.JPG`, `Holiday 2.JPG`, `Holiday 3.txt` when those names are free; existing `Holiday 1.JPG` on disk is skipped.
- Re-running the same rename on already-renamed items does not create duplicates or renumber repeatedly when names already match? (Define: unchanged names are preserved/skipped, not churned; preview marks unchanged.)
- Extension warnings, invalid names, reserved Windows names (`CON`, `PRN`, …), trailing dots/spaces and path-length rules still reject invalid plans before any rename.
- Execution is all-or-consistent with existing two-phase rollback; undo restores every original name.
- Preview in the dialog matches on-disk results; unit, mock and e2e tests cover mixed extensions, folders, collisions, Unicode/CJK, case-only differences.

**Tests / verification**

- Rust unit tests in `batch_rename.rs` (rules above + existing tests), mock parity in `mock_phase14.ts`, `Phase14.test.tsx`, `e2e/phase14.spec.ts` (add one One-name scenario), `docs/user-guide.md`.
- Manual check on Windows NTFS and WSL ext4 fixture folders.

**Files / surfaces:** `crates/kestrel-power/src/batch_rename.rs`, `apps/desktop/src-tauri/src/phase14.rs`, `apps/desktop/src/lib/ipc/{types,client,mock_phase14,mock}.ts`, `components/browser/BatchRenameDialog.tsx`, `i18n/en.json`, `docs/user-guide.md`, tests.
**Risk & rollback:** Low–medium. Numbering semantics are the main risk; lock them with tests before touching the dialog. Existing modes remain unchanged so rollback is isolated to the new mode.

---

### 1.3 Clipboard-as-file (paste copied text or image as a new file)

**Default:** Core
**User value (4/5):** screenshots and snippets arrive via the clipboard all day; turning them into files in the current folder removes a detour through another app.
**Growth value (3/5):** a small “how did I live without this?” feature; good demo moment.

**Before → After**

| Today | After |
|---|---|
| `Ctrl+V` only pastes file-path payloads (Explorer/Kestrel file clipboard, volume/archive virtual clips). With only text or an image on the clipboard nothing happens. | In any writable local folder (or writable volume location where supported), `Ctrl+V` first preserves the existing file-paste path. If the OS clipboard has no files, Kestrel creates a new file from clipboard **text** (`Pasted text.txt`) or **image** (`Pasted image.png`), selects it, refreshes the folder and announces the result. |
| Paste failures/routing are file-specific. | Unsupported/empty/oversized clipboard content gives a clear, non-blocking message; existing file paste remains byte-for-byte behaviourally identical. |

**Detailed work**

- **1.3.1 Backend contract (`paste_clipboard_as_file`).** Add a typed command in `apps/desktop/src-tauri/src/commands.rs` (or a small `clipboard_file.rs` module) with request `{ directory, preferName?: string | null }` → `{ path, name, kind: "text" | "image", bytes }`. Keep clipboard bytes in Rust (no giant base64 IPC round-trip):
  - Validate `directory` is an existing local directory, writable, and not a shell namespace/archive/volume unless explicitly supported later.
  - Detect clipboard content priority: OS file list (return `NO_FILES` so the caller falls through to normal paste) → bitmap/image → Unicode text → `EMPTY_CLIPBOARD` / `UNSUPPORTED_CLIPBOARD`.
  - Names: localized defaults with conflict-safe numbering (`Pasted text.txt`, `Pasted text (2).txt`; `Pasted image.png`, `Pasted image (2).png`) reusing a single shared unique-name helper; never overwrite.
  - Limits: text ≤ 2 MiB UTF-8 (otherwise `PAYLOAD_TOO_LARGE` with a clear message), image encoded output ≤ 32 MiB and dimensions ≤ 16384 px per side, decoded allocation bounded; reject empty payloads.
  - Writes through temp file + atomic rename in the target directory (same safety style as existing create/template writes); returns the final path.
- **1.3.2 Platform clipboard readers.**
  - **Windows** (`kestrel-platform-win`): Win32 clipboard APIs — `CF_UNICODETEXT` for text, `CF_DIBV5` / `CF_DIB` for bitmaps decoded to RGBA and encoded to PNG with the existing `image` crate (already a desktop dependency); handle `OpenClipboard` retry/timeout, close on all paths, no shelling out.
  - **Linux** (`kestrel-platform-linux`): Wayland (`wl-paste --list-types`, `--no-newline`, `--type image/png`, argv only with stdin null/timeout) with X11 fallback (`xclip`/`xsel` if available); if no helper is installed return a typed `UNSUPPORTED_CLIPBOARD` message naming the missing helper. Do not read primary selection.
  - **macOS** (`kestrel-platform-macos`): AppKit `NSPasteboard.generalPasteboard` — `NSStringPboardType`/`NSPasteboardTypeString` and `NSPasteboardTypePNG`/`NSPasteboardTypeTIFF` converted to PNG.
  - Expose a small neutral function in each platform crate (`read_clipboard_text_or_image`) with pure conversion helpers unit-tested (e.g. DIB→RGBA/PNG, TIFF→PNG, limit checks). Unsupported platform path returns typed `UNSUPPORTED`.
- **1.3.3 Frontend paste routing.** In `stores/clipboard.ts` (`paste`) and the keymap paste handler in `AppShell.tsx`:
  - Preserve all existing logic when `clipboardHasFiles`, archive clip or volume clip applies.
  - Otherwise, when the target tab allows creation (local writable folder; writable volume sessions may be a follow-up and must not silently fail), call `api.pasteClipboardAsFile(targetDir)`. On success: `refresh`/reload the tab preserving view, select the new entry, announce via live region, show a 2.5 s info toast (`Created Pasted image.png`). On `EMPTY_CLIPBOARD`, preserve current no-op behaviour (optionally announce nothing); on typed errors push an error toast with the message.
  - Prevent duplicate requests while one paste is in flight (per-tab lock); clear lock on finish. Context-menu “Paste” uses the same path.
- **1.3.4 Mock + tests.** Mock clipboard content in `mock.ts`: injectable text/image payload, default plain text absent, `mockPasteClipboardAsFile` creating a mock node with conflict-safe name; test `Ctrl+V` on Documents with no file clipboard and injected text/image. Tests for names, limits, unsupported targets, existing-file clipboard regression, archive/volume clip precedence, error paths. Update `docs/user-guide.md` and `docs/limitations.md` (Linux helper requirement, text encoding UTF-8 LF preserved, image becomes PNG).

**Acceptance criteria**

- With only Unicode text on the OS clipboard, Ctrl+V in a writable local folder creates one UTF-8 `.txt` file with exact text content (bytes verified) and selects it; repeating creates `(2)`, `(3)` names, never overwrites.
- With only an image on the clipboard (screenshot), Ctrl+V creates a valid `.png` file; Windows DIB/DIBV5 and macOS TIFF/PNG paths covered by unit tests for conversion helpers.
- Existing file paste, cut/paste, archive/volume paste and drag/drop behave unchanged; read-only/archive views do not create files.
- Empty clipboard = no file and no error noise; oversized text/image returns clear typed errors; no credentials/network involved.
- Works fully offline; no WebView clipboard permissions required.

**Tests / verification**

- Rust: platform conversion helpers + naming/limit tests + desktop command tests; WSL targeted tests (if Wayland/X11 helpers absent, assert typed unsupported path cleanly).
- Frontend: `stores/clipboard.test` additions, `Phase5.test.tsx`/new `ClipboardFile.test.tsx`, mock round-trip.
- Playwright e2e: browser mock scenario in `e2e/` (no OS clipboard dependency): inject mock text, Ctrl+V on Documents, expect file row and toast; image case optional if mock image is lightweight.
- `verify:commands`, `verify:security` (new command must not open any network/shell surface beyond approved argv helpers).

**Files / surfaces:** `crates/kestrel-platform-{win,linux,macos}/src/*` clipboard modules; `crates/kestrel-core/src/clipboard.rs`; `apps/desktop/src-tauri/src/commands.rs` + `lib.rs`; `apps/desktop/src/lib/ipc/{types,client,mock,mock_fs}.ts`; `stores/clipboard.ts`; `AppShell.tsx`; `docs/user-guide.md`, `docs/limitations.md`.
**Risk & rollback:** Medium — OS clipboard formats and Linux helper availability vary. Everything is additive behind the “no file payload” fallback; the existing paste path is untouched. If image support stalls on a platform, ship text first and keep image typed as `UNSUPPORTED_CLIPBOARD` with a clear message (track as follow-up `1.3.5`) rather than half-supporting it.

---

## 3. Phase 2 — Visual calm and personalisation

**Default bundle:** `2.1`, `2.2`, `2.3`, `2.4`, `2.5` (Core); `2.6` is Decision-only.
**Phase outcome:** Kestrel looks and feels personal and calm: OLED-friendly black, gentle background tint/image, the user’s own font, readable scaling that grows controls, and a roomier density option.
**Exit gate:** every setting persists through Rust validation, mock and settings export/import; default appearance remains pixel-identical so existing snapshots stay green; forced-colors/reduced-motion still respected; settings UI keyboard/axe clean.

### Shared rules for Phase 2

- Extend `AppearanceSettings` in `crates/kestrel-core/src/settings.rs` with `#[serde(default)]` so old settings files load unchanged; mirror types/defaults/validation in `apps/desktop/src/lib/ipc/types.ts` and `apps/desktop/src/lib/ipc/mock.ts`; reset behavior in `reset_section("appearance")`.
- Every new visual effect must be token-driven and default-off/none. No literal colour values in components.
- Adding settings requires updating `SettingsPanels.tsx` (Appearance), `applyTheme` in `lib/theme.ts`, settings export/import tests, and settings screenshots/manual checks in light, dark, black.

---

### 2.1 Pure-black OLED theme

**Default:** Core · **User value 4/5 · Growth 4/5 · Effort S · Risk Low**

**Before → After:** `appearance.theme` accepts `system | light | dark | black`. Black uses true black for window, title bar and content base, near-black raised surfaces (`#0b0c0f`–`#14161a`), low-chroma borders and the existing accent logic; the Appearance settings show a fourth option **Black (OLED)**; existing themes unchanged.

**Detailed work**

- **2.1.1 Schema & validation.** `settings.rs`: update `theme` validation/docs comment and tests; TS `ThemeSetting` union, `resolveTheme` return type (`"light" | "dark" | "black"`) treating `black` as dark for native title bar/system-appearance decisions; mock validation (`validThemes`).
- **2.1.2 Tokens.** Add `[data-theme="black"]` in `tokens.css` overriding all background/surface/hover/selected/scrim/border/shadow/text/danger/success/info/icon vars sufficiently for WCAG AA; `color-scheme: dark`; `--shadow-*` adjusted for true black. Avoid pure-white text glare where possible; keep ≥ 4.5:1 body contrast. Ensure sidebar, title bar, command bar, menus, dialogs, previews, inputs and scrollbars use tokens only (grep any hard-coded hex in components touched by theme).
- **2.1.3 Settings UI.** Add radio/option `Black (OLED)` with a short hint (“Pure black backgrounds for OLED displays”); ensure keyboard arrow/roving focus works; update `en.json`; add docs mention in `README`/`docs/user-guide.md` only if user-facing feature list needs it.

**Acceptance criteria:** selecting Black immediately updates `data-theme="black"` and computed content background is `rgb(0, 0, 0)`; all key screens (Home, Details, Settings, dialogs/menus, Quick Look) pass visual review and axe contrast; modal/dialog/button defaults untouched; reverting to System restores light/dark behavior; native title bar sync treats black as dark.
**Tests:** Rust settings tests, theme tests (add/extend), Settings panel test (option present/selected), Playwright mock check of attribute + computed background + axe scan. No visual baseline updates required (default unchanged).
**Files:** `settings.rs`, `types.ts`, `mock.ts`, `tokens.css`, `theme.ts`, `SettingsPanels.tsx`, `en.json`, tests.

---

### 2.2 Background tint and background image for content areas

**Default:** Core · **User value 4/5 · Growth 4/5 · Effort M · Risk Medium**

**Before → After:** Appearance gains a **Background** card: `None` (default), `Tint` (colour + strength) or `Image` (pick PNG/JPEG/WebP, fit cover/contain, strength/blur/scrim). The effect appears only behind the content canvas (Home hub and empty/list canvas backgrounds); sidebar, toolbars, list rows with data, cards, dialogs and previews remain solid so text stays readable.

**Detailed work**

- **2.2.1 Settings schema.** Add `background: BackgroundSettings` under `AppearanceSettings`: `kind: "none"|"tint"|"image"`, `tint: "#rrggbb"` (default soft blue/grey), `intensity: 0.0–0.35` (tint opacity or image opacity), `imageId: Option<String>` (opaque stored filename/hash, not an arbitrary path), `fit: "cover"|"contain"`, `blurPx: 0–24`, `scrim: 0.0–0.85`. Default `none`. Rust validation rejects bad hex/ranges/ids; reset returns `none` and frontend clears cached image via a cleanup command when replaced/removed (best effort).
- **2.2.2 Safe image storage instead of arbitrary file URLs.** Add typed commands:
  - `set_appearance_background_image { dataBase64 }` (or request bytes via existing upload pattern): validate size (encoded ≤ 12 MiB), decode with the `image` crate, enforce ≤ 8192×8192, strip metadata, downscale to max 2560 px long edge, re-encode to WebP/PNG (preserve alpha not needed) and write under app data e.g. `background.<ext>` atomically; return `{ imageId, dataUrl }` (or store and fetch separately). This avoids exposing arbitrary local paths to the webview and keeps settings.json small.
  - `get_appearance_background_image` → `{ dataUrl } | null` (data URL cached in memory/store; never logged).
  - `clear_appearance_background_image` deletes the app-owned file. Settings export includes background settings but not binary data; importing with an image `imageId` that does not exist falls back to `none`/tint with a clear warning.
  - Mock equivalents hold a tiny data URL in mock state/localStorage for tests/screenshots.
- **2.2.3 Application layer.** `applyTheme` sets CSS variables/data attributes (`data-bg-kind`, `--app-bg-tint`, `--app-bg-image`, `--app-bg-opacity`, `--app-bg-blur`, `--app-bg-scrim`, `--app-bg-fit`) on `document.documentElement`; add a non-interactive `.app-backdrop` layer (`aria-hidden`, pointer-events none, z-index below content) in `AppShell`/workspace. Tint/image apply only to content surfaces that opt in (`--bg-content` regions / Home); rows/cards use opaque tokens or carefully controlled translucency with a guaranteed scrim. Forced-colors/high-contrast and `prefers-reduced-transparency` (if available) disable image/tint; `[data-theme="light"|"dark"|"black"]` tune scrim defaults.
- **2.2.4 Settings UI.** Three-way segmented control; colour swatches + custom hex input for tint; `Choose image…` file input (accept PNG/JPEG/WebP, client-side size pre-check), thumbnail preview, remove button, fit selector, strength/blur/scrim sliders with live preview; clear/reset. Explain readability safeguards and “Image stays on this device”. Keyboard accessible, labels and `aria-valuetext` on sliders.

**Acceptance criteria:** default `none` leaves computed styles and screenshots pixel-identical; tint/image visible only on intended content backdrop; text contrast meets AA over the strongest allowed tint/scrim; image file never exposed via raw path; remove deletes the stored file and resets preview; invalid payload/oversized/unsupported type rejected with clear error; high-contrast disables effect; settings round-trip works.
**Tests:** Rust validation + image pipeline tests (oversize, bad bytes, downscale, cleanup), mock tests, theme CSS var tests, `SettingsPanels`/e2e mock flow (choose tint, assert backdrop vars; upload tiny PNG via mock; remove), axe on Settings. Manual visual check light/dark/black + forced-colors. Manual Windows real command test optional in smoke.
**Files:** `settings.rs`, `commands.rs`/new `appearance.rs` (desktop), `lib.rs`, platform image use (desktop already depends on `image`), `types.ts`, `client.ts`, `mock*.ts`, `tokens.css`, `global.css`, `theme.ts`, `AppShell.tsx`/content backgrounds, `SettingsPanels.tsx`, `en.json`, tests.

---

### 2.3 Installed UI font picker

**Default:** Core · **User value 4/5 · Growth 4/5 · Effort M · Risk Low–Medium**

**Before → After:** Appearance typography gains **Interface font**: `System default` (current Segoe UI Variable stack) or any installed font family, with searchable selection and a live preview line. Choice persists; mono/preview code fonts stay unchanged; missing fonts fall back cleanly.

**Detailed work**

- **2.3.1 Schema & safe application.** `appearance.fontFamily: Option<String>` (trimmed, non-empty ≤ 128 chars, no control chars/quotes/newlines; validated against the discovered list when available, otherwise allowed as a typed name with fallback). Reset → `None`. `applyTheme` builds the stack: `"${family}", "Segoe UI Variable Text", "Segoe UI", system-ui, ...` and sets `--font-ui`; never inject raw strings into CSS without stripping/escaping quotes.
- **2.3.2 Font discovery command.** Add `list_system_fonts` typed command (cached in backend per session, optional refresh): Windows enumerate installed families from the registry/font directory (DirectWrite if already accessible); Linux `fc-list : family` via argv with timeout, parse/dedup/sort, fallback to a small curated list if fontconfig/helpers absent; macOS CoreText family names via existing objc2 framework (fallback list if unavailable). Limit to ~1500 entries; return `Vec<String>` and `source: "system"|"fallback"` so UI can explain a short list.
- **2.3.3 Settings UI.** Searchable font picker/combobox (type-to-filter, keyboard up/down/Enter, option “System default”); live preview text at body + heading size; reset button; small note that missing glyphs fall back to system fonts. Mock returns a fixed font list (e.g. `Segoe UI`, `Cascadia Code`, `Georgia`, `Aptos`, `Inter`, `Noto Sans`).

**Acceptance criteria:** choosing a font updates `--font-ui` and all UI text immediately; removing/reverting restores default stack; unavailable/removed font falls back with no broken layout; font list works offline; non-ASCII font names (e.g. `微软雅黑`, `Noto Sans Devanagari`) render/search correctly; settings export/import keeps family; no font file is bundled.
**Tests:** Rust validation; parser tests for font-list output (mock `fc-list` text, Windows registry sample, CoreText fallback); mock command; e2e selecting mock font asserts CSS var contains family and reset restores; axe.
**Files:** platform crates, desktop command + lib.rs, types/client/mock, settings.rs, tokens.css/theme.ts, SettingsPanels.tsx, en.json, tests.

---

### 2.4 Text-size presets with roomier row/control scaling

**Default:** Core · **User value 5/5 · Growth 3/5 · Effort M · Risk Medium**

**Before → After:** `fontScale` already scales text 0.75–1.5 but row heights, toolbars and many controls stay fixed, causing cramped/truncated layouts at large sizes. Replace the bare slider with named presets + fine control and make essential row/control heights grow with text up to a safe clamp.

**Detailed work**

- **2.4.1 Token refactor.** In `tokens.css` separate base sizes from effective sizes: e.g. `--row-height-base: 28px`, `--control-height-base: 30px`, `--titlebar-height-base: 40px`, etc., then derive effective values (`--row-height`, `--control-height`, button heights, sidebar/status bar if appropriate) as `calc(base * var(--row-scale))`. `applyTheme` sets `--row-scale` in JS from `fontScale` with a simple clamped formula (e.g. `clamp(0.9, 0.7 + 0.3 * fontScale, 1.2)`), while text glyph sizes remain governed by `--font-scale` directly. Keep default `font-scale: 1` producing **exactly** today’s pixel sizes (`--row-scale: 1`). Compact density continues to override base values (and scales with the same multiplier).
- **2.4.2 Settings UI.** Appearance → Text size: preset buttons `Small` (0.875), `Default` (1.0), `Large` (1.125), `Extra large` (1.25) plus slider 0.75–1.5 for fine control; live sample card showing row, button and caption at current scale. Show effective percentage. Keep the existing setting key `appearance.fontScale` so no migration is needed.
- **2.4.3 Layout audit.** Check at 0.875, 1.0, 1.25, 1.5 on 1280×800 and 1024 CSS px (200% scaling): title bar, command bar, tabs, address bar, views (Details rows/headers, Icons label, Columns rows, Gallery, Rows), status bar, context menus, dialogs, Settings, Quick Look chrome and Job Center. Fix clipping/wrapping with existing responsive rules; allow horizontal overflow only where rows/columns already scroll. Do not change default 1.0 pixel metrics.

**Acceptance criteria:** at 1.5 text, no toolbar/dialog controls overlap or disappear; row text is not vertically clipped; dialogs scroll; compact density still scales; default 1.0 has zero visual diff (snapshots unchanged); presets update slider/state; settings persist/validate/reset; keyboard and axe pass.
**Tests:** token unit/theme tests if available; Settings test for presets; e2e screenshots/fixtures at 0.875/1.25/1.5 (new, not replacing existing baselines) + axe at 1.5; manual check on 1024×768 and 1280×800.
**Files:** `tokens.css`, `global.css` (utility tweaks if needed), components that hard-code row heights instead of tokens (audit), `SettingsPanels.tsx`, `theme.ts` (if formula needs no JS change, prefer CSS-only), tests.

---

### 2.5 Spacious density preset

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort S · Risk Low**

**Before → After:** `appearance.density` accepts `compact | comfortable | spacious`. Spacious sets `--row-height` 34 px, controls 34/38 px, larger command bar/title/status heights and a little more breathing room in list/detail rows; existing comfortable/compact defaults untouched.

**Detailed work**

- **2.5.1 Schema/tokens.** Add `"spacious"` validation in `settings.rs`/mock/TS; add `[data-density="spacious"]` token block (values chosen with icon/text alignment; combine with 2.4 scaling base); Settings appearance density selector gains Spacious option with short description.
- **2.5.2 View polish.** Use row-height variables everywhere rows are sized (`DetailsView`, `ListView`, `RowsView`, `ColumnsView`, tree rows, Settings list rows where applicable) so the density visibly affects file views, not just chrome. If some views hard-code heights, switch them to the token without changing default values.

**Acceptance criteria:** choosing Spacious visibly increases row/control heights; default/compact unchanged; Density persists/validates/resets; works with 2.4 at 1.25; axe and e2e density switching pass.
**Tests:** settings tests, mock validation, Settings panel test, e2e switch density + assert row height computed style; visual sanity screenshot for docs (not baseline).
**Files:** `settings.rs`, `types.ts`, `mock.ts`, `tokens.css`, affected view files, `SettingsPanels.tsx`, `en.json`.

---

### 2.6 Calm default layout: fewer visible toolbar controls, larger default spacing — **Decision D-6**

**Default:** Decision (not started by “Start Phase 2”).
**Why gated:** it changes default screenshots, E2E assumptions (file toolbar buttons are expected visible at 1280×800), and user habits. Arke’s roomier defaults are attractive, but this is an owner product decision, not an automatic “fix”.

**If approved (D-6 = Approve):** implement a documented default refresh:
- Raise the command-bar breakpoint for Cut/Copy/Paste/Rename/Delete/Copy path or move secondary actions into a visible overflow group at 1280 px; give AddressBar a higher minimum width.
- Increase default row height 28 → 30/32 and control heights 30 → 32; adjust spacing tokens.
- Update failing tests deliberately (toolbar visibility tests, visual baselines for win32/linux) and provide before/after screenshots. Keep Compact and Spacious densities coherent.
- Include a short migration note; no setting reset for existing users.

**Recommendation:** run Phase 2.1–2.5 first, collect user feedback and screenshots, then decide D-6. Spacious density (2.5) gives users the roomy option without forcing it on everyone.

---

## 4. Phase 3 — Search, preview and browsing depth

**Default bundle:** `3.1`, `3.2`, `3.3`, `3.4` (all Core).
**Phase outcome:** search understands how people actually type, helps when spelling is imperfect, photos are pleasant to browse, and Trash feels like a first-class view.
**Exit gate:** Rust/TS query parsers agree on a shared fixture suite; 100k search p95 ≤ 200 ms (existing target) for new syntax; gallery/Trash work at scale; tests + docs.

---

### 3.1 Search syntax upgrade: exact match, wildcards, value lists, shortcuts

**Default:** Core · **User value 5/5 · Growth 3/5 · Effort M · Risk Medium**

**Before → After**

| Today | After |
|---|---|
| Typed terms match substrings; field tokens exist (`ext:`, `type:`, `size:`, `modified:`, `content:`, …); no wildcard patterns, no exact-only prefix, limited size/date shortcuts. | Users can type natural file-explorer syntax alongside Kestrel tokens: `'report` (exact substring, no fuzzy interpretation), `report*`, `a?c`, `*.png`, `size:large`, `dm:today`, `dm:7d`, `type:image;video`, `ext:pdf;docx`, `tag:work,later`, `docs\report`; existing tokens keep working unchanged. |

**Detailed work**

- **3.1.1 Rust parser/evaluator (`crates/kestrel-search/src/query.rs`, `index.rs`).**
  - Add `Filter::Exact(Phrase)`, `Filter::Wildcard { pattern, scope: Name|Path? }` (default name), extend `SizeComparison`/`DateRange` parsing for keywords and relative durations, extend multi-value parsing to `type` and `tag` consistently with `ext`.
  - Wildcard semantics: `*` = any run (including empty), `?` = one character, matched against the whole folded file name, case-insensitive; pattern without wildcard stays substring; `*.*` matches every name (including names without a dot) to match Explorer/Arke behaviour; escape via existing quoting/backslash rules.
  - Keywords: sizes `empty` (0 B), `tiny` (< 16 KiB), `small` (16 KiB–1 MiB), `medium` (1–16 MiB), `large` (16–128 MiB), `huge` (128 MiB–1 GiB), `gigantic` (> 1 GiB) — document exact thresholds; dates `today`, `yesterday`, `thisweek`, `lastweek`, `thismonth`, `lastmonth`, `thisyear`, `Nh`, `Nd`, `Nw`, `Nm`, `Ny`; `dm:` alias for `modified:`; `folder\name` shorthand → `folder:` + `name:`.
  - SQLite fast path: push down exact/ext/kind/size/date filters where semantics match; wildcard/exact-name filters run in the existing Rust scan fallback with covering columns; cap result scanning; keep sort/limit/top-k behaviour. Do not let wildcard queries trigger pathological SQL `GLOB` full scans without measurement.
  - Clear typed parse errors with position, consistent with existing messages; help metadata in `queryHelp`/syntax chips (TS).
- **3.1.2 TypeScript mirror (`apps/desktop/src/lib/search/query.ts`).** Update `Filter` union, tokenizer/parser, highlight/validation, help chips (`SEARCH_SYNTAX` / suggestions in SearchBox); keep behavior identical to Rust for every fixture. Syntax highlighting/underlining uses parser spans.
- **3.1.3 UI/docs.** SearchBox help/placeholder examples, filter builder still works with new filters (unsupported wildcard in structured builder simply appears as text chip/term), `docs/user-guide.md` search section + syntax table (or dedicated docs section); update `en.json` labels/examples. Existing saved searches and Smart Folders keep parsing.
- **3.1.4 Parity/perf tests.** Add a shared JSON/table fixture of queries + expected matching sample entries (or mirrored Rust/TS arrays kept in sync by review; shared JSON loaded by both test suites is better) covering wildcard, escaping, keywords, lists, errors. Extend `crates/kestrel-search/tests/search_tests.rs`; add benchmark assertion in the existing release/ignored benchmark style for wildcard over 100k rows (report p95/first-run numbers; target under the existing ≤200 ms budget).

**Acceptance criteria:** all fixture queries produce identical match sets in Rust and TS validation; existing queries/smart folders behave unchanged; wildcard syntax documented and discoverable; SQL fast path still covers all previously pushed filters; 100k benchmark recorded in `docs/qa/performance.md` addendum or hand-off.
**Files:** `crates/kestrel-search/src/{query,index}.rs`, `crates/kestrel-search/tests/search_tests.rs`, `apps/desktop/src/lib/search/{query.ts,query.test.ts}`, `SearchBox.tsx`, `SearchView.tsx`, `SmartFolderDialog.tsx` (parser usages), `i18n/en.json`, `docs/user-guide.md`.

---

### 3.2 “Similar results” fuzzy fallback

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort M · Risk Medium**

**Before → After:** When a plain-text search has zero exact matches, Kestrel says “No results”. After, it still shows exact/structured matches first; when there are none, a collapsed-by-default **Similar results** section is shown (auto-expanded when exact = 0) with subsequence matches such as `rprt` or `repot` → `report.pdf` (letters in order, case-insensitive), ranked sensibly and clearly labelled as approximate.

**Detailed work**

- **3.2.1 Rust scorer + DTO.** Add `SearchRequest.includeSimilar: bool` (default false for compatibility) / `SearchResponse.similarItems`, `similarTotal`, `similarTookMs` (or a separate `search_similar` command to keep the hot path untouched — choose one and document). Pure scorer: normalized subsequence match with bonuses for word starts, consecutive runs, shorter names and prefix; reject > 64-char query/1-char query; cap results (e.g. 200) and candidates; no content/path fuzzy by default (names only) to avoid noisy matches.
- **3.2.2 Execution integration.** Trigger only when the primary query is plain text or exact-name filter with zero matches, no other active filters? (If filters exist, apply them to similar candidates too so `type:image rprt` still narrows.) For indexed search: retrieve candidate rows in scope (cover `name_fold`, filter by root/scope/exclusions in SQL), score in Rust, return top-k. For live search: collect candidates during the walk, score at end/batches, still cancellable and memory-released. Respect battery-aware/exclusion logic. Target added latency: similar pass ≤ 150 ms for 100k indexed names (measure).
- **3.2.3 UI.** In `SearchView.tsx`, when `similarItems.length > 0`, render a distinct section header `Similar results (N)` with helper text “No exact matches — names with these letters in order”; allow collapsing; rows use the same result row/actions/context menus/selection (ideally integrate as a separate group in list state so keyboard navigation crosses between sections). When exact matches exist, do not run/display similar unless owner later wants an “Include similar” toggle. Update live-region count to mention similar results.
- **3.2.4 Tests/perf.** Rust scorer table tests (diacritics/case, non-ASCII, punctuation, ranking order), service tests indexed vs live parity, mock, `SearchView` unit test, Playwright e2e scenario; benchmark 100k name candidate scan.

**Acceptance criteria:** `rprt` and `repot`-style queries show helpful order-preserving matches when nothing exact exists; exact results always come first and suppress the section; filters/scope still apply; no matches still shows a clear empty state; typing rapidly cancels stale similar searches; memory is released after leaving search; latency target measured.
**Files:** `kestrel-search` (`query.rs`, `index.rs`, `tests/search_tests.rs`), search service (`apps/desktop/src-tauri/src/search_service.rs`, commands/client/types/mocks), `stores/search.ts`, `SearchView.tsx`, `i18n/en.json`, `docs/user-guide.md`.

---

### 3.3 Photos masonry layout in Gallery hub

**Default:** Core · **User value 4/5 · Growth 4/5 · Effort M · Risk Medium**

**Before → After:** Gallery hub currently presents a date-bucketed media timeline; add a **Photos** layout toggle beside Timeline: uncropped pictures arranged in close masonry columns at their own aspect ratios, grouped by month with a year rail/jump control and sticky month headers. Interaction (select, Quick Look, rotate, context actions, source filters) matches existing Gallery hub.

**Detailed work**

- **3.3.1 Aspect-ratio data + justified/masonry layout.** Extend gallery result items (or fetch metadata on demand) with pixel width/height when cached/extracted, and fall back to natural dimensions once thumbnails load; implement a windowed masonry/justified grid (row height target or column-count modes; compute positions from aspect ratios; reuse existing `Thumbnail`/preview cache and bounded thumbnail requests) so 10,000 items do not mount unbounded DOM. No CSS-column hack that breaks keyboard order/virtualization. Responsive to pane width and zoom control.
- **3.3.2 Timeline chrome.** Month/year grouping already exists in GalleryHub data — reuse it; add sticky month headers inside the masonry, a slim year rail or dropdown to jump, and view toggle (`Timeline | Photos`) remembered per user (store/localStorage or view memory as appropriate; prefer existing settings/store pattern).
- **3.3.3 Interactions & accessibility.** Grid semantics (`role="listbox"`/`option` or grid), roving focus/arrow navigation, Enter open/Quick Look, Space Quick Look, selection modifiers consistent with other views, rotate/context actions, drag-out/clipboard where existing gallery supports it. Captions optional on hover/focus; alt text uses file name. Reduced-motion for scroll jumps.
- **3.3.4 Tests/perf.** Mock gallery items with varied aspect ratios, 10k-item performance fixture (reuse harness), e2e switching layout + opening Quick Look + rotate; unit tests for layout math (aspect ratios 16:9, 9:16, 1:1, panorama) and windowing.

**Acceptance criteria:** no image cropped in Photos layout; columns remain balanced for mixed portrait/landscape/panorama; keyboard order is visual order; at 10k items DOM cells and thumbnail requests stay bounded; switching timeline/photos preserves source filter; memory returns after leaving; existing Gallery tests/snapshots unaffected by default if Timeline stays default (or update snapshots deliberately if owner chooses Photos default — default Timeline recommended).
**Files:** `components/browser/GalleryHub.tsx`, new `components/browser/PhotosMasonry.tsx` (or similar), `lib/galleryLayout.ts`, stores/gallery caches, mock search/gallery data, types, i18n, tests, e2e, `docs/user-guide.md`.

---

### 3.4 Trash / Recycle Bin as a first-class view

**Default:** Core · **User value 4/5 · Growth 2/5 · Effort M · Risk Low–Medium**

**Before → After**

| Today | After |
|---|---|
| Trash shows a single table/list view with manual refresh; thumbnails and sort choices are absent; external deletes/restores only appear after refresh. | Trash has a Details/Icons toggle with real thumbnails for supported files, a Sort menu (name, original location, date deleted, size, kind), remembers the chosen view/sort, shows unreadable entries clearly, and refreshes on focus/return to the Trash tab and while visible (polling or watcher). |

**Detailed work**

- **3.4.1 Data needed for thumbnails.** Extend the Trash listing path so the frontend can request a thumbnail/preview for a trash item without exposing raw `data_path`/`meta_path` (keep per-item opaque IDs; backend resolves allowed paths and generates bounded thumbnails for images/videos/documents via existing thumbnail/preview pipeline). Handle `$R` files on Windows, freedesktop `files/` entries on Linux and Nautilus `.Trash` on macOS through existing adapters. Corrupt/unreadable entries keep their error note and count.
- **3.4.2 View, sort and persistence.** Add a view switcher and sort menu in `TrashView.tsx`; sort keys name/originalPath/deletedMs/size/kind with direction; remember choice in settings (`views.trashView`/`trashSort` or a small `trash` prefs object) through Rust/TS/mock validation and Settings reset handling. Virtualize both views for large bins; multi-select and actions (restore, delete permanently, empty) usable in both.
- **3.4.3 Refresh behaviour.** Refresh automatically when the Trash tab becomes active/visible, on window focus, after any Trash operation, and periodically (e.g. 5 s) only while a Trash tab is visible and window focused. Preserve selection by `trashId` across refreshes where possible. Manual Refresh button remains. (Optional stretch in same item: use existing watcher on Trash roots if reliable; otherwise polling is acceptable and documented.)
- **3.4.4 Tests/e2e/docs.** Unit tests for sorting/filter/persistence; mock thumbnails for trash items; e2e for view toggle, sort, auto-refresh mock event; update `docs/user-guide.md` Trash section.

**Acceptance criteria:** thumbnails load lazily/bounded and never read arbitrary external paths; sort and view persist across restart/reset; new/deleted entries appear on focus/interval without losing selection; corrupt entries still visible and cannot be previewed; restore/delete/empty tests and e2e pass.
**Files:** `kestrel-core/src/trash.rs`? (probably DTO unchanged; thumbnail command additions in desktop/platform), `kestrel-ops`/platform trash adapters, desktop commands (`list_trash` + new `get_trash_thumbnail`/preview path or reuse media pipeline), types/client/mock, `TrashView.tsx`, `settings.rs`/`types.ts`/`mock.ts` if prefs added, i18n, tests, docs.

---

## 5. Phase 4 — Developer workflow 2.0

**Default bundle:** `4.1`, `4.3`, `4.4` (Core); `4.2` Decision; `4.5` Optional.
**Phase outcome:** Kestrel understands the everyday Git states developers care about (untracked/new files), opens merge/rebase conflicts in their editor faster, and lets teams encode custom commands with less friction.
**Exit gate:** no `git`/`svn` process execution anywhere in status paths; all new reads bounded; tests use real temp repos where possible; UI marks consistent across all eight views.

### 4.1 Git untracked and ignored classification

**Default:** Core · **User value 4/5 · Growth 4/5 · Effort M · Risk Low**

**Before → After:** The delivered VCS context reports conflicts and stat-dirty tracked files only. After, new files not in the index appear as **Untracked** (`U`/blue mark), ignored files (via `.gitignore`, nested `.gitignore`, `.git/info/exclude`) are excluded from marks and counts, and folders roll up `containsUntracked` when they hold untracked files. Precedence: conflicted > modified > untracked; ignored = no mark. The bar gains an untracked pill with count.

**Detailed work**

- **4.1.1 Ignore matching.** Add a small ignore matcher in `kestrel-core::vcs` using the `ignore` crate's gitignore types (check licence — MIT/Unlicense-compatible; run cargo-deny and third-party notices) or an equivalent audited implementation if the dependency is rejected. Load `.git/info/exclude` and `.gitignore` files from repo root down to the inspected directory (nested rules, negation `!`, directory-only trailing `/`, anchored `/`), never execute git. Respect `.git` files/worktrees (gitdir/common dir paths). Do not read global/system git config in v1; document that global excludes are not consulted yet.
- **4.1.2 Classification.** For the inspected directory, enumerate direct children with `fs::read_dir` (cap entries, handle errors per entry):
  - tracked path/prefix (from index) → existing conflict/stat-dirty logic;
  - name present on disk, not tracked and ignored → no mark, not counted;
  - regular file not tracked/not ignored → `Untracked`;
  - directory not tracked/not ignored: inspect bounded descendants (depth/count caps; stop at nested `.git`) — any non-ignored file (or symlink) not tracked → `containsUntracked` with count; empty dirs → no mark (Git does not track empty dirs).
  - Avoid marking `.git`; skip symlink loops; never follow reparse points outside root.
- **4.1.3 DTO/UI.** Extend `VcsEntryStatus` (`"untracked"`), `VcsEntryKind` (`"untracked"`, `"containsUntracked"`), `VcsContext` (`untrackedCount`), i18n keys/tooltips. `VcsContextBar`: add untracked pill (neutral accent tone) after changed; `Show conflicts` stays conflict-only. `VcsEntryMark`: new **Untracked** mark style (accent outline or dot) beside names in all views; update `lib/vcs.ts` labels/counts and tests/e2e mock (e.g. add an untracked file to the Projects mock or a second demo folder — keep existing selectors stable).
- **4.1.4 Tests.** Synthetic repos for root/nested gitignore, negation, directory-only rules, `.git/info/exclude`, untracked folder rollup, ignored folder omitted, mixed conflicts, path with spaces/Unicode; real-git end-to-end test (`git status --porcelain` oracle optional in test only) asserting our untracked set matches Git for a fixture; frontend helper/mark/bar tests; e2e update.

**Acceptance criteria:** untracked/ignored classification matches Git for fixtures; ignored files never inflate counts; index-less fresh repo (`git init`) shows tracked-less files as untracked? (Define: with no index, all non-ignored files are untracked — confirm with tests); status scanning stays read-only and bounded; large folder scan stays under a reasonable cap (e.g. 10k entries / 50 ms typical) and doesn’t freeze UI; no network/process.
**Files:** `crates/kestrel-core/src/vcs.rs`, `Cargo.toml` workspace/core, desktop `vcs.rs`/UI `VcsContextBar`, `VcsEntryMark`, `lib/vcs.ts`, types/mocks, i18n, tests/e2e, `docs/arke-comparison.md` update (delivered note).

---

### 4.2 Object-accurate Git status: staged, added, committed — **Decision D-4**

**Default:** Decision. Do not start by “Start Phase 4”.

**Why gated:** stat-dirty + untracked covers conflicts and edits cheaply, but distinguishing staged/added/committed and verifying content-accurate modifications needs real Git object database access. There are two viable designs with different supply-chain/compile-time costs.

**Options for the owner**

| Option | What it delivers | Cost / risk | Recommendation |
|---|---|---|---|
| **A. Read-only `gix` integration** | Index vs HEAD tree, staged/added/deleted/renamed, accurate modified (hash compare), branch/ahead-behind later; pure Rust, no `git` execution | New large dependency tree; compile time + binary size; licence/security review; API churn; must constrain to read-only object/index operations; caches needed for large repos | **Recommended** if advanced status is wanted; pin version, run cargo-deny + audit, benchmark on a 100k-file repo |
| **B. Hand-written object reader** | Loose objects + packfiles + refs; avoids gix | Very large effort and correctness risk (pack v2, delta chains, alternates, SHA-256); duplicates what gix already maintains | Not recommended |
| **C. Stay lightweight** | Keep conflicts + stat-dirty (4.1 adds untracked); document limits | Misses staged/added/committed distinctions | Choose if supply-chain/build budget matters more than status richness |

**If A is approved:** add `gix` (or minimal `gix-*` crates) read-only in a new `kestrel-core::vcs` engine; expose statuses `committed`, `modified`, `added`, `untracked`, `conflicted`, `staged` with Chinese-wall etc.; cache per repo per revision/stat; skip ignored; handle SHA-256/split index; tests against real repos with staged/renamed/unmerged/submodule/ignored cases; update all UI marks/counts/bar and performance validation on a generated 50k-file repo. If C: record the decision and update docs so VCS limits remain explicit.

---

### 4.3 Conflict quick actions

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort S · Risk Low**

**Before → After:** Today “Show conflicts” selects conflicted entries; opening them requires right-click → Open in Editor submenu. After, conflict states offer one-click actions:
- Conflict bar button **Open conflicts** (or split-button) opens conflicted files in the preferred detected editor; tooltip/menu names the editor; if no editor is available, disabled with Settings hint.
- Context menu on conflicted entries adds **Open conflict in \<preferred editor\>** and (when one editor) direct item; **Copy conflict paths**.
- Command palette gains `Git: Open conflicts in editor`, `Git: Copy conflict list`, `Git: Refresh working-copy status`.
- Optional 4.3.5: if AtlasGit (owner’s Git client in the README family) is detected via standard install paths/command on PATH, add “Open repository in AtlasGit” — off by default until explicitly configured (no network, no arbitrary executable lookup beyond allowlisted IDs).

**Detailed work**

- **4.3.1 Action target resolution.** Add pure helper in `lib/vcs.ts`/command registry: from active tab + `VcsContext`, map conflicted entries to existing Entry paths (local provider, not archive/search), preserving conflict precedence; expose actions only when `activeTab.location.provider === "local"` and `conflictCount > 0`. Multi-file open uses existing `api.openInEditor(paths, editorId)`.
- **4.3.2 Preferred editor.** Use `usePlatformStore` detected editors; pick first available or a persisted `preferredEditorId` (can reuse/extend platform settings if terminal/editor preference exists; otherwise default order VS Code, Cursor, Zed, JetBrains, Sublime). If none available, expose Settings → Integrations action.
- **4.3.3 Surfaces.** Bar button/menu (`vcs-open-conflicts`), context-menu block, palette commands, toast/announce on errors; don’t launch duplicate opens on double-click.
- **4.3.4 Tests.** Helper tests (conflict path mapping, folders vs files, mixed severities), mock editor invocation log, context menu/palette tests, e2e: open Projects demo, click Open conflicts, assert mock editor call with conflict path; no editor → disabled/tooltip.
- **4.3.5 Optional AtlasGit action** only if owner names it; detection + open executable with repo root argument; fallback hidden.

**Acceptance criteria:** conflict actions only appear when meaningful; editor receives correct absolute paths incl. spaces/Unicode; no new process if editor missing; keyboard reachable; i18n/axe pass.
**Files:** `components/browser/VcsContextBar.tsx`, `viewEntryMenu.tsx`, `SearchCommandPalette.tsx`, `lib/commands` (palette action registry), `stores/platform.ts`/settings, `lib/vcs.ts`, i18n, tests/e2e.

---

### 4.4 Custom commands / Actions v2

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort M · Risk Low–Medium**

**Before → After:** Kestrel custom Actions already provide typed safe templates (`{path}`, `{paths}`, `{name}`, `{dir}`), confirmations, shell-mode warning and export/import. Adapt Arke’s practical custom-command ergonomics: conditional visibility by file type/selection count, a `{list}` manifest path argument, working-directory choice, and output-free straightforward invoking from context menu, Quick Look, command palette and shortcut.

**Detailed work**

- **4.4.1 Model/schema (`kestrel-core::phase12` + settings).** Extend `CustomActionDefinition` with backwards-compatible defaults: `appliesTo: "files"|"folders"|"both"|"background"` (or conditions: `extensions: Vec<String>`, `minSelection`, `maxSelection`), `template` tokens `{list}` (Kestrel writes a temporary UTF-8 newline-separated manifest of selected absolute paths, cleaned after launch; path passed as argument, quoted by argv array), `workingDirectory: "targetDir"|"home"|"custom"` (no shell), and existing shell-mode validation. Validation tests; export/import includes new fields with defaults; old actions unchanged.
- **4.4.2 Execution.** In `phase12.rs`/core planner: resolve tokens into argv entries (never string-concatenate shell), create/clean manifest for `{list}`, set cwd safely, keep timeout/output handling; confirm dialog shows resolved command preview? Existing confirmation shows command; ensure tokens expanded conceptually. No hidden background execution; user-initiated only.
- **4.4.3 UI.** Actions manager (`SettingsPanels`/Actions section) gains conditions editor (checkboxes for files/folders/background, extension chips, selection range), working-directory selector, help for `{list}`; context menu eligibility uses active selection/kind; Quick Look/command palette entries respect conditions; empty-state hint when action hidden. i18n.
- **4.4.4 Tests/docs.** Core planner tests (conditions, manifest creation/cleanup, argv safety incl. quotes/newlines), desktop handler tests, mock actions, `Phase12.test.tsx` additions, e2e running a mock action with `{list}` and verifying arguments, update `docs/plugins.md`? (custom actions documented in `docs/user-guide.md`/README; keep Action docs accurate).

**Acceptance criteria:** existing actions load unchanged and behave identically; conditional action only appears for matching selections; `{list}` file exists while command runs and is cleaned up after; spaces/newlines/Unicode paths survive argv safely; shell mode still opt-in + explicitly warned; tests pass.
**Files:** `crates/kestrel-core/src/phase12.rs`, `apps/desktop/src-tauri/src/phase12.rs`, `components/browser/{ActionConfirmDialog,DeveloperMenus,viewEntryMenu}.tsx`, `components/shell/SettingsPanels.tsx`/Actions panel, `SearchCommandPalette.tsx`, types/mocks, i18n, docs/tests.

---

### 4.5 SVN working-copy context — Optional

**Default:** Optional (start only with “Start 4.5”). **User value 2/5 · Growth 2/5 · Effort M · Risk Low**

- **Scope:** read-only Subversion status from `.svn/wc.db` SQLite (NODES/ACTUAL_NODE tables) without running `svn`; detect working-copy root, current branch/URL, conflicted files (`conflict_data`/text_conflict), modified files by comparing recorded size/mtime/checksum or local `PRISTINE` store; show a simplified “SVN” bar variant reusing the VCS bar layout and marks; mixed Git+SVN folders pick nearest VCS root. If SQLite schema varies by SVN version, fail closed with “working-copy details unavailable”.
- **Acceptance:** real `svn` test fixture optional (skip if svn absent), no process execution in production, tests for DB parsing; docs update. Keep out of default Phase 4 bundle; can be dropped without affecting other items.

---

## 6. Phase 5 — File-operation speed and resilience

**Default bundle:** `5.1`, `5.2`, `5.3` (Core); `5.4`, `5.5` Decision-only.
**Phase outcome:** Kestrel can prove and improve real-world copy/delete throughput on large and small-file workloads, while preserving the safety/undo/journal guarantees that differentiate it from fast-but-riskier tools.
**Exit gate:** reproducible report in `docs/qa/performance.md` (new dated section + raw JSON), no regression in engine tests/undo/journal/reliability, platform fallbacks tested, no speed claim made without same-machine numbers.

### 5.1 Shared performance benchmark kit

**Default:** Core · **User value 2/5 (indirect) · Growth 4/5 · Effort S · Risk Low**

**Why first:** Arke’s README leads with a transparent benchmark table; Kestrel should be able to produce its own defensible numbers before and after any optimization.

**Detailed work**

- **5.1.1 Fixture generator** (`scripts/bench-fixtures.mjs` or Rust xtask/example): deterministic generated fixtures in a temp/benchmark folder with manifest + checksums:
  - `small-tree`: 20,000 files (~150 MB) in nested folders;
  - `empty-files`: 20,000 zero-byte files for move/delete;
  - `zip`: 10,000-file archive created by Kestrel or generator;
  - `large-file`: 4 GiB sparse/generated file (configurable size; skip if disk space low);
  - `folder-100k`: 100,000 empty files (opt-in slow creation);
  - cleanup command and safety checks (refuse to run inside repo or user profile root).
- **5.1.2 Measurement runner:** drives the real Kestrel operations through existing engine APIs/CLI or JS script over typed IPC (Cargo ignored benchmark for engine + optional UI script for end-to-end). Measures copy (same-drive, cross-folder), move same-drive, Recycle Bin, permanent delete, extract ZIP, indexed search 100k if fixture present; records wall time, bytes/items, throughput, OS, CPU/AV note, Kestrel build hash/version, warm/cold cache, iterations (median/min/max) into `docs/qa/benchmark-<date>.json` and renders a Markdown table snippet. Native OS baseline for copy (PowerShell/CopyFileEx or `cp` on Linux) measured on the same fixture for context, clearly labelled.
- **5.1.3 Report template + docs:** `docs/qa/benchmarks.md` how-to + results table; include the caveat that Arke figures from another PC are not directly comparable; never put unmeasured placeholder numbers into README.

**Acceptance criteria:** one command generates fixtures, runs selected scenarios, writes JSON + Markdown summary; results deterministic enough for before/after comparisons; script refuses destructive paths; used in 5.2/5.3/5.4. No product behaviour change.
**Files:** `scripts/bench-fixtures.mjs`, `apps/desktop/src-tauri` ignored bench or `crates/kestrel-ops/examples/bench_copy.rs` extension, `docs/qa/benchmarks.md` (new), `package.json` script maybe `bench:ops`.

---

### 5.2 Copy engine upgrade: adaptive worker pool, Windows fast path, SMB compression hints

**Default:** Core · **User value 5/5 · Growth 5/5 · Effort L · Risk Medium**

**Before → After**

| Today | After |
|---|---|
| Kestrel streams copies; small sibling files use a fixed **4-worker** pool; large files use buffered copy; Windows path has no `CopyFile2` fast path or SMB compression request. | Worker count adapts to logical cores (cap 8) and drive type (SSD vs seek-penalty HDD); big files are scheduled first; the Windows engine uses `CopyFile2` for eligible files/folders with safe fallback; copies to SMB shares request compressed traffic when available and cap network concurrency. Existing pause/resume/cancel/conflict/verify/undo/journal semantics remain identical. |

**Detailed work**

- **5.2.1 Baseline + worker pool.** First run 5.1 baseline and record. Generalise `crates/kestrel-ops/src/worker_pool.rs` (currently fixed max 4) to start `min(8, available_parallelism)` workers lazily, bounded per process; batch sibling small files; schedule large files before small ones per directory queue; keep deterministic progress accounting/backpressure. Respect cancellation/pause checkpoints.
- **5.2.2 Drive awareness (Windows).** Detect seek penalty (IOCTL_STORAGE_QUERY_PROPERTY `DEVICE_SEEK_PENALTY_DESCR`) per destination/source volume (cache in memory); HDD targets use single/few workers, SSD/NVMe use pool; unknown → conservative default. Network/UNC mapped shares are treated as network (not HDD). Linux/macOS continue with adaptive workers (no drive-type requirement).
- **5.2.3 Windows `CopyFile2` fast path.** For eligible local files (regular files, destination not existing unless conflict handled by existing engine, destination supports ADS/encryption expectations or falls back), use `CopyFile2` with `COPY_FILE_FAIL_IF_EXISTS`, no-buffering for files > threshold (retry without no-buffering if the volume rejects it), progress/chunk callbacks wired into existing progress + pause/cancel (cooperative flags). If `CopyFile2` returns access denied/unsupported (e.g. security software filters), retry through the current engine before reporting failure. Copy directory metadata/timestamps as today. Keep this path only for files where semantics are known-safe; conflicts/merge/encrypted/cloud placeholders/long paths go through existing logic unchanged.
- **5.2.4 SMB compression hint.** On Windows 11 22H2+ network destinations, request `COPY_FILE_REQUEST_COMPRESSED_TRAFFIC` for files whose extension is not already compressed (zip/7z/rar/jpg/png/mp4/mkv/webm/gz/xz/zst etc.); servers may ignore it. Cap network copies at 4 concurrent files and queue; no compression hint for non-network or already-compressed types. Measure on local SMB if available; otherwise document manual QA.
- **5.2.5 Guarantees + tests.** Extend engine integration/reliability tests: pause/resume between chunks, cancel cleans partial file, verify-copy still works, conflicts/rollback/undo/journal unchanged, long paths, read-only files, Unicode names, cross-volume move fallback, fault injection on `CopyFile2` fallback path. Add benchmark results (before/after) to `docs/qa/performance.md`; keep `kestrel-ops/examples/bench_copy.rs` usable.
- **5.2.6 Feature flags/rollback.** Add internal settings/env guard (e.g. `operations.fastCopy` default on after verification; env `KESTREL_DISABLE_FAST_COPY=1` emergency fallback) documented in troubleshooting. Default can be on because fallback path is byte-for-byte the existing engine.

**Acceptance criteria:** all existing engine/reliability tests pass unchanged; new fast path only used when eligible; byte-for-byte equality checks pass (verify/checksum fixture); measured improvement on `small-tree` copy where hardware benefits, no regression on single large file; network concurrency limited; pause/resume/cancel responsive; no new UAC/privilege requirements; no data-loss path introduced (fault injection covers partial failure).
**Tests:** `crates/kestrel-ops` unit/integration/reliability + Windows-only tests for drive/flag helpers and `CopyFile2` wrapper (mockable flags), real Windows smoke copy with mixed tree and verify optional, WSL Linux tests; benchmark JSON committed.
**Files:** `worker_pool.rs`, `engine.rs` copy paths, `fs_ops.rs` / Windows module, `kestrel-platform-win` helpers, settings model if toggle added, tests, docs/performance/troubleshooting.

---

### 5.3 Parallel permanent delete

**Default:** Core · **User value 3/5 · Growth 2/5 · Effort M · Risk Medium**

**Before → After:** Permanent delete walks/removes directory trees mostly sequentially. After, large permanent-delete jobs remove sibling entries in parallel (bounded workers) while preserving symlink/junction safety, progress, pause/cancel, error aggregation and temp cleanup. Recycle Bin deletes stay on the native path (unless 5.4 is approved).

**Detailed work**

- **5.3.1 Engine:** in `delete_tree`/`remove_path_permanent`, detect regular directory trees of sufficient size and dispatch sibling file/dir deletions to a bounded pool (shared or engine-scoped) with cooperative pause/cancel; clear read-only attributes as today; never follow symlinks/junctions; propagate errors per item (existing skip/retry behavior); keep deterministic counters (atomic) and final cleanup.
- **5.3.2 Safety tests:** fault injection on nested delete failure, pause/cancel mid-tree, symlink/junction escape fixture, read-only files, Unicode/long paths, empty tree; benchmark 20k empty files before/after via 5.1.
- **5.3.3 Observability:** progress remains smooth; `totalItems`/done accuracy; cancellation leaves what was already deleted (same semantics as today) with clear summary.

**Acceptance criteria:** no symlink target outside the deleted tree is ever touched; engine tests/reliability pass; pause/cancel within acceptable latency; measured speedup on `empty-files` permanent delete; no change to Recycle Bin semantics.
**Files:** `crates/kestrel-ops/src/{engine,fs_ops,worker_pool}.rs`, tests, benchmark docs.

---

### 5.4 Fast Recycle Bin pilot — **Decision D-5**

**Default:** Decision. Do not start without explicit approval after 5.1–5.3.

**What Arke does (reference):** on safe local fixed NTFS drives, rename an entire folder into the user's `$Recycle.Bin\<SID>` in one step and write `$I` version-2 metadata, falling back to the Windows engine for network/cloud/in-use/read-only/quota/policy cases. Kestrel already reads `$I` metadata in `trash_win.rs`; moving remains `IFileOperation`.

**Why gated:** Recycle Bin compatibility and user trust are critical. A partial implementation could corrupt bin metadata, bypass quotas/policies, trigger OneDrive/cloud downloads, or produce entries Explorer cannot restore. Only worth doing if 5.1 benchmarks show bulk Trash is a significant gap and after a written ADR + safety review.

**If approved, required plan**

- **5.4.1 ADR + safety matrix:** document exact eligibility (local fixed NTFS only, bin owned by current user, no policy disabling bin/quota, item not link, no cloud/sync placeholder descendants, all `$I` records supported version, total size fits bin quota or ask user; per-drive bin size accounting; fallbacks), failure atomicity, race conditions, security (ACL/path validation/reparse points), restore expectations, undo semantics.
- **5.4.2 Prototype behind default-off setting/env:** implementation in `kestrel-platform-win::trash_win` + engine `OperationsKind::Trash`: validate guards from ADR, generate 6-char random `$I`/`$R` names, write `$I` v2 exactly (UTF-16 path, FILETIME, size), rename data atomically, rollback metadata on failure; if anything is uncertain → native `IFileOperation`. No parallel interaction with another delete on same bin.
- **5.4.3 Verification:** unit tests for `$I` encode/decode round-trip and guards; integration against a throwaway VHD/VHDX or test drive with real Recycle Bin Explorer restore check; fault injection (rename fail, metadata fail, concurrent bin write, quota, policy, OneDrive placeholder); e2e only via mock; benchmark 20k folder Trash before/after; docs/limitations + troubleshooting.
- **Recommendation:** likely skip unless benchmarks show multi-second Trash dominates; Kestrel’s safety/undo/recovery story is stronger without risky bin manipulation. If skipped, record “Decision D-5 = Skip” and keep native Recycle Bin.

---

### 5.5 In-place ZIP editing — **Decision D-7**

**Default:** Decision · **User value 4/5 · Growth 3/5 · Effort L · Risk High**

**Summary if approved:** allow paste/drop/rename/delete/new folder/new file inside a ZIP opened as a folder, with atomic rewrite (new temp zip beside original, read-back verification, atomic replace), untouched entries copied byte-for-byte (no recompression), password-protected additions inherit the session password, conflicts/undo rules explicit, and operations refused for split/signed/encrypted-entry cases that cannot be safely edited. Reuses archive provider + engine; must preserve zip-slip/extraction guards and add tests for interrupted write/full disk. Not part of default Phase 5; owner can defer indefinitely. Arke’s ZIP editing is neat but Kestrel’s archive layer currently treats archives as read-only virtual locations; the effort/risk belongs in a separate product decision.

---

## 7. Phase 6 — Multi-folder power

**Default bundle:** `6.1`, `6.2`, `6.3` (Core).
**Phase outcome:** power users can collect files across folders, arrange the window how they work, and compare two folders inline.
**Exit gate:** state persists/session-restores where expected; keyboard and accessibility complete; no regression in drag/clipboard/operation tests; e2e for each.

### 6.1 Shelf: a staging area for files across folders

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort M · Risk Medium**

**Before → After:** Today users stage files with cut/copy clipboard or dual pane. After, a sidebar **Shelf** card holds files/folders collected from anywhere (right-click **Add to Shelf**, drag items onto the Shelf, Quick Look action), shows each item with its source folder, supports selection (Ctrl/Shift/Ctrl+A), **Copy here / Move here** into the current folder, remove/clear (files themselves untouched), drag out, and **Open as tab** (virtual file list following the Shelf). Optionally a persisted shelf across restart (default: in-session only until owner opts to persist? Arke keeps it in session; spec: persist path list in session/browser data so it survives app restart, final call in implementation).

**Detailed work**

- **6.1.1 Store/model.** New `stores/shelf.ts`: items `{ path, name, kind, sourceDir }`, add/remove/clear, dedupe by path, selection, max items (e.g. 200). Persist under browser data/session (typed command) OR reuse localStorage for browser mock; if backend persistence: add to `WindowSession` or dedicated `shelf.json` via browser data store; tests for corrupt/missing paths (drop entries that no longer exist on resolve, show missing state).
- **6.1.2 UI and commands.** Sidebar section `Shelf` (show/hide setting in sidebar settings + section order registry; add `shelf` to `SIDEBAR_SECTION_IDS`/labels with migration defaults), card when active: count, mini list, actions (`Copy here`, `Move here`, `Clear`, `Open as tab`), per-item remove/reveal; current folder target = active tab local/volume-writable folder; buttons disabled with reason when not possible. Context menu item **Add to Shelf** for items/local selection, item menus on Shelf; Quick Look/command bar overflow entries. Drag source for shelf rows + drop target on card to add (`data-drop-kind="shelf"` integration in `stores/drag.ts`; make drag rules accept shelf target without triggering file operations).
- **6.1.3 Operations.** Copy/move here calls existing clipboard/operations start (`startOperation` copy/move sources → active folder path) with conflict handling, progress, Job Center, journal, undo (for copy; move undo existing). Do not remove Shelf entries after copy; after successful move, remove moved items from Shelf (or mark/remove via completion handler). For read-only/archive targets, disable with hint.
- **6.1.4 Tests/docs.** Store tests, sidebar/registry tests, drag rules, copy/move job from Shelf with conflict + undo, keyboard, e2e flow: add two items from Documents, navigate to Projects, shelf Copy here → files appear; remove/add/clear; open as tab. Document in `docs/user-guide.md`.

**Acceptance criteria:** adding/removing Shelf entries never moves/deletes real files; copy/move here uses the normal operation engine with conflict handling and history; Shelf survives navigating between folders and session restore if persisted; target validation prevents writes into read-only/archive places; a11y names/roles and keyboard path complete.

---

### 6.2 In-window layout editor (drag toolbar and sidebar sections directly)

**Default:** Core · **User value 4/5 · Growth 4/5 · Effort M · Risk Low–Medium**

**Before → After:** Customisation exists in Settings/Toolbar dialog with checkboxes and up/down buttons. After, an **Edit layout** mode (button beside Refresh or `View → Edit layout`, also in command palette) turns the real command bar and sidebar into editable surfaces: drag buttons/sections to reorder, drop onto a “Hide” tray, drag back from hidden tray, keyboard reorder with Alt+Arrow, Reset all, Done; changes save immediately through the existing `shell.toolbarItems` and `sidebar.sectionOrder` settings.

**Detailed work**

- **6.2.1 Edit mode state + controls.** `ui.store.editLayout: boolean`; command bar enters edit mode with subtle dashed/outlined handles on each toolbar item (respecting `itemVisible`, overflow-only items remain editable via the hidden tray), a popover/inline tray listing hidden toolbar items and sidebar sections, Done/Reset buttons; Esc exits; no accidental button activation while editing (edit mode intercepts clicks/drags). Pointer drag with HTML5/pointer events (no new DnD library), drop indicators; touch-friendly enough via pointer events; screen reader instructions via `aria-live`.
- **6.2.2 Keyboard.** Alt+ArrowLeft/Right (toolbar) and Alt+ArrowUp/Down (sidebar) move the focused item; Enter/Space hides/shows in tray; tab order through visible and hidden lists; all controls labelled; existing Settings `ToolbarCustomizer` remains and stays in sync (single source of truth in settings; both call same pure move/add/remove helpers from `lib/toolbar.ts`).
- **6.2.3 Sidebar integration.** Sidebar sections rendered in `sectionOrder` can be reordered/hidden during edit mode; sections with zero visible content still show header ghost or hidden tray; after Done, remove drag attributes/listeners; persist via settings mutate; reset restores defaults for both toolbar and sidebar.
- **6.2.4 Tests/docs.** Unit tests for reorder helpers, edit-mode reducer; component tests for toggling edit mode and reordering; e2e: enter edit mode, move a toolbar item via keyboard/drag, hide/show from tray, reset, persistence after reload; confirm normal clicking/dragging works again after exit. Update `docs/user-guide.md` + shortcut/help sheet if needed.

**Acceptance criteria:** reorder/hide/reset via edit mode produces the same settings as the dialog customizer; no command fires while in edit mode; drag indicators readable in light/dark/black/high contrast; undo? settings reset covers; keyboard-only user can reorder/hide; tests robust in Playwright (HTML5 drag simulated via mouse events or expose keyboard path as e2e primary).

---

### 6.3 Per-pane tabs and inline pane compare

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort L · Risk Medium**

**Before → After:** Today split view has independent panes with shared title-bar tab strips; folder compare lives in Power Tools. After: when split, each side can show its own row of tabs (when tabs are top/title-bar style), tabs can move between sides, and each pane header gains a **Compare** toggle that marks differences inline using the existing folder-compare engine (Only here / Newer / Older / Differs badges + “N differ · Select” chip), with synchronized browsing retained.

**Detailed work**

- **6.3.1 Pane-local tab strips.** Add secondary pane tab row (when split and tab strip visible) using existing `TitleBar` tab components styled compactly; `openTab`, `closeTab`, `reorderTabs`, `moveTabToPane` semantics; Ctrl+Tab/Ctrl+1–9 operate on active pane; closing a pane’s last tab closes split or leaves single pane per existing rules; drag tab between primary/secondary strips (pointer DnD) + context menu “Move to other pane”; session restore already has pane tags per tab.
- **6.3.2 Inline compare.** Reuse `kestrel-power::folder_compare` via existing Tauri command/mock (make request-friendly for two current directory paths + options, add `compare_folder_pair` typed command if current API is preview-shaped). On compare toggle in secondary (or both) pane header: compute compare result for active tabs’ current local folders (same provider local; disabled for non-local/archive/search with hint), attach marks per side:
  - Left/Primary marks: unique-to-left (`Only here`), differing, newer/older as appropriate; Right/Secondary symmetric. Badges after names in all views using a shared `PaneCompareMark` (text + colour + title, e.g. blue unique, amber differs/newer/older per engine suggestions).
  - Context bar/header chip: `N differ · Select` button selects differing entries in both panes using existing selection APIs; status counts update on refresh/navigation; compare state per pane persisted for session, not across folder changes.
  - Compare sync mode? Arke has synchronized browsing toggles; Kestrel already has `linkedNavigation` — reuse it to keep both panes in step while comparing; label tooltip explains.
- **6.3.3 Tests/docs.** Rust tests if new command/params; mock pair results; component tests for tab movement and compare marks; e2e: open Documents split, navigate secondary Reports/Projects, toggle Compare, assert badges/chip/navigate refresh, Select differences, click other pane tab, close split; docs/user-guide.md split view + compare.

**Acceptance criteria:** existing split view tests still pass; per-pane tab shortcuts act on active pane only; moving tabs preserves history/location/selection; compare uses the same suggestions as Power Tools (no divergent logic), updates on navigation/refresh, clearly disabled off local tabs; badges readable in all themes/high contrast; no duplicate network walks on every keystroke (debounced on folder load only).
**Risk:** layout complexity and store churn; implement 6.3.1 and 6.3.2 as separate commits-in-waiting (do 6.3.1 first with tests, then 6.3.2). If time/risk grows, 6.3.1 can ship first and 6.3.2 be split into 6.3.2a/6.3.2b without changing numbering.

---

## 8. Phase 7 — Ecosystem and automation

**Default bundle:** `7.1`, `7.2` (Core).
**Phase outcome:** Kestrel becomes something other tools can integrate with, and right-click menus can be shaped by the user.
**Exit gate:** security review of the local-only endpoint and ACLs; docs and examples; no network listener; no code execution by external callers beyond opening/viewing; context-menu parity tests.

### 7.1 Local automation API for launchers and scripts

**Default:** Core · **User value 3/5 (indirect for launchers/power users) · Growth 4/5 · Effort L · Risk Medium–High**

**What Arke offers:** an external JSON interface letting launchers/scripts read windows, tabs, selection, search whole computer or a folder, open folders and fill rename text.

**Kestrel adaptation (narrow, safe v1):** an **opt-in** local automation endpoint (default off) that lets scripts read the active window/tab/selection and ask Kestrel to open a folder or reveal an item. Read/open only: no file mutation, no settings writes, no arbitrary shell calls, no search execution in v1 (add search later only with review).

**Detailed work**

- **7.1.1 Protocol crate (`kestrel-automation`, Tauri-free).** JSON-lines request/response models + protocol version `1`: requests `get_state` (returns app version, windows: label, active flag, active tab id/title/folder path/selection paths, pane mode, total counts — cap fields, never file contents), `open { path, mode?: "tab"|"window", select?: string }`, `reveal { path }`, `ping`. Errors typed. Request max size (e.g. 64 KiB), line-delimited, one response per request, concurrency cap. Unit tests for schema/limits/version mismatch.
- **7.1.2 Transport with OS user boundary.** Windows named pipe `\\.\pipe\kestrel-automation-<user-sid-hash>` created with a current-user-only security descriptor, following the ACL-restricted named-pipe pattern already used by `crates/kestrel-volume/src/broker/mod.rs`; Unix domain socket `$XDG_RUNTIME_DIR/kestrel/automation.sock` (directory 0700, socket 0600; macOS uses `~/Library/Application Support/Kestrel/...` or a per-user runtime path) with peer-credential checks where available (SO_PEERCRED/getpeereid); never TCP/HTTP/network.
- **7.1.3 Desktop service integration.** Setting `integrations.automationEnabled` (default false) + schema/validation/UI toggle with clear note; starts listener only when enabled; stops cleanly on disable/shutdown; state cache updated from frontend via typed command `publish_automation_state` debounced on window/tab/selection/pane changes; `open`/`reveal` requests emit to the targeted/focused window (`cli-open`-style event) and frontend handles with existing `resolvePathInput`/navigate/select flows (reuse CLI request handling); focus existing window. Only one listener per user; second instance forwards? Single-instance ensures one app; if disabled, pipe/socket absent.
- **7.1.4 Settings UI + docs + examples.** Integrations settings card: enable toggle, endpoint path/name display, copy endpoint, example PowerShell (named pipe) and shell/Python (Unix socket) snippets to `get_state` / `open` / `reveal`, note “local users only, no file changes, no network”. Docs `docs/integration.md`; limitations; security tests assert no TCP sockets/remote URLs added and disabled by default.
- **7.1.5 Tests.** Protocol unit tests; transport round-trip tests on Windows (Rust) and WSL Linux (spawn server thread + client, permissions/ACL negative test if feasible); frontend mock command dispatch; e2e via mock event? Real smoke script optional; settings toggle tests; verify security script.

**Acceptance criteria:** disabled by default; no socket/pipe exists until enabled; endpoint rejects malformed/oversized/unknown-version requests without crashing; only current OS user can connect; requests can only read ephemeral UI state or open/reveal paths through the same validation as CLI (no delete/write/exec); integration cannot be reached from another machine; tests cover Windows + Linux transports; docs complete.
**Rollback:** feature flag default off; deleting files/setting returns app to no surface.

---

### 7.2 Context-menu customizer and pinned shell verbs

**Default:** Core · **User value 4/5 · Growth 3/5 · Effort L · Risk Medium**

**Before → After:** Kestrel builds context menus from fixed composition plus Windows shell verbs under “Show more options”. After, users can reorder/hide Kestrel’s own menu items and submenus, pin frequently used Windows shell verbs to the top level for each menu type (files/folders/background/multi-select), and add/remove separators; persisted and applied across all views with keyboard-accessible settings editor. Shell enumeration remains isolated/cached as today; no command runs without user click.

**Detailed work**

- **7.2.1 Menu model.** Define a declarative `ContextMenuModel` registry in frontend with stable item IDs (`open`, `cut`, `copy`, `paste`, `rename`, `delete`, `copyPath`, `share`, `quickLook`, `tags`, `actions`, `compress`, `extract`, `developer`, `properties`, etc.) per menu kind (`item`, `folder`, `background`, `multi`, `archive`, `searchResult`, `sidebar`, `trash`). Existing menu components (`viewEntryMenu.tsx`, `ContextMenu.tsx`, `TrashView`, etc.) consume ordered model; shared defaults; unknown IDs ignored; migrations safe.
- **7.2.2 User preference.** Settings schema `appearance?`/`contextMenu`: per-kind ordered visible IDs, hidden IDs, pinned shell verb command IDs/labels (from existing shell menu cache), separators. Mock/validation; export/import compatible. Pinned verbs identified by `(commandId, label hash?)` from current shell enumeration; cache missing until shell responds, hide if not applicable; shell verbs still invoked through existing isolated bridge.
- **7.2.3 Settings editor UI.** Settings → Context menu (or Appearance?) page listing menu kinds (tabs/segmented), each showing current visible order with up/down/hide controls (reuse toolbar customizer patterns), hidden tray, reset; shell-verb section lists recently discovered verbs for selection type with pin buttons; keyboard accessible, live preview note. At minimum settings editor + persisted model; direct drag reorder on real menus is out of scope.
- **7.2.4 Tests/docs.** Model ordering/filtering tests per kind; context menu component tests (hidden/pinned order, disabled state); mock shell verb pinting; e2e: hide Copy, pin a mock shell verb, open menu on file, verify order/items; reset restores defaults; docs/user-guide.md + limitations (shell verbs depend on OS registration; slow extensions still isolated).

**Acceptance criteria:** default menus appear identical to today; customisation applies across views and persists/reset; pinned shell verbs run through existing bridge with confirmation/error handling; menu keyboard navigation/type-ahead unaffected; no raw command lines stored/executed by Kestrel.
**Risk:** many menu call sites; do model refactor incrementally with snapshot/component tests before adding settings UI.

---

## 9. Parked / later tracks (not part of any default phase)

These are visible in Arke or the comparison but are intentionally **not** in the default roadmap. They require separate owner decisions/specs and must not be picked up by “Start Phase N”.

| ID | Track | Why parked / gate to reopen |
|---|---|---|
| **L1** | Localization programme (translations of `en.json`, locale formatting, RTL readiness) | Highest growth/accessibility value after Phase 3, but needs translation ownership, QA per locale and string freeze. Reopen after Phases 1–3 land; start with one community language as pilot. |
| **L2** | Built-in SFTP / WebDAV / FTP location clients | Large credential/network/test matrix; Kestrel already covers SMB/UNC, GVFS providers and macOS mounts. Reopen only with a security/architecture ADR or via out-of-process plugin providers. |
| **L3** | Native phone/MTP portable-device provider | OS-specific, fragile; current system-file-manager fallback works. Reopen if user demand is high after Phase 4. |
| **L4** | Full-drive live name index via elevated NTFS MFT/USN service + ReFS equivalent | Very fast out-of-box search (Arke’s headline) but conflicts with Kestrel’s opt-in privacy model and adds a privileged OS service. Gate: owner-approved ADR + default-off optional service + security review. |
| **L5** | Broader archive formats (TAR.XZ/BZ2/ZST creation, built-in RAR reader, archive creation beyond current) | Licences/platform support/security review; optional external 7-Zip adapter works today. Reopen on user demand. |
| **L6** | More prebuilt converters (extended ffmpeg codecs/media conversions) | Existing optional ffmpeg adapter covers trim/convert; avoid bundling large binaries. |
| **L7** | Windows shell takeover beyond reversible handler (Start/taskbar/Win+E hooks) | Out of Kestrel scope (documented); high support/security risk. |
| **L8** | GPUI rewrite / native GPU UI | Explicitly rejected; Tauri cross-platform stack is the product advantage. |
| **L9** | Auto background update install / full-drive indexing on first run | Conflicts with Kestrel’s explicit-consent/update and privacy-first defaults. |

---

## 10. Owner decision register

Fill or tell the agent “Approve D-n = A/B/C/Skip”. Until then, Decision items are not started.

| ID | Item | Default if unanswered | Question for owner | Owner choice / date |
|---|---|---|---|---|
| **D-4** | 4.2 Git advanced status | Not started | A: add read-only `gix` for staged/added/committed, B: hand-written reader (not recommended), C: stay lightweight (4.1 + stat-dirty only) | _pending_ |
| **D-5** | 5.4 Fast Recycle Bin pilot | Not started | Approve prototype (after 5.1–5.3 benchmarks and ADR) or Skip and keep native Recycle Bin? | _pending_ |
| **D-6** | 2.6 Calm default layout | Keep current defaults | Approve changing default spacing/toolbar density at 1280 px, or keep defaults and rely on Spacious density (2.5)? | _pending_ |
| **D-7** | 5.5 In-place ZIP editing | Not started | Approve separate archive-editing phase/spec, or defer indefinitely? | _pending_ |
| **D-8** | 4.3.5 AtlasGit jump | Not started | Add “Open repository in AtlasGit” when detected (optional convenience), or keep only editor actions? | _pending_ |
| **D-9** | 6.1 Shelf persistence | Persist in session data if implemented | Should Shelf survive Kestrel restart (persisted path list) or reset each session? | _pending_ |
| **D-10** | 7.1 Automation API scope | Read + open/reveal only, opt-in | Approve a local-only, default-off endpoint with read/open/reveal requests? Add search later? | _pending_ |
| **D-11** | Phase ordering challenge | Current order | Any phase/feature to move earlier/later/skip before Phase 1 starts? | _pending_ |

---

## 11. Phase / item hand-off template

When an agent finishes a phase or item, report using this template so the next session can resume cleanly:

```markdown
## Delivered: Phase X / item X.Y — <name>
- Default classification: Core / Decision / Optional
- What changed (Before → After):
- Files added/changed:
- Tests added/updated:
- Verification run (commands + results; known host-only failures):
- Measurements / screenshots (if applicable):
- Docs / CHANGELOG / plan updates:
- Skipped or deferred sub-items + reason:
- Manual QA still needed:
- Recommended next item:
```

---

## 12. Change log of this roadmap

| Date | Change | Author |
|---|---|---|
| 2026-12-27 | Initial prioritised phase playbook derived from `docs/arke-comparison.md`; 7 phases, 23 Core items, gated Decision items, optional add-ons, parked tracks and the owner decision register. | OpenCode (DeepSeek) |
