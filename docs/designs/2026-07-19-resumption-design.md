# Debate Resumption — Design

Status: approved (design), not yet implemented.
Date: 2026-07-19.
Scope decision: post-gate item "resumption", explicitly opted into.

## 1. Motivation

A debate can stop before a natural end for infrastructure reasons — the
canonical one being an internet outage mid-run. Depending on how the outage
manifests at the LLM port, the debate lands in one of two terminal states:

- The provider call **throws** (connection refused / reset) → the engine's
  terminalization catch records `debate_failed` and rethrows.
- The provider call **hangs** past `turn_timeout_ms` → each attempt is a
  `turn_rejected` with `rejection_reason_code: 'timeout'`; when the turn
  exhausts `max_retries_per_turn`, the engine records `debate_aborted`.

A hard process crash (OOM kill, power loss) is a third case: it can leave the
debate in `running` with **no** terminal event, because `runDebate` never
reached any persist call for a terminal event.

Resumption lets a stopped debate continue from where it left off instead of
being re-run from scratch (which would discard the accepted turns and mint a new
debate id).

## 2. Goals / non-goals

Goals:

- Resume a debate that is `running` (crashed), `failed`, or `aborted`.
- Continue from the exact protocol position implied by the event stream; never
  re-run an already-accepted turn or re-emit a round that already started.
- Preserve every core invariant: append-only stream, `deriveState == readState`,
  strict visibility, typed enums, no cost field, terminalization on throw.
- Keep usage accounting correct end to end (pre- + post-resume).

Non-goals (stay out of scope):

- Concurrency / locking. The core assumes a single writer. Resuming a debate
  that is genuinely still `running` in another live process is undefined — the
  operator is responsible for not doing that. No lease/lock is added.
- Resuming a `completed` debate (it reached a natural end — refuse).
- Any change to the debate's original config/personas/topic on resume. They are
  rehydrated verbatim from `debate_started`.

## 3. What resume needs, and where it comes from

`debate_started`'s payload already carries `topic`, `genre`, `config`,
`personas`, and `judge_prompt`. So the only input resume cannot recover from the
stream is the injected `LlmPort`. The public entry point is therefore:

```ts
resumeDebate({ store, port, debateId }): Promise<DebateOutcome>
```

It reads the stream, rehydrates the `RunDebateParams` from `debate_started`,
brings the debate to `running` (see §5), then drives it to a terminal state
using the same engine core as a fresh run.

## 4. New event: `debate_resumed`

The one new event type.

- Enum: add `debate_resumed` to `EVENT_TYPES` (`src/events/enums.ts`). Also add
  a single-source `REOPENABLE_STATES = ['failed', 'aborted'] as const` (with
  `ReopenableState` type) — the terminal states a resume may reopen. Both the
  payload schema and the state machine derive from it, so they cannot disagree.
- Schema: `ReopenableStateSchema = literalUnion(REOPENABLE_STATES)` (in
  `common.ts`, same pattern as the other enum schemas); `DebateResumedSchema =
  Type.Object({ from_state: ReopenableStateSchema }, closed)`. Wire into
  `EVENT_PAYLOAD_SCHEMAS`, `types.ts`, `EventPayloadMap`.
- Actor: `engine` / `actor_id: null` (the moderator reopens it).
- Not a terminal event; carries no `usage_summary`.

### State machine change

`debate_resumed` must be legal from **either** `failed` or `aborted`. The
current transition table maps one `from` per event type; generalize `from` to
accept a single state or a set:

```ts
// machine.ts
const raw: Record<EventType, { from: DebateState | readonly DebateState[]; to: DebateState }> = {
  ...
  debate_resumed: { from: REOPENABLE_STATES, to: 'running' }, // ['failed','aborted']
};
```

- `assertLegalTransition(current, type)`: `from` is now matched with
  `Array.isArray(from) ? from.includes(current) : current === from`.
- `IllegalTransitionError` message lists the allowed from-states.
- `changesState`: unchanged in spirit — `debate_resumed` moves `failed|aborted →
  running`, so it changes state and triggers a `setState`.
- `targetState('debate_resumed') === 'running'`.

