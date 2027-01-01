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
  rejection (empty / length / timeout only), lifecycle, and persistence. An
  optional moderator LLM makes *judgment/generation* calls only (Phase 8: stall
  detection gated by `moderator_enabled`, curveball injection gated by
  `question_round_enabled`); the mechanical rejection loop and turn order
  stay plain code. `moderator` is an LLM-routing role (model + usage bucket),
  never an actor — its events are engine-authored.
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
  A debate and its forks are one family, kept or deleted together: as old as its
  newest member, and counted once by `--max-count`.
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
- The moderator LLM is an optional *judgment* layer, not the moderator itself
  (Phase 8a). `moderator_enabled` (default off) gates one stall-detection call
  after each accepted turn; a stall records an engine-authored `stall_detected`
  event (`running → running`, `actor_type='engine'`, `actor_id=null`). The
  engine still owns turn order + mechanical rejection — the moderator never
  enters the rejection loop. `moderator` is a `RoleKey` for LLM routing only
  (`config.model.moderator`, the `CompletionRequest.role`, a CannedLlm script
  key, a `usage_summary.by_role` bucket) — never an `actor_id`. Stall detection
  is engine-internal: it is NOT appended to `buildDebaterContext`/
  `buildJudgeContext`, so the visibility invariant holds. A confused/unparseable
  verdict degrades to "no stall" (no event); a provider throw propagates to the
  engine's `debate_failed` catch. Adding `stall_detected` to `EVENT_TYPES` is a
  `SCHEMA_DDL` change → `user_version` bumps; the `moderator` role + model field
  + usage bucket are payload-only (no further bump). `protocol/` still imports
  `llm/port.ts` only; `roles/moderator.ts` is pure.
- Phase 8b extends the moderator layer from judgment to *intervention*:
  `question_round_enabled` (default off) gates ONE curveball-authoring call
  after a *detected* stall (it is stall-triggered and inert without
  `moderator_enabled` — no stalls are ever detected to respond to). The authored
  question is recorded as an engine-authored `curveball_injected` event
  (`running → running`, `actor_type='engine'`, `actor_id=null`,
  `{role_key,round,question,rationale,usage}`) targeting the stalled speaker. The
  engine still owns turn order — the curveball does not change whose turn is next,
  and (in 8b) it is NOT appended to `buildDebaterContext`/`buildJudgeContext`, so
  the visibility invariant still holds (surfacing interventions is the deliberate
  8c decision). It routes through the same `moderator` role + bucket (one role,
  like `judge`); a confused/blank authoring degrades to no event (no fabricated
  question); a stall after the final turn gets none (no debater call is left to carry it); a provider throw propagates to `debate_failed`. Adding
  `curveball_injected` to `EVENT_TYPES` is a `SCHEMA_DDL` change → `user_version`
  bumps; `question_round_enabled` is payload-only (no further bump). `protocol/`
  still imports `llm/port.ts` only; `roles/moderator.ts` stays pure.
- Phase 8c makes the intervention *visible*: a `curveball_injected` question is
  surfaced to **both debaters** via `buildDebaterContext` as a `Moderator
  (question for <speaker>): <question>` line interleaved by `sequence_number`
  (the question text only — the rationale stays engine-internal, like every
  `stall_detected` rationale). `buildJudgeContext` is **unchanged**
  (accepted-turns-only — the judge evaluates argument merit, not moderator
  prompts), so the core's visibility rule (SPEC §5) widens narrowly: debaters
  see one more labeled thing, the judge sees nothing new. No new event/enum/
  payload/config field/schema/`user_version` change — 8c is a pure read-side
  edit in `src/visibility/contexts.ts`. It is byte-identical to pre-8c whenever
  `question_round_enabled` is off (no `curveball_injected` events → nothing to
  surface). `replay` stays on the judge's accepted-turns-only view (the
  `curveball_injected` events remain queryable in the raw stream).
