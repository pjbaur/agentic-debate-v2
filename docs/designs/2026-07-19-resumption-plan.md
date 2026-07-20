# Debate Resumption Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a stopped debate (`running` crash, `failed`, or `aborted`) continue from its exact protocol position instead of being re-run from scratch.

**Architecture:** Make the engine stream-driven — a pure `nextAction(events, config)` decides the next protocol step, and one `drive` loop executes steps until a terminal event. The event stream *is* the position, so a fresh run and a resumed run share the same loop. Resume reopens a terminal debate with a new `debate_resumed` event, rehydrates params from `debate_started`, seeds usage from the stop-time terminal summary, then drives to completion.

**Tech Stack:** TypeScript / Node `>=22.19.0 <23` (via `mise exec --`), better-sqlite3, @sinclair/typebox, vitest, cac.

## Global Constraints

- Node `>=22.19.0 <23`; prefix every command with `mise exec --`.
- ESM: relative imports carry `.js`.
- Typecheck separately — vitest does NOT: `mise exec -- npx tsc --noEmit --pretty false`.
- Full suite (no network): `mise exec -- npm run test:run`.
- Regenerate schema doc after any event/schema change: `mise exec -- npm run gen:schema` (writes `SCHEMA.md`; `tests/docs/schema.test.ts` asserts it byte-equal).
- `SPEC.md` is the contract, capped ≤200 lines (`tests/docs/spec.test.ts`). `SCHEMA.md` is generated — never hand-edit.
- Enums are the single source of truth; SQLite CHECK constraints, TypeBox schemas, and TS types all derive from `src/events/enums.ts`.
- No cost field anywhere. No module named `orchestrator`. `rejection_reason_code`/`error_kind`/states are typed enums, never string matches.
- Commit on main directly (repo workflow). End commit messages with the `Co-Authored-By` trailer.
- Reference design: `docs/designs/2026-07-19-resumption-design.md`.

---

### Task 1: `debate_resumed` event — enums, schema, state machine, deriveState

Adds the one new event type and makes it a legal, reopening transition. Everything in this task lands together because `Record<EventType, …>` sites (`machine.ts`, `EVENT_PAYLOAD_SCHEMAS`) stop compiling until the new key is added everywhere.

**Files:**
- Modify: `src/events/enums.ts` (add `debate_resumed`; add `REOPENABLE_STATES`/`ReopenableState`)
- Modify: `src/events/schemas/common.ts` (add `ReopenableStateSchema`)
- Modify: `src/events/schemas/index.ts` (add `DebateResumedSchema`; wire `EVENT_PAYLOAD_SCHEMAS`)
- Modify: `src/events/types.ts` (add `DebateResumedPayload`; `EventPayloadMap`)
- Modify: `src/protocol/machine.ts` (set-valued `from`; `debate_resumed` transition)
- Modify: `src/replay/reconstruct.ts` (`deriveState` case)
- Modify: `SCHEMA.md` (regenerated)
- Test: `tests/events/enums.test.ts`, `tests/events/schemas.test.ts`, `tests/protocol/machine.test.ts`, `tests/replay/reconstruct.test.ts`

**Interfaces:**
- Produces:
  - `EVENT_TYPES` includes `'debate_resumed'`.
  - `REOPENABLE_STATES = ['failed', 'aborted'] as const`; `type ReopenableState = (typeof REOPENABLE_STATES)[number]`.
  - `DebateResumedPayload = { from_state: ReopenableState }`.
  - `STATE_TRANSITIONS.debate_resumed = { from: ['failed','aborted'], to: 'running' }`; `assertLegalTransition` accepts a set-valued `from`.
  - `deriveState` maps `debate_resumed → 'running'`.

- [ ] **Step 1: Update the exact-list enum test (failing)**

In `tests/events/enums.test.ts`, change the "ten core event types" test to eleven and append `debate_resumed`:

```ts
  it('declares exactly the eleven core event types', () => {
    expect([...EVENT_TYPES]).toEqual([
      'debate_started',
      'round_started',
      'turn_accepted',
      'turn_rejected',
      'round_completed',
      'final_result_recorded',
      'judge_evaluation_failed',
      'debate_completed',
      'debate_failed',
      'debate_aborted',
      'debate_resumed',
    ]);
  });
```

- [ ] **Step 2: Add machine + schema + deriveState tests (failing)**

In `tests/protocol/machine.test.ts` add:

```ts
  it('reopens a terminal debate: debate_resumed from failed or aborted -> running', () => {
    expect(STATE_TRANSITIONS.debate_resumed).toEqual({ from: ['failed', 'aborted'], to: 'running' });
    expect(() => assertLegalTransition('failed', 'debate_resumed')).not.toThrow();
    expect(() => assertLegalTransition('aborted', 'debate_resumed')).not.toThrow();
    expect(() => assertLegalTransition('completed', 'debate_resumed')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('running', 'debate_resumed')).toThrow(IllegalTransitionError);
    expect(changesState('debate_resumed')).toBe(true);
    expect(targetState('debate_resumed')).toBe('running');
  });
```

In `tests/replay/reconstruct.test.ts` add (near the other `deriveState` tests; adjust the import if `deriveState` is not already imported):

```ts
  it('debate_resumed moves a terminal debate back to running', () => {
    const events = [
      { event_type: 'debate_started' },
      { event_type: 'debate_aborted' },
      { event_type: 'debate_resumed' },
    ] as unknown as StoredEvent[];
    expect(deriveState(events)).toBe('running');
  });
```

