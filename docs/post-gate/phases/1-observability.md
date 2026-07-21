# Phase 1 — Observability

**Size:** M. **Status:** implementer spec (GLM 5.2) — pending QA (Opus) confirmation.
**Plan brief:** PLAN §6 Phase 1 — structured trace seam for the engine loop; off by
default; operator-only; never leaks into the debate stream.

## Goal

A structured logging/trace seam beside the engine loop. An operator can watch a
debate progress (turn start/accept/reject, retries, judge call, lifecycle)
through a side channel that is **never** persisted as a debate event and
**never** fed to a debater or the judge. Foundation for Phase 5 stats and Phase
10 streaming, both of which will hang off this seam.

## Scope decision (load-bearing — flag for QA)

The brief lists an "optional `observability` block, shipped with a behavior
test." This phase **exercises the option to NOT add a persisted config field**.
Observability is **injected as an `ObsPort` through the same seam the `LlmPort`
uses** (`RunDebateParams` / `ResumeDebateParams`), not added to
`ConfigSnapshotSchema`.

Why this reading:

- The brief's hard invariants are *side channel* ("Not persisted as debate
  events") and *operator-only* ("no leak into the debate stream"). A field in
  `ConfigSnapshot` is snapshotted into every `debate_started` payload — i.e. it
  *is* persisted as debate event metadata. That blurs the side-channel line for
  an operator concern the debate itself never reads. The `LlmPort` precedent
  (injected, never in config, never persisted) is the exact seam the brief names
  ("injected like the LLM port").
- "Off by default" is then a real zero-cost property (`NoopObs.enabled === false`
  short-circuits before a record is built), not a config flag the loop reads.
