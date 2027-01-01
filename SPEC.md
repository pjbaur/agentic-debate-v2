# agentic-debate-v2 — SPEC

The contract for the hardened debate core. Authoritative over prose docs; the
executable schemas (`src/events/`, `src/store/schema.ts`) and this file win over
any narrative. Capped at ~200 lines by intent: extension decisions stay out
until something forces them.

## 1. What it is

An event-sourced system in which two debater agents argue a topic under a
deterministic protocol engine, an optional judge renders one final evaluation,
and every significant action is an immutable, validated event. The event stream
is the system of record; transcript, replay, and export are reconstructions of
it.

## 2. Components

- **Protocol engine** (`src/protocol/`) — the moderator. Plain TypeScript, no LLM
  in the loop. Owns turn order, the retry loop, mechanical rejection, lifecycle,
  and event persistence. Rejects a turn only for empty output, length exceeded,
  or timeout — never on content.
- **Debater roles** (`src/roles/debater.ts`) — pure builders of a completion
  request from a persona and the accepted transcript.
- **Judge role** (`src/roles/judge.ts`) — pure builder + parser. Observes
  silently; renders one RFD at the end.
- **Moderator role** (`src/roles/moderator.ts`) — pure builder + parser for optional LLM *judgment* calls (Phase 8: stall detection), gated by `moderator_enabled`. Never an actor (its events are engine-authored); the mechanical rejection loop and turn order stay plain code (§17).
- **LLM port** (`src/llm/`) — `LlmPort.complete(req, signal?)`; the signal aborts a call that missed its deadline. `PiLlm` (real) and
  `CannedLlm` (fixtures). `usage` carries token counts plus a nullable `cost`
  (USD, from pi-ai's `usage.cost.total`; `null` when unpriced).
- **Event store** (`src/store/`) — SQLite, transaction-only writes, sequence
  assigned inside the transaction.
- **Replay / export** (`src/replay/`, `src/export/`) — read-only reconstructions.
- **Observability** (`src/obs/`) — an optional `ObsPort` trace sink injected like
  the LLM port; off by default (`NoopObs`), enabled via `JsonlObs`. A side
  channel: traces never persist as debate events and never reach debater/judge
  contexts.
- **CLI** (`src/cli.ts`) — `run` (real; `--trace` / `--trace-file`), `resume
  <id>`, `replay <id>`, `export <id>`, `list`, `stats` (`--json`), `play` and `record` (§23).

## 3. Personas and genre

Personas are Markdown (YAML-ish frontmatter + body) in `personas/`, read at
runtime and snapshotted into `debate_started`. Frontmatter fields: `slug`,
`version`, `name`, `genre`, `context`, `principles`. The effective genre (from
config; persona `genre` is advisory) selects the prompt set `prompts/<genre>/`
(`judge.md`, `hints.md` when `genre_hints_enabled`); the two debaters may run
different genres per role (Phase B, §20). The core ships `philosophy` (Socrates,
Nietzsche) and `science` (Darwin, Curie).

## 4. Config

Every field is one the core loop reads; a field without a proven runtime effect
at every boundary is a bug (enforced by the config meta-test).

| Field | Meaning | Boundary |
|---|---|---|
| `max_rounds` | rounds to run | integer ≥ 1 (0 rejected) |
| `max_retries_per_turn` | max attempts per turn | integer ≥ 1 (0 rejected) |
| `turn_timeout_ms` | per-call deadline: debater turns, judge and moderator calls | integer ≥ 1 |
| `max_turn_length` | max accepted turn chars | integer ≥ 1 |
| `judge_enabled` | render an RFD or not | boolean |
| `genre_hints_enabled` | append the per-genre hint to debater + judge system prompts (Phase 6); off = byte-identical prompts | boolean |
| `strict_core_text_only`, `apply_modern_context` | append the strict-core-text / modern-context instruction to debater + judge system prompts (Phase 7); off = byte-identical | boolean |
| `moderator_enabled`, `question_round_enabled` | moderator LLM layer: stall detection (8a), and — after a stall — a curveball question (8b, requires stall detection, inert without it); off = byte-identical stream | boolean |
| `persona_memory_enabled` | append a digest of the persona's own prior debates (topic/genre/side/outcome) to that debater's system prompt (Phase C, §21); off = byte-identical | boolean |
| `model.{debater_a,debater_b,judge,moderator}`, optional `model.advice` | per-role model id; `advice` writes the words to the loser of `last_word_v2` and later (§22) and is left out of the snapshot when not given: the judge's model then writes them | non-empty string (conventionally `provider/model`; a bare id defaults to the `zai` provider — no format is enforced) |

Absent fields fall to `CONFIG_DEFAULTS`. Unknown top-level keys and unknown model
roles are rejected loudly.

## 5. Visibility

The judge sees the accepted-turn transcript; debaters see that plus each moderator
curveball question (Phase 8c) — `Moderator (question for <speaker>): <question>` in
sequence. Rejected attempts, the RFD, internal state, and each curveball **rationale**
are excluded: `buildJudgeContext` reads `turn_accepted`; `buildDebaterContext` adds `curveball_injected` (hard rule).
In a Last Word debate (§22) a visitor's challenge and its answer were said in the room, so both views carry them; §22 lists what neither may see.
Genre hints (§16/§20) and persona memory (§21) are engine-injected **system**-prompt extensions (via `composeSystem`) — never the transcript or judge context, so a debater may see one more labeled block about its own past while the judge sees nothing new.

## 6. Protocol

State machine: `pending → running → { completed | failed | aborted }`. Terminal
states are terminal. Per round: `round_started`, then each debater turn, then
`round_completed`. A turn retries up to `max_retries_per_turn`; each failed
attempt is a `turn_rejected` with a typed `rejection_reason_code`
(`empty_output` | `length_exceeded` | `timeout`, and `unparseable_stance` in §22); a reply the provider cut off at its output limit counts as `length_exceeded`, and a provider `error`/`aborted` stop is thrown, never read as speech. Attempts 2 and later tell the debater why the last one was not accepted (never its text); first attempts carry nothing extra. If a turn exhausts its
attempts, the debate emits `debate_aborted` and stops. After the rounds, if
`judge_enabled`, the judge phase runs (one judge, or a panel — §18); a parseable
valid RFD is `final_result_recorded`, an unparseable/invalid one is
`judge_evaluation_failed` (typed `error_kind`: `parse_error` | `validation_error` | `timeout`); a timed-out moderator call leaves no event. Either way the debate then emits
`debate_completed`. An uncaught error from any LLM call records a terminal
`debate_failed` (the error in `reason`) and rethrows, so a debate is never left
`running`. The one exception is a caller's `signal` (`runDebate` / `resumeDebate` / `rejudgeDebate`, a runtime argument; `rejudge` sets it on SIGINT / SIGTERM): it aborts the call in flight, records nothing, and returns `stopped: true` with the debate still `running`, to be resumed. A turn it stopped in, or a crash did, goes on with the attempts it has left; only reopening a terminal debate refills them.

A stopped debate — `running` (crashed), `failed`, or `aborted` — can be resumed:
the engine reopens a terminal one with `debate_resumed` (`failed|aborted →
running`), rehydrates config/personas/topic from `debate_started`, and continues
from the position implied by the stream. `completed` debates are not resumable.

## 7. Events

`debate_started`, `round_started`, `turn_accepted`, `turn_rejected`,
`round_completed`, `final_result_recorded`, `judge_evaluation_failed`,
`debate_completed`, `debate_failed`, `debate_aborted`, `debate_resumed`, plus those added in §17–§19 and §22. Each
has a TypeBox schema (`src/events/schemas/`); payload types derive from the
schemas via `Static<>`. `validateEvent` dispatches on `event_type` and
validates the payload; an invalid event never reaches the store.
`final_result_recorded` and `judge_evaluation_failed` are `running → running`
data events; `debate_started` and the three terminal events move the
lifecycle, and `debate_resumed` is the only `terminal → running` transition.
See `SCHEMA.md` (generated) for payload shapes.

## 8. Storage

SQLite (better-sqlite3). `transact(fn)` is the only way to write; `appendEvent` and `setState` demand a transaction handle, so a non-atomic write is unrepresentable. `appendEvent` takes a branded `ValidatedEvent` and asserts registry membership at the boundary, so an unvalidated payload cannot be persisted. `sequence_number` is assigned inside the transaction (one writer, no gaps). CHECK constraints are generated from the enum unions. A run appends at the position it last saw; if the stream has moved (a second driver), the append is refused with `StreamMovedError` and nothing is written. `PRAGMA user_version` holds a fingerprint of the schema: a database with a known older one is backed up to `<path>.bak-<version>` and rebuilt in one transaction with every row preserved (`src/store/migrate.ts`); an unknown one is rejected.

## 9. Scoring

Three KPIs per debater — Clash, Impact, Framework Integrity — each an integer
1–5, summed unweighted. The RFD carries both debaters' KPIs and a rationale. A
multi-judge panel (`judge_count`, §18) aggregates N judges (mean-rolled KPIs, rounded so the two sums keep the winner or draw of the unrounded totals, + mechanically joined rationale) into that one RFD, surfaced per-judge in `replay`/`reconstruct`.

## 10. Acceptance criteria

1. Runs end-to-end against `CannedLlm`, deterministically, no network.
2. Runs end-to-end against `PiLlm` (manual `npm run smoke`).
3. Every persisted event validates against its schema.
4. Replay reconstructs an identical transcript.
5. JSON export is stable and complete.
6. Retry exhaustion aborts cleanly with state preserved.
7. Every config boundary either completes or aborts cleanly.
8. `judge_enabled: true` records an RFD with KPI scores for both debaters.
9. `judge_enabled: false` completes with no RFD and no judge invocation.
10. Debaters never receive rejected attempts, judge reasoning, or internal state.
11. Unparseable/invalid judge JSON yields `judge_evaluation_failed` then
    `debate_completed`, never `debate_failed`.

## 11. Observability (post-gate, now built)

A structured trace seam. An `ObsPort` is injected through `RunDebateParams` /
`ResumeDebateParams` like the `LlmPort` — a runtime dependency, **not** config,
never snapshotted. `NoopObs` (default) is off; `JsonlObs` emits one JSON line per transition (CLI `--trace` / `--trace-file`); traces are **metadata only**, **never persisted**, **never visible** to debaters/judge. A throwing obs or feed sink is caught and warned about once; it never affects the debate.

## 12. Out of scope (post-gate, separate decisions)

Streaming UI — landed (Phases 10a/10b/10c). The streaming completion primitive (`LlmPort.stream` — an additive live-token view, batch path byte-identical, no event/config/schema change) in 10a; the live client feed (`FeedPort` — an `ObsPort`-variant side channel: engine transitions + accepted-turn deltas, injected/off-by-default, never persisted, rejected deltas discarded so SPEC §5 holds) in 10b; a minimal stdlib `node:http` SSE bridge (`FanoutFeed`) + static `EventSource` HTML client in 10c — a client/transport bridge forwarding the feed byte-for-frame, nothing persisted. (Multi-judge landed in Phase 9; a moderator LLM judgment layer landed in Phase 8.)

## 13. Retention (post-gate, now built)

Whole-stream prune is the one sanctioned exception to stream immutability (§1): an operator runs `debate prune` (`--max-age-ms` / `--max-count`, `--dry-run`); the engine never prunes. A debate and its forks (§22) are one family, kept or deleted together: a family is as old as its newest member, and `--max-count` counts families. A debate row and all its events go in one `transact`, so no partial delete is representable and a survivor keeps contiguous sequence numbers. Operator policy, NOT a `ConfigSnapshot` field; no `debate_pruned` event (audit is the CLI's plan).

## 14. Redaction (post-gate, now built)

A read-time masking layer over the **export** and the **obs trace** — the two surfaces where free text leaves the trust boundary. An operator supplies a `RedactionPolicy` (ordered patterns; literal default, regex opt-in) via `debate export --redact-file <path>` (and `--redact-file` beside `--trace`). Masking builds a *copy*: the stored stream is byte-identical, no write path is touched, and without the flag the output is unredacted. Payload strings only; structural fields (`debate_id`/`sequence_number`/`event_type`/`actor_type`/`actor_id`/`created_at`) stay intact. The trace is metadata only, so its `topic` is the sole leak surface. Operator policy, NOT a `ConfigSnapshot` field.

## 15. Stats / rollups (post-gate, now built)

`debate stats [--json]` — read-only cross-debate rollup over `readStream` (pure read-side like replay/export; never `transact`, never mutates): counts by state; per-role-slot wins/draws over recorded-RFD debates (higher unweighted KPI sum wins, equal sums draw); mean KPI per debater; total turns; cost/token/call totals (null cost → 0). Winner is read-time derived — no `winner`/`stats` field, config, or schema change.

## 16. Prompt extension flags (post-gate, now built)

Opt-in `ConfigSnapshot` booleans (default off) appending a fixed instruction to debater + judge **system** prompts; off = byte-identical. They ride `config` (snapshotted into `debate_started.config`; resume re-applies): no new event/enum or `user_version` change. `genre_hints_enabled` appends `prompts/<genre>/hints.md` (snapshotted into `debate_started.genre_hints`, `null` when off, since that body is a file); `strict_core_text_only` and `apply_modern_context` append constant bodies.

## 17. Moderator LLM (post-gate, now built — Phase 8: 8a stall detection, 8b curveball injection, 8c transcript visibility)

Reverses "no moderator LLM in the core": an optional moderator LLM makes *judgment/generation* calls. Phase 8a — stall detection after each accepted turn, gated by `moderator_enabled`, records an engine-authored `stall_detected` event. Phase 8b — when a stall is detected and `question_round_enabled` is on, the moderator authors ONE curveball question targeted at the stalled speaker, recorded as an engine-authored `curveball_injected` event (stall-triggered only; inert without `moderator_enabled`; no call after the final debater turn, when nobody could answer). Phase 8c — the question surfaces to both debaters via `buildDebaterContext` (§5; the judge context stays accepted-turns-only), the one deliberate widening of the visibility rule. The engine remains the moderator — mechanical rejection (empty/length/timeout) and turn order stay plain code; the curveball is running→running and does not change whose turn is next. `moderator` is an LLM-routing role (model + usage bucket), never an actor. A confused verdict/authoring degrades to no event (no fabricated stall or question); a confused verdict's rationale and every curveball rationale stay engine-internal. Each new `EVENT_TYPES` member (`stall_detected`, `curveball_injected`) → `user_version` bumped; a `moderator` bucket joins `usage_summary.by_role`.

## 18. Multi-judge (post-gate, now built — Phase 9: 9a panel + per-judge results; 9b finalized aggregate + replay/export surfacing)

Reverses one-judge/one-RFD: `judge_count` (default 1) runs N judges, each through the single `judge` role + `config.model.judge` + the `judge` usage bucket (mirrors Phase 8's shared moderator role). Each result is a `judge_result_recorded` / `judge_result_failed` detail event; the panel aggregates (mean-rolled KPIs + joined rationale) into the one `final_result_recorded.rfd` (shape unchanged). `judge_count=1` is byte-identical to pre-Phase-9 (no per-judge events); a failed judge is non-fatal — all-failed → `judge_evaluation_failed`. The two new `EVENT_TYPES` members bump `user_version`; per-judge events never reach a debater/judge context. Phase 9b finalized the aggregate as mean-rolled KPIs + mechanically joined rationale (no LLM synthesis — the read side stays pure/deterministic) and surfaces the per-judge panel in `reconstruct`/`replay` (read-only, byte-identical at `judge_count=1` where the panel is empty); `final_result_recorded.rfd`'s shape is unchanged, so `stats`/`export` read-side is untouched and old single-judge streams still load.

## 19. Judge re-run (post-gate wave 2 — Phase A)

Reverses the one-shot judge phase: an operator `debate rejudge <id>` re-runs a FAILED judge panel, append-only. A judge failure leaves the debate `completed` (after `judge_evaluation_failed`); `rejudge` refuses unless the current attempt failed judging with no later RFD (and refuses a judge-disabled debate — nothing to re-run), then appends an engine-authored `debate_rejudged` event (`from ∈ {completed,failed,aborted} → running`, payload `{from_state}` — the second `terminal → running` transition besides `debate_resumed`) and drives a fresh judge attempt through the same loop, rehydrating config/personas/topic from `debate_started` and seeding usage from the stream. The judge phase is attempt-scoped (events after the last `debate_rejudged`); judge events carry an OPTIONAL `attempt ≥ 2` discriminator, omitted on the first pass so a normal single-pass debate (at `judge_count` 1 or N) is byte-identical to pre-Phase-A. Re-runs are unbounded (a failed re-run is itself re-judgeable). `reconstruct`/`stats` surface the winning RFD (the successful later attempt wins over the stale failure) and never double-count a re-judged debate as judge-failed; the per-attempt panel is tagged by `attempt`. Nothing is rewritten and visibility is unchanged (per-attempt judge events never reach a debater/judge context). Adding `debate_rejudged` to `EVENT_TYPES` changes the `event_type` CHECK → `user_version` bumps (the sole wave-2 bump); the optional `attempt` is a payload add (no further bump). No `ConfigSnapshot` field — `rejudge` is an operator surface like `resume`/`prune`/`export`, never an automatic retry.

## 20. Cross-genre + presets (post-gate wave 2 — Phase B)

Reverses the single-genre dispatch: a debate's two debaters may run under different genres while the judge keeps one nominal rubric, and a whole debate can be specified by a `debate-configs/<name>.json` preset loaded with `--config` — a file→validated-object seam like `--redact-file` (`parseDebatePreset` rejects a bad preset before any LLM call; explicit CLI flags override file values). `debate_started.genre` stays the string nominal / judge genre; two new **required-nullable** payload fields carry the per-role form — `debater_genres` and `debater_genre_hints` — both `null` for a single-genre run (byte-identical off, the `genre_hints` snapshot pattern). When cross-genre and `genre_hints_enabled`, each debater's own `prompts/<genre>/hints.md` is snapshotted and rides that debater's **system** prompt (visibility §5 unchanged — hints never touch the transcript/judge context; the judge uses the nominal genre's hint). Both reopener paths (`resume`, `rejudge`) re-apply the snapshot, never re-read disk. Payload-only: no new event/enum/`ConfigSnapshot` field/`SCHEMA_DDL`/`user_version` (the two fields are adds inside `debate_started`).

## 21. Persona memory (post-gate wave 2 — Phase C)

Reverses "a debater has no cross-debate memory": `persona_memory_enabled` (default off) appends a labeled digest of a persona's OWN prior debates — topic, genre, which side, and outcome (won/lost/drew by the §9 KPI-sum winner rule; mechanical, no LLM synthesis) — to that debater's **system** prompt only, after the genre/flag parts (§16 order). It is resolved read-time at CLI start from the store (`buildPersonaDigest`, bounded to the 3 most-recent adjudicated debates matching `personas.<role>.slug`; `null` when none — own-history-only, never the opponent's or the judge's history) and snapshotted into the new **required-nullable** `debate_started.persona_memory` (`{debater_a,debater_b}|null`), so a later debate cannot change a past or resumed one; both reopeners (`resume`, `rejudge`) re-apply the snapshot rather than re-querying. The engine hot path never reads across debates. The digest rides `composeSystem`, never the transcript or judge context (§5 unchanged — the judge sees nothing new), so a default run stores `persona_memory: null` and is byte-identical off. Config + payload only: the `persona_memory_enabled` boolean (the one wave-2 config-field add → config meta-test) + the nullable payload add — no new event/enum/`SCHEMA_DDL`/`user_version`.

## 22. Last Word (`last_word_v1`, `last_word_v2`, `last_word_v3`)

An opt-in shape for a debate, snapshotted into the OPTIONAL `debate_started.format` (`{id, sides:{label,stance}, cards}`; the key is omitted for a classic debate, whose prompts and payloads are, for the same config, byte-identical to those of 15d2a62, the commit before the format; compared with 9b2a771 the default model and the retry feedback changed on purpose). It needs `max_rounds: 4`, `judge_count: 1` and the moderator flags off, else it is refused before any call. Its texts are constants of the version, read through `textsOf`: v1 in `src/format/lastWord.ts`, v2 (the same shape in plainer words, `docs/renaissance/PLAIN.md`) and v3 (v2 with another task for a questioned speaker) in `src/format/plain.ts`. New debates run under v3; a stored debate is continued and challenged with the texts of its own version, byte for byte (v1: `tests/format/v1-prompts.test.ts`, v2: a hash in `tests/format/lastWord.test.ts`). `docs/renaissance/CONTRACT.md` has the full contract.

- **Flow:** openings → `floor_prepared` (moderator role: one verbatim sentence per speaker and two awkward cases; a speaker left without a usable one gets one repeat call that says what was wrong, and what is still missing is left out) → rounds 2–4, one task per turn → one sealed five-word `final_line_recorded` per speaker (one retry, then taken as it is) → judge. A speech over 1.5x its word target is `length_exceeded`, except on the last attempt. With the runtime param `stopAtFloor` a run returns `awaiting: 'move'` at the floor; resuming without it is a pass.
- **Challenge:** `forkWithChallenge` copies the start and round 1 (accepted turns only) into a new stream and appends `debate_forked` and `challenge_raised` (actor `audience`) in one transaction; the parent is never written. The fork first runs `challenge_answered`: an ordinary turn whose first line must be a stance marker (`stand` | `narrow` | `withdraw`). A fork counts only its own usage; stats and persona memory ignore forks, and debates imported from a recording (§23). Its `debate_started` copies the parent's, config included, unless `forkWithChallenge` is given a config: then the fork is started, and later resumed, with that one. `resumeDebate` takes a config too, for that run only. A speech by another model than `debate_started.config` names carries an optional `model`.
- **Verdict:** `final_result_recorded.epilogue` holds the judge's words; a quote that is not verbatim is null, never a failed verdict. A reply that cannot be read gets one repeat call that says what was wrong. The §9 winner rule stands; the named winner only breaks a tie, for the viewer, `stats` and persona memory alike. The judge reads the debate twice, each speaker being ONE once and TWO once, because the model favours the name TWO; the scores are averaged, and a tie goes to a winner both readings name, else (also when only one can be used) to nobody. In v1 the words to the loser come from a reading that agrees with the outcome, or are null. From v2 on they are written after the scores are settled, in one more call (`src/roles/advice.ts`) that returns two finished notes, each an answer to something the winner said, the better one first. Each quotation is checked against the transcript and the sentence around it is built in code. The first note is shown, unless code finds in it what a listener hears at once (years or a relative that nobody mentioned, a "he" or "she" with nobody named) and not in the second. A reply without a usable note is asked for once more, and with nothing usable the words are null. They come from `model.advice` where the config has one; when a call to it throws or nothing usable comes, the judge's model writes them, so another provider's refusal never costs a verdict, and the event names the writer in the optional `advice_model` and the reason (with Anthropic's refusal category and request ID) in `advice_error`, which a recording leaves out. The crux names no winner, so any reading may supply it. When a call of one reading throws, the other is cut off before the failure is stored. The verdict event, or `judge_evaluation_failed`, carries the optional `usage` and `calls` of the judge, so a resume counts them.
- **Visibility:** no debater or judge sees a stance marker, the floor, a sealed line or an epilogue; each speech is shown to models and viewers as one line, so none can pose as another; an opponent's instruction and card stay private; the judge knows the speakers as ONE and TWO. `projectPublic` / `projectLibrary` (`src/format/projection.ts`) are the only viewer output.

## 23. `debate play` and `debate record`

- **Server** (`src/server/play-server.ts`): one page and a JSON API (CONTRACT.md, "Viewer API") on 127.0.0.1 over `recordings/*.json` and the database, through §22's projection only. It checks Host on every request and Origin, content type and size (4 KB) on every POST.
- **Models:** without `--model` every role runs on the default model and the words to the loser on `anthropic/claude-opus-5-5`; `--model` does everything with one. A call to Anthropic uses what the environment holds, else the sign-in of `ant auth login` (`src/llm/anthropicSignIn.ts`), whose token goes into the call and nowhere else. Without either, `play --live` and `record` say so and go on. **Spending:** without `--live` no port object and no database file is created, and a POST that needs a model is 403. With it, a debate stops at the floor, a challenge to a recorded debate first imports that debate (its `debate_started` then carries the optional `imported: true`, which is omitted for a debate run here; a copy from before that mark is told by its recording's id with a later start, `src/format/unmarkedImports.ts`), a case that already has a timeline returns it, and a GET never starts a run. A challenge or a pass runs with this server's own models and limits, never with those of the recorded or stored debate, whose events stay as they are. `POST /api/debates` takes an optional `requestId` (8 to 64 of `[A-Za-z0-9-]`): sent again to the same running server it returns the same debate id and starts nothing (the last 1000 are kept, in memory). An unfinished debate nobody drives is shown as `failed` until a `pass` or the same challenge continues it; a `pass` with `pickup: true` does only that, and never gives away a move that is waiting.
- **Lock** (`src/store/lock.ts`): `play --live` and `record` first create `<db>.lock` with their pid (and the process's start time with, on macOS, the computer's hardware id or, on Linux, the boot and the container's namespaces, so a reused pid is told apart), and a second one on the same database stops with a plain sentence; `resume` and `rejudge` take it too, so that two commands never pay for one turn (and create no database for a mistyped path). `run` and `live` only ever drive a debate of their own, so they need no lock. Every paying command checks its models and keys before the first call, and the `live` server, like `play`, answers only a request whose Host is its own. The lock goes when the command ends, also by SIGINT or SIGTERM; one whose process is gone, or whose pid now certainly belongs to a later process, is taken over. On macOS a lock that names another computer is never taken over, whether or not its pid runs here: the refusal says what to make sure of there and gives the command that deletes the lock. On Linux it is taken over when its pid does not run here, as a restart looks the same as another computer. A file with a second name (a hard link) is refused, also by `run` and `live` (`live` asks again when the first browser connects), because SQLite would keep two logs for it. Reading commands and `:memory:` need none.
- **Calls** (`src/play/limiter.ts`): at most two in flight per process, the rest in order. The limiter's deadline (120 s) starts with the call; the snapshotted `turn_timeout_ms` (15 min) also covers the wait. Shutdown aborts the runs (§6 `signal`).
- **Recordings:** one file per debate, `{streams}` with the uninterrupted one first; each event is validated on load, and a file that is broken, unfinished or lacks a speech or a quoted sentence is reported and skipped. A file is written whole and then moved into place. An export replaces the raw reason of an earlier failure by a fixed sentence. `record` works from its own database, so a rerun continues what is unfinished and asks for nothing twice; cases that differ only in capitals or spacing are one.