In `tests/events/schemas.test.ts` add a payload round-trip (match the file's existing `validateEvent` style):

```ts
  it('accepts a debate_resumed payload and rejects an unknown from_state', () => {
    expect(() => validateEvent({
      debate_id: 'd1', event_type: 'debate_resumed', actor_type: 'engine', actor_id: null,
      payload: { from_state: 'failed' },
    })).not.toThrow();
    expect(() => validateEvent({
      debate_id: 'd1', event_type: 'debate_resumed', actor_type: 'engine', actor_id: null,
      payload: { from_state: 'completed' },
    })).toThrow();
  });
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `mise exec -- npx vitest run tests/events/enums.test.ts tests/protocol/machine.test.ts tests/replay/reconstruct.test.ts tests/events/schemas.test.ts`
Expected: FAIL (e.g. `debate_resumed` not in `EVENT_TYPES`; `STATE_TRANSITIONS.debate_resumed` undefined).

- [ ] **Step 4: Add the enum members**

In `src/events/enums.ts`, append to `EVENT_TYPES` (after `'debate_aborted'`):

```ts
  'debate_resumed',
```

And after `TERMINAL_STATES`:

```ts
/** Terminal states a stopped debate may be reopened from via debate_resumed. */
export const REOPENABLE_STATES = ['failed', 'aborted'] as const;
export type ReopenableState = (typeof REOPENABLE_STATES)[number];
```

- [ ] **Step 5: Add the schema + payload type**

In `src/events/schemas/common.ts`, import `REOPENABLE_STATES` and add beside the other enum schemas:

```ts
export const ReopenableStateSchema = literalUnion(REOPENABLE_STATES);
```

In `src/events/schemas/index.ts`, import `ReopenableStateSchema` from `./common.js`, add the schema and wire the map:

```ts
export const DebateResumedSchema = Type.Object(
  { from_state: ReopenableStateSchema },
  closed,
);
```
```ts
// inside EVENT_PAYLOAD_SCHEMAS:
  debate_resumed: DebateResumedSchema,
```

In `src/events/types.ts`, add the payload type and map entry:

```ts
export type DebateResumedPayload = Static<typeof DebateResumedSchema>;
```
```ts
// inside EventPayloadMap:
  debate_resumed: DebateResumedPayload;
```
(Import `DebateResumedSchema` alongside the other schema imports in `types.ts`.)

- [ ] **Step 6: Add the machine transition (set-valued `from`)**

In `src/protocol/machine.ts`, import `REOPENABLE_STATES`, then change the table type and add the entry:

```ts
const raw: Record<EventType, { from: DebateState | readonly DebateState[]; to: DebateState }> = {
  // ...existing entries unchanged...
  debate_resumed: { from: REOPENABLE_STATES, to: 'running' },
};
```

Update the exported type and `assertLegalTransition`:

```ts
export const STATE_TRANSITIONS: Readonly<
  Record<EventType, Readonly<{ from: DebateState | readonly DebateState[]; to: DebateState }>>
> = Object.freeze(raw);
```
```ts
export function assertLegalTransition(current: DebateState, eventType: EventType): void {
  const expectedFrom = STATE_TRANSITIONS[eventType].from;
  const legal = Array.isArray(expectedFrom) ? expectedFrom.includes(current) : current === expectedFrom;
  if (!legal) {
    throw new IllegalTransitionError(current, eventType, expectedFrom);
  }
}
```

Widen `IllegalTransitionError` to accept the set and render it:

```ts
export class IllegalTransitionError extends Error {
  public readonly current: DebateState;
  public readonly eventType: EventType;
  public readonly expectedFrom: DebateState | readonly DebateState[];
  constructor(current: DebateState, eventType: EventType, expectedFrom: DebateState | readonly DebateState[]) {
    const want = Array.isArray(expectedFrom) ? expectedFrom.map((s) => `'${s}'`).join(' or ') : `'${expectedFrom}'`;
    super(`Illegal transition: ${eventType} requires state ${want}, but the debate is '${current}'`);
    this.name = 'IllegalTransitionError';
    this.current = current;
    this.eventType = eventType;
    this.expectedFrom = expectedFrom;
  }
}
```

`changesState` needs no change: for `debate_resumed`, `from` (array) `!==` `to` (`'running'`) is `true`.

- [ ] **Step 7: Add the deriveState case**

In `src/replay/reconstruct.ts`, inside the `deriveState` switch, add before `default`:

```ts
      case 'debate_resumed':
        state = 'running';
        break;
```

- [ ] **Step 8: Regenerate SCHEMA.md**

Run: `mise exec -- npm run gen:schema`
Expected: `SCHEMA.md` now lists `debate_resumed`.

- [ ] **Step 9: Run tests + typecheck to verify pass**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.
Run: `mise exec -- npm run test:run`
Expected: all pass (new event tests green; existing suite unaffected).

- [ ] **Step 10: Commit**

```bash
git add src/events tests/events src/protocol/machine.ts tests/protocol/machine.test.ts src/replay/reconstruct.ts tests/replay/reconstruct.test.ts SCHEMA.md
git commit -m "feat(events): add debate_resumed event reopening failed|aborted -> running

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 2: Usage seeding + reconstruction

Lets a resumed run rebuild the `UsageTracker` so the final terminal event's `usage_summary` covers the whole debate.

**Files:**
- Modify: `src/protocol/usage.ts` (add `seedFrom`)
- Create: `src/protocol/resume.ts` (add `rebuildUsage`)
- Test: `tests/protocol/usage.test.ts`, `tests/protocol/resume.test.ts` (new)

**Interfaces:**
- Consumes: `UsageTracker`, `UsageSummary` (from `usage.ts`); `StoredEvent`; `TurnAcceptedPayload` (from `types.ts`).
- Produces:
  - `UsageTracker.seedFrom(summary: UsageSummary): void`
  - `rebuildUsage(events: StoredEvent[]): UsageTracker` — seeds from the last terminal event's `usage_summary` if present, else reconstructs from `turn_accepted` tokens + a call count of all `turn_accepted` + `turn_rejected` + judge events.

- [ ] **Step 1: Write failing tests**

Add to `tests/protocol/usage.test.ts`:

```ts
  it('seedFrom replaces totals and call count', () => {
    const t = new UsageTracker();
    t.seedFrom({
      total: { input_tokens: 30, output_tokens: 12 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5 },
        debater_b: { input_tokens: 12, output_tokens: 6 },
        judge: { input_tokens: 8, output_tokens: 1 },
      },
      llm_call_count: 3,
    });
    t.record('judge', { input_tokens: 1, output_tokens: 1 });
    const s = t.summary();
    expect(s.llm_call_count).toBe(4);
    expect(s.total.input_tokens).toBe(31);
    expect(s.by_role.judge.input_tokens).toBe(9);
  });
```

Create `tests/protocol/resume.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { rebuildUsage } from '@/protocol/resume.js';
import type { StoredEvent } from '@/store/sqlite.js';

function ev(event_type: string, payload: unknown, seq: number): StoredEvent {
  return { debate_id: 'd1', sequence_number: seq, event_type, actor_type: 'engine', actor_id: null, payload, created_at: 't' };
}

describe('rebuildUsage', () => {
  it('seeds exactly from the last terminal event summary', () => {
    const summary = {
      total: { input_tokens: 42, output_tokens: 19 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5 },
        debater_b: { input_tokens: 12, output_tokens: 6 },
        judge: { input_tokens: 20, output_tokens: 8 },
      },
      llm_call_count: 3,
    };
    const events = [
      ev('debate_started', {}, 1),
      ev('debate_aborted', { reason: 'retry_exhausted: …', usage_summary: summary }, 2),
    ];
    expect(rebuildUsage(events).summary()).toEqual(summary);
  });

  it('reconstructs from accepted turns when no terminal event exists', () => {
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5 } }, 3),
      ev('turn_rejected', { role_key: 'debater_b', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }, 4),
    ];
    const s = rebuildUsage(events).summary();
    expect(s.by_role.debater_a).toEqual({ input_tokens: 10, output_tokens: 5 });
    expect(s.llm_call_count).toBe(2); // one accepted + one rejected call
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `mise exec -- npx vitest run tests/protocol/usage.test.ts tests/protocol/resume.test.ts`
Expected: FAIL (`seedFrom` / `rebuildUsage` not defined).

- [ ] **Step 3: Implement `seedFrom`**

In `src/protocol/usage.ts`, add a method to `UsageTracker`:

```ts
  /** Overwrite the accumulator from a prior summary — used to resume a debate
   *  so the final terminal event covers the whole run, not just the resumed part. */
  seedFrom(summary: UsageSummary): void {
    this.byRole.debater_a = { ...summary.by_role.debater_a };
    this.byRole.debater_b = { ...summary.by_role.debater_b };
    this.byRole.judge = { ...summary.by_role.judge };
    this.callCount = summary.llm_call_count;
  }
```

- [ ] **Step 4: Implement `rebuildUsage`**

Create `src/protocol/resume.ts`:

```ts
import type { StoredEvent } from '../store/sqlite.js';
import type { TurnAcceptedPayload, UsageSummaryLike } from '../events/types.js';
import { UsageTracker } from './usage.js';

const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'debate_completed',
  'debate_failed',
  'debate_aborted',
]);

