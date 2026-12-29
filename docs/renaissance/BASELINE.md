# BASELINE (2026-12-27, `main` 9b2a771)

- Node 22.22.3 through mise. `npm run test:run`: 56 files, 630 tests, all passing in about 7 s. `tsc --noEmit`: clean.
- No pre-existing failures.
- No stored debates (`*.db`) in the repository.

## Verified capabilities, and how far they reach a user
| Capability | Engine | Exposed to a user as |
|---|---|---|
| Event-sourced store, replay, export | yes | CLI text and JSON by UUID; no way to list debates |
| Judge panel, RFD, KPIs | yes | CLI `replay` only. The live page prints "judge done" and never shows the verdict |
| Live streaming | yes | `debate live`; the page names speakers "debater a" and "debater b" |
| Accepted-turn gating | yes | a turn is buffered until it is complete, then arrives in one burst |
| Moderator stall check and curveball | yes, off by default | status line only; the question text never appears on the live page |
| Persona memory, cross-genre, presets | yes, off by default | flags and JSON files |
| Late or reloading client | no | a client that joins late gets no history |
| First run without a provider key | no | nothing can be watched without paying |
