# ADR-002 — Tauri 2 Phase 1 spike plan and kill criteria

- **Status:** Accepted; execution results recorded in `docs/qa/tauri-spike-results.md`
- **Date:** 2026-12-15
- **Owner:** Rajat
- **Related plan items:** 0.06, 1.18, 1.19, Section 3.3

## Context

Architecture risk must be retired before Phase 2 invests in local browsing. The stack is locked only if a small real spike proves the six Section 3.3 assumptions on real Windows 11 and Linux machines.

## Decision

Run the following six checks as part of Phase 1 (items 1.06–1.18) and record pass/fail with measured numbers:

| # | Check | Pass criterion | Spike implementation |
|---|---|---|---|
| S1 | Start + package | App starts on Windows 11 and Ubuntu/Fedora, packages in CI, small installer | Tauri shell builds; NSIS/MSI artifacts produced; sizes recorded |
| S2 | Virtualization | Virtualized table/grid handles 100,000 synthetic rows at ~60 fps with acceptable startup and idle memory | `VirtualizationHarness` view: 100k rows + 10k tiles, TanStack Virtual, timing overlay + benchmark note |
| S3 | OS drag-and-drop | Works both directions (Explorer/Nautilus → app, app → Explorer/desktop) with multiple files on both OSes | Tauri drag-drop event receiver in spike panel; drag-out via OS integration probe / flagged gap if blocked |
| S4 | Native icons/thumbnails | Native extraction works for files, folders and `.exe`/`.desktop`/common media on both OSes | `kestrel-platform-win` (`IShellItemImageFactory`/`SHGetFileInfo`) exposed as `spike_extract_icon`; Linux stub/theme lookup |
| S5 | Context menus | Windows native context menu can be enumerated and invoked for a file and multi-selection; Linux has viable custom menu + Open With approach | `kestrel-platform-win` `IContextMenu` enumeration/invocation spike; Linux notes |
| S6 | 50k-folder streaming | Reading a real 50k-file folder begins streaming under the Phase 1 latency target and can be cancelled | `kestrel-fs-local` batched lister + `spike_stream_directory` command with cancellation token |

## Kill criteria (from Section 3.3)

If checks **S1–S4 fail on Windows or Linux and cannot be fixed within the spike**, pause, reopen D-01 (ADR-001) with Avalonia as the default fallback, and record the decision before Phase 2 starts.

## Alternatives considered

- Defer risky checks to Phase 2/5: rejected — discovering DnD/shell/streaming problems in Phase 5 would invalidate the architecture late.
- Build a throwaway second app in Avalonia in parallel: rejected — wasted effort unless kill criteria actually fail.

## Consequences

- Positive: measurable go/no-go data before Phase 2.
- Trade-off: spike code is deliberately thin and labelled `spike_*`; it is not production UI and is not part of the shipped shell.

## Evidence

- `docs/qa/tauri-spike-results.md`
- `crates/kestrel-fs-local/src/lib.rs`
- `crates/kestrel-platform-win/src/lib.rs`
- `apps/desktop/src/features/dev/VirtualizationHarness.tsx`
- `apps/desktop/src/features/dev/SpikePanel.tsx`