/** Rebuild a UsageTracker from a stored stream so a resumed run's terminal
 *  event summarizes the whole debate. Seeds exactly from the last terminal
 *  event's usage_summary when present (the failed/aborted case); otherwise, for
 *  a crashed 'running' debate with no terminal event, reconstructs by-role
 *  tokens from accepted turns and the call count from every attempt + judge
 *  event. The crash case loses only the tokens of pre-crash empty/length
 *  rejected attempts (timeouts carry none) — inherent to a mid-flight crash. */
export function rebuildUsage(events: StoredEvent[]): UsageTracker {
  const tracker = new UsageTracker();
  const terminal = [...events].reverse().find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
  if (terminal) {
    tracker.seedFrom((terminal.payload as { usage_summary: UsageSummaryLike }).usage_summary);
    return tracker;
  }
  for (const e of events) {
    if (e.event_type === 'turn_accepted') {
      const p = e.payload as TurnAcceptedPayload;
      tracker.record(p.role_key, p.usage);
    }
  }
  const callsWithoutTokens = events.filter(
    (e) => e.event_type === 'turn_rejected'
      || e.event_type === 'final_result_recorded'
      || e.event_type === 'judge_evaluation_failed',
  ).length;
  for (let i = 0; i < callsWithoutTokens; i++) tracker.recordCallOnly();
  return tracker;
}
```

Add the `UsageSummaryLike` alias to `src/events/types.ts` (the shape terminal events carry), or import `UsageSummary` from `usage.ts`. Simplest: in `resume.ts` replace `UsageSummaryLike` with an import of `UsageSummary`:

```ts
import { UsageTracker, type UsageSummary } from './usage.js';
```
and use `{ usage_summary: UsageSummary }`. Delete the `UsageSummaryLike` reference.

- [ ] **Step 5: Run to verify pass**

Run: `mise exec -- npx vitest run tests/protocol/usage.test.ts tests/protocol/resume.test.ts`
Expected: PASS.
Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add src/protocol/usage.ts src/protocol/resume.ts tests/protocol/usage.test.ts tests/protocol/resume.test.ts
git commit -m "feat(usage): seed/rebuild UsageTracker from a stored stream for resume

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 3: `nextAction` — pure position reconstruction

The heart of resume: given the stream + config, decide the single next protocol step. Unifies fresh (`[debate_started]` → start round 1) and resumed runs.

**Files:**
- Modify: `src/protocol/resume.ts` (add `nextAction`, `NextAction`)
- Test: `tests/protocol/resume.test.ts`

**Interfaces:**
- Consumes: `ConfigSnapshot`; `StoredEvent`; `RoundStartedPayload`, `RoundCompletedPayload`, `TurnAcceptedPayload`; `DEBATER_ROLE_KEYS`, `DebaterRoleKey`.
- Produces:
  ```ts
  type NextAction =
    | { kind: 'start_round'; round: number }
    | { kind: 'run_turn'; round: number; roleKey: DebaterRoleKey }
    | { kind: 'complete_round'; round: number }
    | { kind: 'run_judge' }
    | { kind: 'complete_debate' };
  function nextAction(events: StoredEvent[], config: ConfigSnapshot): NextAction;
  ```

- [ ] **Step 1: Write failing tests**

Add to `tests/protocol/resume.test.ts`:

```ts
import { nextAction } from '@/protocol/resume.js';
import type { ConfigSnapshot } from '@/events/types.js';

