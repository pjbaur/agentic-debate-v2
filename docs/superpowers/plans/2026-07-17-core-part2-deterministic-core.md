# agentic-debate-v2 Core — Part 2: Deterministic Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the deterministic pieces the engine will orchestrate — config validation with the anti-theater meta-test, the state-transition machine, the `LlmPort` seam with a fixture implementation, the persona loader, and the visibility contexts — none of which need an LLM or the engine to be fully testable.

**Architecture:** Every unit here is pure or near-pure TypeScript that consumes Part 1's events/store and produces values the Part 3 engine will wire together. The `LlmPort` interface is the seam that lets the whole engine run against `CannedLlm` with zero spend; `PiLlm` (the real adapter) is deferred to Part 3 so this plan needs no network and no pi-ai package. Config validation reuses Part 1's `ConfigSnapshotSchema`; the meta-test makes "every config field has a behavior test" a build failure rather than a policy.

**Tech Stack:** TypeScript 5.8 (ESM, `"type": "module"`), Node 20-22, @sinclair/typebox, vitest, tsx. No new runtime dependencies.

**Source design:** `docs/superpowers/specs/2026-07-16-agentic-debate-v2-design.md` (approved 2026-07-16). Part 1 (events + store) is merged to `main`.

## Global Constraints

- Node 20-22. The machine's default Node is 26 and fails to load `better-sqlite3`; the repo pins 22.22.3 in `mise.toml`. Prefix every `npm`/`npx`/`tsc`/`vitest` command with `mise exec --`.
- `"type": "module"` — all relative imports carry the `.js` extension, including in TypeScript source.
- Scope is core only, and this plan is the deterministic subset of it. Do NOT build the engine, the turn loop, roles (debater/judge prompt builders), or `PiLlm` — those are Part 3. Do NOT build observability, pricing/cost, redaction, retention, resumption, stats, rollups, extension flags, a second genre, or a moderator LLM.
- No module may be named `orchestrator`.
- `usage` is token counts only: `{ input_tokens, output_tokens }`. No cost field anywhere.
- Role keys are generic: `debater_a`, `debater_b`, `judge`. Persona snapshot fields are exactly `slug`, `version`, `name`, `genre`, `context`, `principles`, `prompt`. Never `era` or `doctrine`. Any other frontmatter key (e.g. `updated_at`) is parsed-and-dropped, never carried into the snapshot.
- Reuse Part 1's exports; never restate a literal that lives in `src/events/enums.ts`, and never redefine `ConfigSnapshot`/`ConfigSnapshotSchema` or `PersonaSnapshot`/`PersonaSnapshotSchema` — import them.
- `tsc --noEmit` is part of every task's verification (vitest does not typecheck, and several Part 1 guarantees are compile-time only).
- Conventional Commits. Commit at the end of every task.
- Working directory is `the repo root` throughout, on a branch `core-part2` created from `main`.

## Part 1 interfaces this plan consumes

From `@/events/enums.js`: `EVENT_TYPES`/`EventType`, `DEBATE_STATES`/`DebateState`, `TERMINAL_STATES`, `ROLE_KEYS`/`RoleKey`, `DEBATER_ROLE_KEYS`/`DebaterRoleKey`.
From `@/events/types.js`: `ConfigSnapshot`, `PersonaSnapshot`, `DebateEvent`.
From `@/events/schemas/common.js`: `ConfigSnapshotSchema`, `PersonaSnapshotSchema`.
From `@/store/sqlite.js`: `StoredEvent`.

## File Structure

| File | Responsibility |
|---|---|
| `src/config/defaults.ts` | `CONFIG_DEFAULTS` and the raw-input type |
| `src/config/validate.ts` | `validateConfig(raw) → ConfigSnapshot`, applying defaults, rejecting boundary violations |
| `src/protocol/machine.ts` | `STATE_TRANSITIONS`, `assertLegalTransition`, `targetState`, `isTerminal` |
| `src/llm/port.ts` | `LlmPort`, `CompletionRequest`, `CompletionResult` |
| `src/llm/canned.ts` | `CannedLlm implements LlmPort` — fixture-driven, per-role cursor |
| `src/personas/loader.ts` | `parseFrontmatter`, `parsePersona`, `loadPersona` |
| `personas/socrates.md`, `personas/nietzsche.md` | Two personas as data |
| `src/visibility/contexts.ts` | `buildDebaterContext`, `buildJudgeContext` |
| `tests/config/*.test.ts` | Meta-test + one behavior test per config field |
| `tests/protocol/machine.test.ts`, `tests/llm/canned.test.ts`, `tests/personas/loader.test.ts`, `tests/visibility/contexts.test.ts` | Unit tests |

Part 3 (engine + roles + PiLlm) and Part 4 (replay, export, CLI, docs, review gate) are separate plans.

---

### Task 1: Config validation, defaults, and the anti-theater meta-test

**Files:**
- Create: `src/config/defaults.ts`, `src/config/validate.ts`
- Test: `tests/config/meta.test.ts`, `tests/config/validate.test.ts`, and one file per field: `tests/config/max_rounds.test.ts`, `tests/config/max_retries_per_turn.test.ts`, `tests/config/turn_timeout_ms.test.ts`, `tests/config/max_turn_length.test.ts`, `tests/config/judge_enabled.test.ts`, `tests/config/model.test.ts`

**Interfaces:**
- Consumes: `ConfigSnapshotSchema` from `@/events/schemas/common.js`; `ConfigSnapshot` from `@/events/types.js`.
- Produces:
  - `CONFIG_DEFAULTS: Omit<ConfigSnapshot, 'model'> & { model: ... }` from `@/config/defaults.js`
  - `RawConfig` (deeply-partial input shape) from `@/config/defaults.js`
  - `validateConfig(raw: unknown): ConfigSnapshot` (throws `ConfigValidationError` with `issues: string[]`) and `ConfigValidationError` from `@/config/validate.js`
  - `CONFIG_FIELDS: readonly (keyof ConfigSnapshot)[]` from `@/config/validate.js` (the meta-test enumerates this)

