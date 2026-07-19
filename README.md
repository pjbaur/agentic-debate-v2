# agentic-debate-v2

An event-sourced AI debate system: two debater agents argue a topic under a
deterministic protocol engine, an optional judge renders one final evaluation,
and every action is an immutable, validated event. This is the hardened core —
the invariants (validated events, atomic writes, enforced limits) are true from
the first commit, and every feature the predecessor had is a separate post-gate
decision.

The contract is `SPEC.md`. The design rationale is
`docs/superpowers/specs/2026-07-16-agentic-debate-v2-design.md`. Payload shapes
are in the generated `SCHEMA.md`. Open items are in `docs/ISSUES.md`.

## Requirements

Node `>=22.19.0 <23` (`package.json` `engines.node`; `mise.toml` pins 22.22.3).
`better-sqlite3` is a native module with no prebuilt binary for Node 23+, and
its source compile fails against those V8 headers. Run `mise install` if you
use mise, or ensure `node --version` reports 22.19.0 or later, below 23,
before `npm install`. Prefix commands with `mise exec --` if your shell
default is a newer Node.

## Install and test

```bash
mise exec -- npm install
mise exec -- npm run test:run          # full suite, no network
mise exec -- npx tsc --noEmit --pretty false
```

## Run a debate

`run` calls a real LLM and spends money; it needs a provider key in the
environment (e.g. `ZAI_API_KEY`). It persists to a file store so you can replay
or export it later.

```bash
mise exec -- npm run debate -- run --topic "Is the examined life worth living?" --db ./debates.db
mise exec -- npm run debate -- replay <debate-id> --db ./debates.db
mise exec -- npm run debate -- export <debate-id> --db ./debates.db > debate.json
```

A no-spend smoke debate against the real port:

```bash
mise exec -- npm run smoke
```

## Regenerate SCHEMA.md

```bash
mise exec -- npm run gen:schema
```

`SCHEMA.md` is generated from the executable schemas; never edit it by hand. A
meta-test fails if it drifts.

## Layout

- `src/events/` — event schemas, types, validation (the single source of truth).
- `src/config/` — config validation and defaults; a meta-test enforces that
  every field has a proven runtime effect (no dormant knobs).
- `src/store/` — SQLite store, transaction-only writes.
- `src/protocol/` — the engine (the moderator), state machine, limits.
- `src/roles/` — pure debater/judge prompt builders.
- `src/llm/` — the LLM port, `PiLlm` (real), `CannedLlm` (tests).
- `src/personas/`, `src/visibility/`, `src/replay/`, `src/export/`, `src/cli.ts`.