- Phase 9 reverses one-judge/one-RFD with an optional **judge panel**:
  `judge_count` (default 1) runs N judges, each through the single `judge` role +
  `config.model.judge` + the `judge` usage bucket (mirrors Phase 8's shared
  moderator role/bucket — one role, N calls). Each per-judge result is a
  `judge_result_recorded` (or `judge_result_failed`) detail event (`running →
  running`, `actor_type='judge'`, `actor_id='judge'`, carrying `usage`); the panel
  is aggregated (`aggregateRfd`: mean-rolled KPIs + joined rationale) into the one
  `final_result_recorded.rfd`, whose **shape is unchanged** (so `stats`/`export`
  read-side is untouched and old single-judge streams still load). `judge_count=1`
  is a byte-identical fast path (one call, one RFD, no per-judge events). A failed
  judge is non-fatal; only all-failed records `judge_evaluation_failed`
  (acceptance #11 preserved). The per-judge events are adjudication detail and
  never reach a debater/judge context (visibility intact). Adding
  `judge_result_recorded` + `judge_result_failed` to `EVENT_TYPES` is a
  `SCHEMA_DDL` change → `user_version` bumps (one fingerprint change covers both);
  `judge_count` is payload-only (no further bump). `protocol/` still imports
  `llm/port.ts` only; `roles/judge.ts` stays pure (`aggregateRfd` is a pure helper).
- Phase 9b is the read side: `reconstruct`/`replay` surface the per-judge panel
  (a `panel` view lifted from `judge_result_recorded`/`judge_result_failed`,
  byte-identical at `judge_count=1` where it is empty — the operator view only,
  never a debater/judge context), and the aggregate is finalized as mean-rolled
  KPIs + mechanically joined rationale (no LLM synthesis — keeps replay/export
  pure + deterministic). Pure read-side: no new event/enum/config/schema/
  `user_version` (gen:schema no-diff); `stats` gains no panel dimension (the
  aggregate RFD already drives winner/mean-KPI; a dissent metric is a deferred
  follow-up).
- Phase A (post-gate wave 2) reverses the one-shot judge phase: an operator
  `debate rejudge <id>` re-runs a FAILED judge panel, append-only. A judge failure
  leaves the debate `completed`; `rejudge` refuses unless the current attempt
  failed with no later RFD (and refuses a judge-disabled debate), then appends an
  engine-authored `debate_rejudged` event (`from ∈ TERMINAL_STATES → running`,
  `{from_state}` — a distinct intent from crash-recovery `debate_resumed`, which
  excludes `completed`) and drives a fresh attempt through the same loop. The judge
  phase becomes *attempt-scoped* (`currentAttempt`/`eventsInCurrentAttempt` in
  `resume.ts` — events after the last `debate_rejudged`): `runJudge` counts panel
  judges and `judgePhase` decides "done?" over the current window only. Judge events
  carry an OPTIONAL `attempt ≥ 2` stamped only when `> 1`, so a normal single-pass
  debate (at `judge_count` 1 or N) is byte-identical to pre-Phase-A. `reconstruct`
  surfaces the winning RFD + tags per-attempt panels; `stats.judge_failed` is
  `hasFailure && !hasRfd` so a re-judged debate is adjudicated, not double-counted.
  Re-runs are unbounded. It is operator policy, not a `ConfigSnapshot` field, and
  visibility is unchanged (per-attempt judge events never reach a debater/judge
  context). Adding `debate_rejudged` to `EVENT_TYPES` bumps `user_version` (the sole
  wave-2 bump); the optional `attempt` is payload-only (no further bump).
- Phase B (post-gate wave 2) reverses the single-genre dispatch: a debate's two
  debaters may run under *different* genres, and a whole debate can be specified by a
  `debate-configs/<name>.json` preset loaded with `--config` (a file→validated-object
  seam like `--redact-file`; `parseDebatePreset` in `src/config/preset.ts` rejects a
  bad preset before any LLM call, and explicit CLI flags override file values —
  `resolveRun` in `cli.ts`). `debate_started.genre` stays the string nominal / **judge**
  genre; two new **required-nullable** payload fields carry the per-role form —
  `debater_genres` and `debater_genre_hints` — both `null` for a single-genre run
  (byte-identical off, the `genre_hints` snapshot pattern). When cross-genre and
  `genre_hints_enabled`, each debater's own `prompts/<genre>/hints.md` is snapshotted
  and rides *that debater's* **system** prompt via `debaterGenreHints[roleKey] ??
  genreHints`; the judge always uses the nominal genre's hint. Visibility is unchanged
  (hints ride the system prompt only — `buildDebaterContext`/`buildJudgeContext`
  untouched). Both reopener paths (`resumeDebate`, `rejudgeDebate`) re-apply the
  snapshot, never re-read disk. Effective debater genre comes from config, not persona
  frontmatter (persona `genre` stays advisory). Payload-only: no new event/enum/
  `ConfigSnapshot` field/`SCHEMA_DDL`/`user_version` change (the two fields are adds
  inside `debate_started`).
- Phase C (post-gate wave 2) reverses "a debater has no cross-debate memory": the
  new `persona_memory_enabled` `ConfigSnapshot` boolean (default off) appends a
  labeled digest of a persona's OWN prior debates (topic, genre, which side, and
  outcome — won/lost/drew by the same unweighted KPI-sum winner rule `stats.ts`
  uses, now the shared `winnerOf`/`kpiSum` in `src/protocol/stats.ts`; mechanical,
  no LLM synthesis) to *that debater's* **system** prompt only, after the genre/flag
  parts (`composeSystem` order: base → genreHints → strictCoreText → modernContext →
  personaMemory). `buildPersonaDigest` (`src/memory/digest.ts`) is a pure read-side
  reduction — the only new cross-debate read besides `stats`/`retention` — resolved
  read-time at CLI start (`resolvePersonaMemory` in `cli.ts`, `--persona-memory`),
  own-history-only (matched by `personas.<role>.slug`, never the opponent's or the
  judge's), bounded to the 3 most-recent adjudicated debates (`null` when none; a
  drop beyond the cap notifies an injected `log` sink). It is snapshotted into the
  new **required-nullable** `debate_started.persona_memory`
  (`{debater_a,debater_b}|null`), so a later debate cannot change a past/resumed one;
  BOTH reopeners (`resumeDebate`, `rejudgeDebate`) re-apply the snapshot, never
  re-query. Visibility is unchanged — `src/visibility/contexts.ts` untouched; the
  digest rides the system prompt only, never the transcript or judge context (the
  judge sees nothing new). It is the ONE wave-2 config-field add (so it satisfies the
  anti-theater config meta-test), and config + payload only: no new event/enum/
  `SCHEMA_DDL`/`user_version` change.
- The Last Word format (`last_word_v1`, `last_word_v2` in plainer words, and `last_word_v3`, which new debates use; SPEC §22) is an opt-in shape, not a config field: it
  rides the OPTIONAL `debate_started.format` key, omitted for a classic debate, whose
  prompts and payloads must stay byte-identical (`tests/format/classic-golden.json`,
  recorded at 15d2a62, just before the format existed; never regenerate it; compared
  with 9b2a771 the default model and the retry feedback changed on purpose). Texts are versioned
  constants read through `textsOf` (v1 in `src/format/lastWord.ts`, v2 and v3 in `src/format/plain.ts`;
  never edit v1 or v2, `tests/format/v1-prompts.test.ts` and a hash in `tests/format/lastWord.test.ts` pin them), builders/parsers are pure in
  `src/roles/lastWord.ts` and `src/roles/advice.ts` (the words to the loser from v2 on; written by `config.model.advice`, else or on its failure by the judge's model), viewer output goes through `src/format/projection.ts` only.
  A challenge is a FORK (`src/protocol/fork.ts`): the parent is never written, and
  stats + persona memory ignore forks and imported recordings (the optional
  `debate_started.imported`, set by `importStream`; copies from before that mark are
  listed in `src/format/unmarkedImports.ts`, a closed list): both ask `countsAsDebate`.
  Debaters and judge see the challenge and its answer, never the stance marker, the floor, a sealed line or the epilogue. Every
  engine append carries a `StreamCursor`, so a second driver of one debate stops with
  `StreamMovedError`. A `SCHEMA_DDL` change now needs the old fingerprint added to
  `LEGACY_SCHEMA_VERSIONS` (`src/store/migrate.ts`) when only CHECK lists grew.
- `debate play` / `debate record` (SPEC §23): the server can spend money, so keep its
  guards (Host, Origin, JSON, 4 KB, hashed CSP) and the rule that nothing constructs a
  port without `--live`. A GET never starts a run,
  and the page never sends a paid POST without a press (a saved place may only open a screen). `play --live` and `record` open their
  database with `openStore(path, { exclusive: true })` (`src/store/lock.ts`). All calls go through `LimitedLlm`
  (two in flight; its deadline starts with the call, so `turn_timeout_ms` covers the
  queue too). Viewer output goes through `src/format/projection.ts` only;
  `src/server/play.html` is one file and may load nothing.

## Scope (post-gate, NOT in the core)

Streaming UI. Do not add it without an explicit decision. (Observability landed
in the core as a read side-channel — Phase 1; cost/pricing landed in Phase 2;
retention landed in Phase 3 as an operator action, not a config field; redaction
landed in Phase 4 as a read-time masking layer over export + the obs trace —
never mutating the stored stream; stats landed in Phase 5 as a read-only
cross-debate rollup — never writing, never a config field; a second genre
(`science`) + the `genre_hints_enabled` prompt flag landed in Phase 6; the
`strict_core_text_only` and `apply_modern_context` prompt flags landed in
Phase 7; a moderator LLM judgment layer — stall detection gated by
`moderator_enabled` — landed in Phase 8a, curveball injection gated by
`question_round_enabled` landed in Phase 8b, and surfacing an injected curveball
to the debaters (judge context unchanged) landed in Phase 8c: the engine stays
the moderator, the mechanical rejection loop stays plain code, turn order is
untouched, and `moderator` is an LLM-routing role, never an actor; a multi-judge
panel — `judge_count` judges aggregated into one RFD, per-judge detail in
`judge_result_recorded`/`judge_result_failed` — landed in Phase 9: the judge
phase stays engine-owned, `judge` stays one role/model/bucket, and
`judge_count=1` is byte-identical to the single-judge core. The streaming
completion primitive — an additive `LlmPort.stream` live-token path over the
batch `complete`, implemented by `PiLlm` (pi-ai `streamSimple`) and `CannedLlm`
(chunked scripted deltas) — landed in Phase 10a: the batch path is byte-identical
(`complete` zero-diff, engine unwired), the `done` chunk's result is
shape-identical to `CompletionResult`, and there is no new event/config/schema/
`user_version` change or persistence/visibility effect. The live client feed — a
`FeedPort` (an `ObsPort`-variant side channel, injected + off-by-default like the
`ObsPort`/`LlmPort`, never debate state) carrying engine transitions + accepted-
turn text deltas (`FeedEvent = TraceEvent | turn_delta`) — landed in Phase 10b:
when a feed is attached the engine streams debater turns (`port.stream` +
`collectStream`) and emits accepted-turn deltas ONLY post-acceptance (a rejected
attempt's buffered deltas are discarded, so rejected text never leaks — SPEC §5
accepted-turn-only holds for the live view); judge/moderator calls are lifecycle-
status-only in the feed (RFD/rationale never streamed); the persisted stream is
byte-identical to the batch run (10a `done`-equivalence), `feed.enabled` is the
sole complete-vs-stream trigger (off = byte-identical `complete`), and there is no
new event/config/schema/`user_version` change or persistence/visibility effect.
The minimal client UI — a stdlib `node:http` SSE bridge (`src/server/feed-server.ts`
`FanoutFeed` + `createFeedServer`/`serveFeed`, no framework, no new dependency) that
fans the 10b `FeedEvent`s out to connected HTTP responses as the identical `feedFrame`,
plus a static vanilla-`EventSource` HTML page (`src/server/feed.html`, no build) and a
`debate live <topic>` CLI command — landed in Phase 10c: it is a client/transport
bridge, not debate state (it forwards engine feed events unchanged and writes nothing
to the store), so the 10b visibility invariants carry through verbatim, the persisted
stream is byte-identical to a `--feed` run (only the sink differs), and there is no
new event/config/schema/`user_version` change or persistence/visibility effect. All
three streaming sub-phases (10a/10b/10c) are QA-green; the post-gate loop terminates
SUCCESS here.)

Post-gate wave 2 reopens three items that were deferred in `docs/ISSUES.md`
(A judge-rejudge → B cross-genre → C persona-memory). Phase A landed the operator
`debate rejudge <id>` — an append-only re-run of a FAILED judge panel (SPEC §19):
a new engine-authored `debate_rejudged` event reopens the terminated debate, the
judge phase becomes attempt-scoped, and judge events carry an optional `attempt ≥ 2`
omitted on the first pass (byte-identical off). It is the ONE wave-2 phase that
bumps `user_version` (it adds `debate_rejudged` to `EVENT_TYPES`); B and C are
payload/config additions only. Phase B landed cross-genre debates + the
`debate-configs/` preset mechanism (SPEC §20): per-role debater genre via two
nullable `debate_started` fields (`debater_genres`, `debater_genre_hints`), loaded
by a `--config` preset (`parseDebatePreset`) with flag-overrides-file precedence —
NO new event and NO `user_version` bump (payload-only). Phase C landed cross-session
persona memory (SPEC §21): the `persona_memory_enabled` config flag appends a digest
of a persona's OWN prior debates (`buildPersonaDigest` in `src/memory/digest.ts`) to
that debater's system prompt, snapshotted into the nullable `debate_started.persona_memory`
— own-history-only, mechanical (no LLM synthesis), the ONE wave-2 config-field add
(config meta-test), NO new event and NO `user_version` bump (config + payload only).
All three wave-2 phases (A/B/C) are complete.

## Stack and commands

TypeScript / Node `>=22.19.0 <23` (pinned 22.22.3 via mise; prefix commands
with `mise exec --`),
better-sqlite3, @sinclair/typebox, @earendil-works/pi-ai, cac. ESM — relative
imports carry `.js`.

```bash
mise exec -- npm run test:run                    # full suite, no network
mise exec -- npx tsc --noEmit --pretty false     # typecheck (vitest does not)
mise exec -- npm run gen:schema                   # regenerate SCHEMA.md
mise exec -- npm run check:page                   # plays `debate play` in headless Chrome (about 40 s, free)
mise exec -- npm run smoke                        # real-LLM smoke (spends money)
```