<!-- Correction (2026-07-17, found during execution): Task 4's parser code below
     destructured regex capture groups, which does not compile under this repo's
     noUncheckedIndexedAccess — the shipped loader accesses groups by index with
     `?? ''` fallbacks instead. Also, the predecessor's Nietzsche persona carries a
     nested `canonical_texts` frontmatter block belonging to the deferred
     strict_core_text_only flag; it is stripped from the copied file (no consumer in
     the core) and the parser throws on nested structures rather than mangling them.
     See the Task 4 commit and the `throws on a nested frontmatter block` test. -->

**Note on scope:** at this layer the *runtime effect* of a field (e.g. `turn_timeout_ms` actually firing a timeout) is not observable — the engine does not exist yet. Each field test therefore proves the field's *validation-boundary* behavior now (0 / absent / maximum accepted or rejected at `validateConfig` time). Part 3 extends these same files with runtime-effect cases once the engine can exercise them. The meta-test exists now so the discipline is scaffolded from the start.

- [ ] **Step 1: Write the meta-test**

`tests/config/meta.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FIELDS } from '@/config/validate.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));

describe('config meta-test', () => {
  it('has a behavior test file for every config field', () => {
    // This is the anti-theater rule made mechanical: adding a config field
    // without a tests/config/<field>.test.ts turns this suite red. A config
    // schema is not enforcement; only behavior tests are.
    const missing = CONFIG_FIELDS.filter(
      (field) => !existsSync(join(HERE, `${field}.test.ts`)),
    );
    expect(missing, `missing test files for: ${missing.join(', ')}`).toEqual([]);
  });

  it('enumerates exactly the fields the schema declares', () => {
    // CONFIG_FIELDS must not drift from the schema it guards.
    expect([...CONFIG_FIELDS].sort()).toEqual([
      'judge_enabled',
      'max_retries_per_turn',
      'max_rounds',
      'max_turn_length',
      'model',
      'turn_timeout_ms',
    ]);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/config/meta.test.ts`
Expected: FAIL — cannot resolve `@/config/validate.js`.

- [ ] **Step 3: Write the defaults**

`src/config/defaults.ts`:

```typescript
import type { ConfigSnapshot } from '../events/types.js';

/**
 * Per-role model identifiers. Format is "provider/model" (see the LLM port).
 * The default provider is Z.AI's glm-5.1, matching the design's default LLM.
 */
export interface ModelConfig {
  debater_a: string;
  debater_b: string;
  judge: string;
}

/** A raw, user-supplied config: every field optional, filled from defaults. */
export interface RawConfig {
  max_rounds?: number;
  max_retries_per_turn?: number;
  turn_timeout_ms?: number;
  max_turn_length?: number;
  judge_enabled?: boolean;
  model?: Partial<ModelConfig>;
}

const DEFAULT_MODEL = 'zai/glm-5.1';

/**
 * The values a debate runs with when the caller specifies nothing. Every
 * field here is one the core loop reads; there are no dormant knobs.
 */
export const CONFIG_DEFAULTS: ConfigSnapshot = {
  max_rounds: 3,
  max_retries_per_turn: 2,
  turn_timeout_ms: 60_000,
  max_turn_length: 4_000,
  judge_enabled: true,
  model: {
    debater_a: DEFAULT_MODEL,
    debater_b: DEFAULT_MODEL,
    judge: DEFAULT_MODEL,
  },
};
```

- [ ] **Step 4: Write the validator**

`src/config/validate.ts`:

```typescript
import { Value } from '@sinclair/typebox/value';
import { ConfigSnapshotSchema } from '../events/schemas/common.js';
import type { ConfigSnapshot } from '../events/types.js';
import { CONFIG_DEFAULTS, type RawConfig } from './defaults.js';

/** The config fields, enumerated from the defaults so the list cannot drift. */
export const CONFIG_FIELDS = Object.keys(CONFIG_DEFAULTS) as (keyof ConfigSnapshot)[];

export class ConfigValidationError extends Error {
  public readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid config: ${issues.join('; ')}`);
    this.name = 'ConfigValidationError';
    this.issues = issues;
  }
}

/**
 * Merge a raw config over the defaults and validate the result against the
 * same ConfigSnapshotSchema that the event store enforces. The schema encodes
 * the boundaries (minimum 1 for the integer knobs), so a caller passing
 * max_rounds: 0 or max_retries_per_turn: 0 is rejected here — the predecessor
 * shipped both of those as silent nonsense debates.
 *
 * @throws ConfigValidationError with every issue found.
 */
export function validateConfig(raw: unknown): ConfigSnapshot {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    throw new ConfigValidationError(['config must be an object']);
  }
  const input = (raw ?? {}) as RawConfig;

  const merged: ConfigSnapshot = {
    max_rounds: input.max_rounds ?? CONFIG_DEFAULTS.max_rounds,
    max_retries_per_turn: input.max_retries_per_turn ?? CONFIG_DEFAULTS.max_retries_per_turn,
    turn_timeout_ms: input.turn_timeout_ms ?? CONFIG_DEFAULTS.turn_timeout_ms,
    max_turn_length: input.max_turn_length ?? CONFIG_DEFAULTS.max_turn_length,
    judge_enabled: input.judge_enabled ?? CONFIG_DEFAULTS.judge_enabled,
    model: {
      debater_a: input.model?.debater_a ?? CONFIG_DEFAULTS.model.debater_a,
      debater_b: input.model?.debater_b ?? CONFIG_DEFAULTS.model.debater_b,
      judge: input.model?.judge ?? CONFIG_DEFAULTS.model.judge,
    },
  };

  const issues = [...Value.Errors(ConfigSnapshotSchema, merged)].map(
    (error) => `${error.path || '/'} ${error.message}`,
  );
  if (issues.length > 0) {
    throw new ConfigValidationError(issues);
  }
  return merged;
}
```

- [ ] **Step 5: Write the validator test**

`tests/config/validate.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';

describe('validateConfig', () => {
  it('returns the defaults for an empty config', () => {
    expect(validateConfig({})).toEqual(CONFIG_DEFAULTS);
  });

  it('returns the defaults for undefined', () => {
    expect(validateConfig(undefined)).toEqual(CONFIG_DEFAULTS);
  });

  it('merges a partial config over the defaults', () => {
    const result = validateConfig({ max_rounds: 5, model: { judge: 'openai/gpt-x' } });
    expect(result.max_rounds).toBe(5);
    expect(result.model.judge).toBe('openai/gpt-x');
    expect(result.model.debater_a).toBe(CONFIG_DEFAULTS.model.debater_a);
    expect(result.max_retries_per_turn).toBe(CONFIG_DEFAULTS.max_retries_per_turn);
  });

  it('rejects a non-object config', () => {
    expect(() => validateConfig(42)).toThrow(ConfigValidationError);
    expect(() => validateConfig([])).toThrow(ConfigValidationError);
  });
});
```

- [ ] **Step 6: Write the six field tests**

`tests/config/max_rounds.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