- The config-theater QA gate (§5 #4) only fires for new `CONFIG_FIELDS`; adding
  none means that gate item is N/A and the anti-theater rule is honored by
  construction. A dedicated behavior test still proves the sink has an effect.

**Reversal to document (lean-core posture):** adding a `src/obs/` module + a new
injection seam to the core is net-new surface — that is the lean-core reversal,
regardless of config. SPEC.md + CLAUDE.md get a one-line convention note. If QA
disagrees and wants a persisted `observability` config block instead, that is a
schema-changing reversal — escalate, do not silently add it.

## Things this phase does NOT do

- No new event type, no schema change, no `user_version` bump, no new
  `ConfigSnapshot` field, no new enum member. (`gen:schema` must produce no diff.)
- No turn text or RFD in trace records — metadata only (role/round/attempt/
  reason/usage/ok). Defense in depth: even if an operator sink is misrouted, the
  transcript content does not leave through the trace path.
- No streaming, no stats aggregation (Phases 5, 10).
- No redaction of the sink (Phase 4 ties into this later).

## Build

### `src/obs/port.ts` (new)

```ts
export type TraceEvent =
  | { kind: 'debate_started';   debate_id: string; topic: string; genre: string }
  | { kind: 'debate_resumed';   debate_id: string; from_state: DebateState }
  | { kind: 'round_started';    debate_id: string; round: number }
  | { kind: 'turn_started';     debate_id: string; round: number; role_key: DebaterRoleKey; attempt: number }
  | { kind: 'turn_accepted';    debate_id: string; round: number; role_key: DebaterRoleKey; attempt: number; usage: UsageTotals }
  | { kind: 'turn_rejected';    debate_id: string; round: number; role_key: DebaterRoleKey; attempt: number; rejection_reason_code: RejectionReasonCode }
  | { kind: 'judge_started';    debate_id: string }
  | { kind: 'judge_completed';  debate_id: string; ok: boolean; error_kind?: JudgeErrorKind }
  | { kind: 'round_completed';  debate_id: string; round: number }
  | { kind: 'debate_completed'; debate_id: string; usage_summary: UsageSummary }
  | { kind: 'debate_failed';    debate_id: string; reason: string }
  | { kind: 'debate_aborted';   debate_id: string; reason: string };

export interface ObsPort {
  /** false ⇒ the engine MUST skip building/trace records entirely (zero cost). */
  readonly enabled: boolean;
  trace(event: TraceEvent): void;
}
```

Sinks:

- `NoopObs` — singleton, `enabled: false`, `trace` is a no-op.
- `JsonlObs` — `enabled: true`. Constructor takes an injectable
  `sink: (line: string) => void` (default `process.stderr.write`). Stamps an ISO
  `ts` at write time (the sink owns time, never the engine). Emits one JSON line
  per record: `{ ts, ...event }`.

### `src/protocol/engine.ts` (edit)

- Add `obs?: ObsPort` to `RunDebateParams` and `ResumeDebateParams`. Resolve once
  at the top of `runDebate` / `resumeDebate` via `const obs = params.obs ?? NoopObs`
  and thread the resolved `obs` down through `runToTerminal → drive → runTurn →
  runJudge` (add it to those signatures). Existing callers that omit `obs` are
  unaffected (optional).
- Emit one trace per lifecycle/turn/judge transition. Guard every emission:
  `if (obs.enabled) obs.trace({ ... })`. Placement mirrors the existing
  `persistEvent` calls + the retry boundary + the catch in `runToTerminal`:
  - `drive`: `debate_started` is emitted from `runDebate` right after
    `persistStart`; `round_started`, `round_completed`, `debate_completed`,
    `debate_aborted` beside their persist calls.
  - `runTurn`: `turn_started` at the top of each attempt loop iteration;
    `turn_accepted` / `turn_rejected` beside their persist calls (timeout branch
    included).
  - `runJudge`: `judge_started` before `port.complete`; `judge_completed` after,
    with `ok` and `error_kind`.
  - `resumeDebate`: `debate_resumed` beside the `debate_resumed` persist.
  - `runToTerminal` catch: `debate_failed` with the message.
- The engine builds trace records from values it already holds. It does **not**
  read `Date`, does not touch the store to build a record, and never passes trace
  records into `persistEvent`.

### `src/cli.ts` (edit)

- `run` and `resume` get `--trace` (bool) and `--trace-file <path>` (string).
  When `--trace` is set: build a `JsonlObs` whose sink writes to the file stream
  when `--trace-file` is given, else `process.stderr`. Pass it as `obs` into
  `runDebate` / `resumeDebate`. Default (no flag) passes nothing → `NoopObs`.

## Tests

- `tests/obs/port.test.ts` — `NoopObs.enabled === false` and is a no-op;
  `JsonlObs.enabled === true`; `JsonlObs` writes one JSON line per `trace`, each
  carrying a string `ts` plus the event fields; the injected `sink` is the only
  write path (no stderr touch in the test).
- `tests/obs/engine-trace.test.ts` — run a full debate (canned, judge ok) with a
  capturing `JsonlObs`; assert the **exact ordered sequence** of trace `kind`s:
  `debate_started, round_started, turn_started(a), turn_accepted(a),
  turn_started(b), turn_accepted(b), round_completed, … (per max_rounds),
  judge_started, judge_completed(ok), debate_completed`. Then a second case with
  a canned empty/rejectable turn → asserts `turn_rejected` with the right
  `rejection_reason_code` and `attempt` increments, then `debate_aborted`. Then a
  judge-fails case → `judge_completed` with `ok:false` + `error_kind`.
- **Visibility invariant test (the adversarial lens):** the same captured run's
  `store.readStream(debateId)` contains **zero** trace data (no `ts`, no
  `obs`/trace field on any event payload — trace never entered the stream); and
  `buildDebaterContext` / `buildJudgeContext` over that stream produce nothing
  trace-derived.
- **Off-by-default test:** `runDebate` with no `obs` (or `NoopObs`) writes
  nothing to an ambient capturing sink — proving the default is silent.
- `tests/cli/cli.test.ts` — extend with a `--trace` case: a capturing stderr/file
  sink receives trace lines during a canned `run` (CLI test already uses a
  scriptable port? — confirm; if the CLI test cannot run the real engine
  cheaply, assert the flag is parsed and `JsonlObs` is constructed, via a small
  extracted helper `buildObs(flags)` that is unit-tested directly).

## Acceptance criteria

1. `mise exec -- npm run test:run` green, no network.
2. `mise exec -- npx tsc --noEmit --pretty false` clean.
3. `mise exec -- npm run gen:schema` — **no diff** (phase touches no schema).
4. Trace sequence + visibility + off-by-default tests above all green.
5. SPEC.md ≤ 200 lines (hard test); CLAUDE.md convention note added.
6. No `orchestrator` module; `protocol/` still imports only `llm/port.js`;
   roles still pure (obs lives in `src/obs/` + `protocol/engine.ts`, never in
   `roles/`).

## QA checklist (Opus gate)

- [ ] Visibility lens: trace records are absent from the event stream and from
      debater/judge contexts. (The phase's central invariant.)
- [ ] Event-sourcing lens: obs is not a debate event; no schema/user_version
      change; `gen:schema` clean.
- [ ] Config-theater lens: no new config field added (N/A) — confirm no dormant
      knob; the `JsonlObs` effect is behavior-tested.
- [ ] Off-by-default is zero-cost (`NoopObs.enabled === false` gates record
      construction in the engine, not just the write).
- [ ] Docs: SPEC/CLAUDE convention note present; `docs/ISSUES.md` unchanged
      unless an open item surfaced.