const cfg = (over: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({
  max_rounds: 2, max_retries_per_turn: 2, turn_timeout_ms: 1000, max_turn_length: 4000,
  judge_enabled: true, model: { debater_a: 'm', debater_b: 'm', judge: 'm' }, ...over,
});
const rs = (round: number, seq: number) => ev('round_started', { round, speaker_order: ['debater_a', 'debater_b'] }, seq);
const ta = (role: 'debater_a' | 'debater_b', round: number, seq: number) =>
  ev('turn_accepted', { role_key: role, round, text: 't', usage: { input_tokens: 0, output_tokens: 0 } }, seq);
const rc = (round: number, seq: number) => ev('round_completed', { round }, seq);

describe('nextAction', () => {
  it('fresh stream -> start round 1', () => {
    expect(nextAction([ev('debate_started', {}, 1)], cfg())).toEqual({ kind: 'start_round', round: 1 });
  });
  it('round started, nobody spoke -> run debater_a', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2)], cfg())).toEqual({ kind: 'run_turn', round: 1, roleKey: 'debater_a' });
  });
  it('debater_a spoke -> run debater_b', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3)], cfg()))
      .toEqual({ kind: 'run_turn', round: 1, roleKey: 'debater_b' });
  });
  it('both spoke, round not completed -> complete round', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4)], cfg()))
      .toEqual({ kind: 'complete_round', round: 1 });
  });
  it('round completed, more rounds -> start next round', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)], cfg()))
      .toEqual({ kind: 'start_round', round: 2 });
  });
  it('all rounds completed, judge enabled, judge pending -> run judge', () => {
    const s = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)];
    expect(nextAction(s, cfg({ max_rounds: 1 }))).toEqual({ kind: 'run_judge' });
  });
  it('all rounds completed, judge disabled -> complete debate', () => {
    const s = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)];
    expect(nextAction(s, cfg({ max_rounds: 1, judge_enabled: false }))).toEqual({ kind: 'complete_debate' });
  });
  it('judge already recorded -> complete debate', () => {
    const s = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5),
      ev('final_result_recorded', { rfd: {} }, 6)];
    expect(nextAction(s, cfg({ max_rounds: 1 }))).toEqual({ kind: 'complete_debate' });
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `mise exec -- npx vitest run tests/protocol/resume.test.ts -t nextAction`
Expected: FAIL (`nextAction` not exported).

- [ ] **Step 3: Implement `nextAction`**

Add to `src/protocol/resume.ts` (extend the imports at the top):

```ts
import { DEBATER_ROLE_KEYS, type DebaterRoleKey } from '../events/enums.js';
import type {
  ConfigSnapshot, RoundStartedPayload, RoundCompletedPayload, TurnAcceptedPayload,
} from '../events/types.js';

export type NextAction =
  | { kind: 'start_round'; round: number }
  | { kind: 'run_turn'; round: number; roleKey: DebaterRoleKey }
  | { kind: 'complete_round'; round: number }
  | { kind: 'run_judge' }
  | { kind: 'complete_debate' };

/** The single next protocol step implied by the stream. Pure and total over any
 *  reachable partial stream; each action strictly advances the stream, so the
 *  driver loop that consumes it always terminates. */
export function nextAction(events: StoredEvent[], config: ConfigSnapshot): NextAction {
  const lastRound = events
    .filter((e) => e.event_type === 'round_started')
    .reduce((m, e) => Math.max(m, (e.payload as RoundStartedPayload).round), 0);

  if (lastRound === 0) return { kind: 'start_round', round: 1 };

  const completed = new Set(
    events.filter((e) => e.event_type === 'round_completed').map((e) => (e.payload as RoundCompletedPayload).round),
  );

  if (completed.has(lastRound)) {
    if (lastRound < config.max_rounds) return { kind: 'start_round', round: lastRound + 1 };
    return judgePhase(events, config);
  }

  const acceptedInRound = events.filter(
    (e) => e.event_type === 'turn_accepted' && (e.payload as TurnAcceptedPayload).round === lastRound,
  ).length;

  if (acceptedInRound < DEBATER_ROLE_KEYS.length) {
    return { kind: 'run_turn', round: lastRound, roleKey: DEBATER_ROLE_KEYS[acceptedInRound] };
  }
  return { kind: 'complete_round', round: lastRound };
}

function judgePhase(events: StoredEvent[], config: ConfigSnapshot): NextAction {
  if (!config.judge_enabled) return { kind: 'complete_debate' };
  const judgeDone = events.some(
    (e) => e.event_type === 'final_result_recorded' || e.event_type === 'judge_evaluation_failed',
  );
  return judgeDone ? { kind: 'complete_debate' } : { kind: 'run_judge' };
}
```