// Validation-boundary behavior. Part 3 adds the runtime-effect case
// (a debate with max_rounds: 1 runs exactly one round) once the engine exists.
describe('max_rounds', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ max_rounds: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative value', () => {
    expect(() => validateConfig({ max_rounds: -1 })).toThrow(ConfigValidationError);
  });
  it('rejects a non-integer', () => {
    expect(() => validateConfig({ max_rounds: 2.5 })).toThrow(ConfigValidationError);
  });
  it('accepts 1', () => {
    expect(validateConfig({ max_rounds: 1 }).max_rounds).toBe(1);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).max_rounds).toBe(3);
  });
});
```

`tests/config/max_retries_per_turn.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

// The predecessor let max_retries_per_turn: 0 through, and the retry loop body
// then never executed, producing a silent nonsense debate. 0 must be rejected.
describe('max_retries_per_turn', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ max_retries_per_turn: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative value', () => {
    expect(() => validateConfig({ max_retries_per_turn: -3 })).toThrow(ConfigValidationError);
  });
  it('accepts 1', () => {
    expect(validateConfig({ max_retries_per_turn: 1 }).max_retries_per_turn).toBe(1);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).max_retries_per_turn).toBe(2);
  });
});
```

`tests/config/turn_timeout_ms.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

// The predecessor carried turn_timeout_ms in config but never enforced it.
// Part 3 adds the runtime-effect test (a slow canned response is rejected as
// timeout); here we pin the validation boundary.
describe('turn_timeout_ms', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ turn_timeout_ms: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative value', () => {
    expect(() => validateConfig({ turn_timeout_ms: -1 })).toThrow(ConfigValidationError);
  });
  it('accepts a positive value', () => {
    expect(validateConfig({ turn_timeout_ms: 1 }).turn_timeout_ms).toBe(1);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).turn_timeout_ms).toBe(60_000);
  });
});
```

`tests/config/max_turn_length.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

describe('max_turn_length', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ max_turn_length: 0 })).toThrow(ConfigValidationError);
  });
  it('accepts a positive value', () => {
    expect(validateConfig({ max_turn_length: 100 }).max_turn_length).toBe(100);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).max_turn_length).toBe(4_000);
  });
});
```

`tests/config/judge_enabled.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

// Both modes are first-class. Part 3 adds the runtime-effect tests (true
// records an RFD; false completes with no RFD and no judge invocation). The
// predecessor never had a judge-disabled integration test — gap #5, open for
// months. Here we pin that both values validate and neither is coerced.
describe('judge_enabled', () => {
  it('accepts true', () => {
    expect(validateConfig({ judge_enabled: true }).judge_enabled).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ judge_enabled: false }).judge_enabled).toBe(false);
  });
  it('defaults to true when absent', () => {
    expect(validateConfig({}).judge_enabled).toBe(true);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ judge_enabled: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});
```

`tests/config/model.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';

describe('model', () => {
  it('defaults all three roles when absent', () => {
    expect(validateConfig({}).model).toEqual(CONFIG_DEFAULTS.model);
  });
  it('overrides a single role and defaults the rest', () => {
    const model = validateConfig({ model: { debater_a: 'openai/gpt-x' } }).model;
    expect(model.debater_a).toBe('openai/gpt-x');
    expect(model.debater_b).toBe(CONFIG_DEFAULTS.model.debater_b);
    expect(model.judge).toBe(CONFIG_DEFAULTS.model.judge);
  });
  it('rejects an empty model identifier', () => {
    expect(() => validateConfig({ model: { judge: '' } })).toThrow(ConfigValidationError);
  });
});
```

- [ ] **Step 7: Run the config suite**

Run: `mise exec -- npx vitest run tests/config/`
Expected: PASS — meta-test (2) + validate (4) + max_rounds (5) + max_retries_per_turn (4) + turn_timeout_ms (4) + max_turn_length (3) + judge_enabled (4) + model (3) = 29 tests.

- [ ] **Step 8: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 9: Commit**

```bash
git add src/config tests/config
git commit -m "feat(config): add validation, defaults, and the anti-theater meta-test

validateConfig merges a raw config over the defaults and validates the result
against the same ConfigSnapshotSchema the event store enforces, so max_rounds: 0
and max_retries_per_turn: 0 — both silent nonsense debates in the predecessor —
are rejected. A meta-test enumerates the schema's fields and fails the suite
when any field lacks a tests/config/<field>.test.ts, making 'no config field
without a behavior test' a build failure rather than a policy. Runtime-effect
cases (timeout fires, judge on/off) are added in Part 3 when the engine exists."
```

---

### Task 2: State-transition machine

**Files:**
- Create: `src/protocol/machine.ts`
- Test: `tests/protocol/machine.test.ts`

**Interfaces:**
- Consumes: `EVENT_TYPES`/`EventType`, `DEBATE_STATES`/`DebateState`, `TERMINAL_STATES` from `@/events/enums.js`.
- Produces:
  - `STATE_TRANSITIONS: Record<EventType, { from: DebateState; to: DebateState }>` from `@/protocol/machine.js`
  - `assertLegalTransition(current: DebateState, eventType: EventType): void` (throws `IllegalTransitionError`)
  - `targetState(eventType: EventType): DebateState`
  - `changesState(eventType: EventType): boolean` (true when `from !== to`)
  - `isTerminal(state: DebateState): boolean`
  - `IllegalTransitionError` (carries `current`, `eventType`, `expectedFrom`)

- [ ] **Step 1: Write the failing test**

`tests/protocol/machine.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { EVENT_TYPES } from '@/events/enums.js';
import {
  STATE_TRANSITIONS,
  assertLegalTransition,
  targetState,
  changesState,
  isTerminal,
  IllegalTransitionError,
} from '@/protocol/machine.js';

