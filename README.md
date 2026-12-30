# agentic-debate-v2

## Play

**Last Word**: two great minds argue over a small, real dilemma. Pick one sentence they
said, put an awkward case to it, and watch them stand by it, narrow it or take it back.

```bash
mise exec -- npm install
mise exec -- npm run debate -- play            # recorded debates: free, no key, no database
mise exec -- npm run debate -- play --live     # also write your own (spends money, needs e.g. ZAI_API_KEY)
```

It opens http://127.0.0.1:8790/ (`--port`, `--no-open`), answers this computer only and
stops with Ctrl-C. Your own debates are kept in `./debates.db` (`--db`); `--model
provider/model` chooses who writes them. The voices are simulated. `play --live` and
`record` hold `<file>.lock` while they run, so no two of them pay for the same turn.

The first time a newer version opens an older database (`play` or any other command), it
upgrades the file and leaves a copy beside it as `<file>.bak-<version>`.

The recorded debates are in `recordings/`. To make them (spends money; run the same
command again to continue after a failure):

```bash
mise exec -- npm run debate -- record docs/renaissance/content/dilemmas.json --out recordings/
```

## What it is

An event-sourced AI debate system: two debater agents argue a topic under a
deterministic protocol engine (the moderator — plain code, no LLM in the turn
loop), an optional judge panel renders a final evaluation, and every action is
an immutable, validated event. The invariants — validated events,
transaction-only atomic writes, enforced limits, strict visibility — hold from
the first commit.

The hardened core shipped first and passed an adversarial review gate; the
deferred features (observability, cost, retention, redaction, stats, a second
genre, prompt flags, an optional moderator LLM, a judge panel, and live
streaming) were then built one phase at a time, each behind its own gate. Every
one is opt-in and off by default — the core's behavior is unchanged unless you
ask for it.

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
environment (e.g. `ZAI_API_KEY`). It persists to a file store so you can replay,
export, or resume it later.

```bash
mise exec -- npm run debate -- run --topic "Is the examined life worth living?" --db ./debates.db
mise exec -- npm run debate -- resume <debate-id> --db ./debates.db   # continue a stopped debate
mise exec -- npm run debate -- replay <debate-id> --db ./debates.db   # reconstruct and print
mise exec -- npm run --silent debate -- export <debate-id> --db ./debates.db > debate.json
```

A short smoke debate against the real port (it needs a provider key and spends money):

```bash
mise exec -- npm run smoke
```

### Opt-in features

All off by default; each has a proven runtime effect (a meta-test forbids
dormant knobs).

- `--judge-count <n>` — judge panel; results aggregated into one RFD (`1` = single judge).
- `--moderator-enabled` [`--question-round`] — optional moderator LLM that
  detects stalls and (with `--question-round`) injects a curveball question. The
  engine still owns turn order and mechanical rejection; the moderator adds
  judgment only.
- `--genre <genre>` / `--genre-hints` — genre selects the judge prompt set
  (`philosophy`, `science`); hints append per-genre guidance.
- `--strict-core-text-only`, `--apply-modern-context` — prompt-extension flags.
- `--trace[-file]` — JSON-lines operator trace side channel (never persisted,
  never shown to debaters/judge). `--redact-file <policy.json>` masks it.
- `--feed[-file]` — live SSE client feed of engine transitions + accepted-turn
  deltas. `live <topic>` runs a debate and serves that feed over local HTTP.

### Operator commands

```bash
mise exec -- npm run debate -- list --db ./debates.db      # one line per stored debate (read-only)
mise exec -- npm run debate -- stats --db ./debates.db     # cross-debate rollup (read-only)
mise exec -- npm run debate -- prune --db ./debates.db --max-age-ms <n>   # retention: delete aged-out whole streams
mise exec -- npm run debate -- rejudge <debate-id> --db ./debates.db      # ask a failed judge again (spends money)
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
- `src/protocol/` — the engine (the moderator), state machine, limits,
  retention, stats.
- `src/roles/` — pure debater / judge / moderator prompt builders.
- `src/llm/` — the LLM port, `PiLlm` (real), `CannedLlm` (tests).
- `src/obs/` — operator trace + redaction side channel (injected like the LLM port).
- `src/server/` — the `play` server and page, and the live SSE feed bridge.
- `src/play/` — recordings, the call limiter, the `play` and `record` commands.
- `src/personas/`, `src/visibility/`, `src/replay/`, `src/export/`, `src/cli.ts`.

## License

MIT — see `LICENSE`.
