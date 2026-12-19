# Contributing to Kestrel

## Ground rules

1. Read `KESTREL-PLAN.md` before starting work. Work only on the referenced phase/items and their prerequisites.
2. Follow the Definition of Done in Appendix D.3: implementation on both OSes unless platform-only, tests, keyboard/a11y, error paths, docs, and progress-log evidence.
3. Never commit secrets, signing keys, user file contents or absolute machine paths in fixtures/logs.

## Branching and commits

- Default branch: `main` (protected once hosted; PR + green CI required).
- Short-lived branches: `phase-<n>/<short-slug>` (for example `phase-1/shell-chrome`).
- Commit messages: Conventional Commits style — `feat(shell): add resizable sidebar`, `fix(ipc): map ACCESS_DENIED`, `docs(plan): tick 1.06 with evidence`, `chore(ci): cache cargo`.
- Keep commits buildable; do not mix formatting churn with behaviour changes.

## Local workflow

```bash
pnpm install
pnpm check
pnpm test
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

## Code conventions

- **Rust:** edition 2021, `rustfmt` (100 cols), `clippy -D warnings`, no `unsafe` outside platform crates (document every `unsafe` block with a `// SAFETY:` comment). Core crates must not depend on Tauri.
- **TypeScript:** strict mode, Biome formatting/lint, no `any` in exported contracts; IPC calls only through `src/lib/ipc/client.ts`.
- **React:** function components, hooks, Zustand stores for shared state; all user-facing strings go through `t(key)` in `src/i18n/en.json`.
- **Accessibility:** semantic landmarks, labelled controls, visible focus, keyboard reachability, reduced-motion respected; use the `LiveRegion` announcer for async results.
- **CSS:** tokens in `src/styles/tokens.css`; Tailwind utilities for layout/spacing; no raw hex colours in components.

## Adding a Tauri command

1. Define request/response types in Rust (serde) and return `Result<T, KestrelError>` (serialized as the error envelope).
2. Register in `tauri::generate_handler!` and add matching types/function in `apps/desktop/src/lib/ipc/` (`types.ts` + mock).
3. Add unit tests where logic lives (prefer core crates over the Tauri shell).
4. Do not add new plugin/capability permissions without updating `docs/adr/ADR-001-stack.md` and the security notes in `src-tauri/capabilities/default.json`.

## Reporting bugs / security

- Use the GitHub issue templates.
- Security issues: follow `SECURITY.md` (do not open public issues for vulnerabilities).
