# agentic-debate-v2 Core — Part 4: Replay, Export, CLI, Docs, and the Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the core — reconstruct a debate from its event stream (replay), emit a stable complete JSON export, wrap `runDebate` in a CLI, generate `SCHEMA.md`, write the four docs and `docs/ISSUES.md`, pin all 11 acceptance criteria in an explicit end-to-end suite — then run the blocking four-lens adversarial review gate that ends the core build.

**Architecture:** Replay and export are pure read-side reconstructions over `store.readStream(id)` — no new state, no divergence from the event stream. Replay reuses `buildJudgeContext` so the reconstructed transcript is byte-identical to what the debaters and judge actually saw; export is the full ordered event list with a deterministically-ordered JSON encoding. Both derive terminal state from the stream (`deriveState`), giving the gate a concrete "state never diverges from events" equality to assert. The CLI (via `cac`) wraps the library `runDebate` for a real-LLM run and reads stored debates for replay/export; a file-backed store persists a debate for later reads. `SCHEMA.md` is generated from the executable schemas by a script and guarded against drift by a meta-test. Documentation collapses to four files plus an open-items-only `docs/ISSUES.md`.

**Tech Stack:** TypeScript 5.8 (ESM, `"type": "module"`), Node 22 (pinned 22.22.3), @sinclair/typebox, better-sqlite3, @earendil-works/pi-ai (CLI `run` path only), cac (CLI parsing), vitest, tsx.

**Source design:** `docs/superpowers/specs/2026-07-16-agentic-debate-v2-design.md` (approved 2026-07-16). Parts 1, 2, and 3 are merged to `main` (205 passing tests, clean typecheck).

## Global Constraints

- Node 20-22 (pinned 22.22.3 in `mise.toml`); the machine default Node 26 fails to load `better-sqlite3`. Prefix EVERY `npm`/`npx`/`tsc`/`vitest`/`tsx` command with `mise exec --`. `engines.node` is `>=22.19.0 <23`.
- `"type": "module"` — all relative imports carry the `.js` extension, including in TypeScript source.
- `tsc --noEmit --pretty false` is part of every task's verification (vitest does NOT typecheck). `noUncheckedIndexedAccess` is on: guard array-index and regex-group access with `?? ''` / optional chaining / an explicit `if`.
- Scope is core only. Do NOT build: observability, pricing/cost, redaction (redacted export is explicitly OUT — plain JSON only), retention, resumption, stats, rollups, extension flags, a second genre, multi-judge, or a moderator LLM. No module named `orchestrator`. **No cost field anywhere.**
- Read-side modules (`replay/`, `export/`) never write. They take a `StoredEvent[]` (or a `SqliteStore` to read one) and return a value. They never open a transaction.
- The CLI's real-LLM `run` path spends money and is never exercised by an automated test. Tests drive `runDebate` directly with `CannedLlm`, and drive the CLI's `replay`/`export` read paths against a store seeded by a canned debate. The network is never touched in the test suite.
- `SCHEMA.md` is GENERATED, never hand-edited. `docs/ISSUES.md` holds OPEN items only — a resolved item is deleted, not annotated.
- Do NOT create `KNOWN-GAPS.md`, `NEXT-STEPS.md`, dated `OPEN-ITEMS-*.md`, or `PLAN-*.md`.
- Conventional Commits. Commit at the end of every task. Working directory `the repo root`, on a branch `core-part4` created from `main`.

## Parts 1–3 interfaces this plan consumes (verified against source)

- `@/events/enums.js`: `EVENT_TYPES`, `DEBATER_ROLE_KEYS`, `DEBATE_STATES`, `TERMINAL_STATES`, and types `DebateState`, `DebaterRoleKey`, `RoleKey`, `EventType`, `JudgeErrorKind`, `RejectionReasonCode`, `ActorType`.
- `@/events/types.js`: `DebateEvent<E>`, `PayloadFor<E>`, `Rfd`, `PersonaSnapshot`, `ConfigSnapshot`, `DebateStartedPayload`, `TurnAcceptedPayload`, `FinalResultRecordedPayload`, `JudgeEvaluationFailedPayload`, `DebateCompletedPayload` (`usage_summary` is `{ total:{input_tokens,output_tokens}, by_role:{debater_a,debater_b,judge}, llm_call_count }`).
- `@/events/validate.js`: `validateEvent(event) → ValidatedEvent` (throws `EventValidationError` on a bad payload; registers in a WeakSet).
- `@/events/schemas/index.js`: `EVENT_PAYLOAD_SCHEMAS` (event type → `TSchema`).
- `@/store/schema.js`: `SCHEMA_DDL`, `SCHEMA_VERSION`.
- `@/store/sqlite.js`: `SqliteStore`, `openStore(path)`, `StoredEvent` (`{ debate_id, sequence_number, event_type:string, actor_type:string, actor_id:string|null, payload:unknown, created_at:string }`); methods `readStream(id) → StoredEvent[]` (ordered by `sequence_number` ASC), `readState(id) → DebateState|null`, `close()`.
- `@/visibility/contexts.js`: `buildJudgeContext(events, names)`, `buildDebaterContext(events, names)` where `names` is `Record<DebaterRoleKey,string>` — both return the accepted-turn transcript labeled by speaker name.
- `@/protocol/engine.js`: `runDebate(params) → Promise<DebateOutcome>`; `RunDebateParams` and `DebateOutcome = { debate_id, state }`.
- `@/config/validate.js`: `validateConfig(raw) → ConfigSnapshot` (throws `ConfigValidationError`).
- `@/config/defaults.js`: `RawConfig`, `ModelConfig`, `CONFIG_DEFAULTS`.
- `@/personas/loader.js`: `loadPersona(slug, dir?) → PersonaSnapshot`.
- `@/llm/pi.js`: `PiLlm` (real port; CLI `run` only). `@/llm/canned.js`: `CannedLlm`, `CannedScript` (tests).

## File Structure

| File | Responsibility |
|---|---|
| `src/replay/reconstruct.ts` | `reconstruct(events) → DebateReplay`, `deriveState(events)`, `ReplayError` (pure) |
| `src/export/toJson.ts` | `buildExport`, `exportDebate(store,id)`, `toJson(exp)` — stable complete JSON |
| `scripts/gen-schema.ts` | `renderSchemaDoc() → string` + a main that writes `SCHEMA.md` |
| `SCHEMA.md` | Generated schema reference (committed, drift-guarded) |
| `src/cli.ts` | `cac` CLI: `run` (real PiLlm), `replay <id>`, `export <id>`; pure helpers `flagsToRawConfig`, `formatReplay`, `runReplay`, `runExport` |
| `SPEC.md` | The contract, ≤200 lines |
| `README.md` | Orientation (rewritten) |
| `CLAUDE.md` | Project instructions |
| `docs/ISSUES.md` | Open items only (seeded) |
| `tests/replay/reconstruct.test.ts` | Replay unit tests |
| `tests/export/toJson.test.ts` | Export unit tests |
| `tests/docs/schema.test.ts` | `SCHEMA.md` drift meta-test |
| `tests/docs/spec.test.ts` | `SPEC.md` ≤200-line meta-test |
| `tests/cli/cli.test.ts` | CLI helper + replay/export read-path tests (no network) |
| `tests/acceptance/_helpers.ts`, `tests/acceptance/criteria.test.ts` | The 11 acceptance criteria, end to end |

This plan ends with the finished core and the passing gate. There is no Part 5 in scope — everything past the gate (observability, resumption, redaction, a second genre, …) is a separate post-gate decision.

---

### Task 1: Replay — reconstruct a debate from its event stream

**Files:**
- Create: `src/replay/reconstruct.ts`
- Test: `tests/replay/reconstruct.test.ts`

**Interfaces:**
- Consumes: `StoredEvent` (`@/store/sqlite.js`); `DebateState`, `DebaterRoleKey`, `JudgeErrorKind` (`@/events/enums.js`); `DebateStartedPayload`, `TurnAcceptedPayload`, `FinalResultRecordedPayload`, `JudgeEvaluationFailedPayload`, `DebateCompletedPayload`, `Rfd` (`@/events/types.js`); `buildJudgeContext` (`@/visibility/contexts.js`).
- Produces:
  - `deriveState(events: StoredEvent[]): DebateState` — the debate's state read purely from its lifecycle events (`pending` if none, `running` after `debate_started`, terminal after the terminal event). This is the event-sourced view of the state; the gate asserts it equals `store.readState(id)`.
  - `type UsageSummary = DebateCompletedPayload['usage_summary']`.
  - `interface ReplayTurn { role_key: DebaterRoleKey; name: string; round: number; text: string }`.
  - `type ReplayResult = { kind: 'rfd'; rfd: Rfd } | { kind: 'judge_failed'; error_kind: JudgeErrorKind; error_message: string } | { kind: 'none' }`.
  - `interface DebateReplay { debate_id: string; topic: string; genre: string; state: DebateState; turns: ReplayTurn[]; transcript: string; result: ReplayResult; usage_summary: UsageSummary | null }`.
  - `class ReplayError extends Error`.
  - `reconstruct(events: StoredEvent[]): DebateReplay`.

**Design notes the implementer must preserve:**
- `transcript` is produced by calling `buildJudgeContext(events, names)` — the SAME function the debaters and the judge saw. This is what makes acceptance #4 ("replay reconstructs an identical transcript") a real invariant rather than a parallel re-implementation that could drift.
- `reconstruct` reads only; it never opens a transaction and never writes.

