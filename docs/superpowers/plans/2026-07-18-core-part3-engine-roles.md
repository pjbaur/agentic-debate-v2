# agentic-debate-v2 Core — Part 3: Engine, Roles, and PiLlm Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire the deterministic units from Parts 1–2 into a running debate — pure role prompt builders, a turn loop with retry/timeout/length enforcement, judge evaluation, all driven end-to-end against `CannedLlm` — then add the real `PiLlm` adapter behind a smoke script.

**Architecture:** A deterministic protocol engine in plain TypeScript owns the debate: it is the moderator. It threads the debate state explicitly, calls the injected `LlmPort` for each debater turn and the final judge evaluation, resolves every LLM call *before* opening a (synchronous) store transaction, and consults the state machine before every append. Roles are pure functions (build a `CompletionRequest`, parse the judge's JSON) that never touch the store or the port. The whole engine runs deterministically against `CannedLlm`; `PiLlm` is a thin, injection-testable adapter used only by an explicit `npm run smoke`.

**Tech Stack:** TypeScript 5.8 (ESM, `"type": "module"`), Node 22 (pinned 22.22.3), @sinclair/typebox, better-sqlite3, @earendil-works/pi-ai (Task 6 only), vitest, tsx.

**Source design:** `docs/superpowers/specs/2026-07-16-agentic-debate-v2-design.md` (approved 2026-07-16). Parts 1 and 2 are merged to `main`.

## Global Constraints

- Node 20-22 (pinned 22.22.3 in `mise.toml`); the machine default Node 26 fails to load `better-sqlite3`. Prefix EVERY `npm`/`npx`/`tsc`/`vitest`/`tsx` command with `mise exec --`.
- `"type": "module"` — all relative imports carry the `.js` extension, including in TypeScript source.
- `tsc --noEmit --pretty false` is part of every task's verification (vitest does not typecheck).
- Scope is core only. Do NOT build: observability, pricing/cost, redaction, retention, resumption, stats, rollups, extension flags, a second genre, or a **moderator LLM** (the engine is the moderator; there is no moderator model call and no `roles/moderator.ts`). No module may be named `orchestrator`. No cost field anywhere.
- `protocol/` imports `llm/port.js` (the interface), never `llm/pi.js`. The port is injected. `roles/` never touches `store/` and never imports a concrete port.
- Resolve every `LlmPort.complete` (async) BEFORE opening a store transaction — `SqliteStore.transact` is synchronous and its callback must stay synchronous.
- Call `assertLegalTransition(currentState, eventType)` before every append — the store enforces payload validation, not lifecycle legality.
- Actor mapping is fixed: lifecycle/round events are `actor_type: 'engine'`, `actor_id: null`; `turn_accepted`/`turn_rejected` are `actor_type: 'debater'`, `actor_id: <role_key>`; `final_result_recorded`/`judge_evaluation_failed` are `actor_type: 'judge'`, `actor_id: 'judge'`.
- `rejection_reason_code` is the typed enum (`empty_output` | `length_exceeded` | `timeout`), never a string match on an error message.
- Conventional Commits. Commit at the end of every task. Working directory `the repo root`, on a branch `core-part3` created from `main`.

## Part 1/2 interfaces this plan consumes (verified against source)

- `@/events/enums.js`: `DEBATER_ROLE_KEYS` (`['debater_a','debater_b']`), types `DebaterRoleKey`, `RoleKey`, `DebateState`, `RejectionReasonCode`, `JudgeErrorKind`, `EventType`.
- `@/events/types.js`: `DebateEvent<E>`, `PayloadFor<E>`, `ConfigSnapshot`, `PersonaSnapshot`, `Rfd`, `DebateCompletedPayload` (its `usage_summary` shape is `{ total: {input_tokens,output_tokens}, by_role: {debater_a,debater_b,judge}, llm_call_count } `).
- `@/events/schemas/common.js`: `RfdSchema`.
- `@/events/validate.js`: `validateEvent(event) → ValidatedEvent` (registers in a WeakSet; must be called, not bypassed).
- `@/store/sqlite.js`: `SqliteStore`, `openStore(path)`, `StoredEvent`; methods `transact(fn)`, `createDebate(tx,id,state)`, `appendEvent(tx,validated) → number`, `setState(tx,id,state)`, `readStream(id) → StoredEvent[]`, `readState(id)`.
- `@/protocol/machine.js`: `assertLegalTransition(current,eventType)`, `targetState(eventType)`, `changesState(eventType)`, `isTerminal(state)`.
- `@/llm/port.js`: `LlmPort`, `CompletionRequest` (`{role,model,system,prompt}`), `CompletionResult` (`{text, usage:{input_tokens,output_tokens}}`).
- `@/llm/canned.js`: `CannedLlm` (`new CannedLlm({ debater_a:[{text,usage?,delayMs?}], ... })`, `.calls`), `CannedExhaustedError`.
- `@/personas/loader.js`: `loadPersona(slug, dir?) → PersonaSnapshot`.
- `@/visibility/contexts.js`: `buildDebaterContext(events, names)`, `buildJudgeContext(events, names)` where `names` is `Record<DebaterRoleKey,string>`.
- `@/config/validate.js`: `validateConfig(raw) → ConfigSnapshot`.

## File Structure

| File | Responsibility |
|---|---|
| `src/roles/debater.ts` | `buildDebaterRequest(params) → CompletionRequest` (pure) |
| `src/roles/judge.ts` | `buildJudgeRequest(params) → CompletionRequest`, `parseJudgeResponse(text) → JudgeResult` (pure) |
| `prompts/philosophy/judge.md` | The judge system prompt (data) |
| `src/protocol/limits.ts` | `runWithDeadline`, `classifyTurn`, `TurnTimeoutError` |
| `src/protocol/usage.ts` | `UsageTracker`, `UsageSummary` |
| `src/protocol/persist.ts` | `persistStart`, `persistEvent` (assertLegal → validate → transact) |
| `src/protocol/engine.ts` | `runDebate(params) → DebateOutcome` — the turn loop and lifecycle |
| `src/llm/pi.ts` | `PiLlm implements LlmPort`, `parseModelId` (Task 6) |
| `scripts/smoke.ts` | Real-LLM smoke debate behind `npm run smoke` (Task 6) |
| `tests/roles/`, `tests/protocol/`, `tests/llm/pi.test.ts` | Unit + integration tests |

Part 4 (replay, export, CLI, docs, acceptance suite, review gate) is a separate plan. Do NOT start it here.

---

### Task 1: Role prompt builders and the judge parser

**Files:**
- Create: `src/roles/debater.ts`, `src/roles/judge.ts`, `prompts/philosophy/judge.md`
- Test: `tests/roles/debater.test.ts`, `tests/roles/judge.test.ts`

**Interfaces:**
- Consumes: `DebaterRoleKey`, `JudgeErrorKind` from `@/events/enums.js`; `PersonaSnapshot`, `Rfd` from `@/events/types.js`; `RfdSchema` from `@/events/schemas/common.js`; `CompletionRequest` from `@/llm/port.js`.
- Produces:
  - `buildDebaterRequest(params: DebaterTurnParams): CompletionRequest`; `DebaterTurnParams` = `{ persona: PersonaSnapshot; roleKey: DebaterRoleKey; topic: string; transcript: string; model: string }`.
  - `buildJudgeRequest(params: JudgeParams): CompletionRequest`; `JudgeParams` = `{ judgeSystem: string; topic: string; transcript: string; model: string }`.
  - `parseJudgeResponse(text: string): JudgeResult`; `JudgeResult` = `{ ok: true; rfd: Rfd } | { ok: false; error_kind: JudgeErrorKind; error_message: string }`.

- [ ] **Step 1: Write the failing tests**

`tests/roles/debater.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { buildDebaterRequest } from '@/roles/debater.js';
import type { PersonaSnapshot } from '@/events/types.js';

const PERSONA: PersonaSnapshot = {
  slug: 'socrates',
  version: 'socrates_v2',
  name: 'Socrates',
  genre: 'philosophy',
  context: 'Athens',
  principles: ['The examined life'],
  prompt: 'You are Socrates.',
};

describe('buildDebaterRequest', () => {
  it('uses the persona prompt as the system message', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm' });
    expect(req.system).toBe('You are Socrates.');
    expect(req.role).toBe('debater_a');
    expect(req.model).toBe('m');
  });

  it('includes the topic in the prompt', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'Is virtue knowledge?', transcript: '', model: 'm' });
    expect(req.prompt).toContain('Is virtue knowledge?');
  });

  it('asks the opener to speak first when the transcript is empty', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm' });
    expect(req.prompt.toLowerCase()).toContain('first');
    expect(req.prompt).not.toContain('The debate so far');
  });

  it('includes the prior transcript when one exists', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_b', topic: 'T', transcript: 'Socrates: An opening.', model: 'm' });
    expect(req.prompt).toContain('Socrates: An opening.');
    expect(req.prompt).toContain('The debate so far');
  });
});
```

`tests/roles/judge.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { buildJudgeRequest, parseJudgeResponse } from '@/roles/judge.js';

const VALID_RFD = {
  debater_a: { clash: 4, impact: 3, framework_integrity: 5 },
  debater_b: { clash: 3, impact: 4, framework_integrity: 2 },
  rationale: 'A engaged the framework directly.',
};

describe('buildJudgeRequest', () => {
  it('uses the judge system prompt and asks for JSON with the three KPIs', () => {
    const req = buildJudgeRequest({ judgeSystem: 'You are the judge.', topic: 'T', transcript: 'Socrates: X', model: 'm' });
    expect(req.system).toBe('You are the judge.');
    expect(req.role).toBe('judge');
    expect(req.prompt).toContain('Socrates: X');
    expect(req.prompt.toLowerCase()).toContain('clash');
    expect(req.prompt.toLowerCase()).toContain('impact');
    expect(req.prompt.toLowerCase()).toContain('framework_integrity');
    expect(req.prompt).toContain('JSON');
  });
});

describe('parseJudgeResponse', () => {
  it('accepts a well-formed RFD', () => {
    const result = parseJudgeResponse(JSON.stringify(VALID_RFD));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rfd.debater_a.clash).toBe(4);
  });

  it('strips a ```json code fence before parsing', () => {
    const fenced = '```json\n' + JSON.stringify(VALID_RFD) + '\n```';
    expect(parseJudgeResponse(fenced).ok).toBe(true);
  });

  it('returns a parse_error for non-JSON', () => {
    const result = parseJudgeResponse('the debaters were both good');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_kind).toBe('parse_error');
  });

  it('returns a validation_error for JSON that is not a valid RFD', () => {
    const result = parseJudgeResponse(JSON.stringify({ debater_a: { clash: 9, impact: 3, framework_integrity: 5 }, debater_b: VALID_RFD.debater_b, rationale: 'x' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_kind).toBe('validation_error');
  });

  it('returns a validation_error for a missing debater', () => {
    const result = parseJudgeResponse(JSON.stringify({ debater_a: VALID_RFD.debater_a, rationale: 'x' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_kind).toBe('validation_error');
  });

  it('carries a non-empty error message on failure', () => {
    const result = parseJudgeResponse('{not json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_message.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `mise exec -- npx vitest run tests/roles/`
Expected: FAIL — cannot resolve `@/roles/debater.js`.

- [ ] **Step 3: Write the debater builder**

`src/roles/debater.ts`:

```typescript
import type { DebaterRoleKey } from '../events/enums.js';
import type { PersonaSnapshot } from '../events/types.js';
import type { CompletionRequest } from '../llm/port.js';

export interface DebaterTurnParams {
  persona: PersonaSnapshot;
  roleKey: DebaterRoleKey;
  topic: string;
  /** The visible transcript (accepted turns only); empty for the first turn. */
  transcript: string;
  model: string;
}

/**
 * Build the completion request for one debater turn. Pure: it neither calls the
 * port nor touches the store. The persona's prompt is the system message; the
 * user prompt carries the topic and the transcript so far. Debaters receive the
 * full accepted transcript as context, which is what the design's "no sessions"
 * decision replaces the predecessor's session state with.
 */
export function buildDebaterRequest(params: DebaterTurnParams): CompletionRequest {
  const { persona, roleKey, topic, transcript, model } = params;
  const opening = transcript.length === 0;
  const prompt = [
    `The debate topic is: ${topic}`,
    opening
      ? 'You speak first. Open the debate with your position.'
      : `The debate so far:\n\n${transcript}\n\nRespond with your next turn.`,
    'Speak in your own voice. Do not narrate stage directions or label your own name.',
  ].join('\n\n');
  return { role: roleKey, model, system: persona.prompt, prompt };
}
```

- [ ] **Step 4: Write the judge builder and parser**

`src/roles/judge.ts`:

```typescript
import { Value } from '@sinclair/typebox/value';
import type { JudgeErrorKind } from '../events/enums.js';
import { RfdSchema } from '../events/schemas/common.js';
import type { Rfd } from '../events/types.js';
import type { CompletionRequest } from '../llm/port.js';

export interface JudgeParams {
  /** The judge system prompt (prompts/philosophy/judge.md body). */
  judgeSystem: string;
  topic: string;
  transcript: string;
  model: string;
}

export function buildJudgeRequest(params: JudgeParams): CompletionRequest {
  const { judgeSystem, topic, transcript, model } = params;
  const prompt = [
    `Topic: ${topic}`,
    `Transcript:\n\n${transcript}`,
    'Score each debater on three KPIs — clash, impact, framework_integrity — each an integer from 1 to 5.',
    'Respond with ONLY a JSON object, no prose and no code fence, of exactly this shape:',
    '{"debater_a":{"clash":N,"impact":N,"framework_integrity":N},"debater_b":{"clash":N,"impact":N,"framework_integrity":N},"rationale":"..."}',
  ].join('\n\n');
  return { role: 'judge', model, system: judgeSystem, prompt };
}

export type JudgeResult =
  | { ok: true; rfd: Rfd }
  | { ok: false; error_kind: JudgeErrorKind; error_message: string };

/**
 * Strip a single surrounding Markdown code fence, if present. Models commonly
 * wrap JSON in ```json ... ```; genuine prose still fails JSON.parse below and
 * becomes a parse_error.
 */
function stripFence(text: string): string {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\n([\s\S]*?)\n```$/.exec(trimmed);
  return fence ? fence[1] : trimmed;
}

/**
 * Parse the judge's response into an RFD or a typed failure. The judge gets one
 * attempt; a parse failure or a schema-validation failure both surface as a
 * JudgeResult the engine turns into a judge_evaluation_failed event — never a
 * failed debate (design acceptance #11).
 */
export function parseJudgeResponse(text: string): JudgeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(text));
  } catch (error) {
    return { ok: false, error_kind: 'parse_error', error_message: (error as Error).message };
  }
  if (!Value.Check(RfdSchema, parsed)) {
    const first = [...Value.Errors(RfdSchema, parsed)][0];
    const message = first ? `${first.path || '/'} ${first.message}` : 'RFD failed schema validation';
    return { ok: false, error_kind: 'validation_error', error_message: message };
  }
  return { ok: true, rfd: parsed as Rfd };
}
```

- [ ] **Step 5: Write the judge system prompt**

`prompts/philosophy/judge.md`:

```markdown
You are a blind, impartial judge of a philosophy debate between two thinkers.

You observed the debate silently and now render one final evaluation. You did
not participate and you do not know which debater is "supposed" to win. Judge
only what was argued in the transcript you are given.

Score each debater on three KPIs, each an integer from 1 to 5:

- **Clash**: Did the debater engage the other's actual arguments, or talk past
  them? Direct rebuttal and joined issues score high; ships passing in the night
  score low.
- **Impact**: How significant and well-supported were the debater's claims? Weighty,
  substantiated points score high; unsupported assertion scores low.
- **Framework Integrity**: Did the debater argue consistently from a coherent
  philosophical framework, or contradict their own stated commitments? Internal
  consistency scores high.

Do not weight the KPIs; they are summed unweighted. Provide a brief rationale
explaining the scores. Respond with only the JSON object the instructions
request — no preamble, no code fence.
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `mise exec -- npx vitest run tests/roles/`
Expected: PASS — debater (4) + judge (7) = 11 tests.

- [ ] **Step 7: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 8: Commit**

```bash
git add src/roles tests/roles prompts/philosophy/judge.md
git commit -m "feat(roles): add pure debater/judge prompt builders and judge parser

Roles are pure functions: build a CompletionRequest, parse the judge's JSON.
They never touch the store or the port, so the engine owns the port call and the
limits. parseJudgeResponse returns a typed parse_error/validation_error rather
than throwing, which is what lets the engine emit judge_evaluation_failed and
still complete the debate. Adds the philosophy judge system prompt."
```

---

### Task 2: Turn limits — deadline race and classification

**Files:**
- Create: `src/protocol/limits.ts`
- Test: `tests/protocol/limits.test.ts`

**Interfaces:**
- Consumes: `RejectionReasonCode` from `@/events/enums.js`.
- Produces:
  - `TurnTimeoutError` (carries `timeoutMs`)
  - `runWithDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T>` — rejects with `TurnTimeoutError` if `work` does not settle in time; always clears its timer.
  - `classifyTurn(text: string, maxTurnLength: number): { accepted: true } | { accepted: false; code: RejectionReasonCode }`

- [ ] **Step 1: Write the failing test**

`tests/protocol/limits.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { runWithDeadline, classifyTurn, TurnTimeoutError } from '@/protocol/limits.js';

describe('runWithDeadline', () => {
  it('returns the value when the work settles in time', async () => {
    const value = await runWithDeadline(Promise.resolve('done'), 1000);
    expect(value).toBe('done');
  });

  it('rejects with TurnTimeoutError when the work is too slow', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 50));
    await expect(runWithDeadline(slow, 10)).rejects.toBeInstanceOf(TurnTimeoutError);
  });

  it('carries the timeout value on the error', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 50));
    try {
      await runWithDeadline(slow, 10);
      throw new Error('expected a timeout');
    } catch (error) {
      expect(error).toBeInstanceOf(TurnTimeoutError);
      expect((error as TurnTimeoutError).timeoutMs).toBe(10);
    }
  });

  it('propagates a rejection from the work unchanged', async () => {
    const failing = Promise.reject(new Error('boom'));
    await expect(runWithDeadline(failing, 1000)).rejects.toThrow('boom');
  });
});

describe('classifyTurn', () => {
  it('accepts non-empty text within the length limit', () => {
    expect(classifyTurn('a real turn', 100)).toEqual({ accepted: true });
  });

  it('rejects empty text as empty_output', () => {
    expect(classifyTurn('', 100)).toEqual({ accepted: false, code: 'empty_output' });
  });

  it('rejects whitespace-only text as empty_output', () => {
    expect(classifyTurn('   \n\t ', 100)).toEqual({ accepted: false, code: 'empty_output' });
  });

  it('rejects over-length text as length_exceeded', () => {
    expect(classifyTurn('x'.repeat(101), 100)).toEqual({ accepted: false, code: 'length_exceeded' });
  });

  it('accepts text exactly at the limit', () => {
    expect(classifyTurn('x'.repeat(100), 100)).toEqual({ accepted: true });
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/protocol/limits.test.ts`
Expected: FAIL — cannot resolve `@/protocol/limits.js`.

- [ ] **Step 3: Write the implementation**

`src/protocol/limits.ts`:

```typescript
import type { RejectionReasonCode } from '../events/enums.js';

/**
 * Thrown by runWithDeadline when a turn's LLM call exceeds turn_timeout_ms. The
 * engine catches this specific type and maps it to rejection_reason_code
 * 'timeout' — never a substring match on an error message, which is the
 * predecessor bug this typing prevents.
 */
export class TurnTimeoutError extends Error {
  public readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Turn exceeded turn_timeout_ms=${timeoutMs}`);
    this.name = 'TurnTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Race `work` against a deadline. If the deadline wins, reject with
 * TurnTimeoutError; the underlying call is not cancellable (we simply abandon
 * its result), which matches the design's Promise.race approach. The timer is
 * always cleared so a resolved race never leaves a dangling timeout.
 */
export function runWithDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TurnTimeoutError(timeoutMs)), timeoutMs);
  });
  return Promise.race([work, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Classify a completed turn by its text. Empty (or whitespace-only) output and
 * over-length output are the two mechanical rejections the engine detects after
 * a call returns; timeout is detected separately, before a result exists.
 */
export function classifyTurn(
  text: string,
  maxTurnLength: number,
): { accepted: true } | { accepted: false; code: RejectionReasonCode } {
  if (text.trim().length === 0) {
    return { accepted: false, code: 'empty_output' };
  }
  if (text.length > maxTurnLength) {
    return { accepted: false, code: 'length_exceeded' };
  }
  return { accepted: true };
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `mise exec -- npx vitest run tests/protocol/limits.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/protocol/limits.ts tests/protocol/limits.test.ts
git commit -m "feat(protocol): add turn deadline race and classification

runWithDeadline races an LLM call against turn_timeout_ms and rejects with a
typed TurnTimeoutError (the engine maps it to rejection_reason_code 'timeout',
never a substring match). classifyTurn detects empty and over-length output as
the two post-result mechanical rejections. The timer is always cleared."
```

---

### Task 3: Event persistence helper and usage tracker

**Files:**
- Create: `src/protocol/persist.ts`, `src/protocol/usage.ts`
- Test: `tests/protocol/persist.test.ts`, `tests/protocol/usage.test.ts`

**Interfaces:**
- Consumes: `assertLegalTransition`, `targetState`, `changesState` from `@/protocol/machine.js`; `validateEvent` from `@/events/validate.js`; `SqliteStore` from `@/store/sqlite.js`; `DebateEvent`, `DebateCompletedPayload` from `@/events/types.js`; `DebateState`, `EventType`, `RoleKey` from `@/events/enums.js`.
- Produces:
  - From `@/protocol/persist.ts`: `persistStart(store, event: DebateEvent<'debate_started'>): DebateState` (creates the debate row, appends, sets running — all one transaction); `persistEvent<E>(store, currentState: DebateState, event: DebateEvent<E>): DebateState` (assertLegal → validate → transact append + maybe setState → returns the new state).
  - From `@/protocol/usage.ts`: `UsageSummary` (= `DebateCompletedPayload['usage_summary']`); `UsageTracker` with `record(role: RoleKey, usage: {input_tokens,output_tokens})`, `recordCallOnly()`, `summary(): UsageSummary`.

- [ ] **Step 1: Write the failing tests**

`tests/protocol/persist.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { persistStart, persistEvent } from '@/protocol/persist.js';
import { IllegalTransitionError } from '@/protocol/machine.js';
import type { DebateEvent } from '@/events/types.js';

const STARTED: DebateEvent<'debate_started'> = {
  debate_id: 'd1',
  event_type: 'debate_started',
  actor_type: 'engine',
  actor_id: null,
  payload: {
    topic: 'T',
    genre: 'philosophy',
    config: {
      max_rounds: 1,
      max_retries_per_turn: 1,
      turn_timeout_ms: 1000,
      max_turn_length: 100,
      judge_enabled: true,
      model: { debater_a: 'm', debater_b: 'm', judge: 'm' },
    },
    personas: {
      debater_a: { slug: 's', version: 'v', name: 'S', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
      debater_b: { slug: 'n', version: 'v', name: 'N', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
    },
    judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  },
};

describe('persistStart', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('creates the debate, appends debate_started, and moves to running', () => {
    const state = persistStart(store, STARTED);
    expect(state).toBe('running');
    expect(store.readState('d1')).toBe('running');
    const stream = store.readStream('d1');
    expect(stream).toHaveLength(1);
    expect(stream[0]?.event_type).toBe('debate_started');
    expect(stream[0]?.sequence_number).toBe(1);
  });
});

describe('persistEvent', () => {
  let store: SqliteStore;
  beforeEach(() => {
    store = openStore(':memory:');
    persistStart(store, STARTED);
  });
  afterEach(() => store.close());

  it('appends a data event without changing state', () => {
    const state = persistEvent(store, 'running', {
      debate_id: 'd1', event_type: 'round_started', actor_type: 'engine', actor_id: null,
      payload: { round: 1, speaker_order: ['debater_a', 'debater_b'] },
    });
    expect(state).toBe('running');
    expect(store.readState('d1')).toBe('running');
    expect(store.readStream('d1')).toHaveLength(2);
  });

  it('moves to a terminal state on a terminal event', () => {
    const state = persistEvent(store, 'running', {
      debate_id: 'd1', event_type: 'debate_completed', actor_type: 'engine', actor_id: null,
      payload: { usage_summary: { total: { input_tokens: 0, output_tokens: 0 }, by_role: { debater_a: { input_tokens: 0, output_tokens: 0 }, debater_b: { input_tokens: 0, output_tokens: 0 }, judge: { input_tokens: 0, output_tokens: 0 } }, llm_call_count: 0 } },
    });
    expect(state).toBe('completed');
    expect(store.readState('d1')).toBe('completed');
  });

  it('rejects an illegal transition before writing anything', () => {
    // A turn_accepted from a terminal state must not persist.
    persistEvent(store, 'running', {
      debate_id: 'd1', event_type: 'debate_completed', actor_type: 'engine', actor_id: null,
      payload: { usage_summary: { total: { input_tokens: 0, output_tokens: 0 }, by_role: { debater_a: { input_tokens: 0, output_tokens: 0 }, debater_b: { input_tokens: 0, output_tokens: 0 }, judge: { input_tokens: 0, output_tokens: 0 } }, llm_call_count: 0 } },
    });
    const before = store.readStream('d1').length;
    expect(() => persistEvent(store, 'completed', {
      debate_id: 'd1', event_type: 'turn_accepted', actor_type: 'debater', actor_id: 'debater_a',
      payload: { role_key: 'debater_a', round: 1, text: 't', usage: { input_tokens: 0, output_tokens: 0 } },
    })).toThrow(IllegalTransitionError);
    expect(store.readStream('d1')).toHaveLength(before);
  });
});
```

`tests/protocol/usage.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { UsageTracker } from '@/protocol/usage.js';

describe('UsageTracker', () => {
  it('starts at zero across all roles', () => {
    const s = new UsageTracker().summary();
    expect(s.total).toEqual({ input_tokens: 0, output_tokens: 0 });
    expect(s.llm_call_count).toBe(0);
    expect(s.by_role.judge).toEqual({ input_tokens: 0, output_tokens: 0 });
  });

  it('accumulates per role and totals across roles', () => {
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 10, output_tokens: 5 });
    t.record('debater_b', { input_tokens: 20, output_tokens: 8 });
    t.record('debater_a', { input_tokens: 3, output_tokens: 2 });
    const s = t.summary();
    expect(s.by_role.debater_a).toEqual({ input_tokens: 13, output_tokens: 7 });
    expect(s.by_role.debater_b).toEqual({ input_tokens: 20, output_tokens: 8 });
    expect(s.total).toEqual({ input_tokens: 33, output_tokens: 15 });
    expect(s.llm_call_count).toBe(3);
  });

  it('counts a call with no usable result without adding tokens', () => {
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 5, output_tokens: 5 });
    t.recordCallOnly();
    const s = t.summary();
    expect(s.llm_call_count).toBe(2);
    expect(s.total).toEqual({ input_tokens: 5, output_tokens: 5 });
  });

  it('returns an independent snapshot each call', () => {
    const t = new UsageTracker();
    const first = t.summary();
    t.record('judge', { input_tokens: 1, output_tokens: 1 });
    expect(first.total).toEqual({ input_tokens: 0, output_tokens: 0 });
  });
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `mise exec -- npx vitest run tests/protocol/persist.test.ts tests/protocol/usage.test.ts`
Expected: FAIL — cannot resolve `@/protocol/persist.js` / `@/protocol/usage.js`.

- [ ] **Step 3: Write the usage tracker**

`src/protocol/usage.ts`:

```typescript
import type { RoleKey } from '../events/enums.js';
import type { DebateCompletedPayload } from '../events/types.js';

/** The usage summary carried by every terminal event. Derived from the schema. */
export type UsageSummary = DebateCompletedPayload['usage_summary'];

interface Tokens {
  input_tokens: number;
  output_tokens: number;
}

/**
 * Accumulates per-role token counts and a global LLM call count across a debate,
 * producing the usage_summary the terminal event carries. Token counts only —
 * there is no cost in the core.
 */
export class UsageTracker {
  private readonly byRole: Record<RoleKey, Tokens> = {
    debater_a: { input_tokens: 0, output_tokens: 0 },
    debater_b: { input_tokens: 0, output_tokens: 0 },
    judge: { input_tokens: 0, output_tokens: 0 },
  };
  private callCount = 0;

  /** Record a completed call's usage against a role. */
  record(role: RoleKey, usage: Tokens): void {
    this.callCount += 1;
    this.byRole[role].input_tokens += usage.input_tokens;
    this.byRole[role].output_tokens += usage.output_tokens;
  }

  /** Record a call that produced no usable result (e.g. a timed-out turn). */
  recordCallOnly(): void {
    this.callCount += 1;
  }

  summary(): UsageSummary {
    return {
      total: {
        input_tokens:
          this.byRole.debater_a.input_tokens +
          this.byRole.debater_b.input_tokens +
          this.byRole.judge.input_tokens,
        output_tokens:
          this.byRole.debater_a.output_tokens +
          this.byRole.debater_b.output_tokens +
          this.byRole.judge.output_tokens,
      },
      by_role: {
        debater_a: { ...this.byRole.debater_a },
        debater_b: { ...this.byRole.debater_b },
        judge: { ...this.byRole.judge },
      },
      llm_call_count: this.callCount,
    };
  }
}
```

- [ ] **Step 4: Write the persistence helper**

`src/protocol/persist.ts`:

```typescript
import type { DebateState, EventType } from '../events/enums.js';
import { validateEvent } from '../events/validate.js';
import type { DebateEvent } from '../events/types.js';
import type { SqliteStore } from '../store/sqlite.js';
import { assertLegalTransition, changesState, targetState } from './machine.js';

/**
 * Persist the opening debate_started event: create the debate row (pending),
 * append the validated event, and move to running — all in one transaction, so
 * a failure leaves neither a half-created debate nor an orphan event. The legal
 * transition and the validation happen before the transaction opens, since the
 * transaction callback must stay synchronous.
 */
export function persistStart(store: SqliteStore, event: DebateEvent<'debate_started'>): DebateState {
  assertLegalTransition('pending', 'debate_started');
  const validated = validateEvent(event);
  store.transact((tx) => {
    store.createDebate(tx, event.debate_id, 'pending');
    store.appendEvent(tx, validated);
    store.setState(tx, event.debate_id, 'running');
  });
  return 'running';
}

/**
 * Persist any subsequent event. assertLegalTransition runs first (the store
 * enforces payload validity, not lifecycle legality), then the event is
 * validated, then appended — and the state is advanced only when the event
 * actually moves the lifecycle. Returns the state after the event.
 */
export function persistEvent<E extends EventType>(
  store: SqliteStore,
  currentState: DebateState,
  event: DebateEvent<E>,
): DebateState {
  assertLegalTransition(currentState, event.event_type);
  const validated = validateEvent(event);
  const next = targetState(event.event_type);
  store.transact((tx) => {
    store.appendEvent(tx, validated);
    if (changesState(event.event_type)) {
      store.setState(tx, event.debate_id, next);
    }
  });
  return next;
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `mise exec -- npx vitest run tests/protocol/persist.test.ts tests/protocol/usage.test.ts`
Expected: PASS — persist (4) + usage (4) = 8 tests.

- [ ] **Step 6: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/protocol/persist.ts src/protocol/usage.ts tests/protocol/persist.test.ts tests/protocol/usage.test.ts
git commit -m "feat(protocol): add persistence helper and usage tracker

persistStart creates the debate row, appends debate_started, and sets running in
one transaction; persistEvent asserts the legal transition, validates, appends,
and advances state only for lifecycle-moving events — resolving the check and the
validation before the synchronous transaction opens. UsageTracker accumulates
per-role token counts and the call count for the terminal usage_summary."
```

---

### Task 4: The protocol engine — a full debate against CannedLlm

**Files:**
- Create: `src/protocol/engine.ts`
- Test: `tests/protocol/engine.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–3 plus `buildDebaterContext`/`buildJudgeContext` (`@/visibility/contexts.js`), `LlmPort` (`@/llm/port.js`), `DEBATER_ROLE_KEYS`/`DebateState`/`DebaterRoleKey` (`@/events/enums.js`), `ConfigSnapshot`/`PersonaSnapshot` (`@/events/types.js`).
- Produces:
  - `RunDebateParams` = `{ store: SqliteStore; port: LlmPort; debateId: string; topic: string; genre: string; config: ConfigSnapshot; personas: { debater_a: PersonaSnapshot; debater_b: PersonaSnapshot }; judgePrompt: { path: string; body: string } }`
  - `DebateOutcome` = `{ debate_id: string; state: DebateState }`
  - `runDebate(params: RunDebateParams): Promise<DebateOutcome>`

**Design notes the implementer must preserve:**
- `max_retries_per_turn` is the **maximum number of attempts** for one turn. With value 1: a single attempt; if it fails, the debate aborts. With value 2: a first failed attempt emits `turn_rejected(attempt 1)`, then a second attempt runs. If every attempt fails, the debate emits `debate_aborted` (reason `retry_exhausted: ...`) and returns — it does not emit `debate_completed`.
- The transcript for each turn is rebuilt from the store each attempt via `buildDebaterContext`, which filters to accepted turns — so a rejected attempt never appears to the next attempt or the next speaker.
- The judge makes exactly one `port.complete` call and is **not** wrapped in `runWithDeadline` (a judge timeout is out of the core's typed failure set; only parse/validation failures produce `judge_evaluation_failed`). A thrown judge call is not caught here.
- Every returned completion's usage is recorded (accepted or content-rejected). A timed-out turn records the call only (no usable usage).

- [ ] **Step 1: Write the failing test**

`tests/protocol/engine.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, type RunDebateParams } from '@/protocol/engine.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const SOCRATES: PersonaSnapshot = { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Socrates.' };
const NIETZSCHE: PersonaSnapshot = { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Nietzsche.' };

function config(over: Partial<ConfigSnapshot> = {}): ConfigSnapshot {
  return {
    max_rounds: 1,
    max_retries_per_turn: 1,
    turn_timeout_ms: 1000,
    max_turn_length: 4000,
    judge_enabled: true,
    model: { debater_a: 'm', debater_b: 'm', judge: 'm' },
    ...over,
  };
}

function baseParams(store: SqliteStore, port: CannedLlm, over: Partial<RunDebateParams> = {}): RunDebateParams {
  return {
    store,
    port,
    debateId: 'd1',
    topic: 'Is the examined life worth living?',
    genre: 'philosophy',
    config: config(),
    personas: { debater_a: SOCRATES, debater_b: NIETZSCHE },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    ...over,
  };
}

const RFD = JSON.stringify({
  debater_a: { clash: 4, impact: 3, framework_integrity: 5 },
  debater_b: { clash: 3, impact: 4, framework_integrity: 2 },
  rationale: 'A engaged directly.',
});

function types(store: SqliteStore): string[] {
  return store.readStream('d1').map((e) => e.event_type);
}

describe('runDebate — happy path', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('runs a one-round debate to completion with an RFD', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'The examined life.', usage: { input_tokens: 10, output_tokens: 5 } }],
      debater_b: [{ text: 'God is dead.', usage: { input_tokens: 12, output_tokens: 6 } }],
      judge: [{ text: RFD, usage: { input_tokens: 20, output_tokens: 8 } }],
    });
    const outcome = await runDebate(baseParams(store, port));
    expect(outcome.state).toBe('completed');
    expect(types(store)).toEqual([
      'debate_started', 'round_started', 'turn_accepted', 'turn_accepted',
      'round_completed', 'final_result_recorded', 'debate_completed',
    ]);
  });

  it('records a usage summary with the call count on debate_completed', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A', usage: { input_tokens: 10, output_tokens: 5 } }],
      debater_b: [{ text: 'B', usage: { input_tokens: 12, output_tokens: 6 } }],
      judge: [{ text: RFD, usage: { input_tokens: 20, output_tokens: 8 } }],
    });
    await runDebate(baseParams(store, port));
    const completed = store.readStream('d1').find((e) => e.event_type === 'debate_completed');
    const summary = (completed?.payload as { usage_summary: { llm_call_count: number; total: { input_tokens: number } } }).usage_summary;
    expect(summary.llm_call_count).toBe(3);
    expect(summary.total.input_tokens).toBe(42);
  });

  it('runs exactly max_rounds rounds', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A1' }, { text: 'A2' }],
      debater_b: [{ text: 'B1' }, { text: 'B2' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_rounds: 2 }) }));
    expect(types(store).filter((t) => t === 'round_started')).toHaveLength(2);
    expect(types(store).filter((t) => t === 'turn_accepted')).toHaveLength(4);
  });
});

describe('runDebate — judge modes', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('completes with no RFD and never calls the judge when judge_enabled is false', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    const outcome = await runDebate(baseParams(store, port, { config: config({ judge_enabled: false }) }));
    expect(outcome.state).toBe('completed');
    expect(types(store)).not.toContain('final_result_recorded');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
  });

  it('emits judge_evaluation_failed then debate_completed when the judge returns non-JSON', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }],
      judge: [{ text: 'both were splendid' }],
    });
    const outcome = await runDebate(baseParams(store, port));
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t).toContain('judge_evaluation_failed');
    expect(t).not.toContain('final_result_recorded');
    expect(t[t.length - 1]).toBe('debate_completed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('parse_error');
  });

  it('emits judge_evaluation_failed with validation_error for out-of-range scores', async () => {
    const badRfd = JSON.stringify({ debater_a: { clash: 9, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'x' });
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: badRfd }] });
    await runDebate(baseParams(store, port));
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('validation_error');
  });
});

describe('runDebate — retries, rejection, abort', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('rejects an empty turn then accepts a retry', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: '' }, { text: 'a real opening' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD }],
    });
    const outcome = await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_rejected')).toHaveLength(1);
    expect(t.filter((x) => x === 'turn_accepted')).toHaveLength(2);
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('empty_output');
  });

  it('rejects an over-length turn as length_exceeded', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'x'.repeat(50) }, { text: 'short enough' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_turn_length: 20, max_retries_per_turn: 2 }) }));
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('length_exceeded');
  });

  it('aborts cleanly when a turn exhausts its retries', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: '' }, { text: '' }],
      debater_b: [{ text: 'unused' }],
      judge: [{ text: RFD }],
    });
    const outcome = await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    expect(outcome.state).toBe('aborted');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_rejected')).toHaveLength(2);
    expect(t[t.length - 1]).toBe('debate_aborted');
    expect(t).not.toContain('debate_completed');
    expect(store.readState('d1')).toBe('aborted');
    // debater_b never spoke.
    expect(store.readStream('d1').some((e) => e.event_type === 'turn_accepted')).toBe(false);
  });

  it('rejects a slow turn as timeout', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'too slow', delayMs: 50 }, { text: 'fast enough' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ turn_timeout_ms: 10, max_retries_per_turn: 2 }) }));
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('timeout');
  });
});

describe('runDebate — visibility within the loop', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('never shows a debater a rejected attempt', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'REJECTED-EMPTY'.replace('REJECTED-EMPTY', '') }, { text: 'Socrates real turn' }],
      debater_b: [{ text: 'Nietzsche turn' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    // debater_b's request prompt must contain the accepted Socrates turn, never a rejection marker.
    const bCall = port.calls.find((c) => c.role === 'debater_b');
    expect(bCall?.prompt).toContain('Socrates real turn');
    expect(bCall?.prompt).not.toContain('empty_output');
    expect(bCall?.prompt).not.toContain('rejected');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/protocol/engine.test.ts`
Expected: FAIL — cannot resolve `@/protocol/engine.js`.

- [ ] **Step 3: Write the engine**

`src/protocol/engine.ts`:

```typescript
import { DEBATER_ROLE_KEYS, type DebateState, type DebaterRoleKey } from '../events/enums.js';
import type { ConfigSnapshot, PersonaSnapshot } from '../events/types.js';
import type { LlmPort } from '../llm/port.js';
import type { SqliteStore } from '../store/sqlite.js';
import { buildDebaterContext, buildJudgeContext } from '../visibility/contexts.js';
import { buildDebaterRequest } from '../roles/debater.js';
import { buildJudgeRequest, parseJudgeResponse } from '../roles/judge.js';
import { classifyTurn, runWithDeadline, TurnTimeoutError } from './limits.js';
import { persistEvent, persistStart } from './persist.js';
import { UsageTracker } from './usage.js';

export interface RunDebateParams {
  store: SqliteStore;
  port: LlmPort;
  debateId: string;
  topic: string;
  genre: string;
  config: ConfigSnapshot;
  personas: { debater_a: PersonaSnapshot; debater_b: PersonaSnapshot };
  judgePrompt: { path: string; body: string };
}

export interface DebateOutcome {
  debate_id: string;
  state: DebateState;
}

/**
 * Run a debate end to end. The engine is the moderator: it owns turn order,
 * rejects turns for mechanical failures only, and persists every event through
 * the state machine. It threads the debate state explicitly and resolves each
 * LLM call before opening a (synchronous) transaction.
 */
export async function runDebate(params: RunDebateParams): Promise<DebateOutcome> {
  const { store, port, debateId, topic, genre, config, personas, judgePrompt } = params;
  const usage = new UsageTracker();
  const speakerNames: Record<DebaterRoleKey, string> = {
    debater_a: personas.debater_a.name,
    debater_b: personas.debater_b.name,
  };

  let state = persistStart(store, {
    debate_id: debateId,
    event_type: 'debate_started',
    actor_type: 'engine',
    actor_id: null,
    payload: { topic, genre, config, personas, judge_prompt: judgePrompt },
  });

  for (let round = 1; round <= config.max_rounds; round++) {
    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'round_started',
      actor_type: 'engine',
      actor_id: null,
      payload: { round, speaker_order: [...DEBATER_ROLE_KEYS] },
    });

    for (const roleKey of DEBATER_ROLE_KEYS) {
      const turn = await runTurn(params, usage, speakerNames, state, round, roleKey);
      state = turn.state;
      if (!turn.accepted) {
        state = persistEvent(store, state, {
          debate_id: debateId,
          event_type: 'debate_aborted',
          actor_type: 'engine',
          actor_id: null,
          payload: {
            reason: `retry_exhausted: ${roleKey} failed all ${config.max_retries_per_turn} attempt(s) in round ${round}`,
            usage_summary: usage.summary(),
          },
        });
        return { debate_id: debateId, state };
      }
    }

    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round },
    });
  }

  if (config.judge_enabled) {
    state = await runJudge(params, usage, speakerNames, state);
  }

  state = persistEvent(store, state, {
    debate_id: debateId,
    event_type: 'debate_completed',
    actor_type: 'engine',
    actor_id: null,
    payload: { usage_summary: usage.summary() },
  });
  return { debate_id: debateId, state };
}

/**
 * Run one debater turn with up to config.max_retries_per_turn attempts. Each
 * attempt rebuilds the transcript from accepted turns only, calls the port under
 * the turn deadline, and either accepts (returns) or persists a typed rejection.
 * Returns accepted:false when every attempt failed.
 */
async function runTurn(
  params: RunDebateParams,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
): Promise<{ accepted: boolean; state: DebateState }> {
  const { store, port, debateId, topic, config, personas } = params;
  let state = startState;

  for (let attempt = 1; attempt <= config.max_retries_per_turn; attempt++) {
    const transcript = buildDebaterContext(store.readStream(debateId), speakerNames);
    const request = buildDebaterRequest({
      persona: personas[roleKey],
      roleKey,
      topic,
      transcript,
      model: config.model[roleKey],
    });

    let text: string;
    let turnUsage: { input_tokens: number; output_tokens: number };
    try {
      const result = await runWithDeadline(port.complete(request), config.turn_timeout_ms);
      text = result.text;
      turnUsage = result.usage;
    } catch (error) {
      if (error instanceof TurnTimeoutError) {
        usage.recordCallOnly();
        state = persistEvent(store, state, {
          debate_id: debateId,
          event_type: 'turn_rejected',
          actor_type: 'debater',
          actor_id: roleKey,
          payload: { role_key: roleKey, round, attempt, rejection_reason_code: 'timeout' },
        });
        continue;
      }
      throw error;
    }

    usage.record(roleKey, turnUsage);
    const verdict = classifyTurn(text, config.max_turn_length);
    if (verdict.accepted) {
      state = persistEvent(store, state, {
        debate_id: debateId,
        event_type: 'turn_accepted',
        actor_type: 'debater',
        actor_id: roleKey,
        payload: { role_key: roleKey, round, text, usage: turnUsage },
      });
      return { accepted: true, state };
    }

    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'turn_rejected',
      actor_type: 'debater',
      actor_id: roleKey,
      payload: { role_key: roleKey, round, attempt, rejection_reason_code: verdict.code },
    });
  }

  return { accepted: false, state };
}

/**
 * Run the single judge evaluation. One port call, not wrapped in a deadline: a
 * judge failure in the core means unparseable or invalid JSON, which becomes a
 * judge_evaluation_failed data event; the debate still completes.
 */
async function runJudge(
  params: RunDebateParams,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
): Promise<DebateState> {
  const { store, port, debateId, topic, config, judgePrompt } = params;
  const transcript = buildJudgeContext(store.readStream(debateId), speakerNames);
  const request = buildJudgeRequest({
    judgeSystem: judgePrompt.body,
    topic,
    transcript,
    model: config.model.judge,
  });
  const result = await port.complete(request);
  usage.record('judge', result.usage);

  const parsed = parseJudgeResponse(result.text);
  if (parsed.ok) {
    return persistEvent(store, startState, {
      debate_id: debateId,
      event_type: 'final_result_recorded',
      actor_type: 'judge',
      actor_id: 'judge',
      payload: { rfd: parsed.rfd },
    });
  }
  return persistEvent(store, startState, {
    debate_id: debateId,
    event_type: 'judge_evaluation_failed',
    actor_type: 'judge',
    actor_id: 'judge',
    payload: { error_kind: parsed.error_kind, error_message: parsed.error_message },
  });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `mise exec -- npx vitest run tests/protocol/engine.test.ts`
Expected: PASS — happy path (3) + judge modes (3) + retries/abort (4) + visibility (1) = 11 tests.

- [ ] **Step 5: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all tests pass; typecheck silent.

- [ ] **Step 6: Commit**

```bash
git add src/protocol/engine.ts tests/protocol/engine.test.ts
git commit -m "feat(protocol): add the debate engine — a full run against CannedLlm

The engine is the moderator: it owns turn order, retries a turn up to
max_retries_per_turn attempts, rejects empty/over-length/timed-out turns with
typed reason codes, aborts cleanly on retry exhaustion with state preserved, and
runs the single judge evaluation whose parse/validation failure becomes
judge_evaluation_failed rather than a failed debate. Every LLM call resolves
before its transaction opens; the transcript is rebuilt from accepted turns only,
so a rejected attempt never reaches the next speaker."
```

---

### Task 5: Config runtime-effect tests (deferred from Part 2)

**Files:**
- Modify: `tests/config/turn_timeout_ms.test.ts`, `tests/config/max_retries_per_turn.test.ts`, `tests/config/max_rounds.test.ts`, `tests/config/max_turn_length.test.ts`, `tests/config/judge_enabled.test.ts`, `tests/config/model.test.ts`

**Interfaces:**
- Consumes: `runDebate` (`@/protocol/engine.js`), `openStore` (`@/store/sqlite.js`), `CannedLlm` (`@/llm/canned.js`), `validateConfig` (`@/config/validate.js`).

Part 2 proved each field's validation boundary. This task adds the **runtime-effect** case §3 demands — the field observably changes what the engine does. Add a shared helper and one runtime test per field. Each addition goes in the existing field test file (the meta-test already requires the file to exist).

- [ ] **Step 1: Add a shared runtime helper and the field runtime tests**

Add this helper block near the top of each modified file (after the existing imports), OR — cleaner — create `tests/config/_runtime.ts` and import it. Create `tests/config/_runtime.ts`:

```typescript
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import type { PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name, version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
export const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

/** Run a debate with the given raw config override and canned script; return the event-type stream. */
export async function runWith(raw: RawConfig, script: CannedScript): Promise<{ store: SqliteStore; port: CannedLlm; state: string; types: string[] }> {
  const store = openStore(':memory:');
  const port = new CannedLlm(script);
  const outcome = await runDebate({
    store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
    config: validateConfig(raw),
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
  return { store, port, state: outcome.state, types: store.readStream('d1').map((e) => e.event_type) };
}
```

Then add to each field test file a `describe('<field> — runtime effect', ...)` block:

`tests/config/turn_timeout_ms.test.ts` (append):

```typescript
import { runWith, RFD } from './_runtime.js';

describe('turn_timeout_ms — runtime effect', () => {
  it('a response slower than the deadline is rejected as timeout', async () => {
    const { store } = await runWith(
      { turn_timeout_ms: 10, max_retries_per_turn: 1 },
      { debater_a: [{ text: 'slow', delayMs: 50 }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('timeout');
    store.close();
  });
});
```

`tests/config/max_retries_per_turn.test.ts` (append):

```typescript
import { runWith, RFD } from './_runtime.js';

describe('max_retries_per_turn — runtime effect', () => {
  it('exhausting the attempts aborts the debate', async () => {
    const { state, types } = await runWith(
      { max_retries_per_turn: 2 },
      { debater_a: [{ text: '' }, { text: '' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(state).toBe('aborted');
    expect(types.filter((t) => t === 'turn_rejected')).toHaveLength(2);
    expect(types).not.toContain('debate_completed');
  });
});
```

`tests/config/max_rounds.test.ts` (append):

```typescript
import { runWith, RFD } from './_runtime.js';

describe('max_rounds — runtime effect', () => {
  it('runs exactly one round when max_rounds is 1', async () => {
    const { types } = await runWith(
      { max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(types.filter((t) => t === 'round_started')).toHaveLength(1);
    expect(types.filter((t) => t === 'round_completed')).toHaveLength(1);
  });
});
```

`tests/config/max_turn_length.test.ts` (append):

```typescript
import { runWith, RFD } from './_runtime.js';

describe('max_turn_length — runtime effect', () => {
  it('an over-length turn is rejected as length_exceeded', async () => {
    const { store } = await runWith(
      { max_turn_length: 20, max_retries_per_turn: 1 },
      { debater_a: [{ text: 'x'.repeat(50) }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('length_exceeded');
    store.close();
  });
});
```

`tests/config/judge_enabled.test.ts` (append):

```typescript
import { runWith, RFD } from './_runtime.js';

describe('judge_enabled — runtime effect', () => {
  it('true records an RFD', async () => {
    const { types } = await runWith(
      { judge_enabled: true },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(types).toContain('final_result_recorded');
  });

  it('false completes with no RFD and never calls the judge', async () => {
    const { types, port, state } = await runWith(
      { judge_enabled: false },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] },
    );
    expect(state).toBe('completed');
    expect(types).not.toContain('final_result_recorded');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
  });
});
```

`tests/config/model.test.ts` (append):

```typescript
import { runWith, RFD } from './_runtime.js';

describe('model — runtime effect', () => {
  it('the per-role override reaches the port', async () => {
    const { port } = await runWith(
      { model: { debater_a: 'openai/gpt-x', debater_b: 'zai/glm-5.1', judge: 'zai/glm-5.1' } },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const aCall = port.calls.find((c) => c.role === 'debater_a');
    expect(aCall?.model).toBe('openai/gpt-x');
  });
});
```

- [ ] **Step 2: Run the config suite**

Run: `mise exec -- npx vitest run tests/config/`
Expected: PASS — all Part 2 config tests plus the new runtime blocks. Note `_runtime.ts` is a helper, not a test file, so the meta-test (which checks for `<field>.test.ts`) is unaffected; confirm the meta-test still passes.

- [ ] **Step 3: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all pass; typecheck silent.

- [ ] **Step 4: Commit**

```bash
git add tests/config/
git commit -m "test(config): add runtime-effect cases now that the engine exists

Part 2 proved each config field's validation boundary; these add the runtime
effect §3 demands — turn_timeout_ms fires a timeout rejection, max_retries
exhaustion aborts, max_rounds:1 runs one round, max_turn_length rejects over-limit
output, judge_enabled true/false records-or-skips the RFD, and a per-role model
override reaches the port. A shared _runtime helper drives a real debate against
CannedLlm; it is not a test file, so the meta-test is unaffected."
```

---

### Task 6: The PiLlm adapter and the smoke script

**Files:**
- Create: `src/llm/pi.ts`, `scripts/smoke.ts`
- Modify: `package.json` (add the dependency + `smoke` script; tighten `engines`)
- Test: `tests/llm/pi.test.ts`

**Interfaces:**
- Consumes: `CompletionRequest`, `CompletionResult`, `LlmPort` from `@/llm/port.js`; `@earendil-works/pi-ai` (`completeSimple`, `getModel`, and the `AssistantMessage`/`Usage`/`Context` types).
- Produces: `parseModelId(model: string): { provider: string; modelId: string }`; `PiLlm implements LlmPort` with an injectable completion function for testing.

**IMPORTANT — verify the package API before writing the adapter.** `@earendil-works/pi-ai@0.80.10` is the maintained successor to the deprecated `@mariozechner/pi-ai`; its `dist` is reorganized. Before transcribing the reference code below, read the installed types and confirm the exact shapes:

- `node_modules/@earendil-works/pi-ai/dist/index.d.ts` (or `stream.d.ts`) — confirm `completeSimple(model, context, options?) => Promise<AssistantMessage>` and `getModel(provider, modelId) => Model`.
- The `AssistantMessage` shape — confirm `.content` is an array of blocks with `{ type: 'text', text: string }`, and `.usage` has numeric `input` and `output` fields (the predecessor's `Usage` was `{ input, output, cacheRead, cacheWrite, totalTokens, cost }`).
- The `Context` shape passed to `completeSimple` — confirm `{ systemPrompt?, messages: Message[], tools? }` and that a user message is `{ role: 'user', content: string, timestamp: number }`.

If any of these differ from the reference below, adapt the adapter to the real types and note exactly what differed in your report. If `completeSimple` does not exist, use `complete` or the streaming API's terminal message, whichever the installed types expose. Do NOT invent an API — read the types.

- [ ] **Step 1: Install the dependency and tighten engines**

Run: `mise exec -- npm install @earendil-works/pi-ai@^0.80.10`

Then edit `package.json`: confirm `@earendil-works/pi-ai` is in `dependencies`, add a script `"smoke": "tsx scripts/smoke.ts"`, and change `engines.node` from `">=20 <23"` to `">=22.19.0 <23"` (the successor package requires Node >=22.19.0; the pinned 22.22.3 satisfies it, and better-sqlite3 still needs <23).

- [ ] **Step 2: Confirm the installed API**

Run: `mise exec -- node -e "const m = require('@earendil-works/pi-ai'); console.log(Object.keys(m).filter(k => /complete|getModel|stream/i.test(k)))"`
Expected: an array including `completeSimple` (and/or `complete`) and `getModel`. Also open `node_modules/@earendil-works/pi-ai/dist/index.d.ts` and locate the `Usage` and `AssistantMessage`/`Context` types. Record what you find in your report before writing the adapter.

- [ ] **Step 3: Write the failing test**

`tests/llm/pi.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { parseModelId, PiLlm } from '@/llm/pi.js';

describe('parseModelId', () => {
  it('splits provider/model', () => {
    expect(parseModelId('zai/glm-5.1')).toEqual({ provider: 'zai', modelId: 'glm-5.1' });
  });
  it('keeps a model id that itself contains a slash', () => {
    expect(parseModelId('openai/org/model-x')).toEqual({ provider: 'openai', modelId: 'org/model-x' });
  });
  it('defaults the provider to zai when there is no slash', () => {
    expect(parseModelId('glm-5.1')).toEqual({ provider: 'zai', modelId: 'glm-5.1' });
  });
});

describe('PiLlm.complete (injected completion fn — no network)', () => {
  it('maps the assistant message text and usage into a CompletionResult', async () => {
    // Inject a fake that stands in for the pi-ai completion; shape mirrors the
    // real AssistantMessage/Usage as confirmed from the installed types.
    const fakeComplete = async () => ({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'the answer' },
        { type: 'text', text: 'continued' },
      ],
      usage: { input: 100, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 140, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
    });
    const fakeGetModel = () => ({}) as unknown;
    const llm = new PiLlm({ completeFn: fakeComplete as never, modelResolver: fakeGetModel as never });
    const result = await llm.complete({ role: 'debater_a', model: 'zai/glm-5.1', system: 'sys', prompt: 'go' });
    expect(result.text).toBe('the answer\ncontinued');
    expect(result.usage).toEqual({ input_tokens: 100, output_tokens: 40 });
  });

  it('discards the pi-ai computed cost — no cost in the core', async () => {
    const fakeComplete = async () => ({
      role: 'assistant',
      content: [{ type: 'text', text: 'x' }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 } },
      stopReason: 'stop',
    });
    const llm = new PiLlm({ completeFn: fakeComplete as never, modelResolver: (() => ({})) as never });
    const result = await llm.complete({ role: 'judge', model: 'm', system: 's', prompt: 'p' });
    expect(Object.keys(result.usage)).toEqual(['input_tokens', 'output_tokens']);
  });
});
```

- [ ] **Step 4: Write the adapter**

`src/llm/pi.ts` (reference — adapt to the confirmed installed types):

```typescript
import { completeSimple, getModel } from '@earendil-works/pi-ai';
import type { CompletionRequest, CompletionResult, LlmPort } from './port.js';

/** Split a "provider/model" identifier. Provider defaults to zai when absent. */
export function parseModelId(model: string): { provider: string; modelId: string } {
  const slash = model.indexOf('/');
  if (slash === -1) {
    return { provider: 'zai', modelId: model };
  }
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}

type CompleteFn = typeof completeSimple;
type ModelResolver = typeof getModel;

export interface PiLlmDeps {
  completeFn?: CompleteFn;
  modelResolver?: ModelResolver;
}

/**
 * A real LlmPort backed by a raw pi-ai completion — no agent session, no tools.
 * The completion function and model resolver are injectable so the text/usage
 * mapping is unit-testable without a network call; the defaults are the real
 * pi-ai functions, used by `npm run smoke`. pi-ai reports a computed cost, which
 * this adapter deliberately discards — the core has no cost field.
 */
export class PiLlm implements LlmPort {
  private readonly completeFn: CompleteFn;
  private readonly modelResolver: ModelResolver;

  constructor(deps: PiLlmDeps = {}) {
    this.completeFn = deps.completeFn ?? completeSimple;
    this.modelResolver = deps.modelResolver ?? getModel;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const { provider, modelId } = parseModelId(req.model);
    const model = this.modelResolver(provider as never, modelId as never);
    const message = await this.completeFn(model, {
      systemPrompt: req.system,
      messages: [{ role: 'user', content: req.prompt, timestamp: 0 }],
      tools: [],
    });
    const text = message.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    return {
      text,
      usage: { input_tokens: message.usage.input, output_tokens: message.usage.output },
    };
  }
}
```

- [ ] **Step 5: Write the smoke script**

`scripts/smoke.ts`:

```typescript
/**
 * Manual real-LLM smoke debate. Not part of the test suite; runs a single short
 * debate against PiLlm and prints the transcript. Requires a provider API key in
 * the environment (e.g. ZAI_API_KEY). Run with: npm run smoke
 */
import { openStore } from '../src/store/sqlite.js';
import { PiLlm } from '../src/llm/pi.js';
import { runDebate } from '../src/protocol/engine.js';
import { validateConfig } from '../src/config/validate.js';
import { loadPersona } from '../src/personas/loader.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

async function main(): Promise<void> {
  const judgeBody = readFileSync(
    fileURLToPath(new URL('../prompts/philosophy/judge.md', import.meta.url)),
    'utf-8',
  );
  const store = openStore(':memory:');
  const outcome = await runDebate({
    store,
    port: new PiLlm(),
    debateId: `smoke-${process.pid}`,
    topic: 'Is the unexamined life worth living?',
    genre: 'philosophy',
    config: validateConfig({ max_rounds: 1, judge_enabled: true }),
    personas: { debater_a: loadPersona('socrates'), debater_b: loadPersona('nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: judgeBody },
  });

  for (const event of store.readStream(outcome.debate_id)) {
    if (event.event_type === 'turn_accepted') {
      const p = event.payload as { role_key: string; text: string };
      console.log(`\n[${p.role_key}]\n${p.text}`);
    }
    if (event.event_type === 'final_result_recorded') {
      console.log('\n[RFD]\n' + JSON.stringify((event.payload as { rfd: unknown }).rfd, null, 2));
    }
    if (event.event_type === 'judge_evaluation_failed') {
      console.log('\n[judge failed]\n' + JSON.stringify(event.payload));
    }
  }
  console.log(`\nfinal state: ${outcome.state}`);
  store.close();
}

main().catch((error) => {
  console.error('smoke debate failed:', error);
  process.exitCode = 1;
});
```

- [ ] **Step 6: Run the unit test to verify it passes**

Run: `mise exec -- npx vitest run tests/llm/pi.test.ts`
Expected: PASS — parseModelId (3) + mapping (2) = 5 tests. (No network: the completion fn is injected.)

- [ ] **Step 7: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all tests pass; typecheck silent. Do NOT run `npm run smoke` (it needs a real key and spends money) unless a key is present and the user asked for it.

- [ ] **Step 8: Commit**

```bash
git add src/llm/pi.ts scripts/smoke.ts tests/llm/pi.test.ts package.json package-lock.json
git commit -m "feat(llm): add the PiLlm adapter and the real-LLM smoke script

PiLlm is a thin LlmPort over a raw @earendil-works/pi-ai completion — no agent
session, no tools. The completion fn and model resolver are injectable so the
text/usage mapping is unit-tested without a network call; the pi-ai computed cost
is discarded, since the core has no cost field. scripts/smoke.ts runs one real
debate behind npm run smoke and is not part of the test suite. engines tightened
to >=22.19.0 for the successor package."
```

---

## Self-Review

**Spec coverage (Part 3 subset of the build order):**
- Build-order step 3 (engine + state machine against CannedLlm) → Tasks 2–4. Step 5 (roles + PiLlm, first real debate) → Tasks 1 and 6. The config runtime-effect half of step 4 → Task 5 (the validation half shipped in Part 2).
- Acceptance criteria touched: #1 (CannedLlm end-to-end, Task 4), #6 (retry exhaustion aborts cleanly, Task 4), #7 (config boundaries complete-or-abort, Task 5), #8/#9 (judge on/off, Tasks 4–5), #10 (visibility within the loop, Task 4), #11 (judge bad JSON → judge_evaluation_failed → debate_completed, Task 4). #2 (PiLlm real debate) is exercised by `npm run smoke` (Task 6). #3/#4/#5 (validation/replay/export) are Part 1 + Part 4.
- No moderator LLM; `roles/` is `debater.ts` + `judge.ts`; `prompts/philosophy/` gains `judge.md` only. No `orchestrator`. No cost field (PiLlm discards `usage.cost`, asserted by a test).

**Placeholder scan:** no TBD/TODO; every code step carries complete code. The one genuinely uncertain surface — the `@earendil-works/pi-ai` API — is handled by an explicit verify-then-adapt instruction with a reference implementation and named fallbacks, not a silent guess.

**Type consistency:** `runDebate`'s `RunDebateParams` threads the exact Part 1/2 types (`ConfigSnapshot`, `PersonaSnapshot`, `SqliteStore`, `LlmPort`). `persistStart`/`persistEvent` (Task 3) are the only writers the engine (Task 4) uses. `UsageSummary` derives from `DebateCompletedPayload['usage_summary']`, matching the terminal-event schemas. `buildDebaterRequest`/`buildJudgeRequest`/`parseJudgeResponse` (Task 1) are consumed unchanged by the engine. `runWithDeadline`/`classifyTurn`/`TurnTimeoutError` (Task 2) are used exactly as defined. `config.model[roleKey]` is valid because `roleKey` is `DebaterRoleKey` and `model` has `debater_a`/`debater_b`/`judge`. Actor mapping (engine/debater/judge + actor_id) is applied consistently across every append.

**Known seams honored:** every `await port.complete(...)` resolves before any `store.transact(...)` opens (the engine never awaits inside a persist helper's transaction). `assertLegalTransition` runs inside `persistStart`/`persistEvent` before the append. `final_result_recorded` and `judge_evaluation_failed` are `running → running`; `debate_completed`/`debate_aborted` carry the terminal transition. The judge is one un-deadlined call; a judge timeout is deliberately out of the core's typed failure set.

**Deferred to Part 4:** replay, JSON export, the CLI (`runDebate` is a library entry today; the CLI wraps it), the four docs (SPEC ≤200 lines, README, generated SCHEMA, ISSUES.md), the full acceptance-criteria test suite, and the blocking adversarial review gate.