- [ ] **Step 4: Run to verify pass**

Run: `mise exec -- npx vitest run tests/protocol/resume.test.ts`
Expected: PASS.
Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/protocol/resume.ts tests/protocol/resume.test.ts
git commit -m "feat(resume): add pure nextAction stream-position reconstructor

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 4: Refactor the engine to a stream-driven driver (no behavior change)

Reimplement `runDebate` over `nextAction` + a `drive` loop + a shared `runToTerminal`. Pure refactor — the 18 existing engine tests must stay green. No resume yet.

**Files:**
- Modify: `src/protocol/engine.ts`
- Test: `tests/protocol/engine.test.ts` (existing — regression guard)

**Interfaces:**
- Consumes: `nextAction`, `NextAction` (Task 3); `runTurn`, `runJudge` (unchanged private fns); `persistStart`, `persistEvent`; `UsageTracker`.
- Produces (module-internal): `drive(params, usage, speakerNames, state)`, `runToTerminal(params, usage, speakerNames, state)`. `runDebate` signature and behavior unchanged.

- [ ] **Step 1: Confirm the regression baseline is green**

Run: `mise exec -- npx vitest run tests/protocol/engine.test.ts`
Expected: PASS (18 tests) — this suite is the spec for the refactor.

- [ ] **Step 2: Replace the body of `runDebate` with the driver**

In `src/protocol/engine.ts`, import the driver pieces:

```ts
import { nextAction } from './resume.js';
```

Rewrite `runDebate` and add `drive` + `runToTerminal` (replace the current `try/catch` body). `runTurn` and `runJudge` stay exactly as they are:

```ts
export async function runDebate(params: RunDebateParams): Promise<DebateOutcome> {
  const state = persistStart(params.store, {
    debate_id: params.debateId,
    event_type: 'debate_started',
    actor_type: 'engine',
    actor_id: null,
    payload: {
      topic: params.topic, genre: params.genre, config: params.config,
      personas: params.personas, judge_prompt: params.judgePrompt,
    },
  });
  return runToTerminal(params, new UsageTracker(), state);
}

/** Wraps the driver so any uncaught throw (typically a provider/network error)
 *  records a terminal debate_failed and rethrows — the lifecycle is never left
 *  'running'. Shared by fresh runs and resumes. */
async function runToTerminal(
  params: RunDebateParams,
  usage: UsageTracker,
  state: DebateState,
): Promise<DebateOutcome> {
  try {
    return await drive(params, usage, state);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      persistEvent(params.store, state, {
        debate_id: params.debateId,
        event_type: 'debate_failed',
        actor_type: 'engine',
        actor_id: null,
        payload: { reason: `uncaught_error: ${message}`, usage_summary: usage.summary() },
      });
    } catch {
      // The store itself is unwritable; surface the original throw, not this one.
    }
    throw error;
  }
}

/** Stream-driven protocol loop. Reads the stream, asks nextAction for the single
 *  next step, performs it, and repeats until a terminal event. Each step strictly
 *  advances the stream, so the loop terminates. Fresh and resumed runs share it. */
async function drive(
  params: RunDebateParams,
  usage: UsageTracker,
  startState: DebateState,
): Promise<DebateOutcome> {
  const { store, debateId, config, personas } = params;
  const speakerNames: Record<DebaterRoleKey, string> = {
    debater_a: personas.debater_a.name,
    debater_b: personas.debater_b.name,
  };
  let state = startState;

  for (;;) {
    const action = nextAction(store.readStream(debateId), config);
    switch (action.kind) {
      case 'start_round':
        state = persistEvent(store, state, {
          debate_id: debateId, event_type: 'round_started', actor_type: 'engine', actor_id: null,
          payload: { round: action.round, speaker_order: [...DEBATER_ROLE_KEYS] },
        });
        break;
      case 'run_turn': {
        const turn = await runTurn(params, usage, speakerNames, state, action.round, action.roleKey);
        state = turn.state;
        if (!turn.accepted) {
          state = persistEvent(store, state, {
            debate_id: debateId, event_type: 'debate_aborted', actor_type: 'engine', actor_id: null,
            payload: {
              reason: `retry_exhausted: ${action.roleKey} failed all ${config.max_retries_per_turn} attempt(s) in round ${action.round}`,
              usage_summary: usage.summary(),
            },
          });
          return { debate_id: debateId, state };
        }
        break;
      }
      case 'complete_round':
        state = persistEvent(store, state, {
          debate_id: debateId, event_type: 'round_completed', actor_type: 'engine', actor_id: null,
          payload: { round: action.round },
        });
        break;
      case 'run_judge':
        state = await runJudge(params, usage, speakerNames, state);
        break;
      case 'complete_debate':
        state = persistEvent(store, state, {
          debate_id: debateId, event_type: 'debate_completed', actor_type: 'engine', actor_id: null,
          payload: { usage_summary: usage.summary() },
        });
        return { debate_id: debateId, state };
    }
  }
}
```

Ensure `DebateState` and `DebaterRoleKey` remain imported at the top of `engine.ts` (they already are). Remove the now-unused local `usage`/`speakerNames` declarations from the old `runDebate` body.