describe('STATE_TRANSITIONS', () => {
  it('declares a transition for every event type', () => {
    expect(Object.keys(STATE_TRANSITIONS).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('starts a debate: pending -> running', () => {
    expect(STATE_TRANSITIONS.debate_started).toEqual({ from: 'pending', to: 'running' });
  });

  it('treats the RFD as a mid-debate data event: running -> running', () => {
    // The predecessor's builder declared final_result_recorded as completed ->
    // completed and had to fix it in a later phase. It is a data event; the
    // lifecycle transition is carried by debate_completed.
    expect(STATE_TRANSITIONS.final_result_recorded).toEqual({ from: 'running', to: 'running' });
  });

  it('treats a judge failure as a mid-debate data event: running -> running', () => {
    expect(STATE_TRANSITIONS.judge_evaluation_failed).toEqual({ from: 'running', to: 'running' });
  });

  it('completes only from running', () => {
    expect(STATE_TRANSITIONS.debate_completed).toEqual({ from: 'running', to: 'completed' });
    expect(STATE_TRANSITIONS.debate_failed).toEqual({ from: 'running', to: 'failed' });
    expect(STATE_TRANSITIONS.debate_aborted).toEqual({ from: 'running', to: 'aborted' });
  });

  it('keeps every turn/round event inside running', () => {
    for (const eventType of ['round_started', 'turn_accepted', 'turn_rejected', 'round_completed'] as const) {
      expect(STATE_TRANSITIONS[eventType]).toEqual({ from: 'running', to: 'running' });
    }
  });
});

describe('assertLegalTransition', () => {
  it('permits an event whose from-state matches the current state', () => {
    expect(() => assertLegalTransition('pending', 'debate_started')).not.toThrow();
    expect(() => assertLegalTransition('running', 'turn_accepted')).not.toThrow();
  });

  it('rejects starting a debate that is already running', () => {
    expect(() => assertLegalTransition('running', 'debate_started')).toThrow(IllegalTransitionError);
  });

  it('rejects any event once the debate is terminal', () => {
    expect(() => assertLegalTransition('completed', 'turn_accepted')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('aborted', 'debate_completed')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('failed', 'round_started')).toThrow(IllegalTransitionError);
  });

  it('names the mismatch in the error', () => {
    try {
      assertLegalTransition('completed', 'turn_accepted');
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalTransitionError);
      expect((error as IllegalTransitionError).current).toBe('completed');
      expect((error as IllegalTransitionError).eventType).toBe('turn_accepted');
      expect((error as IllegalTransitionError).expectedFrom).toBe('running');
    }
  });
});

describe('targetState / changesState / isTerminal', () => {
  it('returns the to-state', () => {
    expect(targetState('debate_started')).toBe('running');
    expect(targetState('debate_completed')).toBe('completed');
  });

  it('reports whether an event changes the state', () => {
    expect(changesState('debate_started')).toBe(true);
    expect(changesState('debate_completed')).toBe(true);
    expect(changesState('turn_accepted')).toBe(false);
    expect(changesState('final_result_recorded')).toBe(false);
  });

  it('identifies terminal states', () => {
    expect(isTerminal('completed')).toBe(true);
    expect(isTerminal('failed')).toBe(true);
    expect(isTerminal('aborted')).toBe(true);
    expect(isTerminal('pending')).toBe(false);
    expect(isTerminal('running')).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/protocol/machine.test.ts`
Expected: FAIL — cannot resolve `@/protocol/machine.js`.

- [ ] **Step 3: Write the implementation**

`src/protocol/machine.ts`:

```typescript
import { TERMINAL_STATES, type DebateState, type EventType } from '../events/enums.js';

/**
 * The debate lifecycle as a table: each event's required from-state and the
 * state it produces. Data events (turns, rounds, the RFD, a judge failure)
 * stay inside running — their from and to are both 'running', so they carry
 * information without moving the lifecycle. Only debate_started and the three
 * terminal events change state.
 *
 * This is a plain table, deliberately. The engine reads it to validate and to
 * decide whether a setState is needed; there is no LLM in this decision.
 */
export const STATE_TRANSITIONS: Record<EventType, { from: DebateState; to: DebateState }> = {
  debate_started: { from: 'pending', to: 'running' },
  round_started: { from: 'running', to: 'running' },
  turn_accepted: { from: 'running', to: 'running' },
  turn_rejected: { from: 'running', to: 'running' },
  round_completed: { from: 'running', to: 'running' },
  final_result_recorded: { from: 'running', to: 'running' },
  judge_evaluation_failed: { from: 'running', to: 'running' },
  debate_completed: { from: 'running', to: 'completed' },
  debate_failed: { from: 'running', to: 'failed' },
  debate_aborted: { from: 'running', to: 'aborted' },
};

const TERMINAL_SET: ReadonlySet<DebateState> = new Set(TERMINAL_STATES);

export class IllegalTransitionError extends Error {
  public readonly current: DebateState;
  public readonly eventType: EventType;
  public readonly expectedFrom: DebateState;
  constructor(current: DebateState, eventType: EventType, expectedFrom: DebateState) {
    super(
      `Illegal transition: ${eventType} requires state '${expectedFrom}', but the debate is '${current}'`,
    );
    this.name = 'IllegalTransitionError';
    this.current = current;
    this.eventType = eventType;
    this.expectedFrom = expectedFrom;
  }
}

/**
 * Throw unless `eventType` is legal from `current`. This is the guard the
 * engine calls before persisting any event, so a terminal debate cannot be
 * appended to and debate_started cannot re-run.
 */
export function assertLegalTransition(current: DebateState, eventType: EventType): void {
  const expectedFrom = STATE_TRANSITIONS[eventType].from;
  if (current !== expectedFrom) {
    throw new IllegalTransitionError(current, eventType, expectedFrom);
  }
}

export function targetState(eventType: EventType): DebateState {
  return STATE_TRANSITIONS[eventType].to;
}

/** True when the event moves the lifecycle (from !== to), so a setState is due. */
export function changesState(eventType: EventType): boolean {
  const { from, to } = STATE_TRANSITIONS[eventType];
  return from !== to;
}

export function isTerminal(state: DebateState): boolean {
  return TERMINAL_SET.has(state);
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `mise exec -- npx vitest run tests/protocol/machine.test.ts`
Expected: PASS, 13 tests (STATE_TRANSITIONS 6 + assertLegalTransition 4 + targetState/changesState/isTerminal 3).

- [ ] **Step 5: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add src/protocol/machine.ts tests/protocol/machine.test.ts
git commit -m "feat(protocol): add the state-transition machine

A plain table of each event's from/to states, with assertLegalTransition as
the guard the engine will call before persisting. Data events stay inside
running; only debate_started and the three terminal events move the lifecycle.
final_result_recorded is running -> running from the first commit — the
predecessor declared it completed -> completed and had to fix it later."
```

---

### Task 3: The LLM port and a canned implementation

**Files:**
- Create: `src/llm/port.ts`, `src/llm/canned.ts`
- Test: `tests/llm/canned.test.ts`

**Interfaces:**
- Consumes: `RoleKey` from `@/events/enums.js`.
- Produces:
  - From `@/llm/port.ts`: `CompletionRequest` (`{ role: RoleKey; model: string; system: string; prompt: string }`), `CompletionResult` (`{ text: string; usage: { input_tokens: number; output_tokens: number } }`), `LlmPort` (`{ complete(req: CompletionRequest): Promise<CompletionResult> }`)
  - From `@/llm/canned.ts`: `CannedResponse` (`{ text: string; usage?: { input_tokens: number; output_tokens: number }; delayMs?: number }`), `CannedScript` (`Partial<Record<RoleKey, CannedResponse[]>>`), `CannedLlm implements LlmPort`, `CannedExhaustedError`

- [ ] **Step 1: Write the failing test**

`tests/llm/canned.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import type { CompletionRequest } from '@/llm/port.js';
import { CannedLlm, CannedExhaustedError } from '@/llm/canned.js';

function req(role: CompletionRequest['role'], prompt = 'go'): CompletionRequest {
  return { role, model: 'canned/test', system: 'sys', prompt };
}

describe('CannedLlm', () => {
  it('returns the scripted responses for a role in order', async () => {
    const llm = new CannedLlm({
      debater_a: [{ text: 'first' }, { text: 'second' }],
    });
    expect((await llm.complete(req('debater_a'))).text).toBe('first');
    expect((await llm.complete(req('debater_a'))).text).toBe('second');
  });

  it('tracks a separate cursor per role', async () => {
    const llm = new CannedLlm({
      debater_a: [{ text: 'a1' }],
      debater_b: [{ text: 'b1' }],
      judge: [{ text: 'j1' }],
    });
    expect((await llm.complete(req('debater_b'))).text).toBe('b1');
    expect((await llm.complete(req('debater_a'))).text).toBe('a1');
    expect((await llm.complete(req('judge'))).text).toBe('j1');
  });

  it('defaults usage to zero when a response omits it', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'x' }] });
    expect((await llm.complete(req('judge'))).usage).toEqual({ input_tokens: 0, output_tokens: 0 });
  });

  it('passes through supplied usage', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'x', usage: { input_tokens: 9, output_tokens: 4 } }] });
    expect((await llm.complete(req('judge'))).usage).toEqual({ input_tokens: 9, output_tokens: 4 });
  });

  it('throws when a role has no more scripted responses', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'only' }] });
    await llm.complete(req('debater_a'));
    await expect(llm.complete(req('debater_a'))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('throws when a role was never scripted', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'only' }] });
    await expect(llm.complete(req('judge'))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('honors a response delay so the engine timeout can be exercised later', async () => {
    // The delay is what a Part 3 test will race against turn_timeout_ms. Here
    // we only prove the delay is actually awaited.
    const llm = new CannedLlm({ debater_a: [{ text: 'slow', delayMs: 30 }] });
    const started = performance.now();
    await llm.complete(req('debater_a'));
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
  });

  it('records the requests it received, for assertions', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'x' }] });
    await llm.complete(req('debater_a', 'the prompt'));
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.prompt).toBe('the prompt');
    expect(llm.calls[0]?.role).toBe('debater_a');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/llm/canned.test.ts`
Expected: FAIL — cannot resolve `@/llm/port.js`.

- [ ] **Step 3: Write the port**

`src/llm/port.ts`:

```typescript
import type { RoleKey } from '../events/enums.js';