- [ ] **Step 1: Write the failing test**

`tests/replay/reconstruct.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { reconstruct, deriveState, ReplayError } from '@/replay/reconstruct.js';
import type { StoredEvent } from '@/store/sqlite.js';

const RFD = {
  debater_a: { clash: 4, impact: 3, framework_integrity: 5 },
  debater_b: { clash: 3, impact: 4, framework_integrity: 2 },
  rationale: 'A engaged directly.',
};
const USAGE = {
  total: { input_tokens: 42, output_tokens: 19 },
  by_role: {
    debater_a: { input_tokens: 10, output_tokens: 5 },
    debater_b: { input_tokens: 12, output_tokens: 6 },
    judge: { input_tokens: 20, output_tokens: 8 },
  },
  llm_call_count: 3,
};

let seq = 0;
function ev(event_type: string, payload: unknown, actor_type = 'engine', actor_id: string | null = null): StoredEvent {
  return { debate_id: 'd1', sequence_number: ++seq, event_type, actor_type, actor_id, payload, created_at: '2026-07-19T00:00:00.000Z' };
}

/** A complete, judged, one-round debate stream in order. */
function completedStream(): StoredEvent[] {
  seq = 0;
  return [
    ev('debate_started', {
      topic: 'Is the examined life worth living?',
      genre: 'philosophy',
      config: { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, model: { debater_a: 'm', debater_b: 'm', judge: 'm' } },
      personas: {
        debater_a: { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
        debater_b: { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
      },
      judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    }),
    ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
    ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 10, output_tokens: 5 } }, 'debater', 'debater_a'),
    ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 12, output_tokens: 6 } }, 'debater', 'debater_b'),
    ev('round_completed', { round: 1 }),
    ev('final_result_recorded', { rfd: RFD }, 'judge', 'judge'),
    ev('debate_completed', { usage_summary: USAGE }),
  ];
}

describe('deriveState', () => {
  it('is pending for an empty stream', () => {
    expect(deriveState([])).toBe('pending');
  });
  it('is running after debate_started with no terminal event', () => {
    seq = 0;
    expect(deriveState([ev('debate_started', {} as unknown)])).toBe('running');
  });
  it('is completed / aborted / failed on the matching terminal event', () => {
    seq = 0;
    expect(deriveState([ev('debate_started', {}), ev('debate_completed', {})])).toBe('completed');
    seq = 0;
    expect(deriveState([ev('debate_started', {}), ev('debate_aborted', {})])).toBe('aborted');
    seq = 0;
    expect(deriveState([ev('debate_started', {}), ev('debate_failed', {})])).toBe('failed');
  });
});

describe('reconstruct', () => {
  it('rebuilds the labeled transcript from accepted turns only, in order', () => {
    const r = reconstruct(completedStream());
    expect(r.transcript).toBe('Socrates: The examined life.\n\nNietzsche: God is dead.');
    expect(r.turns.map((t) => `${t.name}#${t.round}`)).toEqual(['Socrates#1', 'Nietzsche#1']);
  });

  it('carries topic, genre, terminal state, and usage summary', () => {
    const r = reconstruct(completedStream());
    expect(r.topic).toBe('Is the examined life worth living?');
    expect(r.genre).toBe('philosophy');
    expect(r.state).toBe('completed');
    expect(r.usage_summary?.llm_call_count).toBe(3);
  });

  it('reports the RFD when one was recorded', () => {
    const r = reconstruct(completedStream());
    expect(r.result.kind).toBe('rfd');
    if (r.result.kind === 'rfd') expect(r.result.rfd.debater_a.clash).toBe(4);
  });

  it('reports a judge failure instead of an RFD', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'not json' }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    expect(r.result.kind).toBe('judge_failed');
    if (r.result.kind === 'judge_failed') expect(r.result.error_kind).toBe('parse_error');
  });

  it('reports no result when the judge was disabled', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    expect(reconstruct(stream).result.kind).toBe('none');
  });

  it('excludes a rejected attempt from the transcript', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_rejected', { role_key: 'debater_a', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'Real Socrates turn', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    expect(r.transcript).toContain('Real Socrates turn');
    expect(r.transcript).not.toContain('empty_output');
    expect(r.turns).toHaveLength(2);
  });

  it('throws ReplayError when the stream has no debate_started', () => {
    expect(() => reconstruct([])).toThrow(ReplayError);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/replay/reconstruct.test.ts`
Expected: FAIL — cannot resolve `@/replay/reconstruct.js`.

- [ ] **Step 3: Write the implementation**

`src/replay/reconstruct.ts`:

```typescript
import type { DebateState, DebaterRoleKey, JudgeErrorKind } from '../events/enums.js';
import type {
  DebateCompletedPayload,
  DebateStartedPayload,
  FinalResultRecordedPayload,
  JudgeEvaluationFailedPayload,
  Rfd,
  TurnAcceptedPayload,
} from '../events/types.js';
import type { StoredEvent } from '../store/sqlite.js';
import { buildJudgeContext } from '../visibility/contexts.js';

/** The usage summary carried by every terminal event. Derived from the schema. */
export type UsageSummary = DebateCompletedPayload['usage_summary'];

export interface ReplayTurn {
  role_key: DebaterRoleKey;
  name: string;
  round: number;
  text: string;
}

export type ReplayResult =
  | { kind: 'rfd'; rfd: Rfd }
  | { kind: 'judge_failed'; error_kind: JudgeErrorKind; error_message: string }
  | { kind: 'none' };

export interface DebateReplay {
  debate_id: string;
  topic: string;
  genre: string;
  state: DebateState;
  turns: ReplayTurn[];
  transcript: string;
  result: ReplayResult;
  usage_summary: UsageSummary | null;
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayError';
  }
}

/**
 * The debate's state, read purely from its lifecycle events. debate_started
 * moves it to running; the three terminal events move it to their terminal
 * state; data events (turns, rounds, the RFD, a judge failure) leave it
 * unchanged — exactly mirroring the state machine's from/to table. This is the
 * event-sourced view of the state, so `deriveState(readStream(id))` must equal
 * `readState(id)`; the gate asserts that equality.
 */
export function deriveState(events: StoredEvent[]): DebateState {
  let state: DebateState = 'pending';
  for (const event of events) {
    switch (event.event_type) {
      case 'debate_started':
        state = 'running';
        break;
      case 'debate_completed':
        state = 'completed';
        break;
      case 'debate_aborted':
        state = 'aborted';
        break;
      case 'debate_failed':
        state = 'failed';
        break;
      default:
        break;
    }
  }
  return state;
}

const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'debate_completed',
  'debate_aborted',
  'debate_failed',
]);

/**
 * Reconstruct a debate's transcript and result from its event stream. Pure and
 * read-only: it takes the ordered StoredEvent[] and returns a view. The
 * transcript comes from buildJudgeContext — the same accepted-turns-only
 * function the debaters and judge saw — so a replay can never show more than
 * the debate did, and acceptance #4's "identical transcript" is a shared-code
 * fact rather than a re-implementation that could drift.
 */