`deriveState` (`reconstruct.ts`) gains `case 'debate_resumed': state =
'running'`. Because it already folds left-to-right, the last terminal or resumed
event wins — consistent with `readState` after resume.

## 5. Bringing a stopped debate to `running`

`resumeDebate` inspects `readState(debateId)`:

- `null` → no such debate → `ResumeError`.
- `completed` → refuse (`ResumeError`: already completed).
- `running` → already appendable; emit nothing, go straight to the driver.
- `failed` | `aborted` → persist `debate_resumed { from_state }`
  (terminal → running), then go to the driver.

## 6. The driver: one stream-driven loop for fresh and resumed runs

Rather than tracking loop counters in memory, make the engine **stream-driven**:
each step reads the current stream and computes the single next action. The
stream *is* the position, so a fresh run and a resumed run use the exact same
driver — a fresh run is just the degenerate case where the stream is only
`debate_started`.

### `nextAction(events, config)` — pure

Returns the next thing the engine must do. Derivation:

- `R = max(round of round_started events)`, or `0` if none.
- If `R == 0` → **start round 1**.
- Else if `round_completed(R)` exists:
  - `R < max_rounds` → **start round R+1**.
  - `R == max_rounds` → go to judge phase (below).
- Else (round `R` open):
  - `a = count(turn_accepted with round == R)`.
  - `a < 2` → **run turn** for `DEBATER_ROLE_KEYS[a]` in round `R`.
  - `a == 2` → **complete round R** (both spoke; crashed before
    `round_completed`).
- Judge phase (all rounds complete):
  - `judge_enabled == false` → **complete debate**.
  - `final_result_recorded` or `judge_evaluation_failed` present → judge already
    ran → **complete debate**.
  - else → **run judge**.

Actions: `start_round(r)`, `run_turn(r, roleKey)`, `complete_round(r)`,
`run_judge`, `complete_debate`.

### `drive(params, usage, state)` — the loop

```
loop:
  action = nextAction(readStream(debateId), config)
  switch action:
    start_round(r)     -> state = persist round_started(r)
    run_turn(r, role)  -> turn = runTurn(...); state = turn.state
                          if !turn.accepted:
                            state = persist debate_aborted(reason: retry_exhausted…)
                            return                      // STOP: aborted
    complete_round(r)  -> state = persist round_completed(r)
    run_judge          -> state = runJudge(...)
    complete_debate    -> state = persist debate_completed; return   // STOP: completed
```

`runTurn`, `runJudge`, the retry loop, timeout handling, and the visibility
contexts are unchanged — they already read the stream and act. The interrupted
turn simply gets a fresh `max_retries_per_turn` budget on resume, which is
correct (its earlier rejected attempts remain in the stream as history but do
not carry over a partial counter).

### Terminalization is shared

The terminalization try/catch is extracted into one `runToTerminal(params,
usage, state)` helper that wraps `drive` and, on any uncaught throw, records a
terminal `debate_failed` and rethrows. Both `runDebate` (after `persistStart`)
and `resumeDebate` (after reaching `running`) call `runToTerminal`, so a resumed
run that hits a second outage terminalizes and is itself resumable — the
guarantee holds identically on both paths.

## 7. Usage accounting across resume

The `UsageTracker` is rebuilt from the stream before driving, so the final
terminal event's `usage_summary` reflects the whole debate:

- If a terminal event (`debate_failed` / `debate_aborted`) exists, **seed** the
  tracker from its `usage_summary`. That summary was authoritative at stop time
  and already includes pre-stop accepted turns, rejected-attempt tokens, and any
  judge tokens — so seeding is exact, and the driver only adds *future* work, so
  nothing is double-counted.
- If no terminal event exists (crashed `running`), rebuild from the stream:
  by-role token totals from `turn_accepted` payloads, and `llm_call_count` from
  the count of `turn_accepted` + `turn_rejected` + judge events. This loses only
  the tokens of pre-crash `empty_output`/`length_exceeded` rejected attempts
  (timeouts contribute zero tokens by design). That loss is inherent to a
  mid-flight crash and is documented, not silent.