/**
 * One LLM completion. The engine builds this and hands it to a port; it never
 * touches a provider SDK directly. `model` is a "provider/model" identifier.
 * There is no timeout field: the deadline is the engine's concern, enforced by
 * racing the returned promise, not the port's.
 */
export interface CompletionRequest {
  role: RoleKey;
  model: string;
  system: string;
  prompt: string;
}

/** The result of a completion. Token counts only — no cost anywhere in core. */
export interface CompletionResult {
  text: string;
  usage: { input_tokens: number; output_tokens: number };
}

/**
 * The seam every role calls through. Two implementations exist: CannedLlm
 * (fixtures, for tests — the whole engine runs against it with zero spend) and,
 * in Part 3, PiLlm (a real pi-ai completion). Because this is the only surface
 * the engine depends on, "no agent sessions" is the only path, not a preference.
 */
export interface LlmPort {
  complete(req: CompletionRequest): Promise<CompletionResult>;
}
```

- [ ] **Step 4: Write the canned implementation**

`src/llm/canned.ts`:

```typescript
import type { RoleKey } from '../events/enums.js';
import type { CompletionRequest, CompletionResult, LlmPort } from './port.js';

export interface CannedResponse {
  text: string;
  usage?: { input_tokens: number; output_tokens: number };
  /** Milliseconds to wait before resolving. Lets a test drive the engine's
   *  turn_timeout_ms without a real slow model. */
  delayMs?: number;
}

export type CannedScript = Partial<Record<RoleKey, CannedResponse[]>>;

export class CannedExhaustedError extends Error {
  public readonly role: RoleKey;
  constructor(role: RoleKey) {
    super(`CannedLlm has no more scripted responses for role '${role}'`);
    this.name = 'CannedExhaustedError';
    this.role = role;
  }
}

/**
 * A fixture-driven LlmPort. Each role has an ordered list of responses and a
 * private cursor; each complete() returns the next one. Running past the end,
 * or calling an unscripted role, throws CannedExhaustedError — a test that
 * under-specifies its script fails loudly rather than hanging or inventing
 * output.
 */