- [ ] **Step 3: Run the regression suite + typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.
Run: `mise exec -- npx vitest run tests/protocol/engine.test.ts`
Expected: PASS (18 tests) — identical ordering/semantics.

- [ ] **Step 4: Run the full suite**

Run: `mise exec -- npm run test:run`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/protocol/engine.ts
git commit -m "refactor(engine): drive runDebate from a stream-driven nextAction loop

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 5: `resumeDebate`

Add the public resume entry point: rehydrate params from `debate_started`, reopen a terminal debate, seed usage, drive to a terminal state.

**Files:**
- Modify: `src/protocol/engine.ts` (add `resumeDebate`, `ResumeDebateParams`, `ResumeError`)
- Test: `tests/protocol/resume-debate.test.ts` (new)

**Interfaces:**
- Consumes: `runToTerminal`, `drive` (Task 4); `rebuildUsage` (Task 2); `persistEvent`; `DebateStartedPayload`; `LlmPort`.
- Produces:
  ```ts
  interface ResumeDebateParams { store: SqliteStore; port: LlmPort; debateId: string }
  class ResumeError extends Error {}
  function resumeDebate(params: ResumeDebateParams): Promise<DebateOutcome>
  ```

- [ ] **Step 1: Write failing integration tests**

Create `tests/protocol/resume-debate.test.ts`. It seeds a partial stream by running a fresh debate that stops early, then resumes with a `CannedLlm` scripted for the remainder. Reuse the `ThrowingLlm` pattern from `engine.test.ts` for the failed case.

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, resumeDebate, ResumeError, type RunDebateParams } from '@/protocol/engine.js';
import { deriveState } from '@/replay/reconstruct.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';
import type { CompletionRequest, CompletionResult, LlmPort } from '@/llm/port.js';
import type { RoleKey } from '@/events/enums.js';

