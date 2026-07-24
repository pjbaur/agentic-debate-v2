# Phase A (13) — Judge re-run on failure (`debate rejudge <id>`)

> Reverses the core's one-shot judge phase (SPEC §6 + the "a failed judge stays
> failed" assumption): an operator may re-run a judge panel that failed, **append
> only**, without rewriting a byte of the existing stream. After a debate ends in
> `judge_evaluation_failed` (then `debate_completed`), `debate rejudge <id>`
> reopens it with a new `debate_rejudged` event and drives a **fresh judge
> attempt** whose judge events carry an optional `attempt` discriminator. A
> successfully-adjudicated debate is refused; a judge-disabled one is refused.
> The engine still owns the judge phase — `rejudge` is an operator surface exactly
> like `resume`/`prune`/`export`, never an automatic retry.
>
> It is additive and backward-compatible by construction: `attempt` is **optional
> and omitted on attempt 1**, so a normal single-pass debate's judge events
> (`judge_result_recorded` / `judge_result_failed` / `final_result_recorded` /
> `judge_evaluation_failed`) are **byte-identical** to pre-Phase-A, at both
> `judge_count = 1` (fast path) and `judge_count > 1` (panel).

Authority: `docs/create-a-thorough-detailed-stateless-pretzel.md` Phase A (locked
plan). This is the deep spec brainstormed at entry. It is the first of three
post-gate wave-2 phases (A judge-rejudge, B cross-genre, C persona-memory) and
**the only one that bumps `user_version`** — it adds `debate_rejudged` to
`EVENT_TYPES`, which changes the `SCHEMA_DDL` `event_type` CHECK. Follows the
mechanical bump checklist `9-multi-judge.md:104-116` used for the two per-judge
events.

## Goal

Give an operator an append-only way to re-run a judge panel that failed:

- **`debate rejudge <id>`** reads the stored stream, asserts the debate's current
  judge attempt actually failed (a `judge_evaluation_failed` with no later
  `final_result_recorded`, and `judge_enabled`), appends a `debate_rejudged`
  event (`completed | failed | aborted → running`), and drives a fresh judge
  attempt through the same engine loop as `run`/`resume`. Nothing in the existing
  stream is mutated; the re-run's judge events append after `debate_rejudged`.
- The judge phase becomes **attempt-scoped**: "has the judge finished?" and "how
  many panel judges have adjudicated?" are answered over the **current attempt
  window** (events after the last `debate_rejudged`), not the whole stream — so a
  fresh attempt starts a fresh panel rather than seeing attempt-1's events as
  already-done.

## Scope decisions (load-bearing; FLAG for QA)

1. **Append-only, operator-initiated, never automatic.** No config field, no
   in-run retry. Mirrors `prune`/`export`/`resume` as operator surface. A failed
   judge stays failed until an operator runs `rejudge`. (Pinned: no
   `ConfigSnapshot` field, config meta-test field count unchanged.)
