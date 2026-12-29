# AGENTS.md — Kestrel working agreement

This file is read by every implementation agent/session before touching the repository.

## Owner instruction — git commits (standing, project-wide)

- **Do NOT create git commits, amend commits, or push to any remote unless the owner explicitly asks for a commit in
  the current conversation.** This rule applies to past, present and future work on this project.
- Leave every change in the working tree (`git status` may show modified/untracked files). Do not reset, discard or
  clean up the owner's working tree either.
- The repository has existing commit history, but recent work is intentionally left uncommitted in the working tree.
  Do not "helpfully" create commits, amend history, or clean up the working tree.

## Project rules (summary; the full plan is `KESTREL-PLAN.md`)

1. Read `KESTREL-PLAN.md` first; work only on the referenced phase/items and their prerequisites. Do not start a
   later phase without permission.
2. Mark an item `[x]` only when implemented, tested and verified; record evidence in Appendix E.
3. Keep the app lightweight: Tauri 2 + Rust + React/TS; core crates (`kestrel-core`, `kestrel-fs-local`,
   `kestrel-platform-*`) must not depend on Tauri.
4. All IPC goes through typed commands in `apps/desktop/src-tauri/src/commands.rs` and the typed client
   `apps/desktop/src/lib/ipc/`; never expose generic fs/shell plugins to the webview.
5. UI strings live in `apps/desktop/src/i18n/en.json`; use the design tokens in `apps/desktop/src/styles/tokens.css`.
6. Verification commands:
   - `pnpm exec biome check . && pnpm --filter @kestrel/desktop typecheck && pnpm --filter @kestrel/desktop test`
   - `pnpm --filter @kestrel/desktop build && pnpm --filter @kestrel/desktop test:e2e`
   - `cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace`
   - WSL2 Ubuntu 24.04 is available for Linux Rust tests/builds (repo copy at `/home/rajat_malik/kestrel-linux`,
     Node 24 + pnpm 11 at `/usr/local/lib/node24/bin` and `/usr/local/bin`, Playwright browsers in
     `/opt/ms-playwright`).
7. Leave the working tree uncommitted (see above).