Implementation: `UsageTracker.seedFrom(summary: UsageSummary)` sets `byRole`
from `summary.by_role` and `callCount` from `summary.llm_call_count`; a
`fromStream(events)` helper picks the seed source (last terminal summary, else
accepted-turn reconstruction) and is used only on the resume path. A fresh run
starts empty as today.

## 8. Replay / export

Resume makes multiple terminal events possible in one stream, e.g.
`… debate_aborted … debate_resumed … debate_completed`.

- `deriveState`: already correct (last-wins fold; `debate_resumed → running`).
- `reconstruct` `usage_summary`: currently takes the **first** terminal event
  (`events.find(...)`). Change to the **last** terminal event so a resumed +
  completed debate reports its final summary, not the stale stop-time one.
- Audit `export/toJson` for the same first-vs-last assumption.
- `turns` / transcript already fold all `turn_accepted` across the whole stream;
  since resume never re-accepts a turn, there are no duplicates.

## 9. CLI

Add `debate resume <id> --db <path>`:

- Opens the store, constructs `PiLlm`, calls `resumeDebate({ store, port, debateId: id })`.
- Prints the outcome the same way `run` does (`debate <id> — <state>` and the
  replay hint).
- The existing action-level try/catch already prints a thrown error and sets
  exit 1 — so a resumed run that fails again behaves like `run`.

## 10. Testing

Unit — `nextAction` (pure): table of crafted streams → expected action. Cover
every boundary: only `debate_started`; mid-round (a spoke, b not); both spoke,
no `round_completed`; `round_completed` present, more rounds; all rounds done,
judge pending; judge done, no `debate_completed`; judge disabled.

Integration — `resumeDebate` with a partial stream + a `CannedLlm` scripted for
**only the remaining** turns:

- Resume a `running` crash mid-round → completes; no duplicate `turn_accepted`;
  no `debate_resumed`; final state `completed`; `deriveState == readState`.
- Resume a `failed` debate → stream gains `debate_resumed { from_state: 'failed' }`
  then the remainder; final `completed`; usage = pre + post (exact via seed).
- Resume an `aborted` debate (the outage case) → `debate_resumed { from_state:
  'aborted' }`, the aborting speaker re-attempts fresh and succeeds, debate
  completes.
- Resume then hit another throw → re-terminalizes to `debate_failed`; resumable
  again.
- Refuse resume of a `completed` debate and of an unknown id (`ResumeError`).
- Gate-style: for every resumed stream, `deriveState(readStream) == readState`.

Regression — the existing 18 engine tests must stay green through the
stream-driven refactor (they pin fresh-run ordering and semantics).

Meta — `SCHEMA.md` regenerated; SPEC §6/§7 updated to name `debate_resumed` and
the `running → failed|aborted → running` reopen; SPEC stays ≤ 200 lines.

## 11. Touched files (implementation map)

- `src/events/enums.ts` — `debate_resumed` in `EVENT_TYPES`; `REOPENABLE_STATES`
  + `ReopenableState`.
- `src/events/schemas/common.ts` — `ReopenableStateSchema`.
- `src/events/schemas/index.ts`, `src/events/types.ts` — `DebateResumedSchema` +
  payload type + map wiring.
- `src/protocol/machine.ts` — set-valued `from`; `debate_resumed` transition;
  `assertLegalTransition` + `IllegalTransitionError` update.
- `src/protocol/engine.ts` — extract `drive` (stream-driven) + `nextAction`;
  `runDebate` uses them; new `resumeDebate`; shared terminalization.
- `src/protocol/usage.ts` — `seedFrom` / `fromStream`.
- `src/replay/reconstruct.ts` — `deriveState` `debate_resumed` case; last-terminal
  usage.
- `src/cli.ts` — `resume` command.
- `SPEC.md`, `SCHEMA.md` (generated), tests as in §10.

## 12. Open risks

- The stream-driven refactor of `runDebate` is the riskiest change: it must
  reproduce the current fresh-run event ordering exactly. Mitigation: keep the
  18 existing engine tests green throughout (TDD), refactor before adding resume.
- `nextAction` must be total over every reachable partial stream. Mitigation: it
  is a pure function with an exhaustive unit table (§10).