2. **New `debate_rejudged` event, NOT an extension of `debate_resumed`.**
   `debate_resumed` reopens `failed`/`aborted` (`REOPENABLE_STATES`,
   `machine.ts:33`) — crash recovery. Judge failure leaves the debate
   **`completed`** (the engine appends `debate_completed` right after
   `judge_evaluation_failed`, acceptance #11). Reopening a `completed` debate is a
   distinct intent and must not be conflated with crash recovery. Hence a new
   event: `debate_rejudged` — `from ∈ {completed, failed, aborted} → running`,
   engine-authored (`actor_type:'engine'`, `actor_id:null`), payload
   `{from_state}`. The three from-states are exactly `TERMINAL_STATES` (you can
   only re-judge a debate that has terminated), so the machine reuses that
   constant and `common.ts` derives a `RejudgeableStateSchema` from it — NOT the
   2-member `ReopenableStateSchema` (which excludes `completed`, the very state a
   judge failure lands in).
3. **`attempt` discriminator is optional and omitted on attempt 1.** So a normal
   single-pass debate's judge events are **byte-identical** to pre-Phase-A.
   `attempt` is present (an integer `≥2`) only on re-run events. The current
   attempt is a pure function of the stream:
   `currentAttempt(events) = 1 + count(debate_rejudged)`. The engine stamps
   `attempt = currentAttempt` on every judge event it emits, spreading it in
   **only when `> 1`** (`...(attempt > 1 ? { attempt } : {})`) so the attempt-1
   payload bytes are unchanged.
4. **The judge phase is attempt-scoped, not whole-stream.** Pre-A, `runJudge`
   counted `judge_result_*` across the entire stream and `judgePhase`
   short-circuited on **any** `judge_evaluation_failed`/`final_result_recorded`.
   Both now scope to the **current attempt window** =
   `judgeEventsInCurrentAttempt(events)` = everything after the last
   `debate_rejudged` (or the whole stream when none). With no `debate_rejudged`
   the window is the whole stream, so single-pass behavior is unchanged.
5. **Refuse re-running a good verdict.** `rejudge` throws (`RejudgeError`, nothing
   appended) unless the current attempt window contains a `judge_evaluation_failed`
   and **no** `final_result_recorded`. Never overwrite or duplicate a valid RFD.
6. **Judge-disabled debates are not re-judgeable** (nothing to re-run):
   `rejudge` throws when `debate_started.config.judge_enabled` is false.
7. **Unbounded, append-only re-runs.** A re-run that fails again records an
   attempt-2 `judge_evaluation_failed` (+ `debate_completed`); a third `rejudge`
   is then possible, and so on. Each attempt window is independent.

## Events / config / payload touched

- **New event `debate_rejudged`** → `EVENT_TYPES` gains a member
  (`src/events/enums.ts`) → `SCHEMA_DDL` `event_type` CHECK changes →
  **`SCHEMA_VERSION` / `user_version` BUMPS** (`src/store/schema.ts`). One
  fingerprint change. Requires:
  - `RejudgeableStateSchema = literalUnion(TERMINAL_STATES)` in `common.ts`
    (`completed | failed | aborted`).
  - TypeBox schema `DebateRejudgedSchema = { from_state: RejudgeableStateSchema }`
    (closed) in `schemas/index.ts` + `EVENT_PAYLOAD_SCHEMAS` entry.
  - `Static<>` type `DebateRejudgedPayload` + `EventPayloadMap` entry
    (`types.ts`).
  - `STATE_TRANSITIONS` entry
    `debate_rejudged: { from: TERMINAL_STATES, to: 'running' }` (`machine.ts`).
  - Fixtures `tests/events/fixtures/debate_rejudged/{valid,invalid}.json`.
  - `tests/events/enums.test.ts` (pins the exact `EVENT_TYPES` array) — new member
    inserted **after `debate_resumed`** (append at the end, so no re-index of the
    others).
- **`attempt?: Type.Optional(Type.Integer({ minimum: 2 }))`** added (optional) to
  `JudgeResultRecordedSchema`, `JudgeResultFailedSchema`,
  `FinalResultRecordedSchema`, `JudgeEvaluationFailedSchema`. Optional + omitted on
  attempt 1 ⇒ **no DDL change, no further bump, byte-identical normal runs**. The
  four fixtures' `valid.json` each gain one attempt-≥2 example; a `1`/`0`/negative
  `attempt` is added to `invalid.json` (min-2, integer).
- **No config field.** (rejudge is an operator action, not a debate knob.)
- **New `TraceEvent`/`FeedEvent` kind `debate_rejudged`** (`{ debate_id,
  from_state }`, mirrors `debate_resumed`) — an additive side-channel consistency
  fix so `--trace`/`--feed` on `rejudge` surface the reopen line. Not persisted,
  not a debate event, no schema/`user_version` effect (the obs seam never enters
  the store — SPEC §11).

## Code touched

- `src/protocol/resume.ts`
  - New pure helpers `currentAttempt(events)` and
    `judgeEventsInCurrentAttempt(events)`.
  - `judgePhase`: scope the "judge done?" check to the current attempt window.
  - `rebuildUsage`: fold `debate_rejudged` as an explicit **no-op** (it makes no
    LLM call); the per-attempt judge events already fold into the `judge` bucket
    by `event_type`. The two aggregate events (`final_result_recorded` /
    `judge_evaluation_failed`) still `recordCallOnly()` — which is **correct, not
    N+1**: at `judge_count = 1` each attempt's single judge call leaves no
    per-judge event, so the aggregate's `recordCallOnly()` is the sole record of
    that call; two attempts ⇒ two aggregates ⇒ two calls ⇒ two `recordCallOnly()`
    (one per real call). The seed is always the **last** terminal event, whose
    summary already accounts every call up to it, and the fold only re-counts
    events *after* that terminal — so an attempt-1 aggregate can never be
    double-counted with the seed. Pinned by a usage-across-rejudge test.
- `src/protocol/engine.ts`
  - `runJudge`: replace whole-stream `doneCount`/`successes`/`failures` with the
    **current-attempt window**; compute `attempt = currentAttempt(stream)` and
    stamp it (spread only when `> 1`) on every judge event emitted (aggregate and
    per-judge alike).
  - New exported `rejudgeDebate(params: RejudgeDebateParams)` — sibling of
    `resumeDebate`: read stream, assert refuse-conditions (decisions 5/6), append
    `debate_rejudged {from_state: current}` (`current → running`), then
    `runToTerminal(...)` seeded with `rebuildUsage(events)` (events = pre-append
    stream, exactly as `resumeDebate` seeds). Params rehydrated from
    `debate_started` exactly as `resumeDebate` does.
  - New `RejudgeError` for the refuse paths (parallel to `ResumeError`).
- `src/replay/reconstruct.ts`
  - `ReplayResult` (`rfd`/`judge_failed`) gains an optional `attempt?: number`,
    surfaced from the winning event's payload when present (RFD still wins over a
    stale failure via `find`, since the re-run's `final_result_recorded` is the
    only one — attempt 1 failed).
  - `PanelJudge` gains an optional `attempt?: number`, carried from each per-judge
    event's payload. The panel spans **all** attempts (queryable), tagged so an
    operator can tell attempts apart; empty at `judge_count = 1` (no per-judge
    events), byte-identical to pre-A.