export class CannedLlm implements LlmPort {
  private readonly script: CannedScript;
  private readonly cursors = new Map<RoleKey, number>();
  /** Every request received, in order — for test assertions. */
  public readonly calls: CompletionRequest[] = [];

  constructor(script: CannedScript) {
    this.script = script;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const responses = this.script[req.role] ?? [];
    const cursor = this.cursors.get(req.role) ?? 0;
    const response = responses[cursor];
    if (response === undefined) {
      throw new CannedExhaustedError(req.role);
    }
    this.cursors.set(req.role, cursor + 1);

    if (response.delayMs && response.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, response.delayMs));
    }

    return {
      text: response.text,
      usage: response.usage ?? { input_tokens: 0, output_tokens: 0 },
    };
  }
}
```

- [ ] **Step 5: Run it to verify it passes**

Run: `mise exec -- npx vitest run tests/llm/canned.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 6: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/llm tests/llm
git commit -m "feat(llm): add the LlmPort seam and a canned implementation

LlmPort is the single surface the engine calls through, so 'no agent sessions'
is structural rather than a preference. CannedLlm drives it from per-role
fixture lists with a private cursor; a response delay lets a Part 3 test race
the engine's turn_timeout_ms without a real slow model, and running past a
role's script throws rather than hanging."
```

---

### Task 4: Persona loader and two personas

**Files:**
- Create: `src/personas/loader.ts`, `personas/socrates.md`, `personas/nietzsche.md`
- Test: `tests/personas/loader.test.ts`

**Interfaces:**
- Consumes: `PersonaSnapshotSchema` from `@/events/schemas/common.js`; `PersonaSnapshot` from `@/events/types.js`.
- Produces:
  - From `@/personas/loader.ts`: `parseFrontmatter(markdown: string): { data: Record<string, string | string[]>; body: string }`, `parsePersona(markdown: string): PersonaSnapshot` (throws `PersonaParseError`), `loadPersona(slug: string, personasDir?: string): PersonaSnapshot`, `PersonaParseError`

- [ ] **Step 1: Write the failing test**

`tests/personas/loader.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { fileURLToPath } from 'node:url';
import { PersonaSnapshotSchema } from '@/events/schemas/common.js';
import { parseFrontmatter, parsePersona, loadPersona, PersonaParseError } from '@/personas/loader.js';

const PERSONAS_DIR = fileURLToPath(new URL('../../personas', import.meta.url));

const SAMPLE = `---
slug: test-persona
version: test_v1
name: Test Persona
genre: philosophy
context: Nowhere, no time
updated_at: 2026-07-17
principles:
  - First principle
  - Second principle
---

You are a test persona.

Argue well.`;

describe('parseFrontmatter', () => {
  it('splits scalar fields, list fields, and the body', () => {
    const { data, body } = parseFrontmatter(SAMPLE);
    expect(data.slug).toBe('test-persona');
    expect(data.name).toBe('Test Persona');
    expect(data.principles).toEqual(['First principle', 'Second principle']);
    expect(body.trim().startsWith('You are a test persona.')).toBe(true);
  });

  it('throws when the frontmatter fence is missing', () => {
    expect(() => parseFrontmatter('no frontmatter here')).toThrow(PersonaParseError);
  });
});

describe('parsePersona', () => {
  it('produces a snapshot with exactly the seven schema fields', () => {
    const persona = parsePersona(SAMPLE);
    expect(persona).toEqual({
      slug: 'test-persona',
      version: 'test_v1',
      name: 'Test Persona',
      genre: 'philosophy',
      context: 'Nowhere, no time',
      principles: ['First principle', 'Second principle'],
      prompt: 'You are a test persona.\n\nArgue well.',
    });
  });

  it('drops non-snapshot frontmatter keys such as updated_at', () => {
    // The snapshot schema is closed; carrying updated_at would make it invalid.
    const persona = parsePersona(SAMPLE) as Record<string, unknown>;
    expect(persona.updated_at).toBeUndefined();
  });

  it('produces a snapshot that validates against the closed schema', () => {
    expect(Value.Check(PersonaSnapshotSchema, parsePersona(SAMPLE))).toBe(true);
  });

  it('rejects a persona using the pre-rename era field instead of context', () => {
    const withEra = SAMPLE.replace('context: Nowhere, no time', 'era: Nowhere, no time');
    // context is required; era is ignored, so the snapshot is missing context.
    expect(() => parsePersona(withEra)).toThrow(PersonaParseError);
  });

  it('rejects a persona missing a required field', () => {
    const noVersion = SAMPLE.replace('version: test_v1\n', '');
    expect(() => parsePersona(noVersion)).toThrow(PersonaParseError);
  });
});

