## Summary

- What changed and which `KESTREL-PLAN.md` item(s) does it implement?

## Verification

- [ ] `pnpm check` (Biome + typecheck)
- [ ] `pnpm --filter @kestrel/desktop test`
- [ ] `pnpm --filter @kestrel/desktop build` (+ `test:e2e` when UI changed)
- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace`
- [ ] Manual platform check (Windows 11 / Linux / macOS when relevant) ? note what was verified

## Checklist

- [ ] Plan checkboxes/evidence updated in `KESTREL-PLAN.md` (Appendix E) if a phase item is complete
- [ ] No new Tauri capability/plugin without updating `docs/security/tauri-baseline.md`
- [ ] User-facing strings live in `apps/desktop/src/i18n/en.json`
- [ ] Keyboard/focus/screen-reader behaviour considered for new UI