export function reconstruct(events: StoredEvent[]): DebateReplay {
  const started = events.find((e) => e.event_type === 'debate_started');
  if (!started) {
    throw new ReplayError('event stream has no debate_started event');
  }
  const startPayload = started.payload as DebateStartedPayload;
  const names: Record<DebaterRoleKey, string> = {
    debater_a: startPayload.personas.debater_a.name,
    debater_b: startPayload.personas.debater_b.name,
  };

  const turns: ReplayTurn[] = events
    .filter((e) => e.event_type === 'turn_accepted')
    .map((e) => {
      const p = e.payload as TurnAcceptedPayload;
      return { role_key: p.role_key, name: names[p.role_key], round: p.round, text: p.text };
    });

  const transcript = buildJudgeContext(events, names);

  let result: ReplayResult = { kind: 'none' };
  const rfdEvent = events.find((e) => e.event_type === 'final_result_recorded');
  const judgeFailEvent = events.find((e) => e.event_type === 'judge_evaluation_failed');
  if (rfdEvent) {
    result = { kind: 'rfd', rfd: (rfdEvent.payload as FinalResultRecordedPayload).rfd };
  } else if (judgeFailEvent) {
    const p = judgeFailEvent.payload as JudgeEvaluationFailedPayload;
    result = { kind: 'judge_failed', error_kind: p.error_kind, error_message: p.error_message };
  }

  const terminal = events.find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
  const usage_summary = terminal
    ? (terminal.payload as { usage_summary: UsageSummary }).usage_summary
    : null;

  return {
    debate_id: started.debate_id,
    topic: startPayload.topic,
    genre: startPayload.genre,
    state: deriveState(events),
    turns,
    transcript,
    result,
    usage_summary,
  };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `mise exec -- npx vitest run tests/replay/reconstruct.test.ts`
Expected: PASS — deriveState (3) + reconstruct (7) = 10 tests.

- [ ] **Step 5: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/replay tests/replay
git commit -m "feat(replay): reconstruct a debate transcript and result from its event stream

reconstruct(events) is a pure, read-only view over the ordered StoredEvent[]:
the transcript comes from buildJudgeContext (the same accepted-turns-only
function the debaters and judge saw, so a replay can never diverge from what the
debate showed), plus structured turns, the RFD or a typed judge failure or none,
the terminal state, and the usage summary. deriveState reads the lifecycle from
the events alone, mirroring the state machine's from/to table — the event-sourced
state the gate checks against readState."
```

---

### Task 2: Export — stable, complete JSON of a debate

**Files:**
- Create: `src/export/toJson.ts`
- Test: `tests/export/toJson.test.ts`

**Interfaces:**
- Consumes: `StoredEvent`, `SqliteStore` (`@/store/sqlite.js`); `DebateState` (`@/events/enums.js`); `deriveState` (`@/replay/reconstruct.js`).
- Produces:
  - `interface DebateExport { debate_id: string; state: DebateState; event_count: number; events: StoredEvent[] }`.
  - `buildExport(debateId: string, events: StoredEvent[]): DebateExport` (pure).
  - `exportDebate(store: SqliteStore, debateId: string): DebateExport` (reads `readStream`).
  - `toJson(exp: DebateExport): string` — `JSON.stringify(exp, null, 2)`.

**Design notes the implementer must preserve:**
- Completeness = every event in `readStream(id)`, in `sequence_number` order (which is the order `readStream` already returns). Nothing is filtered or summarized.
- Stability = re-exporting the SAME stored debate yields byte-identical JSON. `created_at` is frozen once persisted, and `StoredEvent` key order is fixed, so `toJson(exportDebate(...))` is deterministic per debate. (Byte-equality across *different* debates is not claimed — `debate_id` and `created_at` differ — and the design does not ask for it. This is out of scope: do not add canonicalization or a fixed clock.)
- `state` is `deriveState(events)`, the event-sourced state — so the export is a pure function of the stream, and matches replay.

- [ ] **Step 1: Write the failing test**

`tests/export/toJson.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { runDebate } from '@/protocol/engine.js';
import { CannedLlm } from '@/llm/canned.js';
import { buildExport, exportDebate, toJson } from '@/export/toJson.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, model: { debater_a: 'm', debater_b: 'm', judge: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

async function seed(store: SqliteStore): Promise<void> {
  const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
  await runDebate({
    store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
}

describe('buildExport', () => {
  it('is a pure view over a stream: count, derived state, full events', () => {
    const events = [
      { debate_id: 'd1', sequence_number: 1, event_type: 'debate_started', actor_type: 'engine', actor_id: null, payload: {}, created_at: 't' },
      { debate_id: 'd1', sequence_number: 2, event_type: 'debate_completed', actor_type: 'engine', actor_id: null, payload: {}, created_at: 't' },
    ];
    const exp = buildExport('d1', events);
    expect(exp.debate_id).toBe('d1');
    expect(exp.state).toBe('completed');
    expect(exp.event_count).toBe(2);
    expect(exp.events).toHaveLength(2);
  });
});

describe('exportDebate + toJson', () => {
  let store: SqliteStore;
  beforeEach(async () => { store = openStore(':memory:'); await seed(store); });
  afterEach(() => store.close());

  it('includes every event in sequence order', () => {
    const exp = exportDebate(store, 'd1');
    expect(exp.event_count).toBe(store.readStream('d1').length);
    const seqs = exp.events.map((e) => e.sequence_number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(exp.events[0]?.event_type).toBe('debate_started');
    expect(exp.events.at(-1)?.event_type).toBe('debate_completed');
  });

  it('is byte-stable: re-exporting the same debate is identical', () => {
    expect(toJson(exportDebate(store, 'd1'))).toBe(toJson(exportDebate(store, 'd1')));
  });

  it('round-trips through JSON.parse with the full event list', () => {
    const parsed = JSON.parse(toJson(exportDebate(store, 'd1'))) as { event_count: number; events: unknown[] };
    expect(parsed.events).toHaveLength(parsed.event_count);
    expect(parsed.event_count).toBe(store.readStream('d1').length);
  });

  it('the exported state matches the store state (event-sourced)', () => {
    expect(exportDebate(store, 'd1').state).toBe(store.readState('d1'));
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/export/toJson.test.ts`
Expected: FAIL — cannot resolve `@/export/toJson.js`.

- [ ] **Step 3: Write the implementation**

`src/export/toJson.ts`:

```typescript
import type { DebateState } from '../events/enums.js';
import { deriveState } from '../replay/reconstruct.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

/**
 * A debate exported as its full, ordered event stream plus a small header. The
 * events ARE the export — nothing is filtered or summarized — because the event
 * stream is the system of record. Redacted export is deferred past the gate;
 * this is plain JSON only.
 */
export interface DebateExport {
  debate_id: string;
  state: DebateState;
  event_count: number;
  events: StoredEvent[];
}

/**
 * Build the export view from an already-read stream. Pure: `state` is derived
 * from the events (not the store's state column), so the export is a function
 * of the stream alone and agrees with replay.
 */
export function buildExport(debateId: string, events: StoredEvent[]): DebateExport {
  return {
    debate_id: debateId,
    state: deriveState(events),
    event_count: events.length,
    events,
  };
}

/** Read a debate's stream from the store and build its export. */
export function exportDebate(store: SqliteStore, debateId: string): DebateExport {
  return buildExport(debateId, store.readStream(debateId));
}

/**
 * Serialize an export to stable JSON. Deterministic per debate: StoredEvent key
 * order is fixed and created_at is frozen once persisted, so re-exporting the
 * same stored debate produces byte-identical output. No canonicalization and no
 * fixed clock — byte-equality across different debates is neither needed nor
 * claimed.
 */
export function toJson(exp: DebateExport): string {
  return JSON.stringify(exp, null, 2);
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `mise exec -- npx vitest run tests/export/toJson.test.ts`
Expected: PASS — buildExport (1) + exportDebate/toJson (4) = 5 tests.

- [ ] **Step 5: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/export tests/export
git commit -m "feat(export): stable, complete JSON export of a debate's event stream

exportDebate(store,id) returns the full ordered event list plus a header; toJson
serializes it deterministically, so re-exporting the same stored debate is
byte-identical (created_at is frozen once persisted and StoredEvent key order is
fixed). state is deriveState(events), so the export is a pure function of the
stream and agrees with replay. Redacted export stays deferred — plain JSON only."
```

---

### Task 3: Generate SCHEMA.md from the executable schemas

**Files:**
- Create: `scripts/gen-schema.ts`, `SCHEMA.md` (generated)
- Modify: `package.json` (add `"gen:schema"` script)
- Test: `tests/docs/schema.test.ts`

**Interfaces:**
- Consumes: `EVENT_TYPES`, `ACTOR_TYPES`, `DEBATE_STATES`, `REJECTION_REASON_CODES`, `ROLE_KEYS`, `DEBATER_ROLE_KEYS`, `TERMINAL_STATES`, `JUDGE_ERROR_KINDS` (`@/events/enums.js`); `EVENT_PAYLOAD_SCHEMAS` (`@/events/schemas/index.js`); `SCHEMA_DDL`, `SCHEMA_VERSION` (`@/store/schema.js`).
- Produces: `renderSchemaDoc(): string` — the full `SCHEMA.md` content, deterministically. Running the script writes it to `SCHEMA.md` at the repo root.

**Design notes the implementer must preserve:**
- `renderSchemaDoc` must be a pure function of the imported schema definitions — no `Date`, no `Math.random`, no filesystem read. Determinism is what lets the meta-test guard drift.
- The script's write must be behind a main-module guard so importing `renderSchemaDoc` in the test does not overwrite the file.
- TypeBox schemas serialize cleanly with `JSON.stringify` (their `[Kind]`/symbol keys are dropped); dump each payload schema as a fenced JSON block in `EVENT_TYPES` order.

- [ ] **Step 1: Write the generator**

`scripts/gen-schema.ts`:

```typescript
/**
 * Generate SCHEMA.md from the executable schema definitions. The TypeBox
 * schemas in src/events and the DDL in src/store/schema.ts are authoritative;
 * this renders a browsable reference from them so the two cannot drift (the
 * predecessor's gap #8 was drift between exactly these). Never hand-edit
 * SCHEMA.md — run `npm run gen:schema`. A meta-test fails if the committed file
 * differs from what this renders.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ACTOR_TYPES,
  DEBATER_ROLE_KEYS,
  DEBATE_STATES,
  EVENT_TYPES,
  JUDGE_ERROR_KINDS,
  REJECTION_REASON_CODES,
  ROLE_KEYS,
  TERMINAL_STATES,
} from '../src/events/enums.js';
import { EVENT_PAYLOAD_SCHEMAS } from '../src/events/schemas/index.js';
import { SCHEMA_DDL, SCHEMA_VERSION } from '../src/store/schema.js';

function enumSection(title: string, members: readonly string[]): string {
  return [`### ${title}`, '', ...members.map((m) => `- \`${m}\``), ''].join('\n');
}

export function renderSchemaDoc(): string {
  const enums = [
    enumSection('EVENT_TYPES', EVENT_TYPES),
    enumSection('ACTOR_TYPES', ACTOR_TYPES),
    enumSection('DEBATE_STATES', DEBATE_STATES),
    enumSection('TERMINAL_STATES', TERMINAL_STATES),
    enumSection('ROLE_KEYS', ROLE_KEYS),
    enumSection('DEBATER_ROLE_KEYS', DEBATER_ROLE_KEYS),
    enumSection('REJECTION_REASON_CODES', REJECTION_REASON_CODES),
    enumSection('JUDGE_ERROR_KINDS', JUDGE_ERROR_KINDS),
  ].join('\n');

  const payloads = EVENT_TYPES.map((eventType) => {
    const schema = EVENT_PAYLOAD_SCHEMAS[eventType];
    return [`### \`${eventType}\``, '', '```json', JSON.stringify(schema, null, 2), '```', ''].join('\n');
  }).join('\n');

  return [
    '# SCHEMA.md',
    '',
    '> GENERATED by `scripts/gen-schema.ts` from `src/events/*` and `src/store/schema.ts`.',
    '> Do NOT edit by hand. Run `npm run gen:schema` to regenerate. A meta-test',
    '> (`tests/docs/schema.test.ts`) fails if this file drifts from the schemas.',
    '',
    `Storage schema version (fingerprint of the DDL): \`${SCHEMA_VERSION}\``,
    '',
    '## Enums',
    '',
    'The single source of truth for every closed set of string values, from',
    '`src/events/enums.ts`. These feed the TypeBox schemas, the SQLite CHECK',
    'constraints, and the TypeScript types alike.',
    '',
    enums,
    '## Storage DDL',
    '',
    'From `src/store/schema.ts`. CHECK constraints are generated from the enums',
    'above, so the database and the types cannot disagree.',
    '',
    '```sql',
    SCHEMA_DDL.trim(),
    '```',
    '',
    '## Event payload schemas',
    '',
    'One TypeBox schema per event type, from `src/events/schemas/`. `validateEvent`',
    'dispatches on `event_type` and validates the payload against the matching',
    'schema before it can be persisted.',
    '',
    payloads,
  ].join('\n');
}

// Write only when run as a script, never on import (the meta-test imports
// renderSchemaDoc and must not overwrite the committed file).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const target = fileURLToPath(new URL('../SCHEMA.md', import.meta.url));
  writeFileSync(target, renderSchemaDoc(), 'utf-8');
  // eslint-disable-next-line no-console
  console.log(`wrote ${target}`);
}
```

- [ ] **Step 2: Add the npm script**

Edit `package.json` `scripts` to add:

```json
    "gen:schema": "tsx scripts/gen-schema.ts",
```

- [ ] **Step 3: Generate SCHEMA.md**

Run: `mise exec -- npm run gen:schema`
Expected: prints `wrote .../SCHEMA.md`; `SCHEMA.md` now exists at the repo root. Open it and confirm it has the enum lists, the DDL, and a JSON block per event type.

- [ ] **Step 4: Write the drift meta-test**

`tests/docs/schema.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderSchemaDoc } from '../../scripts/gen-schema.js';

describe('SCHEMA.md', () => {
  it('is up to date with the executable schemas (run `npm run gen:schema` if this fails)', () => {
    const committed = readFileSync(fileURLToPath(new URL('../../SCHEMA.md', import.meta.url)), 'utf-8');
    expect(committed).toBe(renderSchemaDoc());
  });

  it('renders deterministically', () => {
    expect(renderSchemaDoc()).toBe(renderSchemaDoc());
  });
});
```

- [ ] **Step 5: Run the meta-test to verify it passes**

Run: `mise exec -- npx vitest run tests/docs/schema.test.ts`
Expected: PASS — 2 tests. (If the drift test fails, `npm run gen:schema` was not re-run after a schema change.)

- [ ] **Step 6: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add scripts/gen-schema.ts SCHEMA.md tests/docs/schema.test.ts package.json
git commit -m "feat(docs): generate SCHEMA.md from the executable schemas

renderSchemaDoc walks EVENT_PAYLOAD_SCHEMAS, the enums, and SCHEMA_DDL to emit a
browsable reference; the write is behind a main-module guard so importing it does
not overwrite the file. A meta-test regenerates and asserts byte-equality with
the committed SCHEMA.md, so a schema change that forgets \`npm run gen:schema\`
turns the suite red — the predecessor's gap #8 (drift between the doc and the
executable schema) is now unrepresentable."
```

---

### Task 4: The CLI — run, replay, export

**Files:**
- Create: `src/cli.ts`
- Modify: `package.json` (add `cac` dependency + a `debate` script)
- Test: `tests/cli/cli.test.ts`

**Interfaces:**
- Consumes: `cac` (`cac`); `openStore`, `SqliteStore` (`@/store/sqlite.js`); `runDebate` (`@/protocol/engine.js`); `PiLlm` (`@/llm/pi.js`); `validateConfig` (`@/config/validate.js`); `RawConfig`, `ModelConfig` (`@/config/defaults.js`); `loadPersona` (`@/personas/loader.js`); `reconstruct`, `DebateReplay` (`@/replay/reconstruct.js`); `exportDebate`, `toJson` (`@/export/toJson.js`).
- Produces (all exported for testing):
  - `interface RunFlags { maxRounds?: string; maxRetries?: string; turnTimeoutMs?: string; maxTurnLength?: string; judge?: boolean; modelDebaterA?: string; modelDebaterB?: string; modelJudge?: string }`.
  - `flagsToRawConfig(f: RunFlags): RawConfig` — maps only the provided CLI flags into a `RawConfig` (leaving the rest to defaults). `--no-judge` (`judge === false`) sets `judge_enabled: false`.
  - `formatReplay(r: DebateReplay): string` — a human-readable transcript + result + state block.
  - `runReplay(dbPath: string, id: string): string` — open store, `reconstruct(readStream(id))`, format, close; returns the block.
  - `runExport(dbPath: string, id: string): string` — open store, `toJson(exportDebate(...))`, close; returns the JSON.
  - `runDebateCommand(flags): Promise<{ debate_id: string; state: string }>` — the real-LLM path (PiLlm + file store). Not exercised by any automated test.

**Design notes the implementer must preserve:**
- The `run` action is the only money-spending, network-touching path. It is NOT tested through argv; the test suite drives `runReplay`/`runExport` against a store seeded by a canned debate, and `flagsToRawConfig`/`formatReplay` as pure functions.
- The CLI opens a FILE-backed store (default `./debates.db`, `--db` to override) so a `run` persists a debate that a later `replay`/`export` can read.
- `run` generates the debate id with `crypto.randomUUID()`, loads the two personas, `validateConfig`s the assembled raw config, and reads `prompts/philosophy/judge.md` for the judge prompt snapshot.

- [ ] **Step 1: Install cac**

Run: `mise exec -- npm install cac@^6.7.14`
Expected: `cac` is added to `dependencies` in `package.json` (it has no transitive dependencies).

- [ ] **Step 2: Add the debate script**

Edit `package.json` `scripts` to add:

```json
    "debate": "tsx src/cli.ts",
```

- [ ] **Step 3: Write the failing test**

`tests/cli/cli.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { runDebate } from '@/protocol/engine.js';
import { CannedLlm } from '@/llm/canned.js';
import { flagsToRawConfig, formatReplay, runReplay, runExport } from '@/cli.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';
import type { DebateReplay } from '@/replay/reconstruct.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, model: { debater_a: 'm', debater_b: 'm', judge: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'ok' });

describe('flagsToRawConfig', () => {
  it('maps only the provided flags, coercing numeric strings', () => {
    const raw = flagsToRawConfig({ maxRounds: '2', turnTimeoutMs: '500', modelDebaterA: 'openai/gpt-x' });
    expect(raw).toEqual({ max_rounds: 2, turn_timeout_ms: 500, model: { debater_a: 'openai/gpt-x' } });
  });

  it('omits everything when no flags are given', () => {
    expect(flagsToRawConfig({})).toEqual({});
  });

  it('sets judge_enabled false only for --no-judge', () => {
    expect(flagsToRawConfig({ judge: false })).toEqual({ judge_enabled: false });
    expect(flagsToRawConfig({ judge: true })).toEqual({});
  });
});

describe('formatReplay', () => {
  it('shows the transcript, the state, and the RFD scores', () => {
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed',
      turns: [{ role_key: 'debater_a', name: 'Socrates', round: 1, text: 'A' }],
      transcript: 'Socrates: A',
      result: { kind: 'rfd', rfd: { debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'ok' } },
      usage_summary: null,
    };
    const out = formatReplay(replay);
    expect(out).toContain('Socrates: A');
    expect(out).toContain('completed');
    expect(out).toContain('clash');
  });

  it('names a judge failure instead of an RFD', () => {
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed', turns: [], transcript: '',
      result: { kind: 'judge_failed', error_kind: 'parse_error', error_message: 'bad json' },
      usage_summary: null,
    };
    expect(formatReplay(replay)).toContain('parse_error');
  });
});

describe('runReplay / runExport against a seeded file store', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'debate-cli-'));
    dbPath = join(dir, 'debates.db');
    const store: SqliteStore = openStore(dbPath);
    const port = new CannedLlm({ debater_a: [{ text: 'The examined life.' }], debater_b: [{ text: 'God is dead.' }], judge: [{ text: RFD }] });
    await runDebate({
      store, port, debateId: 'cli-1', topic: 'T', genre: 'philosophy', config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    });
    store.close();
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('runReplay reads the persisted debate and renders its transcript', () => {
    const out = runReplay(dbPath, 'cli-1');
    expect(out).toContain('Socrates: The examined life.');
    expect(out).toContain('Nietzsche: God is dead.');
    expect(out).toContain('completed');
  });

  it('runExport emits parseable JSON with the full event list', () => {
    const parsed = JSON.parse(runExport(dbPath, 'cli-1')) as { debate_id: string; event_count: number; events: unknown[] };
    expect(parsed.debate_id).toBe('cli-1');
    expect(parsed.events).toHaveLength(parsed.event_count);
    expect(parsed.event_count).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 4: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/cli/cli.test.ts`
Expected: FAIL — cannot resolve `@/cli.js`.

- [ ] **Step 5: Write the CLI**

`src/cli.ts`:

```typescript
/**
 * The debate CLI. Three subcommands:
 *   run          — run a real debate against PiLlm (spends money) and persist it
 *   replay <id>  — reconstruct and print a stored debate's transcript and result
 *   export <id>  — print a stored debate's full event stream as JSON
 *
 * A file-backed store (default ./debates.db, --db to override) persists a run so
 * a later replay/export can read it. Only `run` touches the network; the read
 * paths are pure over the stored stream.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cac } from 'cac';
import { validateConfig } from './config/validate.js';
import type { ModelConfig, RawConfig } from './config/defaults.js';
import { loadPersona } from './personas/loader.js';
import { runDebate } from './protocol/engine.js';
import { PiLlm } from './llm/pi.js';
import { openStore } from './store/sqlite.js';
import { reconstruct, type DebateReplay } from './replay/reconstruct.js';
import { exportDebate, toJson } from './export/toJson.js';

const DEFAULT_DB = './debates.db';

export interface RunFlags {
  maxRounds?: string;
  maxRetries?: string;
  turnTimeoutMs?: string;
  maxTurnLength?: string;
  judge?: boolean;
  modelDebaterA?: string;
  modelDebaterB?: string;
  modelJudge?: string;
}

/**
 * Map the provided CLI flags into a RawConfig, leaving unset fields to the
 * config defaults. Numeric flags arrive as strings from the parser and are
 * coerced; --no-judge (judge === false) is the only way to set judge_enabled.
 */
export function flagsToRawConfig(f: RunFlags): RawConfig {
  const raw: RawConfig = {};
  if (f.maxRounds !== undefined) raw.max_rounds = Number(f.maxRounds);
  if (f.maxRetries !== undefined) raw.max_retries_per_turn = Number(f.maxRetries);
  if (f.turnTimeoutMs !== undefined) raw.turn_timeout_ms = Number(f.turnTimeoutMs);
  if (f.maxTurnLength !== undefined) raw.max_turn_length = Number(f.maxTurnLength);
  if (f.judge === false) raw.judge_enabled = false;

  const model: Partial<ModelConfig> = {};
  if (f.modelDebaterA !== undefined) model.debater_a = f.modelDebaterA;
  if (f.modelDebaterB !== undefined) model.debater_b = f.modelDebaterB;
  if (f.modelJudge !== undefined) model.judge = f.modelJudge;
  if (Object.keys(model).length > 0) raw.model = model;

  return raw;
}

function formatKpis(label: string, k: { clash: number; impact: number; framework_integrity: number }): string {
  const sum = k.clash + k.impact + k.framework_integrity;
  return `  ${label}: clash=${k.clash} impact=${k.impact} framework_integrity=${k.framework_integrity} (sum ${sum})`;
}

/** Render a replayed debate for a human reader: transcript, state, result. */
export function formatReplay(r: DebateReplay): string {
  const lines: string[] = [
    `debate ${r.debate_id} — ${r.topic} [${r.genre}]`,
    `state: ${r.state}`,
    '',
    '--- transcript ---',
    r.transcript.length > 0 ? r.transcript : '(no accepted turns)',
    '',
    '--- result ---',
  ];
  if (r.result.kind === 'rfd') {
    lines.push('RFD:');
    lines.push(formatKpis('debater_a', r.result.rfd.debater_a));
    lines.push(formatKpis('debater_b', r.result.rfd.debater_b));
    lines.push(`  rationale: ${r.result.rfd.rationale}`);
  } else if (r.result.kind === 'judge_failed') {
    lines.push(`judge evaluation failed (${r.result.error_kind}): ${r.result.error_message}`);
  } else {
    lines.push('no RFD (judge disabled or not reached)');
  }
  if (r.usage_summary) {
    lines.push('', `usage: ${r.usage_summary.llm_call_count} calls, ${r.usage_summary.total.input_tokens} in / ${r.usage_summary.total.output_tokens} out tokens`);
  }
  return lines.join('\n');
}

/** Open the store, reconstruct the debate, format it, and close. Read-only. */
export function runReplay(dbPath: string, id: string): string {
  const store = openStore(dbPath);
  try {
    return formatReplay(reconstruct(store.readStream(id)));
  } finally {
    store.close();
  }
}

/** Open the store, export the debate as JSON, and close. Read-only. */
export function runExport(dbPath: string, id: string): string {
  const store = openStore(dbPath);
  try {
    return toJson(exportDebate(store, id));
  } finally {
    store.close();
  }
}

/**
 * Run a real debate against PiLlm and persist it. This spends money and touches
 * the network — it is the one path no automated test exercises. Returns the id
 * and terminal state; the caller prints them.
 */
export async function runDebateCommand(
  opts: RunFlags & { topic: string; db?: string; genre?: string; personaA?: string; personaB?: string },
): Promise<{ debate_id: string; state: string }> {
  const dbPath = opts.db ?? DEFAULT_DB;
  const genre = opts.genre ?? 'philosophy';
  const config = validateConfig(flagsToRawConfig(opts));
  const judgeBody = readFileSync(fileURLToPath(new URL('../prompts/philosophy/judge.md', import.meta.url)), 'utf-8');
  const store = openStore(dbPath);
  try {
    const outcome = await runDebate({
      store,
      port: new PiLlm(),
      debateId: randomUUID(),
      topic: opts.topic,
      genre,
      config,
      personas: {
        debater_a: loadPersona(opts.personaA ?? 'socrates'),
        debater_b: loadPersona(opts.personaB ?? 'nietzsche'),
      },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: judgeBody },
    });
    return outcome;
  } finally {
    store.close();
  }
}

function buildCli() {
  const cli = cac('debate');

  cli
    .command('run', 'Run a real debate against PiLlm and persist it (spends money)')
    .option('--topic <topic>', 'The debate topic (required)')
    .option('--db <path>', 'SQLite file to persist to', { default: DEFAULT_DB })
    .option('--genre <genre>', 'Genre (selects the judge prompt set)', { default: 'philosophy' })
    .option('--persona-a <slug>', 'Debater A persona slug', { default: 'socrates' })
    .option('--persona-b <slug>', 'Debater B persona slug', { default: 'nietzsche' })
    .option('--max-rounds <n>', 'Override max_rounds')
    .option('--max-retries <n>', 'Override max_retries_per_turn')
    .option('--turn-timeout-ms <n>', 'Override turn_timeout_ms')
    .option('--max-turn-length <n>', 'Override max_turn_length')
    .option('--no-judge', 'Disable the judge (no RFD)')
    .option('--model-debater-a <m>', 'Override debater_a model')
    .option('--model-debater-b <m>', 'Override debater_b model')
    .option('--model-judge <m>', 'Override judge model')
    .action(async (opts: Record<string, unknown>) => {
      if (typeof opts.topic !== 'string' || opts.topic.length === 0) {
        console.error('error: --topic is required');
        process.exitCode = 1;
        return;
      }
      console.error('WARNING: `run` calls a real LLM and spends money.');
      const outcome = await runDebateCommand({
        topic: opts.topic,
        db: opts.db as string | undefined,
        genre: opts.genre as string | undefined,
        personaA: opts.personaA as string | undefined,
        personaB: opts.personaB as string | undefined,
        maxRounds: opts.maxRounds as string | undefined,
        maxRetries: opts.maxRetries as string | undefined,
        turnTimeoutMs: opts.turnTimeoutMs as string | undefined,
        maxTurnLength: opts.maxTurnLength as string | undefined,
        judge: opts.judge as boolean | undefined,
        modelDebaterA: opts.modelDebaterA as string | undefined,
        modelDebaterB: opts.modelDebaterB as string | undefined,
        modelJudge: opts.modelJudge as string | undefined,
      });
      console.log(`debate ${outcome.debate_id} — ${outcome.state}`);
      console.log(`replay it: npm run debate -- replay ${outcome.debate_id} --db ${opts.db as string}`);
    });

  cli
    .command('replay <id>', 'Reconstruct and print a stored debate')
    .option('--db <path>', 'SQLite file to read from', { default: DEFAULT_DB })
    .action((id: string, opts: Record<string, unknown>) => {
      console.log(runReplay(opts.db as string, id));
    });

  cli
    .command('export <id>', 'Print a stored debate as JSON')
    .option('--db <path>', 'SQLite file to read from', { default: DEFAULT_DB })
    .action((id: string, opts: Record<string, unknown>) => {
      console.log(runExport(opts.db as string, id));
    });

  cli.help();
  return cli;
}

// Parse only when run as a script, never on import (tests import the helpers).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cli = buildCli();
  try {
    cli.parse();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `mise exec -- npx vitest run tests/cli/cli.test.ts`
Expected: PASS — flagsToRawConfig (3) + formatReplay (2) + runReplay/runExport (2) = 7 tests. No network.

- [ ] **Step 7: Smoke the CLI help by hand (no debate)**

Run: `mise exec -- npm run debate -- --help`
Expected: cac prints usage listing `run`, `replay`, `export`. (Do NOT run `debate -- run`; it spends money.)

- [ ] **Step 8: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all tests pass; typecheck silent.

- [ ] **Step 9: Commit**

```bash
git add src/cli.ts tests/cli package.json package-lock.json
git commit -m "feat(cli): add the debate CLI — run, replay, export

A cac CLI wrapping runDebate. \`run\` opens a file-backed store, generates the
debate id, loads the two personas, validates the assembled config, and runs a
real PiLlm debate (the one money-spending, network-touching path, exercised by
no automated test). \`replay <id>\` and \`export <id>\` read the persisted stream
purely — reconstruct/toJson over readStream — and are tested against a store
seeded by a canned debate. flagsToRawConfig and formatReplay are pure and
unit-tested; parsing is behind a main-module guard so importing the helpers is
side-effect-free."
```

---

### Task 5: The acceptance-criteria suite

**Files:**
- Create: `tests/acceptance/_helpers.ts`, `tests/acceptance/criteria.test.ts`
- Test: the suite is the test.

**Interfaces:**
- Consumes: `openStore`, `SqliteStore`, `StoredEvent` (`@/store/sqlite.js`); `CannedLlm`, `CannedScript` (`@/llm/canned.js`); `runDebate`, `RunDebateParams` (`@/protocol/engine.js`); `validateConfig`, `ConfigValidationError` (`@/config/validate.js`); `RawConfig` (`@/config/defaults.js`); `validateEvent` (`@/events/validate.js`); `DebateEvent` (`@/events/types.js`); `EventType` (`@/events/enums.js`); `reconstruct` (`@/replay/reconstruct.js`); `exportDebate`, `toJson` (`@/export/toJson.js`); `buildJudgeContext` (`@/visibility/contexts.js`); `mkdtempSync`/`rmSync` (`node:fs`), `tmpdir` (`node:os`), `join` (`node:path`).
- Produces: no exported API — this suite pins the 11 acceptance criteria end to end. It CONSOLIDATES what `tests/protocol/*` and `tests/config/*` already exercise into an explicit acceptance-level check, and ADDS the gaps (#3 all-events-validate, #4 replay, #5 export).

**Design notes the implementer must preserve:**
- One `describe` per criterion, titled `#N`, so a reader maps each block to the design's list.
- #2 (real PiLlm) is a DOCUMENTED MANUAL step, not an automated network test: assert the smoke path is wired (`package.json` `smoke` script + `scripts/smoke.ts` present) and leave the actual run to `npm run smoke`.
- #4/#5 close and reopen a FILE-backed store to prove reconstruction/export come from persisted bytes, not in-memory run state.

- [ ] **Step 1: Write the shared helper**

`tests/acceptance/_helpers.ts`:

```typescript
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import type { PersonaSnapshot } from '@/events/types.js';

export const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
export const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'A engaged directly.' });

export interface RunResult {
  store: SqliteStore;
  port: CannedLlm;
  state: string;
  types: string[];
}

/** Run a debate against CannedLlm with a raw-config override; return store, port, and the event-type stream. Caller closes the store. */
export async function runWith(raw: RawConfig, script: CannedScript, store: SqliteStore = openStore(':memory:')): Promise<RunResult> {
  const port = new CannedLlm(script);
  const outcome = await runDebate({
    store, port, debateId: 'd1', topic: 'Is the examined life worth living?', genre: 'philosophy',
    config: validateConfig(raw),
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
  return { store, port, state: outcome.state, types: store.readStream('d1').map((e) => e.event_type) };
}
```

- [ ] **Step 2: Write the acceptance suite**

`tests/acceptance/criteria.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '@/store/sqlite.js';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { validateEvent } from '@/events/validate.js';
import type { DebateEvent } from '@/events/types.js';
import type { EventType } from '@/events/enums.js';
import { reconstruct } from '@/replay/reconstruct.js';
import { exportDebate, toJson } from '@/export/toJson.js';
import { buildJudgeContext } from '@/visibility/contexts.js';
import { deriveState } from '@/replay/reconstruct.js';
import { runWith, RFD } from './_helpers.js';

const HAPPY = { debater_a: [{ text: 'The examined life.' }], debater_b: [{ text: 'God is dead.' }], judge: [{ text: RFD }] };

describe('#1 deterministic end-to-end against CannedLlm, no network', () => {
  it('produces the same event stream and state on a repeat run', async () => {
    const a = await runWith({ max_rounds: 1 }, HAPPY);
    const b = await runWith({ max_rounds: 1 }, HAPPY);
    expect(a.state).toBe('completed');
    expect(a.types).toEqual(b.types);
    a.store.close();
    b.store.close();
  });
});

describe('#2 real PiLlm debate is a documented manual smoke step (not automated)', () => {
  it('the smoke path is wired: package.json smoke script and scripts/smoke.ts exist', () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf-8')) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.smoke).toBe('tsx scripts/smoke.ts');
    expect(existsSync(fileURLToPath(new URL('../../scripts/smoke.ts', import.meta.url)))).toBe(true);
  });
});

describe('#3 every persisted event validates against its TypeBox schema', () => {
  it('re-validates each stored payload', async () => {
    const { store } = await runWith({ max_rounds: 2 }, {
      debater_a: [{ text: 'A1' }, { text: 'A2' }], debater_b: [{ text: 'B1' }, { text: 'B2' }], judge: [{ text: RFD }],
    });
    for (const e of store.readStream('d1')) {
      const event: DebateEvent = { debate_id: e.debate_id, event_type: e.event_type as EventType, actor_type: e.actor_type as DebateEvent['actor_type'], actor_id: e.actor_id, payload: e.payload as never };
      expect(() => validateEvent(event)).not.toThrow();
    }
    store.close();
  });
});

describe('#4 replay reconstructs an identical transcript from persisted bytes', () => {
  it('reopens the file store and rebuilds the same transcript the judge saw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-acc-'));
    const dbPath = join(dir, 'debates.db');
    const { store } = await runWith({ max_rounds: 1 }, HAPPY, openStore(dbPath));
    const names = { debater_a: 'Socrates', debater_b: 'Nietzsche' };
    const liveTranscript = buildJudgeContext(store.readStream('d1'), names);
    store.close();

    const reopened = openStore(dbPath);
    const replay = reconstruct(reopened.readStream('d1'));
    expect(replay.transcript).toBe(liveTranscript);
    expect(replay.transcript).toBe('Socrates: The examined life.\n\nNietzsche: God is dead.');
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('#5 JSON export is stable and complete', () => {
  it('re-export is byte-identical and carries every event in order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-acc-'));
    const dbPath = join(dir, 'debates.db');
    const { store } = await runWith({ max_rounds: 1 }, HAPPY, openStore(dbPath));
    store.close();

    const reopened = openStore(dbPath);
    const first = toJson(exportDebate(reopened, 'd1'));
    const second = toJson(exportDebate(reopened, 'd1'));
    expect(first).toBe(second);
    const parsed = JSON.parse(first) as { event_count: number; events: { sequence_number: number }[] };
    expect(parsed.events).toHaveLength(parsed.event_count);
    expect(parsed.events.map((e) => e.sequence_number)).toEqual([...parsed.events.map((e) => e.sequence_number)].sort((a, b) => a - b));
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('#6 retry exhaustion aborts cleanly with state preserved', () => {
  it('aborts with debate_aborted last and the state persisted', async () => {
    const { store, state, types } = await runWith({ max_retries_per_turn: 2 }, {
      debater_a: [{ text: '' }, { text: '' }], debater_b: [{ text: 'unused' }], judge: [{ text: RFD }],
    });
    expect(state).toBe('aborted');
    expect(types.at(-1)).toBe('debate_aborted');
    expect(types).not.toContain('debate_completed');
    expect(store.readState('d1')).toBe('aborted');
    store.close();
  });
});

describe('#7 every config boundary completes or aborts cleanly (or is rejected at validation)', () => {
  it('rejects the zero boundaries at validation', () => {
    expect(() => validateConfig({ max_rounds: 0 })).toThrow(ConfigValidationError);
    expect(() => validateConfig({ max_retries_per_turn: 0 })).toThrow(ConfigValidationError);
  });

  it('reaches a clean terminal state at each runnable boundary', async () => {
    const terminal = new Set(['completed', 'aborted', 'failed']);

    const one = await runWith({ max_rounds: 1 }, HAPPY);
    expect(one.state).toBe('completed');
    one.store.close();

    const singleAttempt = await runWith({ max_retries_per_turn: 1 }, {
      debater_a: [{ text: '' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }],
    });
    expect(singleAttempt.state).toBe('aborted');
    singleAttempt.store.close();

    const timedOut = await runWith({ turn_timeout_ms: 1, max_retries_per_turn: 1 }, {
      debater_a: [{ text: 'slow', delayMs: 40 }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }],
    });
    expect(terminal.has(timedOut.state)).toBe(true);
    expect(timedOut.store.readState('d1')).toBe(timedOut.state);
    timedOut.store.close();

    const overLength = await runWith({ max_turn_length: 1, max_retries_per_turn: 1 }, {
      debater_a: [{ text: 'too long' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }],
    });
    expect(terminal.has(overLength.state)).toBe(true);
    overLength.store.close();

    const noJudge = await runWith({ judge_enabled: false }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    expect(noJudge.state).toBe('completed');
    noJudge.store.close();
  });
});

describe('#8 judge_enabled true records an RFD with KPI scores for both debaters', () => {
  it('records final_result_recorded with both debaters scored', async () => {
    const { store, types } = await runWith({ judge_enabled: true }, HAPPY);
    expect(types).toContain('final_result_recorded');
    const replay = reconstruct(store.readStream('d1'));
    expect(replay.result.kind).toBe('rfd');
    if (replay.result.kind === 'rfd') {
      expect(replay.result.rfd.debater_a.clash).toBeGreaterThanOrEqual(1);
      expect(replay.result.rfd.debater_b.framework_integrity).toBeGreaterThanOrEqual(1);
    }
    store.close();
  });
});

describe('#9 judge_enabled false completes with no RFD and no judge invocation', () => {
  it('never records an RFD and never calls the judge', async () => {
    const { store, port, state, types } = await runWith({ judge_enabled: false }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    expect(state).toBe('completed');
    expect(types).not.toContain('final_result_recorded');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
    store.close();
  });
});

describe('#10 debaters never receive rejected attempts, judge reasoning, or internal state', () => {
  it('a rejected attempt and the RFD never appear in any debater prompt', async () => {
    const { store, port } = await runWith({ max_retries_per_turn: 2 }, {
      debater_a: [{ text: '' }, { text: 'Socrates real turn' }], debater_b: [{ text: 'Nietzsche turn' }], judge: [{ text: RFD }],
    });
    for (const call of port.calls.filter((c) => c.role === 'debater_a' || c.role === 'debater_b')) {
      expect(call.prompt).not.toContain('empty_output');
      expect(call.prompt).not.toContain('rejected');
      expect(call.prompt).not.toContain('framework_integrity');
      expect(call.prompt).not.toContain('rationale');
    }
    const bCall = port.calls.find((c) => c.role === 'debater_b');
    expect(bCall?.prompt).toContain('Socrates real turn');
    store.close();
  });
});

describe('#11 unparseable/invalid judge JSON yields judge_evaluation_failed then debate_completed', () => {
  it('parse error: non-JSON judge output', async () => {
    const { store, state, types } = await runWith({ max_rounds: 1 }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'both were splendid' }] });
    expect(state).toBe('completed');
    expect(types).toContain('judge_evaluation_failed');
    expect(types).not.toContain('final_result_recorded');
    expect(types.at(-1)).toBe('debate_completed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('parse_error');
    store.close();
  });

  it('validation error: JSON that is not a valid RFD', async () => {
    const bad = JSON.stringify({ debater_a: { clash: 9, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'x' });
    const { store, state } = await runWith({ max_rounds: 1 }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: bad }] });
    expect(state).toBe('completed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('validation_error');
    store.close();
  });
});

describe('event-sourcing invariant used by the gate', () => {
  it('deriveState(readStream) equals readState for a completed debate', async () => {
    const { store } = await runWith({ max_rounds: 1 }, HAPPY);
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));
    store.close();
  });
});
```

- [ ] **Step 3: Run the acceptance suite**

Run: `mise exec -- npx vitest run tests/acceptance/`
Expected: PASS — #1 (1) + #2 (1) + #3 (1) + #4 (1) + #5 (1) + #6 (1) + #7 (2) + #8 (1) + #9 (1) + #10 (1) + #11 (2) + invariant (1) = 14 tests.

- [ ] **Step 4: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all tests pass; typecheck silent.

- [ ] **Step 5: Commit**

```bash
git add tests/acceptance
git commit -m "test(acceptance): pin all 11 design acceptance criteria end to end

One describe per criterion (#1..#11), consolidating what the protocol and config
suites already exercise into an explicit acceptance layer and adding the gaps:
#3 re-validates every persisted event, #4 reopens a file store and rebuilds the
exact transcript the judge saw, #5 proves export is byte-stable and complete. #2
(real PiLlm) is pinned as a documented manual smoke step, not an automated
network test. A closing check asserts deriveState(readStream) == readState, the
event-sourcing invariant the gate leans on."
```

---

### Task 6: The four docs and the open-items file

**Files:**
- Create: `SPEC.md`, `CLAUDE.md`, `docs/ISSUES.md`
- Modify: `README.md` (rewrite)
- Test: `tests/docs/spec.test.ts` (SPEC ≤200-line cap)

**Interfaces:**
- Consumes: nothing at runtime. `tests/docs/spec.test.ts` reads `SPEC.md` and asserts the line cap.
- Produces: the documentation set the design's §Documentation names — `SPEC.md` (≤200 lines), `README.md`, `CLAUDE.md`, generated `SCHEMA.md` (Task 3), and `docs/ISSUES.md` (open items only).

**Design notes the implementer must preserve:**
- `SPEC.md` is CAPPED at ~200 lines — a hard constraint. The meta-test enforces ≤200. Keep it the contract, not a tutorial.
- Do NOT create `KNOWN-GAPS.md`, `NEXT-STEPS.md`, dated `OPEN-ITEMS-*.md`, or `PLAN-*.md`.
- `docs/ISSUES.md` holds OPEN items only; seed it with the three tracked loose ends verbatim from this plan's brief.

- [ ] **Step 1: Write SPEC.md (the contract, ≤200 lines)**

`SPEC.md`:

```markdown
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
  silently; renders one RFD at the end. There is no moderator LLM in the core.
- **LLM port** (`src/llm/`) — `LlmPort.complete(req)`. `PiLlm` (real) and
  `CannedLlm` (fixtures). `usage` is token counts only; no cost field.
- **Event store** (`src/store/`) — SQLite, transaction-only writes, sequence
  assigned inside the transaction.
- **Replay / export** (`src/replay/`, `src/export/`) — read-only reconstructions.
- **CLI** (`src/cli.ts`) — `run` (real), `replay <id>`, `export <id>`.

## 3. Personas and genre

Personas are Markdown (YAML-ish frontmatter + body) in `personas/`, read at
runtime and snapshotted into `debate_started`. Frontmatter fields: `slug`,
`version`, `name`, `genre`, `context`, `principles`. `genre` selects the prompt
set `prompts/<genre>/judge.md`. The core ships `philosophy` with Socrates and
Nietzsche, and `judge.md` only.

## 4. Config

Every field is one the core loop reads; a field without a proven runtime effect
at every boundary is a bug (enforced by the config meta-test).

| Field | Meaning | Boundary |
|---|---|---|
| `max_rounds` | rounds to run | integer ≥ 1 (0 rejected) |
| `max_retries_per_turn` | max attempts per turn | integer ≥ 1 (0 rejected) |
| `turn_timeout_ms` | per-turn deadline | integer ≥ 1 |
| `max_turn_length` | max accepted turn chars | integer ≥ 1 |
| `judge_enabled` | render an RFD or not | boolean |
| `model.{debater_a,debater_b,judge}` | per-role model id | non-empty `provider/model` |

Absent fields fall to `CONFIG_DEFAULTS`. Unknown top-level keys and unknown model
roles are rejected loudly.

## 5. Visibility

Debaters and the judge see exactly the accepted-turn transcript, labeled by
speaker name, and nothing else. Rejected attempts, the judge's RFD, and all
internal state are excluded by construction (`buildDebaterContext` /
`buildJudgeContext` read only `turn_accepted`). This is a hard rule.

## 6. Protocol

State machine: `pending → running → { completed | failed | aborted }`. Terminal
states are terminal. Per round: `round_started`, then each debater turn, then
`round_completed`. A turn retries up to `max_retries_per_turn`; each failed
attempt is a `turn_rejected` with a typed `rejection_reason_code`
(`empty_output` | `length_exceeded` | `timeout`). If a turn exhausts its
attempts, the debate emits `debate_aborted` (state preserved) and stops. After
the rounds, if `judge_enabled`, the judge makes one call; a parseable valid RFD
is `final_result_recorded`, and an unparseable or invalid one is
`judge_evaluation_failed` (typed `error_kind`) — either way the debate then
emits `debate_completed`.

## 7. Events

`debate_started`, `round_started`, `turn_accepted`, `turn_rejected`,
`round_completed`, `final_result_recorded`, `judge_evaluation_failed`,
`debate_completed`, `debate_failed`, `debate_aborted`. Each has a TypeBox schema
(`src/events/schemas/`); payload types derive from the schemas via `Static<>`.
`validateEvent` dispatches on `event_type` and validates the payload; an invalid
event never reaches the store. `final_result_recorded` and
`judge_evaluation_failed` are `running → running` data events; only
`debate_started` and the three terminal events move the lifecycle. See
`SCHEMA.md` (generated) for payload shapes.

## 8. Storage

SQLite (better-sqlite3). `transact(fn)` is the only way to write; `appendEvent`
and `setState` demand a transaction handle, so a non-atomic write is
unrepresentable. `appendEvent` takes a branded `ValidatedEvent` and asserts
registry membership at the boundary, so an unvalidated payload cannot be
persisted. `sequence_number` is assigned inside the transaction (one writer, no
gaps). CHECK constraints are generated from the enum unions. A `PRAGMA
user_version` fingerprint rejects a database created against a different schema.

## 9. Scoring

Three KPIs per debater — Clash, Impact, Framework Integrity — each an integer
1–5, summed unweighted. The RFD carries both debaters' KPIs and a rationale.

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

## 11. Out of scope (post-gate, separate decisions)

Moderator LLM, observability, cost/pricing, redaction, retention, resumption,
stats/rollups, extension flags, a second genre, multi-judge, streaming UI. None
are precluded; none are built.
```

- [ ] **Step 2: Write the SPEC line-cap meta-test**

`tests/docs/spec.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('SPEC.md', () => {
  it('stays within the ~200-line cap the design mandates', () => {
    const spec = readFileSync(fileURLToPath(new URL('../../SPEC.md', import.meta.url)), 'utf-8');
    const lines = spec.split('\n').length;
    expect(lines).toBeLessThanOrEqual(200);
  });
});
```

- [ ] **Step 3: Verify the cap holds**

Run: `mise exec -- npx vitest run tests/docs/spec.test.ts`
Expected: PASS — 1 test. If it fails, tighten `SPEC.md` (it is a hard cap, not a target).

- [ ] **Step 4: Rewrite README.md**

`README.md`:

```markdown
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

Node 20–22 (`mise.toml` pins 22.22.3). `better-sqlite3` is a native module with
no prebuilt binary for Node 23+, and its source compile fails against those V8
headers. Run `mise install` if you use mise, or ensure `node --version` reports
20.x–22.x before `npm install`. Prefix commands with `mise exec --` if your
shell default is a newer Node.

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
- `src/store/` — SQLite store, transaction-only writes.
- `src/protocol/` — the engine (the moderator), state machine, limits.
- `src/roles/` — pure debater/judge prompt builders.
- `src/llm/` — the LLM port, `PiLlm` (real), `CannedLlm` (tests).
- `src/personas/`, `src/visibility/`, `src/replay/`, `src/export/`, `src/cli.ts`.
```

- [ ] **Step 5: Write CLAUDE.md**

`CLAUDE.md`:

```markdown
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
- No cost field anywhere. No module named `orchestrator`.

## Scope (post-gate, NOT in the core)

Moderator LLM, observability, cost/pricing, redaction, retention, resumption,
stats/rollups, extension flags, a second genre, multi-judge, streaming UI. Do
not add any of these without an explicit decision.

## Stack and commands

TypeScript / Node 22 (pinned 22.22.3; prefix commands with `mise exec --`),
better-sqlite3, @sinclair/typebox, @earendil-works/pi-ai, cac. ESM — relative
imports carry `.js`.

```bash
mise exec -- npm run test:run                    # full suite, no network
mise exec -- npx tsc --noEmit --pretty false     # typecheck (vitest does not)
mise exec -- npm run gen:schema                   # regenerate SCHEMA.md
mise exec -- npm run smoke                        # real-LLM smoke (spends money)
```
```

- [ ] **Step 6: Seed docs/ISSUES.md**

`docs/ISSUES.md`:

```markdown
# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

## Post-gate / out of core scope

- **Uncaught provider throw leaves a debate `running` with no terminal event.**
  A real network error from a debater or judge call propagates out of
  `runDebate` without a `debate_failed`/`debate_aborted` event, so the debate is
  stuck `running`. Design-intended for the core; resolved by post-gate debate
  resumption (append-only recovery), which is explicitly out of core scope.

## Test hygiene

- **`tests/config/_runtime.ts` `runWith` does not `store.close()` the `:memory:`
  handle** in four config runtime tests. A `try/finally` in the helper closes all
  four at once. Non-blocking (the process exit reclaims the handles).

## Cosmetic

- `roles/judge.ts` `first.path || '/'` is dead-defensive (a TypeBox error path is
  never empty here).
- `llm/pi.ts` calls `getDefaultModels()` twice per default-dependency assignment;
  it is memoized, so this is harmless.
- Several config runtime tests assert the mechanism but not the final terminal
  state; the terminal state is covered in aggregate by the acceptance suite.
```

- [ ] **Step 7: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all tests pass (including the SPEC cap and SCHEMA drift meta-tests); typecheck silent.

- [ ] **Step 8: Commit**

```bash
git add SPEC.md README.md CLAUDE.md docs/ISSUES.md tests/docs/spec.test.ts
git commit -m "docs: add SPEC, README, CLAUDE, and open-items ISSUES

SPEC.md is the contract (meta-test enforces the ~200-line cap); README orients a
newcomer to install/test/run/replay/export/smoke; CLAUDE.md is the project
instruction set (architecture, conventions, post-gate scope boundaries).
docs/ISSUES.md holds open items only, seeded with the three tracked loose ends
from the Part 3 gate review — a resolved item is deleted, not annotated. With the
generated SCHEMA.md this is the design's four-file documentation set."
```

---

## The gate — blocking four-lens adversarial review

Run AFTER Tasks 1–6 are merged and every acceptance criterion passes. This is the
terminal deliverable the whole build order points at (design §"The gate"). It is
NOT a code task; it is an orchestrated review. Dispatch four independent agents,
each prompted to REFUTE, each over the finished core:

1. **Config theater** — does every config field have a proven runtime effect at
   every boundary? Refute: find a field (or a boundary) whose behavior no test
   actually observes. Start from `tests/config/*` and the meta-test.
2. **Event-sourcing invariants** — can any path diverge state from the event
   stream? Any non-atomic write? Any unvalidated payload reaching the store?
   Refute: find a write outside `transact`, an `appendEvent` that skips
   `validateEvent`, or a `deriveState(readStream) !== readState` case.
3. **Protocol state machine** — is any transition the machine forbids reachable?
   Any terminal state that isn't terminal? Refute: find an append after a
   terminal event, or a lifecycle event from the wrong state that
   `assertLegalTransition` misses.
4. **Visibility** — can a debater's context ever contain a rejected attempt, the
   judge's reasoning, or internal state? Refute: find an input path to a debater
   or judge prompt that includes anything other than accepted turns.

Findings are BLOCKING. Fix each before the core is called done, then re-run the
full suite + typecheck and merge. Record any surviving open item in
`docs/ISSUES.md` (open items only); delete it when fixed.

---

## Self-Review

**Spec coverage (build-order steps 6–8 + documentation + acceptance + gate):**
- Build-order step 6 (replay + export) → Tasks 1–2. Step 7 (acceptance criteria pass) → Task 5, pinning all 11 explicitly. Step 8 (the gate) → the gate section, run after merge.
- Design §Documentation (SPEC ≤200 / README / CLAUDE / generated-or-absent SCHEMA) → Tasks 3 and 6; SCHEMA is generated by script per the user's decision, with a drift meta-test. §9 deviation (`docs/ISSUES.md`, open items only) → Task 6, seeded with the three tracked loose ends.
- Acceptance criteria: #1 (Task 5 #1), #2 (Task 5 #2, documented manual smoke — not automated), #3 (Task 5 #3, re-validate every stored event — a gap the earlier suites did not cover), #4 (Tasks 1 + 5 #4, file round-trip), #5 (Tasks 2 + 5 #5, byte-stable + complete), #6 (Task 5 #6), #7 (Task 5 #7, boundaries), #8 (Task 5 #8), #9 (Task 5 #9), #10 (Task 5 #10), #11 (Task 5 #11).
- Decisions honored: CLI parsing via `cac` (Task 4); file DB default `./debates.db` + `--db` (Task 4); SCHEMA.md generated by a script + drift meta-test (Task 3).

**Placeholder scan:** no TBD/TODO; every code step carries complete code. No "similar to Task N" — the acceptance suite and CLI repeat the persona/config literals they need rather than referencing another task.

**Type consistency:** `reconstruct`/`deriveState`/`DebateReplay` (Task 1) are consumed unchanged by export (`deriveState`, Task 2), the CLI (`reconstruct`, `DebateReplay`, `formatReplay`, Task 4), and the acceptance suite (Task 5). `exportDebate`/`toJson`/`DebateExport` (Task 2) are consumed by the CLI and Task 5. `flagsToRawConfig`/`runReplay`/`runExport` (Task 4) match their test call sites. `UsageSummary` is `DebateCompletedPayload['usage_summary']` in both replay and its consumers. `StoredEvent`'s exact shape (`event_type: string`, `payload: unknown`, `created_at: string`) is respected everywhere it is read. `RunFlags` fields map one-to-one to the cac option camelCase names (`--max-rounds` → `maxRounds`, `--no-judge` → `judge`, `--model-debater-a` → `modelDebaterA`).

**Known seams honored:** read-side modules never open a transaction. `mise exec --` prefixes every command. `.js` on every relative import. `noUncheckedIndexedAccess` guarded (`?? ''`, optional chaining, `.at()` with `?`, `process.argv[1] && …`). No cost field; no `orchestrator`; no moderator LLM; redacted export deferred (plain JSON only). The SCHEMA generator and the CLI both guard their side effects behind a main-module check so imports stay pure.

**Test-count expectations (for the executing skill's pre-flight):** Task 1 = 10, Task 2 = 5, Task 3 = 2, Task 4 = 7, Task 5 = 14, Task 6 = 1. Net new = 39, taking the suite from 205 to 244. (Numbers are the plan's expectation; the executor confirms actual counts.)
```