describe('loadPersona', () => {
  it('loads the bundled Socrates persona and it validates', () => {
    const socrates = loadPersona('socrates', PERSONAS_DIR);
    expect(socrates.slug).toBe('socrates');
    expect(socrates.name).toBe('Socrates');
    expect(socrates.genre).toBe('philosophy');
    expect(socrates.principles.length).toBeGreaterThan(0);
    expect(Value.Check(PersonaSnapshotSchema, socrates)).toBe(true);
  });

  it('loads the bundled Nietzsche persona and it validates', () => {
    const n = loadPersona('nietzsche', PERSONAS_DIR);
    expect(n.slug).toBe('nietzsche');
    expect(n.name).toBe('Friedrich Nietzsche');
    expect(Value.Check(PersonaSnapshotSchema, n)).toBe(true);
  });

  it('throws for an unknown slug', () => {
    expect(() => loadPersona('nonexistent', PERSONAS_DIR)).toThrow(PersonaParseError);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/personas/loader.test.ts`
Expected: FAIL — cannot resolve `@/personas/loader.js`.

- [ ] **Step 3: Create the two persona files**

`personas/socrates.md` — copy verbatim from the predecessor at `../agentic-debate/personas/socrates.md`. It already has the correct frontmatter (`slug`, `version`, `name`, `genre`, `context`, `principles`, plus `updated_at` which the loader drops) and a prompt body.

`personas/nietzsche.md` — copy from the predecessor's `../agentic-debate/personas/friedrich-nietzsche.md`, then change the frontmatter `slug` line from `slug: friedrich-nietzsche` to `slug: nietzsche` so `loadPersona('nietzsche', ...)` resolves the file `personas/nietzsche.md`. Leave everything else, including `name: Friedrich Nietzsche`, unchanged.

Use the Read tool on the two predecessor paths and the Write tool to create these; do not hand-retype the prompt bodies.

- [ ] **Step 4: Write the loader**

`src/personas/loader.ts`:

```typescript
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Value } from '@sinclair/typebox/value';
import { PersonaSnapshotSchema } from '../events/schemas/common.js';
import type { PersonaSnapshot } from '../events/types.js';

export class PersonaParseError extends Error {
  public readonly issues: string[];
  constructor(message: string, issues: string[] = []) {
    super(issues.length ? `${message}: ${issues.join('; ')}` : message);
    this.name = 'PersonaParseError';
    this.issues = issues;
  }
}

/**
 * Parse a Markdown persona's YAML-ish frontmatter and body.
 *
 * This is a deliberately small parser, not a general YAML engine: personas use
 * only `key: value` scalars and `key:` followed by `  - item` lists, so that is
 * all it handles. Anything more exotic in a persona file is a reason to simplify
 * the file, not to add a YAML dependency.
 */
export function parseFrontmatter(markdown: string): {
  data: Record<string, string | string[]>;
  body: string;
} {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    throw new PersonaParseError('persona is missing a --- frontmatter fence');
  }
  const [, frontmatter, body] = match;

  const data: Record<string, string | string[]> = {};
  const lines = frontmatter.split('\n');
  let currentListKey: string | null = null;

  for (const line of lines) {
    if (line.trim() === '') continue;

    const listItem = /^\s+-\s+(.*)$/.exec(line);
    if (listItem && currentListKey) {
      (data[currentListKey] as string[]).push(listItem[1].trim());
      continue;
    }

    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!kv) {
      throw new PersonaParseError(`unparseable frontmatter line: ${line}`);
    }
    const [, key, value] = kv;
    if (value.trim() === '') {
      data[key] = [];
      currentListKey = key;
    } else {
      data[key] = value.trim();
      currentListKey = null;
    }
  }

  return { data, body: (body ?? '').trim() };
}

/**
 * Parse a persona into a snapshot with exactly the seven schema fields, then
 * validate it against the closed PersonaSnapshotSchema. Frontmatter keys that
 * are not snapshot fields (e.g. updated_at) are dropped; a missing required
 * field, or the pre-rename `era` in place of `context`, fails validation.
 */
export function parsePersona(markdown: string): PersonaSnapshot {
  const { data, body } = parseFrontmatter(markdown);

  const snapshot = {
    slug: data.slug,
    version: data.version,
    name: data.name,
    genre: data.genre,
    context: data.context,
    principles: data.principles,
    prompt: body,
  } as unknown as PersonaSnapshot;

  const issues = [...Value.Errors(PersonaSnapshotSchema, snapshot)].map(
    (error) => `${error.path || '/'} ${error.message}`,
  );
  if (issues.length > 0) {
    throw new PersonaParseError('persona snapshot is invalid', issues);
  }
  return snapshot;
}

const DEFAULT_PERSONAS_DIR = fileURLToPath(new URL('../../personas', import.meta.url));

/**
 * Read personas/<slug>.md and parse it. The snapshot this returns is what the
 * engine stores in debate_started, so a later edit to the file cannot change
 * what a past debate saw.
 */
export function loadPersona(slug: string, personasDir: string = DEFAULT_PERSONAS_DIR): PersonaSnapshot {
  const path = join(personasDir, `${slug}.md`);
  let markdown: string;
  try {
    markdown = readFileSync(path, 'utf-8');
  } catch {
    throw new PersonaParseError(`persona file not found: ${path}`);
  }
  return parsePersona(markdown);
}
```

- [ ] **Step 5: Run it to verify it passes**

Run: `mise exec -- npx vitest run tests/personas/loader.test.ts`
Expected: PASS, 10 tests (parseFrontmatter 2 + parsePersona 5 + loadPersona 3).

- [ ] **Step 6: Typecheck**

Run: `mise exec -- npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/personas tests/personas personas/
git commit -m "feat(personas): add the Markdown persona loader with two personas

Personas are frontmatter + body Markdown, parsed into a snapshot with exactly
the seven closed-schema fields and validated on load; non-snapshot keys such as
updated_at are dropped. The parser is a small key/value+list reader, not a YAML
dependency. A persona using the pre-rename 'era' field instead of 'context'
fails validation, so generic naming is a test rather than an intention."
```

---

### Task 5: Visibility contexts

**Files:**
- Create: `src/visibility/contexts.ts`
- Test: `tests/visibility/contexts.test.ts`

**Interfaces:**
- Consumes: `StoredEvent` from `@/store/sqlite.js`; `DebaterRoleKey` from `@/events/enums.js`; `TurnAcceptedPayload` from `@/events/types.js`.
- Produces:
  - From `@/visibility/contexts.ts`: `buildDebaterContext(events: StoredEvent[], speakerNames: Record<DebaterRoleKey, string>): string`, `buildJudgeContext(events: StoredEvent[], speakerNames: Record<DebaterRoleKey, string>): string`

- [ ] **Step 1: Write the failing test**

`tests/visibility/contexts.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import type { StoredEvent } from '@/store/sqlite.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';

const NAMES = { debater_a: 'Socrates', debater_b: 'Nietzsche' } as const;

function stored(seq: number, eventType: string, payload: unknown): StoredEvent {
  return {
    debate_id: 'd1',
    sequence_number: seq,
    event_type: eventType,
    actor_type: 'engine',
    actor_id: null,
    payload,
    created_at: '2026-07-17T00:00:00Z',
  };
}

// A stream with two accepted turns, one rejected attempt in between, and a
// final RFD. Debaters must see only the two accepted turns.
const STREAM: StoredEvent[] = [
  stored(1, 'debate_started', {}),
  stored(2, 'round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
  stored(3, 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(4, 'turn_rejected', { role_key: 'debater_b', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }),
  stored(5, 'turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(6, 'final_result_recorded', { rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'judge reasoning that debaters must never see' } }),
];

describe('buildDebaterContext', () => {
  it('includes only accepted turns, in sequence order', () => {
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).toContain('Socrates: The examined life.');
    expect(context).toContain('Nietzsche: God is dead.');
  });

  it('never exposes a rejected attempt', () => {
    // There is no rejected text to leak here (rejections carry a code, not
    // text), but the reason code and the concept of a rejected attempt must
    // not appear either.
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).not.toContain('empty_output');
    expect(context).not.toContain('attempt');
    expect(context).not.toContain('rejected');
  });

  it('never exposes judge reasoning', () => {
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).not.toContain('judge reasoning that debaters must never see');
    expect(context).not.toContain('framework_integrity');
  });

  it('returns an empty string when no turns have been accepted yet', () => {
    const preTurns = STREAM.slice(0, 2);
    expect(buildDebaterContext(preTurns, NAMES)).toBe('');
  });

  it('orders turns by sequence number even if the input is shuffled', () => {
    const shuffled = [STREAM[4], STREAM[2]] as StoredEvent[];
    const context = buildDebaterContext(shuffled, NAMES);
    expect(context.indexOf('Socrates')).toBeLessThan(context.indexOf('Nietzsche'));
  });
});

describe('buildJudgeContext', () => {
  it('includes every accepted turn', () => {
    const context = buildJudgeContext(STREAM, NAMES);
    expect(context).toContain('Socrates: The examined life.');
    expect(context).toContain('Nietzsche: God is dead.');
  });

  it('does not include rejected attempts or the RFD it is about to produce', () => {
    const context = buildJudgeContext(STREAM, NAMES);
    expect(context).not.toContain('empty_output');
    expect(context).not.toContain('judge reasoning that debaters must never see');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `mise exec -- npx vitest run tests/visibility/contexts.test.ts`
Expected: FAIL — cannot resolve `@/visibility/contexts.js`.

- [ ] **Step 3: Write the implementation**

`src/visibility/contexts.ts`:

```typescript
import type { DebaterRoleKey } from '../events/enums.js';
import type { TurnAcceptedPayload } from '../events/types.js';
import type { StoredEvent } from '../store/sqlite.js';

/**
 * Reconstruct the visible transcript from a debate's event stream: the text of
 * accepted turns only, in sequence order, labeled by speaker name.
 *
 * Both debaters and the judge see exactly this — the accepted turns and nothing
 * else. Rejected attempts (turn_rejected carries a reason code, never leaked),
 * the judge's own RFD, and all internal state are excluded by construction: the
 * function reads only turn_accepted events. This is the enforcement point for
 * the design's strict visibility rule, so it filters by event_type rather than
 * trusting callers to pass a pre-filtered stream.
 */
function acceptedTranscript(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return [...events]
    .filter((event) => event.event_type === 'turn_accepted')
    .sort((a, b) => a.sequence_number - b.sequence_number)
    .map((event) => {
      const payload = event.payload as TurnAcceptedPayload;
      const name = speakerNames[payload.role_key];
      return `${name}: ${payload.text}`;
    })
    .join('\n\n');
}

/** The context a debater is given before producing a turn. Accepted turns only. */
export function buildDebaterContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return acceptedTranscript(events, speakerNames);
}

/** The context the judge evaluates at the end. The same accepted transcript. */
export function buildJudgeContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return acceptedTranscript(events, speakerNames);
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `mise exec -- npx vitest run tests/visibility/contexts.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Run the full suite and typecheck**

Run: `mise exec -- npx vitest run && mise exec -- npx tsc --noEmit --pretty false`
Expected: all tests pass (Part 1's 71 + Part 2's additions); typecheck silent.

- [ ] **Step 6: Commit**

```bash
git add src/visibility tests/visibility
git commit -m "feat(visibility): add debater and judge context builders

Both contexts reconstruct the transcript from accepted turns only, filtering by
event_type rather than trusting a pre-filtered stream, so a rejected attempt,
the judge's RFD, or any internal state cannot leak into what a debater sees.
This is the enforcement point for the design's strict visibility rule."
```

---

## Self-Review

**Spec coverage for Part 2 (the deterministic subset):**
- Config validation + defaults + the anti-theater meta-test + per-field boundary tests → Task 1. Runtime-effect tests deferred to Part 3 (documented in the task), because the effect is unobservable without the engine.
- State machine (transitions, terminal states, the baked-in `final_result_recorded` running→running) → Task 2.
- `LlmPort` + `CannedLlm` → Task 3. The design's "no sessions" and "canned replay free on day one" both rest on this seam.
- Persona loader (frontmatter + body, snapshot, closed-schema validation, `era` rejected) → Task 4, with Socrates and Nietzsche as data.
- Visibility contexts (accepted turns only) → Task 5.

**Deferred to Part 3:** roles (debater/judge prompt builders), the engine turn loop + lifecycle + retry + timeout + persistence against `CannedLlm`, and `PiLlm` (the `@earendil-works/pi-ai@0.80.10` adapter — verify its `completeSimple`/`getModel` signatures at build time). **Deferred to Part 4:** replay, export, CLI, docs (SPEC ≤200 lines, README, generated SCHEMA, ISSUES.md), acceptance-criteria suite, and the adversarial review gate.

**Placeholder scan:** no TBD/TODO; every code step carries complete code; the only "copy from predecessor" step (persona files) names exact source paths and says to use Read/Write rather than retype.

**Type consistency:** `ConfigSnapshot` and `PersonaSnapshot` are imported from Part 1, never redefined. `validateConfig → ConfigSnapshot` (Task 1) is what the Part 3 engine will consume alongside `STATE_TRANSITIONS`/`assertLegalTransition` (Task 2), `LlmPort` (Task 3), `loadPersona → PersonaSnapshot` (Task 4), and `buildDebaterContext`/`buildJudgeContext` (Task 5). `CompletionRequest.role` is `RoleKey` (all three roles); `CannedScript` is keyed by `RoleKey`; the visibility builders take `Record<DebaterRoleKey, string>` (only the two speakers have names in the transcript). `TurnAcceptedPayload.role_key` is `DebaterRoleKey`, matching the `speakerNames` index.

**Known seam for Part 3 (carried from Part 1's review):** the store's `transact` is synchronous, so the engine must resolve every `LlmPort.complete` call (which is async) *before* opening a transaction, then persist inside the transaction. The `CannedLlm` delay and the real network call both happen outside `transact`. Part 3's engine tasks must state this explicitly.
