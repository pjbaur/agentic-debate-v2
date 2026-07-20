# agentic-debate-v2

Event-sourced AI debate core: two debaters argue under a deterministic protocol
engine (the moderator — plain code, no LLM in the loop), an optional judge
renders one final RFD, and every action is an immutable, validated event. This
is a greenfield rebuild of `../agentic-debate` applying its
`docs/RETROSPECTIVE-2026-07-09.md`; lineage `ai-debate-v1` → `agentic-debate` →
`agentic-debate-v2`.

## Status

Core complete and past the adversarial review gate. Everything beyond the core
is a separate post-gate decision (see "Scope").

## Spec-driven

`SPEC.md` is the contract (capped ~200 lines). The executable schemas
(`src/events/`, `src/store/schema.ts`) win over any prose. `SCHEMA.md` is
generated — never hand-edit it. Open items live in `docs/ISSUES.md` (open items
only; a resolved item is deleted, not annotated).

## Architecture

- The engine is the moderator: it owns turn order, the retry loop, mechanical
  rejection (empty / length / timeout only), lifecycle, and persistence. No
  moderator LLM exists in the core.
- Roles are pure functions: build a completion request, parse the judge's JSON.
  They never touch the store or a concrete port.
- `protocol/` imports `llm/port.js` (the interface), never `llm/pi.js`.
- The store's only write path is `transact`; `appendEvent`/`setState` demand a
  transaction handle and `appendEvent` takes a branded `ValidatedEvent`.
- Replay and export are read-only reconstructions over `readStream`.

## Conventions

- Event-sourced: the stream is the system of record; `sequence_number` orders it.
- Visibility is strict: debaters and the judge see only the accepted-turn
  transcript. Never leak a rejected attempt, the RFD, or internal state.
- `rejection_reason_code` and `error_kind` are typed enums, never string matches.
- Evaluation: three KPIs (Clash, Impact, Framework Integrity), each 1–5,
  unweighted sum.
- `usage` carries a nullable `cost` (USD, from the provider's computed total;
  `null` when unpriced). This reverses the old "no cost field" rule (Phase 2).
  No module named `orchestrator`.
- Observability is a side channel, not debate state: an `ObsPort` is injected
  like the `LlmPort` (never a config field, never snapshotted into an event).
  Traces are metadata only, are never persisted, and never reach debater/judge
  contexts. Off by default; `--trace` opts in.
- Retention is the one sanctioned exception to stream immutability: an operator
  `debate prune` deletes whole streams (`--max-age-ms` / `--max-count`,
  `--dry-run`) inside the same `transact`-only write path. Whole-stream only —
  never a partial delete — so surviving streams keep contiguous sequence numbers.
  It is operator policy, not a `ConfigSnapshot` field, and emits no event
  (Phase 3).
- Redaction is a read-time masking layer, never a mutation: `debate export
  --redact-file` (and `--redact-file` beside `--trace`) applies an operator
  `RedactionPolicy` to mask free text in the export and the obs `topic` field.
  The stored stream is byte-identical before and after; no write path is touched.
  It is operator policy, not a `ConfigSnapshot` field, emits no event, and never
  reaches debater/judge contexts (Phase 4).
- Stats is a read-only cross-debate rollup, never a write: `debate stats`
  aggregates over `readStream` for every debate row — counts by state, per-role
  wins/draws (higher unweighted KPI sum wins), mean KPI, total turns, and
  cost/token/call totals. It never enters `transact`, never mutates a stream, is
  not a `ConfigSnapshot` field, emits no event, and adds no schema change. The
  winner is derived at read time (Phase 5).
- Genre hints are an opt-in prompt extension, not a new event: the
  `genre_hints_enabled` config flag (default off) appends the per-genre hint body
  (`prompts/<genre>/hints.md`) to the debater + judge **system** prompts only. The
  body is snapshotted into `debate_started.genre_hints` (`null` when off, mirroring
  `judge_prompt`), so a later edit to `hints.md` cannot change a past/resumed
  debate. It never reaches the transcript context, adds no event/enum, and needs no
  `user_version` bump (a payload-field add + a `ConfigSnapshot` field — Phase 6).
  The core ships two genres: `philosophy` and `science`.
- `strict_core_text_only` and `apply_modern_context` are opt-in prompt-extension
  flags, not new events (Phase 7): each `ConfigSnapshot` boolean (default off)
  appends a fixed instruction to the debater + judge **system** prompts only; off
  leaves prompts byte-identical. The instruction body is a constant of the flag,
  so it rides `config` (already snapshotted into `debate_started.config` and
  re-applied by resume) — no payload snapshot field (unlike `genre_hints`), no
  event/enum, no `user_version` bump. They never reach the transcript context.

## Scope (post-gate, NOT in the core)

Moderator LLM, multi-judge, streaming UI. Do not add any of these
without an explicit decision. (Observability landed in the core as a read
side-channel — Phase 1; cost/pricing landed in Phase 2; retention landed in
Phase 3 as an operator action, not a config field; redaction landed in Phase 4
as a read-time masking layer over export + the obs trace — never mutating the
stored stream; stats landed in Phase 5 as a read-only cross-debate rollup —
never writing, never a config field; a second genre (`science`) + the
`genre_hints_enabled` prompt flag landed in Phase 6; the `strict_core_text_only`
and `apply_modern_context` prompt flags landed in Phase 7.)

## Stack and commands

TypeScript / Node `>=22.19.0 <23` (pinned 22.22.3 via mise; prefix commands
with `mise exec --`),
better-sqlite3, @sinclair/typebox, @earendil-works/pi-ai, cac. ESM — relative
imports carry `.js`.

```bash
mise exec -- npm run test:run                    # full suite, no network
mise exec -- npx tsc --noEmit --pretty false     # typecheck (vitest does not)
mise exec -- npm run gen:schema                   # regenerate SCHEMA.md
mise exec -- npm run smoke                        # real-LLM smoke (spends money)
```