- `src/protocol/stats.ts`
  - `computeDebateStats`: `judge_failed` is now `hasFailure && !hasRfd` — false
    when a later `final_result_recorded` exists — so a re-judged debate is counted
    **adjudicated, not judge-failed** (RFD wins). A never-rejudged failure still
    reads `judge_failed = true`. (Fixes the gate-flagged double-count where a
    re-judged debate would tally as both adjudicated and failed.)
- `src/cli.ts`
  - New `rejudge <id>` command (near `resume`): flags `--db`, `--trace`,
    `--trace-file`, `--redact-file`, `--feed`, `--feed-file` (the `resume` set).
    New `rejudgeDebateCommand` helper → `rejudgeDebate`; prints the attempt number
    (from `currentAttempt`) + outcome.
  - `formatPanel`: group per-judge lines by `attempt`; header stays
    `panel — N judge(s):` for a single attempt (byte-identical), becomes
    `panel (attempt K) — N judge(s):` per group when two+ attempts exist.

## Visibility

**Unchanged** — `src/visibility/contexts.ts` untouched. `debate_rejudged` and the
per-attempt judge events are adjudication detail (`actor_type` engine/judge) and
never enter `buildDebaterContext`/`buildJudgeContext`. The judge re-run reads the
**same accepted-turns-only transcript** as the first attempt (`buildJudgeContext`
over `turn_accepted`). A test asserts a per-attempt judge RFD/rationale never
appears in a built debater/judge context.

## Acceptance criteria

1. A debate that ends `judge_evaluation_failed` + `debate_completed` can be
   re-judged: `rejudge` appends `debate_rejudged` then a fresh judge attempt; the
   stream contains both attempts, nothing rewritten.
2. On a re-run success, the stream's final result is attempt-2's
   `final_result_recorded` (with `attempt: 2`); `reconstruct`/`stats` surface the
   RFD and do **not** report the debate as judge-failed.
3. `rejudge` on a successfully-adjudicated debate throws (`RejudgeError`) and
   appends nothing.
4. `rejudge` on a judge-disabled debate throws (`RejudgeError`).
5. A re-run that fails again records attempt-2 `judge_evaluation_failed`; a third
   `rejudge` is possible (append-only, unbounded).
6. Normal single-pass debates are **byte-identical** to pre-Phase-A: no `attempt`
   field emitted, `judge_count=1` fast path unchanged, `judge_count>1` panel
   unchanged. Proven with a stored-stream comparison.
7. `user_version` bumps; `SchemaDriftError` fires opening a pre-Phase-A DB;
   `gen:schema` produces the 4-part SCHEMA.md diff (enum bullet, DDL CHECK, version
   line, new `debate_rejudged` payload section) plus the optional `attempt` on the
   four judge payload schemas.
8. Usage summary across a rejudge is correct (no N+1 double-count) — a full
   rejudge's terminal `usage_summary` counts each attempt's judge call once.
9. Acceptance #11 still passes unchanged — a first failure still yields
   `judge_evaluation_failed` then `debate_completed`, never `debate_failed`.

## QA checklist

- [ ] `npm run test:run` green; `npx tsc --noEmit --pretty false` clean.
- [ ] `npm run gen:schema` → diff is exactly: `debate_rejudged` enum row + DDL
      CHECK member + version line + new `debate_rejudged` payload schema + the
      optional `attempt` on the four judge payload schemas; drift meta-test green.
- [ ] **user_version bumped** (new `EVENT_TYPES` member changes `SCHEMA_DDL`).
      `SchemaDriftError` fires for a pre-A DB.
- [ ] No `ConfigSnapshot` field (config meta-test field count unchanged).
- [ ] `debate_rejudged` schema + valid/invalid fixtures; forged cast dies at the
      store; the machine transition is `{completed,failed,aborted} → running`.
- [ ] Attempt scoping: `nextAction`/`judgePhase` re-enter `run_judge` after a
      `debate_rejudged`; `runJudge` runs a fresh panel; the aggregate re-emits.
- [ ] Refuse paths: adjudicated → throws; judge-disabled → throws; nothing
      appended.
- [ ] Byte-identical-off: default single-pass + `judge_count>1` panel streams
      unchanged (stored-stream comparison test).
- [ ] Visibility: per-attempt judge RFD/rationale absent from debater/judge
      context.
- [ ] Docs: SPEC §19 (new, ≤200 cap held) + §12 drain; CLAUDE convention +
      Scope; ISSUES item deleted.

## Branch / commit

Branch `post-gate-wave-2`. Conventional commits. Phase A is the schema-disruptive
one; land it first (wave-2 order A → B → C).