const SOC: PersonaSnapshot = { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Socrates.' };
const NIE: PersonaSnapshot = { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Nietzsche.' };
const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

const config = (over: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({
  max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000,
  judge_enabled: true, model: { debater_a: 'm', debater_b: 'm', judge: 'm' }, ...over,
});
const params = (store: SqliteStore, port: LlmPort, over: Partial<RunDebateParams> = {}): RunDebateParams => ({
  store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: config(),
  personas: { debater_a: SOC, debater_b: NIE }, judgePrompt: { path: 'p', body: 'You are the judge.' }, ...over,
});
const types = (s: SqliteStore) => s.readStream('d1').map((e) => e.event_type);

// Throws for one role; delegates the rest. (Same shape as engine.test.ts.)
class ThrowingLlm implements LlmPort {
  constructor(private readonly throwOn: RoleKey, private readonly delegate: LlmPort | null = null) {}
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    if (req.role === this.throwOn) throw new Error('network down');
    if (this.delegate) return this.delegate.complete(req);
    throw new Error(`unscripted ${req.role}`);
  }
}

describe('resumeDebate', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('resumes a failed debate to completion, without re-running the accepted turn', async () => {
    // Debater_a succeeds; judge throws -> debate_failed after round_completed.
    const first = new ThrowingLlm('judge', new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] }));
    await expect(runDebate(params(store, first))).rejects.toThrow('network down');
    expect(store.readState('d1')).toBe('failed');

    // Resume with a judge that works this time.
    const port = new CannedLlm({ judge: [{ text: RFD }] });
    const outcome = await resumeDebate({ store, port, debateId: 'd1' });
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_accepted')).toHaveLength(2); // not re-run
    expect(t).toContain('debate_resumed');
    expect(t[t.length - 1]).toBe('debate_completed');
    const resumed = store.readStream('d1').find((e) => e.event_type === 'debate_resumed');
    expect((resumed?.payload as { from_state: string }).from_state).toBe('failed');
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));
  });

  it('resumes an aborted debate (the outage case): the aborting speaker re-attempts fresh', async () => {
    // debater_a times out its only attempt -> aborted at debater_a.
    const first = new CannedLlm({ debater_a: [{ text: 'slow', delayMs: 50 }] });
    const aborted = await runDebate(params(store, first, { config: config({ turn_timeout_ms: 10, max_retries_per_turn: 1 }) }));
    expect(aborted.state).toBe('aborted');

    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    const outcome = await resumeDebate({ store, port, debateId: 'd1' });
    expect(outcome.state).toBe('completed');
    const resumed = store.readStream('d1').find((e) => e.event_type === 'debate_resumed');
    expect((resumed?.payload as { from_state: string }).from_state).toBe('aborted');
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));
  });

  it('re-terminalizes to failed when a resumed run throws again', async () => {
    const first = new ThrowingLlm('judge', new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] }));
    await expect(runDebate(params(store, first))).rejects.toThrow('network down');
    const stillDown = new ThrowingLlm('judge');
    await expect(resumeDebate({ store, port: stillDown, debateId: 'd1' })).rejects.toThrow('network down');
    expect(store.readState('d1')).toBe('failed');
  });

  it('refuses to resume a completed debate and an unknown id', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    await runDebate(params(store, port));
    await expect(resumeDebate({ store, port, debateId: 'd1' })).rejects.toBeInstanceOf(ResumeError);
    await expect(resumeDebate({ store, port, debateId: 'nope' })).rejects.toBeInstanceOf(ResumeError);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `mise exec -- npx vitest run tests/protocol/resume-debate.test.ts`
Expected: FAIL (`resumeDebate` / `ResumeError` not exported).

- [ ] **Step 3: Implement `resumeDebate`**

In `src/protocol/engine.ts`, add imports and the entry point:

```ts
import { nextAction, rebuildUsage } from './resume.js';
import type { DebateStartedPayload } from '../events/types.js';
```
```ts
export interface ResumeDebateParams {
  store: SqliteStore;
  port: LlmPort;
  debateId: string;
}

export class ResumeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeError';
  }
}

/**
 * Resume a stopped debate. Rehydrates the original params from debate_started,
 * brings the debate back to 'running' (reopening a terminal one with a
 * debate_resumed event), seeds usage from the stream so the final summary covers
 * the whole run, then drives to a terminal state via the same loop as a fresh
 * run. Refuses a completed debate or an unknown id.
 */
export async function resumeDebate({ store, port, debateId }: ResumeDebateParams): Promise<DebateOutcome> {
  const events = store.readStream(debateId);
  const started = events.find((e) => e.event_type === 'debate_started');
  const current = store.readState(debateId);
  if (!started || current === null) {
    throw new ResumeError(`no debate to resume: ${debateId}`);
  }
  if (current === 'completed') {
    throw new ResumeError(`debate ${debateId} is already completed`);
  }

  const sp = started.payload as DebateStartedPayload;
  const params: RunDebateParams = {
    store, port, debateId,
    topic: sp.topic, genre: sp.genre, config: sp.config,
    personas: sp.personas,
    judgePrompt: { path: sp.judge_prompt.path, body: sp.judge_prompt.body },
  };

  let state: DebateState = current;
  if (current === 'failed' || current === 'aborted') {
    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'debate_resumed',
      actor_type: 'engine',
      actor_id: null,
      payload: { from_state: current },
    });
  }
  return runToTerminal(params, rebuildUsage(events), state);
}
```

(`nextAction` is already imported from Task 4; extend that import to include `rebuildUsage`.)

- [ ] **Step 4: Run to verify pass**

Run: `mise exec -- npx vitest run tests/protocol/resume-debate.test.ts`
Expected: PASS.
Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/protocol/engine.ts tests/protocol/resume-debate.test.ts
git commit -m "feat(engine): add resumeDebate for running|failed|aborted debates

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 6: Replay reports the final terminal summary

With resume, a stream can hold multiple terminal events (`debate_aborted … debate_resumed … debate_completed`). `reconstruct` must report the **last** terminal event's `usage_summary`, not the first.

**Files:**
- Modify: `src/replay/reconstruct.ts`
- Test: `tests/replay/reconstruct.test.ts`

**Interfaces:**
- Produces: `reconstruct(...).usage_summary` is the last terminal event's summary. (`export/toJson.ts` needs no change — it dumps the full stream and derives state via `deriveState`, already updated in Task 1.)

- [ ] **Step 1: Write the failing test**

Add to `tests/replay/reconstruct.test.ts` (uses the real event shapes; adjust helper imports to match the file):

```ts
  it('reports the last terminal usage_summary across a resume', () => {
    const usageA = { total: { input_tokens: 1, output_tokens: 1 }, by_role: { debater_a: { input_tokens: 1, output_tokens: 1 }, debater_b: { input_tokens: 0, output_tokens: 0 }, judge: { input_tokens: 0, output_tokens: 0 } }, llm_call_count: 1 };
    const usageB = { total: { input_tokens: 9, output_tokens: 9 }, by_role: { debater_a: { input_tokens: 3, output_tokens: 3 }, debater_b: { input_tokens: 3, output_tokens: 3 }, judge: { input_tokens: 3, output_tokens: 3 } }, llm_call_count: 3 };
    const events = [
      { debate_id: 'd1', sequence_number: 1, event_type: 'debate_started', actor_type: 'engine', actor_id: null, created_at: 't',
        payload: { topic: 'T', genre: 'g', config: {}, personas: { debater_a: { name: 'A' }, debater_b: { name: 'B' } }, judge_prompt: { path: 'p', body: 'b' } } },
      { debate_id: 'd1', sequence_number: 2, event_type: 'debate_aborted', actor_type: 'engine', actor_id: null, created_at: 't', payload: { reason: 'r', usage_summary: usageA } },
      { debate_id: 'd1', sequence_number: 3, event_type: 'debate_resumed', actor_type: 'engine', actor_id: null, created_at: 't', payload: { from_state: 'aborted' } },
      { debate_id: 'd1', sequence_number: 4, event_type: 'debate_completed', actor_type: 'engine', actor_id: null, created_at: 't', payload: { usage_summary: usageB } },
    ] as unknown as StoredEvent[];
    expect(reconstruct(events).usage_summary).toEqual(usageB);
    expect(reconstruct(events).state).toBe('completed');
  });
```

- [ ] **Step 2: Run to verify failure**

Run: `mise exec -- npx vitest run tests/replay/reconstruct.test.ts -t "last terminal"`
Expected: FAIL — `usage_summary` equals `usageA` (the first terminal).

- [ ] **Step 3: Implement the last-terminal fix**

In `src/replay/reconstruct.ts`, change the terminal lookup from first to last (ES2022 lib has no `findLast`, so reverse-then-find):

```ts
  const terminal = [...events].reverse().find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
```

- [ ] **Step 4: Run to verify pass**

Run: `mise exec -- npx vitest run tests/replay/reconstruct.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/replay/reconstruct.ts tests/replay/reconstruct.test.ts
git commit -m "fix(replay): report the last terminal usage_summary across a resume

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 7: CLI `resume` command

Expose resumption on the command line: `debate resume <id> --db <path>`.

**Files:**
- Modify: `src/cli.ts`
- Test: `tests/cli/cli.test.ts`

**Interfaces:**
- Consumes: `resumeDebate` (Task 5), `PiLlm`, `openStore`.
- Produces: `resumeDebateCommand(opts: { id: string; db?: string }): Promise<{ debate_id: string; state: string }>` and a `resume <id>` cac command.

- [ ] **Step 1: Write the failing test**

Add to `tests/cli/cli.test.ts` (follow the file's existing helper/import style; it exercises `runDebateCommand`-level helpers with a temp db). Use a canned/fake port if the test suite injects one; otherwise test `resumeDebateCommand` refuses an unknown id, which needs no network:

```ts
  it('resumeDebateCommand refuses an unknown debate id', async () => {
    const db = join(tmpdir(), `resume-${Math.random().toString(36).slice(2)}.sqlite`);
    await expect(resumeDebateCommand({ id: 'does-not-exist', db })).rejects.toThrow();
  });
```

(Import `resumeDebateCommand` from `@/cli.js`, and `join`/`tmpdir` as the file already does for its db path.)

- [ ] **Step 2: Run to verify failure**

Run: `mise exec -- npx vitest run tests/cli/cli.test.ts -t "resume"`
Expected: FAIL (`resumeDebateCommand` not exported).

- [ ] **Step 3: Implement the command + helper**

In `src/cli.ts`, add the helper next to `runDebateCommand`:

```ts
/** Resume a stored debate by id against the real PiLlm. Rehydrates everything
 *  else from the stream. */
export async function resumeDebateCommand(
  opts: { id: string; db?: string },
): Promise<{ debate_id: string; state: string }> {
  const dbPath = opts.db ?? DEFAULT_DB;
  const store = openStore(dbPath);
  try {
    return await resumeDebate({ store, port: new PiLlm(), debateId: opts.id });
  } finally {
    store.close();
  }
}
```

Import `resumeDebate`:

```ts
import { runDebate, resumeDebate } from './protocol/engine.js';
```

Register the command inside `buildCli()` (after the `run` command):

```ts
  cli
    .command('resume <id>', 'Resume a stopped debate (running/failed/aborted) against PiLlm (spends money)')
    .option('--db <path>', 'SQLite file to read/persist', { default: DEFAULT_DB })
    .action(async (id: string, opts: Record<string, unknown>) => {
      try {
        console.error('WARNING: `resume` calls a real LLM and spends money.');
        const outcome = await resumeDebateCommand({ id, db: opts.db as string | undefined });
        console.log(`debate ${outcome.debate_id} — ${outcome.state}`);
        console.log(`replay it: npm run debate -- replay ${outcome.debate_id} --db ${opts.db as string}`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });
```

- [ ] **Step 4: Run to verify pass**

Run: `mise exec -- npx vitest run tests/cli/cli.test.ts`
Expected: PASS.
Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/cli.ts tests/cli/cli.test.ts
git commit -m "feat(cli): add \`debate resume <id>\` command

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

### Task 8: Spec update + final verification

Document resumption in the contract and prove the whole suite green.

**Files:**
- Modify: `SPEC.md`
- Verify: full suite, typecheck, schema doc.

**Interfaces:** none (docs + verification).

- [ ] **Step 1: Update SPEC §6 and §7**

In `SPEC.md` §6 (Protocol), after the terminalization sentence added earlier, add:

```
A stopped debate — `running` (crashed), `failed`, or `aborted` — can be resumed:
the engine reopens a terminal one with `debate_resumed` (`failed|aborted →
running`), rehydrates config/personas/topic from `debate_started`, and continues
from the position implied by the stream. `completed` debates are not resumable.
```

In §7 (Events), add `debate_resumed` to the event list sentence and note it is the only `terminal → running` transition.

- [ ] **Step 2: Verify SPEC still within cap**

Run: `mise exec -- npx vitest run tests/docs/spec.test.ts`
Expected: PASS (≤200 lines). If over, tighten the wording.

- [ ] **Step 3: Regenerate schema doc (no-op check) + typecheck + full suite**

Run: `mise exec -- npm run gen:schema`
Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: exit 0.
Run: `mise exec -- npm run test:run`
Expected: all pass (including the new resume tests).

- [ ] **Step 4: Commit**

```bash
git add SPEC.md SCHEMA.md
git commit -m "docs(spec): document debate resumption

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage** (design doc → task):
- §4 `debate_resumed` event, `REOPENABLE_STATES`, machine set-valued `from`, deriveState → Task 1. ✓
- §5 reopen-to-running (running skips, failed/aborted emit `debate_resumed`), refuse completed/unknown → Task 5. ✓
- §6 stream-driven `nextAction` + `drive` + shared `runToTerminal` → Tasks 3, 4. ✓
- §7 usage seed/rebuild → Task 2 (consumed in Task 5). ✓
- §8 last-terminal replay; export audited (no change) → Task 6. ✓
- §9 CLI `resume` → Task 7. ✓
- §10 tests → embedded per task (nextAction table, resume integration, refusals, re-terminalize, gate equality). ✓
- §11 SPEC/SCHEMA docs → Tasks 1 (SCHEMA), 8 (SPEC). ✓

**Placeholder scan:** no TBD/TODO; every code step shows full code; every run step shows command + expected result. ✓

**Type consistency:** `nextAction`/`NextAction`, `rebuildUsage`, `seedFrom`, `runToTerminal`, `drive`, `resumeDebate`/`ResumeDebateParams`/`ResumeError`, `resumeDebateCommand`, `REOPENABLE_STATES`/`ReopenableState`, `DebateResumedPayload`/`from_state` are named identically across the tasks that define and consume them. `runTurn`/`runJudge` signatures are unchanged and called as before. ✓
