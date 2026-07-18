# agentic-debate-v2 Core — Part 1: Events and Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the validated event layer and the atomic SQLite store — the two invariants the predecessor retrofitted in Phases 1 and 2 — before any code that persists anything exists.

**Architecture:** A shared set of TypeScript string-literal unions is the single source of truth for event types, actor types, debate states, rejection reason codes, and role keys. TypeBox schemas per event type derive from those unions; event payload types derive from the schemas via `Static<>`. SQLite `CHECK` constraints are generated from the same unions. The store exposes a transaction-only write API, and `appendEvent` accepts only a branded `ValidatedEvent`, so neither an unvalidated write nor a non-atomic write is representable.

**Tech Stack:** TypeScript 5.8 (ESM, `"type": "module"`), Node 20+, better-sqlite3, @sinclair/typebox, vitest, tsx.

**Source design:** `docs/superpowers/specs/2026-07-16-agentic-debate-v2-design.md` (approved 2026-07-16).

## Global Constraints

- Node 20+. `"type": "module"` — all relative imports carry the `.js` extension, including in TypeScript source.
- Scope is core only. Do not add observability, pricing/cost, redaction, retention, resumption, stats, rollups, extension flags, a second genre, or a moderator LLM. If a task seems to want one, stop and ask.
- No module may be named `orchestrator`.
- Every event type has a TypeBox schema **before** the first persist call exists.
- `appendEvent` and `setState` require a transaction handle. Never add an overload that does not.
- `usage` is token counts only: `{ input_tokens, output_tokens }`. No cost field anywhere in the core.
- Role keys are generic: `debater_a`, `debater_b`, `judge`. Persona frontmatter fields are `slug`, `version`, `name`, `genre`, `context`, `principles`. Never `era` or `doctrine`.
- Conventional Commits. Commit at the end of every task.
- Working directory is `the repo root` throughout.

## File Structure

| File | Responsibility |
|---|---|
| `package.json`, `tsconfig.json`, `vitest.config.ts` | Scaffold |
| `src/events/enums.ts` | The five string-literal unions. Single source of truth. |
| `src/events/schemas/common.ts` | Shared TypeBox fragments (`UsageSchema`, `KpisSchema`) |
| `src/events/schemas/index.ts` | `EVENT_PAYLOAD_SCHEMAS`: event type → TypeBox schema |
| `src/events/types.ts` | Payload types inferred via `Static<>`; `DebateEvent`, `ValidatedEvent` |
| `src/events/validate.ts` | `validateEvent` — dispatch on `event_type`, validate payload, brand |
| `src/store/schema.ts` | DDL, with CHECK constraints generated from `enums.ts` |
| `src/store/sqlite.ts` | `SqliteStore`: `transact` / `appendEvent` / `setState` / `readStream` |
| `tests/events/fixtures/<event_type>/{valid,invalid}.json` | Per-type fixtures |
| `tests/events/validate.test.ts` | Fixture-driven validator tests |
| `tests/store/sqlite.test.ts` | Atomicity, sequence ordering, CHECK enforcement |

Part 2 (engine, config, roles) and Part 3 (replay, export, CLI, docs, gate) are separate plan documents. This plan ends with a store that provably cannot be written to non-atomically.

---

### Task 1: Scaffold and shared enums

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `src/events/enums.ts`
- Test: `tests/events/enums.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: `EVENT_TYPES`, `ACTOR_TYPES`, `DEBATE_STATES`, `REJECTION_REASON_CODES`, `ROLE_KEYS` (all `readonly string[]` via `as const`), and the derived types `EventType`, `ActorType`, `DebateState`, `RejectionReasonCode`, `RoleKey`. Every later task imports from here rather than restating a literal.

- [ ] **Step 1: Create the scaffold files**

`package.json`:

```json
{
  "name": "agentic-debate-v2",
  "version": "0.0.1",
  "type": "module",
  "private": true,
  "description": "Event-sourced AI debate system: hardened core",
  "scripts": {
    "test": "vitest",
    "test:run": "vitest run",
    "typecheck": "tsc --noEmit --pretty false"
  },
  "dependencies": {
    "@mariozechner/pi-ai": "^0.67.6",
    "@sinclair/typebox": "^0.34.49",
    "better-sqlite3": "^11.8.1"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.12",
    "@types/node": "^22.10.0",
    "tsx": "^4.19.4",
    "typescript": "^5.8.3",
    "vitest": "^3.0.9"
  }
}
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "lib": ["ES2022"],
    "types": ["node"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "outDir": "dist",
    "rootDir": ".",
    "baseUrl": ".",
    "paths": { "@/*": ["src/*"] }
  },
  "include": ["src/**/*", "tests/**/*"]
}
```

`vitest.config.ts`:

```typescript
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
```

`.gitignore`:

```
node_modules/
dist/
*.db
*.db-journal
.env
```

- [ ] **Step 2: Install dependencies**

Run: `npm install`
Expected: completes without error; `node_modules/` and `package-lock.json` exist.

- [ ] **Step 3: Write the failing test**

`tests/events/enums.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import {
  EVENT_TYPES,
  ACTOR_TYPES,
  DEBATE_STATES,
  REJECTION_REASON_CODES,
  ROLE_KEYS,
} from '@/events/enums.js';

describe('enums', () => {
  it('declares exactly the ten core event types', () => {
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
    ]);
  });

  it('declares actor types', () => {
    expect([...ACTOR_TYPES]).toEqual(['engine', 'debater', 'judge']);
  });

  it('declares debate states', () => {
    expect([...DEBATE_STATES]).toEqual([
      'pending',
      'running',
      'completed',
      'failed',
      'aborted',
    ]);
  });

  it('declares rejection reason codes', () => {
    expect([...REJECTION_REASON_CODES]).toEqual([
      'empty_output',
      'length_exceeded',
      'timeout',
    ]);
  });

  it('declares generic role keys, never persona- or genre-specific ones', () => {
    expect([...ROLE_KEYS]).toEqual(['debater_a', 'debater_b', 'judge']);
  });

  it('has no duplicate members in any enum', () => {
    for (const members of [
      EVENT_TYPES,
      ACTOR_TYPES,
      DEBATE_STATES,
      REJECTION_REASON_CODES,
      ROLE_KEYS,
    ]) {
      expect(new Set(members).size).toBe(members.length);
    }
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npx vitest run tests/events/enums.test.ts`
Expected: FAIL — cannot resolve `@/events/enums.js`.

- [ ] **Step 5: Write the implementation**

`src/events/enums.ts`:

```typescript
/**
 * Single source of truth for every closed set of string values in the system.
 *
 * These unions feed three consumers that must never disagree:
 *   1. TypeBox schemas (src/events/schemas/)
 *   2. SQLite CHECK constraints (src/store/schema.ts)
 *   3. TypeScript types (below)
 *
 * The predecessor kept these as free text in the database until a migration
 * added pgEnum, and kept rejection reasons as error-message substrings until a
 * later phase typed them. Both classes of bug are unrepresentable if every
 * consumer derives from this file.
 */

export const EVENT_TYPES = [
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
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const ACTOR_TYPES = ['engine', 'debater', 'judge'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const DEBATE_STATES = [
  'pending',
  'running',
  'completed',
  'failed',
  'aborted',
] as const;
export type DebateState = (typeof DEBATE_STATES)[number];

export const REJECTION_REASON_CODES = [
  'empty_output',
  'length_exceeded',
  'timeout',
] as const;
export type RejectionReasonCode = (typeof REJECTION_REASON_CODES)[number];

export const ROLE_KEYS = ['debater_a', 'debater_b', 'judge'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** The two role keys that take debate turns, in fixed alternating order. */
export const DEBATER_ROLE_KEYS = ['debater_a', 'debater_b'] as const;
export type DebaterRoleKey = (typeof DEBATER_ROLE_KEYS)[number];

/** Terminal states. A debate in one of these accepts no further transitions. */
export const TERMINAL_STATES = ['completed', 'failed', 'aborted'] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];

export const JUDGE_ERROR_KINDS = ['parse_error', 'validation_error'] as const;
export type JudgeErrorKind = (typeof JUDGE_ERROR_KINDS)[number];
```

- [ ] **Step 6: Run test to verify it passes**

Run: `npx vitest run tests/events/enums.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 7: Typecheck**

Run: `npx tsc --noEmit --pretty false`
Expected: no output (clean).

- [ ] **Step 8: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore src/events/enums.ts tests/events/enums.test.ts
git commit -m "feat(events): add scaffold and shared enums

The five closed string sets are declared once and derived everywhere:
TypeBox schemas, SQLite CHECK constraints, and TypeScript types all read
from this file, so the three can never disagree."
```

---

### Task 2: Event payload schemas

**Files:**
- Create: `src/events/schemas/common.ts`, `src/events/schemas/index.ts`, `src/events/types.ts`
- Test: `tests/events/schemas.test.ts`

**Interfaces:**
- Consumes: `EVENT_TYPES`, `EventType`, `ACTOR_TYPES`, `DEBATE_STATES`, `REJECTION_REASON_CODES`, `ROLE_KEYS`, `JUDGE_ERROR_KINDS` from `@/events/enums.js`.
- Produces:
  - `EVENT_PAYLOAD_SCHEMAS: Record<EventType, TSchema>` from `@/events/schemas/index.js`
  - From `@/events/types.ts`: `UsageTotals`, `Kpis`, `Rfd`, `PersonaSnapshot`, `ConfigSnapshot`, and one payload type per event type (`DebateStartedPayload`, `RoundStartedPayload`, `TurnAcceptedPayload`, `TurnRejectedPayload`, `RoundCompletedPayload`, `FinalResultRecordedPayload`, `JudgeEvaluationFailedPayload`, `DebateCompletedPayload`, `DebateFailedPayload`, `DebateAbortedPayload`), plus `PayloadFor<E extends EventType>`.

- [ ] **Step 1: Write the failing test**

`tests/events/schemas.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import type { Static } from '@sinclair/typebox';
import { EVENT_TYPES } from '@/events/enums.js';
import { EVENT_PAYLOAD_SCHEMAS } from '@/events/schemas/index.js';
import { DebaterRoleKeySchema } from '@/events/schemas/common.js';

describe('EVENT_PAYLOAD_SCHEMAS', () => {
  it('has a schema for every event type and no extras', () => {
    expect(Object.keys(EVENT_PAYLOAD_SCHEMAS).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('rejects unknown properties on every schema', () => {
    // additionalProperties: false is what stops a typo'd payload field from
    // being silently persisted. Assert it holds for all of them at once.
    for (const eventType of EVENT_TYPES) {
      const schema = EVENT_PAYLOAD_SCHEMAS[eventType] as { additionalProperties?: unknown };
      expect(schema.additionalProperties, `${eventType} must be closed`).toBe(false);
    }
  });

  it('validates a well-formed turn_accepted payload', () => {
    const payload = {
      role_key: 'debater_a',
      round: 1,
      text: 'Virtue is knowledge.',
      usage: { input_tokens: 100, output_tokens: 50 },
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted, payload)).toBe(true);
  });

  it('rejects a turn_accepted payload carrying a cost field', () => {
    // The core has no cost anywhere. A closed schema is what enforces it.
    const payload = {
      role_key: 'debater_a',
      round: 1,
      text: 'Virtue is knowledge.',
      usage: { input_tokens: 100, output_tokens: 50, cost_usd: 0.02 },
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted, payload)).toBe(false);
  });

  it('rejects a turn_rejected payload whose reason is a free-text string', () => {
    const payload = {
      role_key: 'debater_a',
      round: 1,
      attempt: 1,
      rejection_reason_code: 'LLM call exceeded turn_timeout_ms=5000',
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_rejected, payload)).toBe(false);
  });

  it('preserves literal types through literalUnion, so Static<> is a union not string', () => {
    // A type-level assertion. If literalUnion widens to TLiteral<string>,
    // Static<> yields `string` and every inferred payload type silently
    // loosens — the exact drift that inferring from schemas is meant to stop.
    type RoleKeyFromSchema = Static<typeof DebaterRoleKeySchema>;
    const ok: RoleKeyFromSchema = 'debater_a';
    // @ts-expect-error 'judge' is not a debater role key
    const bad: RoleKeyFromSchema = 'judge';
    expect(ok).toBe('debater_a');
    expect(bad).toBe('judge');
  });

  it('constrains KPI scores to 1-5 integers', () => {
    const rfd = (clash: number) => ({
      rfd: {
        debater_a: { clash, impact: 3, framework_integrity: 3 },
        debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
        rationale: 'because',
      },
    });
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(5))).toBe(true);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(0))).toBe(false);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(6))).toBe(false);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(3.5))).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/events/schemas.test.ts`
Expected: FAIL — cannot resolve `@/events/schemas/index.js`.

- [ ] **Step 3: Write the shared schema fragments**

`src/events/schemas/common.ts`:

```typescript
import { Type, type TLiteral, type TUnion } from '@sinclair/typebox';
import {
  ACTOR_TYPES,
  DEBATE_STATES,
  DEBATER_ROLE_KEYS,
  JUDGE_ERROR_KINDS,
  REJECTION_REASON_CODES,
  ROLE_KEYS,
} from '../enums.js';

/**
 * Build a TypeBox union of string literals from a readonly tuple of strings.
 *
 * The mapped-tuple return type is load-bearing, not decoration. Without it,
 * `members.map()` widens to `TLiteral<string>[]` and `Static<>` of the result
 * is `string` — which would quietly defeat the whole point of inferring types
 * from schemas, leaving `role_key` typed as `string` instead of
 * `'debater_a' | 'debater_b'`. Task 2's type-level test pins this.
 */
export function literalUnion<T extends readonly string[]>(
  members: T,
): TUnion<{ -readonly [K in keyof T]: TLiteral<T[K] & string> }> {
  return Type.Union(
    members.map((m) => Type.Literal(m)),
  ) as TUnion<{ -readonly [K in keyof T]: TLiteral<T[K] & string> }>;
}

export const ActorTypeSchema = literalUnion(ACTOR_TYPES);
export const DebateStateSchema = literalUnion(DEBATE_STATES);
export const RoleKeySchema = literalUnion(ROLE_KEYS);
export const DebaterRoleKeySchema = literalUnion(DEBATER_ROLE_KEYS);
export const RejectionReasonCodeSchema = literalUnion(REJECTION_REASON_CODES);
export const JudgeErrorKindSchema = literalUnion(JUDGE_ERROR_KINDS);

/**
 * Token counts only. No cost field: pi-ai reports a computed cost, but
 * surfacing it is a post-gate decision, so the core has no place to put it.
 * additionalProperties: false is what makes that a build-time fact.
 */
export const UsageSchema = Type.Object(
  {
    input_tokens: Type.Integer({ minimum: 0 }),
    output_tokens: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

const KpiScore = Type.Integer({ minimum: 1, maximum: 5 });

/** Three KPIs per debater, each 1-5, unweighted sum. */
export const KpisSchema = Type.Object(
  {
    clash: KpiScore,
    impact: KpiScore,
    framework_integrity: KpiScore,
  },
  { additionalProperties: false },
);

export const RfdSchema = Type.Object(
  {
    debater_a: KpisSchema,
    debater_b: KpisSchema,
    rationale: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

/**
 * The persona as it existed when the debate started. Snapshotted so a later
 * edit to personas/<slug>.md can never change what a past debate saw.
 */
export const PersonaSnapshotSchema = Type.Object(
  {
    slug: Type.String({ minLength: 1 }),
    version: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 1 }),
    genre: Type.String({ minLength: 1 }),
    context: Type.String({ minLength: 1 }),
    principles: Type.Array(Type.String({ minLength: 1 })),
    prompt: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const ConfigSnapshotSchema = Type.Object(
  {
    max_rounds: Type.Integer({ minimum: 1 }),
    max_retries_per_turn: Type.Integer({ minimum: 1 }),
    turn_timeout_ms: Type.Integer({ minimum: 1 }),
    max_turn_length: Type.Integer({ minimum: 1 }),
    judge_enabled: Type.Boolean(),
    model: Type.Object(
      {
        debater_a: Type.String({ minLength: 1 }),
        debater_b: Type.String({ minLength: 1 }),
        judge: Type.String({ minLength: 1 }),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
```

- [ ] **Step 4: Write the per-event schemas**

`src/events/schemas/index.ts`:

```typescript
import { Type, type TSchema } from '@sinclair/typebox';
import type { EventType } from '../enums.js';
import {
  ConfigSnapshotSchema,
  DebaterRoleKeySchema,
  JudgeErrorKindSchema,
  PersonaSnapshotSchema,
  RejectionReasonCodeSchema,
  RfdSchema,
  UsageSchema,
} from './common.js';

const closed = { additionalProperties: false } as const;

export const DebateStartedSchema = Type.Object(
  {
    topic: Type.String({ minLength: 1 }),
    genre: Type.String({ minLength: 1 }),
    config: ConfigSnapshotSchema,
    personas: Type.Object(
      { debater_a: PersonaSnapshotSchema, debater_b: PersonaSnapshotSchema },
      closed,
    ),
    judge_prompt: Type.Object(
      { path: Type.String({ minLength: 1 }), body: Type.String({ minLength: 1 }) },
      closed,
    ),
  },
  closed,
);

export const RoundStartedSchema = Type.Object(
  {
    round: Type.Integer({ minimum: 1 }),
    speaker_order: Type.Array(DebaterRoleKeySchema, { minItems: 2, maxItems: 2 }),
  },
  closed,
);

export const TurnAcceptedSchema = Type.Object(
  {
    role_key: DebaterRoleKeySchema,
    round: Type.Integer({ minimum: 1 }),
    text: Type.String({ minLength: 1 }),
    usage: UsageSchema,
  },
  closed,
);

export const TurnRejectedSchema = Type.Object(
  {
    role_key: DebaterRoleKeySchema,
    round: Type.Integer({ minimum: 1 }),
    attempt: Type.Integer({ minimum: 1 }),
    rejection_reason_code: RejectionReasonCodeSchema,
  },
  closed,
);

export const RoundCompletedSchema = Type.Object(
  { round: Type.Integer({ minimum: 1 }) },
  closed,
);

export const FinalResultRecordedSchema = Type.Object({ rfd: RfdSchema }, closed);

export const JudgeEvaluationFailedSchema = Type.Object(
  {
    error_kind: JudgeErrorKindSchema,
    error_message: Type.String({ minLength: 1 }),
  },
  closed,
);

const UsageSummarySchema = Type.Object(
  {
    total: UsageSchema,
    by_role: Type.Object(
      {
        debater_a: UsageSchema,
        debater_b: UsageSchema,
        judge: UsageSchema,
      },
      closed,
    ),
    llm_call_count: Type.Integer({ minimum: 0 }),
  },
  closed,
);

export const DebateCompletedSchema = Type.Object(
  { usage_summary: UsageSummarySchema },
  closed,
);

export const DebateFailedSchema = Type.Object(
  {
    reason: Type.String({ minLength: 1 }),
    usage_summary: UsageSummarySchema,
  },
  closed,
);

export const DebateAbortedSchema = Type.Object(
  {
    reason: Type.String({ minLength: 1 }),
    usage_summary: UsageSummarySchema,
  },
  closed,
);

/**
 * Event type to payload schema. validateEvent dispatches on this map, so an
 * event type absent here cannot be persisted at all.
 */
export const EVENT_PAYLOAD_SCHEMAS: Record<EventType, TSchema> = {
  debate_started: DebateStartedSchema,
  round_started: RoundStartedSchema,
  turn_accepted: TurnAcceptedSchema,
  turn_rejected: TurnRejectedSchema,
  round_completed: RoundCompletedSchema,
  final_result_recorded: FinalResultRecordedSchema,
  judge_evaluation_failed: JudgeEvaluationFailedSchema,
  debate_completed: DebateCompletedSchema,
  debate_failed: DebateFailedSchema,
  debate_aborted: DebateAbortedSchema,
};
```

- [ ] **Step 5: Write the inferred types**

`src/events/types.ts`:

```typescript
import type { Static } from '@sinclair/typebox';
import type { ActorType, EventType } from './enums.js';
import type {
  ConfigSnapshotSchema,
  KpisSchema,
  PersonaSnapshotSchema,
  RfdSchema,
  UsageSchema,
} from './schemas/common.js';
import type {
  DebateAbortedSchema,
  DebateCompletedSchema,
  DebateFailedSchema,
  DebateStartedSchema,
  FinalResultRecordedSchema,
  JudgeEvaluationFailedSchema,
  RoundCompletedSchema,
  RoundStartedSchema,
  TurnAcceptedSchema,
  TurnRejectedSchema,
} from './schemas/index.js';

/**
 * Every type below is inferred from its schema with Static<>. The type is
 * derived, not parallel, so schema and type cannot drift — which is the
 * failure the predecessor's hand-maintained narrative schema doc suffered.
 */
export type UsageTotals = Static<typeof UsageSchema>;
export type Kpis = Static<typeof KpisSchema>;
export type Rfd = Static<typeof RfdSchema>;
export type PersonaSnapshot = Static<typeof PersonaSnapshotSchema>;
export type ConfigSnapshot = Static<typeof ConfigSnapshotSchema>;

export type DebateStartedPayload = Static<typeof DebateStartedSchema>;
export type RoundStartedPayload = Static<typeof RoundStartedSchema>;
export type TurnAcceptedPayload = Static<typeof TurnAcceptedSchema>;
export type TurnRejectedPayload = Static<typeof TurnRejectedSchema>;
export type RoundCompletedPayload = Static<typeof RoundCompletedSchema>;
export type FinalResultRecordedPayload = Static<typeof FinalResultRecordedSchema>;
export type JudgeEvaluationFailedPayload = Static<typeof JudgeEvaluationFailedSchema>;
export type DebateCompletedPayload = Static<typeof DebateCompletedSchema>;
export type DebateFailedPayload = Static<typeof DebateFailedSchema>;
export type DebateAbortedPayload = Static<typeof DebateAbortedSchema>;

export interface EventPayloadMap {
  debate_started: DebateStartedPayload;
  round_started: RoundStartedPayload;
  turn_accepted: TurnAcceptedPayload;
  turn_rejected: TurnRejectedPayload;
  round_completed: RoundCompletedPayload;
  final_result_recorded: FinalResultRecordedPayload;
  judge_evaluation_failed: JudgeEvaluationFailedPayload;
  debate_completed: DebateCompletedPayload;
  debate_failed: DebateFailedPayload;
  debate_aborted: DebateAbortedPayload;
}

export type PayloadFor<E extends EventType> = EventPayloadMap[E];

/** An event as constructed by a caller, before validation. */
export interface DebateEvent<E extends EventType = EventType> {
  debate_id: string;
  event_type: E;
  actor_type: ActorType;
  /** Role key for debater/judge actors; null for the engine. */
  actor_id: string | null;
  payload: PayloadFor<E>;
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `npx vitest run tests/events/schemas.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 7: Typecheck**

Run: `npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 8: Commit**

```bash
git add src/events/schemas src/events/types.ts tests/events/schemas.test.ts
git commit -m "feat(events): add TypeBox payload schemas for all ten event types

Schemas exist before any persist call does. Payload types are inferred with
Static<>, so schema and type cannot drift. Every schema is closed
(additionalProperties: false), which is what keeps a cost field or a
free-text rejection reason from being persisted by accident."
```

---

### Task 3: Event validator

**Files:**
- Create: `src/events/validate.ts`
- Create: `tests/events/fixtures/<event_type>/valid.json` and `invalid.json` (10 directories)
- Test: `tests/events/validate.test.ts`

**Interfaces:**
- Consumes: `EVENT_PAYLOAD_SCHEMAS`, `DebateEvent`, `EVENT_TYPES`, `ACTOR_TYPES`.
- Produces: `ValidatedEvent` (branded type), `validateEvent(event: DebateEvent): ValidatedEvent` (throws `EventValidationError`), `EventValidationError` (carries `event_type` and `issues: string[]`).

- [ ] **Step 1: Write the failing test**

`tests/events/validate.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_TYPES } from '@/events/enums.js';
import { validateEvent, EventValidationError } from '@/events/validate.js';
import type { DebateEvent } from '@/events/types.js';

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));

function readFixture(eventType: string, kind: 'valid' | 'invalid'): unknown[] {
  const path = join(FIXTURES, eventType, `${kind}.json`);
  return JSON.parse(readFileSync(path, 'utf-8')) as unknown[];
}

describe('validateEvent', () => {
  it('has a fixture directory for every event type', () => {
    // The predecessor's per-type valid/invalid fixture pattern, kept. This
    // meta-assertion is what stops a new event type from shipping untested.
    const dirs = readdirSync(FIXTURES).sort();
    expect(dirs).toEqual([...EVENT_TYPES].sort());
    for (const eventType of EVENT_TYPES) {
      expect(existsSync(join(FIXTURES, eventType, 'valid.json'))).toBe(true);
      expect(existsSync(join(FIXTURES, eventType, 'invalid.json'))).toBe(true);
    }
  });

  for (const eventType of EVENT_TYPES) {
    it(`accepts every valid ${eventType} fixture`, () => {
      const cases = readFixture(eventType, 'valid');
      expect(cases.length).toBeGreaterThan(0);
      for (const payload of cases) {
        const event = {
          debate_id: 'd1',
          event_type: eventType,
          actor_type: 'engine',
          actor_id: null,
          payload,
        } as unknown as DebateEvent;
        expect(() => validateEvent(event), JSON.stringify(payload)).not.toThrow();
      }
    });

    it(`rejects every invalid ${eventType} fixture`, () => {
      const cases = readFixture(eventType, 'invalid');
      expect(cases.length).toBeGreaterThan(0);
      for (const payload of cases) {
        const event = {
          debate_id: 'd1',
          event_type: eventType,
          actor_type: 'engine',
          actor_id: null,
          payload,
        } as unknown as DebateEvent;
        expect(() => validateEvent(event), JSON.stringify(payload)).toThrow(
          EventValidationError,
        );
      }
    });
  }

  it('rejects an unknown event type', () => {
    const event = {
      debate_id: 'd1',
      event_type: 'debate_vibed',
      actor_type: 'engine',
      actor_id: null,
      payload: {},
    } as unknown as DebateEvent;
    expect(() => validateEvent(event)).toThrow(/unknown event_type/i);
  });

  it('rejects an unknown actor type', () => {
    const event = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'moderator',
      actor_id: null,
      payload: { round: 1 },
    } as unknown as DebateEvent;
    expect(() => validateEvent(event)).toThrow(/unknown actor_type/i);
  });

  it('rejects a blank debate_id', () => {
    const event = {
      debate_id: '',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    } as unknown as DebateEvent;
    expect(() => validateEvent(event)).toThrow(/debate_id/i);
  });

  it('reports every schema issue, not just the first', () => {
    const event = {
      debate_id: 'd1',
      event_type: 'turn_accepted',
      actor_type: 'debater',
      actor_id: 'debater_a',
      payload: { role_key: 'debater_z', round: 0, text: '', usage: {} },
    } as unknown as DebateEvent;
    try {
      validateEvent(event);
      throw new Error('expected validateEvent to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EventValidationError);
      expect((error as EventValidationError).issues.length).toBeGreaterThan(1);
      expect((error as EventValidationError).event_type).toBe('turn_accepted');
    }
  });

  it('returns the event so it can be passed straight to the store', () => {
    const event: DebateEvent = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    };
    expect(validateEvent(event)).toMatchObject({ event_type: 'round_completed' });
  });
});
```

- [ ] **Step 2: Write the fixtures**

Create ten directories under `tests/events/fixtures/`. Each `valid.json` and `invalid.json` is a JSON array of **payloads** (not whole events).

`tests/events/fixtures/debate_started/valid.json`:

```json
[
  {
    "topic": "Is the examined life worth living?",
    "genre": "philosophy",
    "config": {
      "max_rounds": 3,
      "max_retries_per_turn": 2,
      "turn_timeout_ms": 60000,
      "max_turn_length": 4000,
      "judge_enabled": true,
      "model": { "debater_a": "zai/glm-5.1", "debater_b": "zai/glm-5.1", "judge": "zai/glm-5.1" }
    },
    "personas": {
      "debater_a": {
        "slug": "socrates",
        "version": "socrates_v1",
        "name": "Socrates",
        "genre": "philosophy",
        "context": "c. 470-399 BCE, Classical Athens",
        "principles": ["The examined life"],
        "prompt": "You are Socrates."
      },
      "debater_b": {
        "slug": "nietzsche",
        "version": "nietzsche_v1",
        "name": "Friedrich Nietzsche",
        "genre": "philosophy",
        "context": "1844-1900, Germany",
        "principles": ["Will to power"],
        "prompt": "You are Friedrich Nietzsche."
      }
    },
    "judge_prompt": { "path": "prompts/philosophy/judge.md", "body": "You are the judge." }
  }
]
```

`tests/events/fixtures/debate_started/invalid.json` — each entry breaks exactly one rule:

```json
[
  {},
  {
    "topic": "",
    "genre": "philosophy",
    "config": {
      "max_rounds": 3,
      "max_retries_per_turn": 2,
      "turn_timeout_ms": 60000,
      "max_turn_length": 4000,
      "judge_enabled": true,
      "model": { "debater_a": "m", "debater_b": "m", "judge": "m" }
    },
    "personas": {
      "debater_a": { "slug": "s", "version": "v", "name": "S", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" },
      "debater_b": { "slug": "n", "version": "v", "name": "N", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" }
    },
    "judge_prompt": { "path": "p", "body": "b" }
  },
  {
    "topic": "t",
    "genre": "philosophy",
    "config": {
      "max_rounds": 0,
      "max_retries_per_turn": 2,
      "turn_timeout_ms": 60000,
      "max_turn_length": 4000,
      "judge_enabled": true,
      "model": { "debater_a": "m", "debater_b": "m", "judge": "m" }
    },
    "personas": {
      "debater_a": { "slug": "s", "version": "v", "name": "S", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" },
      "debater_b": { "slug": "n", "version": "v", "name": "N", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" }
    },
    "judge_prompt": { "path": "p", "body": "b" }
  },
  {
    "topic": "t",
    "genre": "philosophy",
    "config": {
      "max_rounds": 3,
      "max_retries_per_turn": 0,
      "turn_timeout_ms": 60000,
      "max_turn_length": 4000,
      "judge_enabled": true,
      "model": { "debater_a": "m", "debater_b": "m", "judge": "m" }
    },
    "personas": {
      "debater_a": { "slug": "s", "version": "v", "name": "S", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" },
      "debater_b": { "slug": "n", "version": "v", "name": "N", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" }
    },
    "judge_prompt": { "path": "p", "body": "b" }
  },
  {
    "topic": "t",
    "genre": "philosophy",
    "config": {
      "max_rounds": 3,
      "max_retries_per_turn": 2,
      "turn_timeout_ms": 60000,
      "max_turn_length": 4000,
      "judge_enabled": true,
      "model": { "debater_a": "m", "debater_b": "m", "judge": "m" }
    },
    "personas": {
      "debater_a": { "slug": "s", "version": "v", "name": "S", "genre": "philosophy", "era": "c", "principles": [], "prompt": "p" },
      "debater_b": { "slug": "n", "version": "v", "name": "N", "genre": "philosophy", "context": "c", "principles": [], "prompt": "p" }
    },
    "judge_prompt": { "path": "p", "body": "b" }
  }
]
```

The fifth case uses `era` instead of `context` — the predecessor's pre-rename field name. It must be rejected, which is what makes §5's "generic naming from the first commit" a test rather than an intention.

`tests/events/fixtures/round_started/valid.json`:

```json
[
  { "round": 1, "speaker_order": ["debater_a", "debater_b"] },
  { "round": 2, "speaker_order": ["debater_b", "debater_a"] }
]
```

`tests/events/fixtures/round_started/invalid.json`:

```json
[
  {},
  { "round": 0, "speaker_order": ["debater_a", "debater_b"] },
  { "round": 1, "speaker_order": ["debater_a"] },
  { "round": 1, "speaker_order": ["debater_a", "debater_b", "debater_a"] },
  { "round": 1, "speaker_order": ["debater_a", "judge"] },
  { "round": 1 }
]
```

`tests/events/fixtures/turn_accepted/valid.json`:

```json
[
  {
    "role_key": "debater_a",
    "round": 1,
    "text": "The unexamined life is not worth living.",
    "usage": { "input_tokens": 120, "output_tokens": 80 }
  },
  {
    "role_key": "debater_b",
    "round": 2,
    "text": "God is dead.",
    "usage": { "input_tokens": 0, "output_tokens": 0 }
  }
]
```

`tests/events/fixtures/turn_accepted/invalid.json`:

```json
[
  {},
  { "role_key": "debater_a", "round": 1, "text": "", "usage": { "input_tokens": 1, "output_tokens": 1 } },
  { "role_key": "judge", "round": 1, "text": "t", "usage": { "input_tokens": 1, "output_tokens": 1 } },
  { "role_key": "debater_a", "round": 1, "text": "t", "usage": { "input_tokens": 1, "output_tokens": 1, "cost_usd": 0.01 } },
  { "role_key": "debater_a", "round": 1, "text": "t", "usage": { "input_tokens": -1, "output_tokens": 1 } },
  { "role_key": "debater_a", "round": 1, "text": "t" }
]
```

`tests/events/fixtures/turn_rejected/valid.json`:

```json
[
  { "role_key": "debater_a", "round": 1, "attempt": 1, "rejection_reason_code": "empty_output" },
  { "role_key": "debater_b", "round": 2, "attempt": 2, "rejection_reason_code": "length_exceeded" },
  { "role_key": "debater_a", "round": 3, "attempt": 1, "rejection_reason_code": "timeout" }
]
```

`tests/events/fixtures/turn_rejected/invalid.json`:

```json
[
  {},
  { "role_key": "debater_a", "round": 1, "attempt": 1, "rejection_reason_code": "LLM call exceeded turn_timeout_ms=5000" },
  { "role_key": "debater_a", "round": 1, "attempt": 1, "rejection_reason_code": "qualitatively_weak" },
  { "role_key": "debater_a", "round": 1, "attempt": 0, "rejection_reason_code": "timeout" },
  { "role_key": "debater_a", "round": 1, "rejection_reason_code": "timeout" }
]
```

The second case is the predecessor's pre-Phase-2 shape: an error message where a code belongs. Rejecting it here is what prevents the regression.

`tests/events/fixtures/round_completed/valid.json`:

```json
[{ "round": 1 }, { "round": 12 }]
```

`tests/events/fixtures/round_completed/invalid.json`:

```json
[{}, { "round": 0 }, { "round": 1.5 }, { "round": "1" }, { "round": 1, "winner": "debater_a" }]
```

`tests/events/fixtures/final_result_recorded/valid.json`:

```json
[
  {
    "rfd": {
      "debater_a": { "clash": 4, "impact": 3, "framework_integrity": 5 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": "A engaged B's framework directly; B's impacts were broader but unanchored."
    }
  },
  {
    "rfd": {
      "debater_a": { "clash": 1, "impact": 1, "framework_integrity": 1 },
      "debater_b": { "clash": 5, "impact": 5, "framework_integrity": 5 },
      "rationale": "Boundary case: minimum against maximum."
    }
  }
]
```

`tests/events/fixtures/final_result_recorded/invalid.json`:

```json
[
  {},
  {
    "rfd": {
      "debater_a": { "clash": 0, "impact": 3, "framework_integrity": 5 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": "clash below range"
    }
  },
  {
    "rfd": {
      "debater_a": { "clash": 6, "impact": 3, "framework_integrity": 5 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": "clash above range"
    }
  },
  {
    "rfd": {
      "debater_a": { "clash": 3.5, "impact": 3, "framework_integrity": 5 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": "non-integer"
    }
  },
  {
    "rfd": {
      "debater_a": { "clash": 4, "impact": 3, "framework_integrity": 5 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": ""
    }
  },
  {
    "rfd": {
      "debater_a": { "clash": 4, "impact": 3 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": "missing a KPI"
    }
  },
  {
    "rfd": {
      "debater_a": { "clash": 4, "impact": 3, "framework_integrity": 5 },
      "debater_b": { "clash": 3, "impact": 4, "framework_integrity": 2 },
      "rationale": "extra winner field",
      "winner": "debater_a"
    }
  }
]
```

`tests/events/fixtures/judge_evaluation_failed/valid.json`:

```json
[
  { "error_kind": "parse_error", "error_message": "Unexpected token < in JSON at position 0" },
  { "error_kind": "validation_error", "error_message": "/rfd/debater_a/clash must be <= 5" }
]
```

`tests/events/fixtures/judge_evaluation_failed/invalid.json`:

```json
[
  {},
  { "error_kind": "timeout", "error_message": "m" },
  { "error_kind": "parse_error", "error_message": "" },
  { "error_kind": "parse_error" },
  { "error_message": "m" }
]
```

`tests/events/fixtures/debate_completed/valid.json`:

```json
[
  {
    "usage_summary": {
      "total": { "input_tokens": 500, "output_tokens": 300 },
      "by_role": {
        "debater_a": { "input_tokens": 200, "output_tokens": 120 },
        "debater_b": { "input_tokens": 200, "output_tokens": 120 },
        "judge": { "input_tokens": 100, "output_tokens": 60 }
      },
      "llm_call_count": 7
    }
  },
  {
    "usage_summary": {
      "total": { "input_tokens": 0, "output_tokens": 0 },
      "by_role": {
        "debater_a": { "input_tokens": 0, "output_tokens": 0 },
        "debater_b": { "input_tokens": 0, "output_tokens": 0 },
        "judge": { "input_tokens": 0, "output_tokens": 0 }
      },
      "llm_call_count": 0
    }
  }
]
```

`tests/events/fixtures/debate_completed/invalid.json`:

```json
[
  {},
  { "usage_summary": { "total": { "input_tokens": 1, "output_tokens": 1 }, "llm_call_count": 1 } },
  {
    "usage_summary": {
      "total": { "input_tokens": 1, "output_tokens": 1 },
      "by_role": {
        "debater_a": { "input_tokens": 1, "output_tokens": 1 },
        "debater_b": { "input_tokens": 1, "output_tokens": 1 },
        "judge": { "input_tokens": 1, "output_tokens": 1 }
      },
      "llm_call_count": -1
    }
  },
  {
    "usage_summary": {
      "total": { "input_tokens": 1, "output_tokens": 1, "cost_usd": 0.5 },
      "by_role": {
        "debater_a": { "input_tokens": 1, "output_tokens": 1 },
        "debater_b": { "input_tokens": 1, "output_tokens": 1 },
        "judge": { "input_tokens": 1, "output_tokens": 1 }
      },
      "llm_call_count": 1
    }
  },
  {
    "usage_summary": {
      "total": { "input_tokens": 1, "output_tokens": 1 },
      "by_role": {
        "debater_a": { "input_tokens": 1, "output_tokens": 1 },
        "moderator": { "input_tokens": 1, "output_tokens": 1 },
        "debater_b": { "input_tokens": 1, "output_tokens": 1 },
        "judge": { "input_tokens": 1, "output_tokens": 1 }
      },
      "llm_call_count": 1
    }
  }
]
```

The last case adds a `moderator` role. It must be rejected — the core has no moderator LLM, and a `by_role` key for one would be the first quiet step back toward the conflation §4 identifies.

`tests/events/fixtures/debate_failed/valid.json`:

```json
[
  {
    "reason": "retry_exhausted: debater_a round 2 exceeded max_retries_per_turn=2",
    "usage_summary": {
      "total": { "input_tokens": 300, "output_tokens": 100 },
      "by_role": {
        "debater_a": { "input_tokens": 200, "output_tokens": 60 },
        "debater_b": { "input_tokens": 100, "output_tokens": 40 },
        "judge": { "input_tokens": 0, "output_tokens": 0 }
      },
      "llm_call_count": 5
    }
  }
]
```

`tests/events/fixtures/debate_failed/invalid.json`:

```json
[
  {},
  {
    "reason": "",
    "usage_summary": {
      "total": { "input_tokens": 1, "output_tokens": 1 },
      "by_role": {
        "debater_a": { "input_tokens": 1, "output_tokens": 1 },
        "debater_b": { "input_tokens": 1, "output_tokens": 1 },
        "judge": { "input_tokens": 1, "output_tokens": 1 }
      },
      "llm_call_count": 1
    }
  },
  { "reason": "r" }
]
```

`tests/events/fixtures/debate_aborted/valid.json`:

```json
[
  {
    "reason": "operator_abort",
    "usage_summary": {
      "total": { "input_tokens": 10, "output_tokens": 5 },
      "by_role": {
        "debater_a": { "input_tokens": 10, "output_tokens": 5 },
        "debater_b": { "input_tokens": 0, "output_tokens": 0 },
        "judge": { "input_tokens": 0, "output_tokens": 0 }
      },
      "llm_call_count": 1
    }
  }
]
```

`tests/events/fixtures/debate_aborted/invalid.json`:

```json
[
  {},
  { "reason": "operator_abort" },
  {
    "reason": "operator_abort",
    "usage_summary": {
      "total": { "input_tokens": 1, "output_tokens": 1 },
      "by_role": {
        "debater_a": { "input_tokens": 1, "output_tokens": 1 },
        "debater_b": { "input_tokens": 1, "output_tokens": 1 },
        "judge": { "input_tokens": 1, "output_tokens": 1 }
      },
      "llm_call_count": 1
    },
    "resumable": true
  }
]
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/events/validate.test.ts`
Expected: FAIL — cannot resolve `@/events/validate.js`.

- [ ] **Step 4: Write the implementation**

`src/events/validate.ts`:

```typescript
import { Value } from '@sinclair/typebox/value';
import { ACTOR_TYPES, EVENT_TYPES, type ActorType, type EventType } from './enums.js';
import { EVENT_PAYLOAD_SCHEMAS } from './schemas/index.js';
import type { DebateEvent } from './types.js';

declare const validatedBrand: unique symbol;

/**
 * An event that has passed validateEvent. The brand is unforgeable outside
 * this module, and SqliteStore.appendEvent accepts nothing else — so an
 * unvalidated event cannot reach the database by any path.
 */
export type ValidatedEvent<E extends EventType = EventType> = DebateEvent<E> & {
  readonly [validatedBrand]: true;
};

export class EventValidationError extends Error {
  public readonly event_type: string;
  public readonly issues: string[];

  constructor(eventType: string, issues: string[]) {
    super(`Invalid ${eventType} event: ${issues.join('; ')}`);
    this.name = 'EventValidationError';
    this.event_type = eventType;
    this.issues = issues;
  }
}

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(EVENT_TYPES);
const ACTOR_TYPE_SET: ReadonlySet<string> = new Set(ACTOR_TYPES);

/**
 * Validate an event's envelope and its payload against the per-type schema.
 *
 * Dispatching on event_type is the whole point: the predecessor validated the
 * envelope but not the payload for its first several months, which made the
 * event store a JSON dump with extra steps.
 *
 * @throws EventValidationError with every issue found, not just the first.
 */
export function validateEvent<E extends EventType>(event: DebateEvent<E>): ValidatedEvent<E> {
  const issues: string[] = [];

  if (typeof event.debate_id !== 'string' || event.debate_id.length === 0) {
    issues.push('debate_id must be a non-empty string');
  }

  if (!EVENT_TYPE_SET.has(event.event_type)) {
    // Without a known event_type there is no schema to dispatch to, so this
    // is fatal on its own — report it alone rather than cascading.
    throw new EventValidationError(String(event.event_type), [
      `unknown event_type: ${String(event.event_type)}`,
    ]);
  }

  if (!ACTOR_TYPE_SET.has(event.actor_type as ActorType)) {
    issues.push(`unknown actor_type: ${String(event.actor_type)}`);
  }

  if (event.actor_id !== null && typeof event.actor_id !== 'string') {
    issues.push('actor_id must be a string or null');
  }

  const schema = EVENT_PAYLOAD_SCHEMAS[event.event_type];
  for (const error of Value.Errors(schema, event.payload)) {
    issues.push(`${error.path || '/'} ${error.message}`);
  }

  if (issues.length > 0) {
    throw new EventValidationError(event.event_type, issues);
  }

  return event as ValidatedEvent<E>;
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run tests/events/validate.test.ts`
Expected: PASS — 26 tests (1 fixture-coverage + 2 per event type × 10 + 5 envelope/behavior).

- [ ] **Step 6: Typecheck**

Run: `npx tsc --noEmit --pretty false`
Expected: no output.

- [ ] **Step 7: Commit**

```bash
git add src/events/validate.ts tests/events/validate.test.ts tests/events/fixtures
git commit -m "feat(events): add validateEvent with per-type payload dispatch

validateEvent dispatches on event_type and validates the payload against its
TypeBox schema, reporting every issue rather than the first. The returned
ValidatedEvent carries an unforgeable brand, which is what lets the store
accept validated events only.

Fixtures cover both the predecessor's regressions directly: a rejection
reason carrying an error message instead of a code, and a persona snapshot
using the pre-rename 'era' field."
```

---

### Task 4: SQLite store — DDL and CHECK constraints

**Files:**
- Create: `src/store/schema.ts`
- Test: `tests/store/schema.test.ts`

**Interfaces:**
- Consumes: `EVENT_TYPES`, `ACTOR_TYPES`, `DEBATE_STATES` from `@/events/enums.js`.
- Produces: `SCHEMA_DDL: string`, `applySchema(db: Database.Database): void`, `checkConstraint(column: string, members: readonly string[]): string`.

- [ ] **Step 1: Write the failing test**

`tests/store/schema.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { ACTOR_TYPES, DEBATE_STATES, EVENT_TYPES } from '@/events/enums.js';
import { applySchema, checkConstraint, SCHEMA_DDL } from '@/store/schema.js';

function freshDb() {
  const db = new Database(':memory:');
  applySchema(db);
  return db;
}

describe('checkConstraint', () => {
  it('renders a CHECK clause from a member list', () => {
    expect(checkConstraint('state', ['a', 'b'])).toBe("CHECK (state IN ('a','b'))");
  });
});

describe('schema DDL', () => {
  it('derives every CHECK constraint from the enums, never a hand-written list', () => {
    // If someone adds an event type and hand-edits the DDL instead, these fail.
    for (const eventType of EVENT_TYPES) expect(SCHEMA_DDL).toContain(`'${eventType}'`);
    for (const actorType of ACTOR_TYPES) expect(SCHEMA_DDL).toContain(`'${actorType}'`);
    for (const state of DEBATE_STATES) expect(SCHEMA_DDL).toContain(`'${state}'`);
  });

  it('creates the debates and events tables', () => {
    const db = freshDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(['debates', 'events']);
    db.close();
  });

  it('enforces foreign keys', () => {
    const db = freshDb();
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() =>
      db
        .prepare(
          `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
           VALUES ('ghost', 1, 'round_completed', 'engine', NULL, '{}', '2026-07-16T00:00:00Z')`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/i);
    db.close();
  });

  it('rejects an off-spec event_type at the database boundary', () => {
    const db = freshDb();
    db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'running', 'now')`).run();
    expect(() =>
      db
        .prepare(
          `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
           VALUES ('d1', 1, 'debate_vibed', 'engine', NULL, '{}', 'now')`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/i);
    db.close();
  });

  it('rejects an off-spec actor_type at the database boundary', () => {
    const db = freshDb();
    db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'running', 'now')`).run();
    expect(() =>
      db
        .prepare(
          `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
           VALUES ('d1', 1, 'round_completed', 'moderator', NULL, '{}', 'now')`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/i);
    db.close();
  });

  it('rejects an off-spec debate state at the database boundary', () => {
    const db = freshDb();
    expect(() =>
      db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'vibing', 'now')`).run(),
    ).toThrow(/CHECK constraint failed/i);
    db.close();
  });

  it('makes (debate_id, sequence_number) unique', () => {
    const db = freshDb();
    db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'running', 'now')`).run();
    const insert = db.prepare(
      `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
       VALUES ('d1', 1, 'round_completed', 'engine', NULL, '{}', 'now')`,
    );
    insert.run();
    expect(() => insert.run()).toThrow(/UNIQUE constraint failed/i);
    db.close();
  });

  it('is idempotent', () => {
    const db = new Database(':memory:');
    applySchema(db);
    expect(() => applySchema(db)).not.toThrow();
    db.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/store/schema.test.ts`
Expected: FAIL — cannot resolve `@/store/schema.js`.

- [ ] **Step 3: Write the implementation**

`src/store/schema.ts`:

```typescript
import type Database from 'better-sqlite3';
import { ACTOR_TYPES, DEBATE_STATES, EVENT_TYPES } from '../events/enums.js';

/**
 * Render `CHECK (col IN ('a','b'))` from a member list.
 *
 * SQLite has no native enum. Generating the constraint from the same union
 * that feeds the TypeBox schemas is what keeps the database and the types
 * from disagreeing — the predecessor shipped free-text columns and needed a
 * migration to add pgEnum later.
 *
 * Members come from `as const` tuples in enums.ts, never from user input, so
 * there is no injection surface here.
 */
export function checkConstraint(column: string, members: readonly string[]): string {
  const list = members.map((m) => `'${m}'`).join(',');
  return `CHECK (${column} IN (${list}))`;
}

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS debates (
  id          TEXT PRIMARY KEY,
  state       TEXT NOT NULL ${checkConstraint('state', DEBATE_STATES)},
  created_at  TEXT NOT NULL,
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS events (
  debate_id        TEXT NOT NULL REFERENCES debates(id),
  sequence_number  INTEGER NOT NULL,
  event_type       TEXT NOT NULL ${checkConstraint('event_type', EVENT_TYPES)},
  actor_type       TEXT NOT NULL ${checkConstraint('actor_type', ACTOR_TYPES)},
  actor_id         TEXT,
  payload          TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  PRIMARY KEY (debate_id, sequence_number)
);

CREATE INDEX IF NOT EXISTS idx_events_debate_seq
  ON events (debate_id, sequence_number);
`;

/**
 * Apply the schema and the pragmas the store's guarantees depend on.
 *
 * foreign_keys is off by default in SQLite and must be set per connection.
 * Without it, an event could reference a debate that does not exist.
 */
export function applySchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_DDL);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/store/schema.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add src/store/schema.ts tests/store/schema.test.ts
git commit -m "feat(store): add SQLite DDL with enum CHECK constraints

SQLite has no pgEnum, so CHECK constraints are generated from the same
unions that feed the TypeBox schemas. event_type, actor_type, and state are
constrained at the database boundary from the first commit rather than being
free text until a later migration."
```

---

### Task 5: SQLite store — transaction-only write API

**Files:**
- Create: `src/store/sqlite.ts`
- Test: `tests/store/sqlite.test.ts`

**Interfaces:**
- Consumes: `applySchema` from `@/store/schema.js`; `ValidatedEvent`, `validateEvent` from `@/events/validate.js`; `DebateState` from `@/events/enums.js`.
- Produces:
  - `Tx` (opaque transaction handle)
  - `StoredEvent` — `{ debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at }`
  - `SqliteStore` with `transact<T>(fn: (tx: Tx) => T): T`, `createDebate(tx, id, state)`, `appendEvent(tx, event): number`, `setState(tx, id, state)`, `readStream(debateId): StoredEvent[]`, `readState(debateId): DebateState | null`, `close()`
  - `openStore(path: string): SqliteStore`

- [ ] **Step 1: Write the failing test**

`tests/store/sqlite.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  UnvalidatedEventError,
  validateEvent,
  type ValidatedEvent,
} from '@/events/validate.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import type { DebateEvent } from '@/events/types.js';

function roundCompleted(debateId: string, round: number) {
  return validateEvent({
    debate_id: debateId,
    event_type: 'round_completed',
    actor_type: 'engine',
    actor_id: null,
    payload: { round },
  } as DebateEvent<'round_completed'>);
}

describe('SqliteStore', () => {
  let store: SqliteStore;

  beforeEach(() => {
    // Real SQLite, in memory. No RUN_DB_SMOKE gate: the storage path the
    // production code uses is the storage path every test uses.
    store = openStore(':memory:');
    store.transact((tx) => store.createDebate(tx, 'd1', 'pending'));
  });

  afterEach(() => store.close());

  it('assigns sequence numbers from 1, contiguously', () => {
    store.transact((tx) => {
      expect(store.appendEvent(tx, roundCompleted('d1', 1))).toBe(1);
      expect(store.appendEvent(tx, roundCompleted('d1', 2))).toBe(2);
      expect(store.appendEvent(tx, roundCompleted('d1', 3))).toBe(3);
    });
    expect(store.readStream('d1').map((e) => e.sequence_number)).toEqual([1, 2, 3]);
  });

  it('scopes sequence numbers per debate', () => {
    store.transact((tx) => {
      store.createDebate(tx, 'd2', 'pending');
      store.appendEvent(tx, roundCompleted('d1', 1));
      store.appendEvent(tx, roundCompleted('d2', 1));
      expect(store.appendEvent(tx, roundCompleted('d2', 2))).toBe(2);
      expect(store.appendEvent(tx, roundCompleted('d1', 2))).toBe(2);
    });
    expect(store.readStream('d1')).toHaveLength(2);
    expect(store.readStream('d2')).toHaveLength(2);
  });

  it('returns the stream ordered by sequence_number', () => {
    store.transact((tx) => {
      for (let round = 1; round <= 5; round++) store.appendEvent(tx, roundCompleted('d1', round));
    });
    const stream = store.readStream('d1');
    expect(stream.map((e) => e.sequence_number)).toEqual([1, 2, 3, 4, 5]);
    expect(stream.map((e) => (e.payload as { round: number }).round)).toEqual([1, 2, 3, 4, 5]);
  });

  it('round-trips the payload as parsed JSON', () => {
    store.transact((tx) => store.appendEvent(tx, roundCompleted('d1', 7)));
    expect(store.readStream('d1')[0]?.payload).toEqual({ round: 7 });
  });

  it('rolls back the event when the state update in the same transaction throws', () => {
    // The canonical event-sourcing failure: state and event stream diverging.
    // The predecessor ran these as separate writes for months.
    expect(() =>
      store.transact((tx) => {
        store.appendEvent(tx, roundCompleted('d1', 1));
        store.setState(tx, 'd1', 'running');
        throw new Error('boom after both writes');
      }),
    ).toThrow('boom after both writes');

    expect(store.readStream('d1')).toEqual([]);
    expect(store.readState('d1')).toBe('pending');
  });

  it('rolls back the state update when a later event append fails', () => {
    expect(() =>
      store.transact((tx) => {
        store.setState(tx, 'd1', 'running');
        store.appendEvent(tx, roundCompleted('nonexistent-debate', 1));
      }),
    ).toThrow();

    expect(store.readState('d1')).toBe('pending');
  });

  it('commits state and event together on success', () => {
    store.transact((tx) => {
      store.appendEvent(tx, roundCompleted('d1', 1));
      store.setState(tx, 'd1', 'running');
    });
    expect(store.readStream('d1')).toHaveLength(1);
    expect(store.readState('d1')).toBe('running');
  });

  it('returns the transaction function result', () => {
    expect(store.transact(() => 42)).toBe(42);
  });

  it('reads an empty stream for an unknown debate', () => {
    expect(store.readStream('never-existed')).toEqual([]);
  });

  it('reads null state for an unknown debate', () => {
    expect(store.readState('never-existed')).toBeNull();
  });

  it('refuses to setState on a debate that does not exist', () => {
    expect(() => store.transact((tx) => store.setState(tx, 'ghost', 'running'))).toThrow(
      /no debate/i,
    );
  });

  it('refuses an event forged with a cast instead of validated', () => {
    // The ValidatedEvent type cannot stop this cast on its own: TypeScript
    // permits it in one step because ValidatedEvent is a structural subtype
    // of DebateEvent. The runtime registry inside validateEvent is what makes
    // the store's guarantee real, so assert it here at the boundary that
    // depends on it.
    const forged = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    } as ValidatedEvent;

    expect(() => store.transact((tx) => store.appendEvent(tx, forged))).toThrow(
      UnvalidatedEventError,
    );
    expect(store.readStream('d1')).toEqual([]);
  });

  it('stamps created_at on every event', () => {
    store.transact((tx) => store.appendEvent(tx, roundCompleted('d1', 1)));
    const created = store.readStream('d1')[0]?.created_at;
    expect(created).toBeTruthy();
    expect(() => new Date(created as string).toISOString()).not.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/store/sqlite.test.ts`
Expected: FAIL — cannot resolve `@/store/sqlite.js`.

- [ ] **Step 3: Write the implementation**

`src/store/sqlite.ts`:

```typescript
import Database from 'better-sqlite3';
import type { DebateState } from '../events/enums.js';
import { assertValidated, type ValidatedEvent } from '../events/validate.js';
import { applySchema } from './schema.js';

declare const txBrand: unique symbol;

/**
 * Opaque proof that a write is running inside a transaction.
 *
 * appendEvent and setState demand one, and only transact() can produce one,
 * so there is no non-atomic path to the database — not a discouraged one, an
 * absent one. This is the type-level form of the predecessor's Phase 2 fix,
 * which had to find and wrap five already-written call sites by hand.
 *
 * The brand is a `declare const unique symbol` used as a computed key, the
 * same shape as ValidatedEvent. `unique symbol` is illegal as an interface
 * property *type*, so `readonly _txBrand: unique symbol` does not compile.
 */
export interface Tx {
  readonly [txBrand]: true;
}

export interface StoredEvent {
  debate_id: string;
  sequence_number: number;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  payload: unknown;
  created_at: string;
}

interface EventRow {
  debate_id: string;
  sequence_number: number;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  payload: string;
  created_at: string;
}

export class SqliteStore {
  private readonly db: Database.Database;
  private inTransaction = false;

  constructor(db: Database.Database) {
    this.db = db;
  }

  /**
   * Run `fn` inside a SQLite transaction, committing on return and rolling
   * back on throw.
   *
   * better-sqlite3 transactions are synchronous, so `fn` must be synchronous.
   * That is a feature: an async callback could interleave awaits inside what
   * looks like a transaction, and the atomicity would be a comfortable lie.
   */
  transact<T>(fn: (tx: Tx) => T): T {
    const tx = {} as Tx;
    const runner = this.db.transaction((inner: (tx: Tx) => T) => {
      this.inTransaction = true;
      try {
        return inner(tx);
      } finally {
        this.inTransaction = false;
      }
    });
    return runner(fn);
  }

  private assertInTransaction(): void {
    if (!this.inTransaction) {
      throw new Error('write attempted outside a transaction');
    }
  }

  createDebate(_tx: Tx, id: string, state: DebateState): void {
    this.assertInTransaction();
    this.db
      .prepare('INSERT INTO debates (id, state, created_at) VALUES (?, ?, ?)')
      .run(id, state, new Date().toISOString());
  }

  /**
   * Append an event, assigning its sequence_number inside the transaction.
   *
   * The MAX+1 read and the insert are in the same transaction, so with one
   * writer there are no gaps and no races.
   *
   * Two independent gates keep unvalidated data out. The ValidatedEvent type
   * catches accidental misuse at compile time. assertValidated catches the
   * deliberate `raw as ValidatedEvent` cast, which TypeScript permits in one
   * step because ValidatedEvent is a structural subtype of DebateEvent — the
   * type alone is not enough, so the runtime registry is what makes "no
   * unvalidated event reaches the database" true rather than aspirational.
   *
   * @returns the assigned sequence number
   */
  appendEvent(_tx: Tx, event: ValidatedEvent): number {
    this.assertInTransaction();
    assertValidated(event);
    const row = this.db
      .prepare(
        'SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next FROM events WHERE debate_id = ?',
      )
      .get(event.debate_id) as { next: number };

    this.db
      .prepare(
        `INSERT INTO events
           (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.debate_id,
        row.next,
        event.event_type,
        event.actor_type,
        event.actor_id,
        JSON.stringify(event.payload),
        new Date().toISOString(),
      );

    return row.next;
  }

  setState(_tx: Tx, id: string, state: DebateState): void {
    this.assertInTransaction();
    const result = this.db
      .prepare('UPDATE debates SET state = ?, updated_at = ? WHERE id = ?')
      .run(state, new Date().toISOString(), id);
    if (result.changes === 0) {
      throw new Error(`no debate with id ${id}`);
    }
  }

  readStream(debateId: string): StoredEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE debate_id = ? ORDER BY sequence_number ASC')
      .all(debateId) as EventRow[];
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }));
  }

  readState(debateId: string): DebateState | null {
    const row = this.db.prepare('SELECT state FROM debates WHERE id = ?').get(debateId) as
      | { state: DebateState }
      | undefined;
    return row?.state ?? null;
  }

  close(): void {
    this.db.close();
  }
}

export function openStore(path: string): SqliteStore {
  const db = new Database(path);
  applySchema(db);
  return new SqliteStore(db);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/store/sqlite.test.ts`
Expected: PASS, 13 tests.

- [ ] **Step 5: Run the whole suite and typecheck**

Run: `npx vitest run && npx tsc --noEmit --pretty false`
Expected: all tests pass; typecheck silent.

- [ ] **Step 6: Commit**

```bash
git add src/store/sqlite.ts tests/store/sqlite.test.ts
git commit -m "feat(store): add transaction-only SQLite store

appendEvent and setState require a Tx handle that only transact() can mint,
so state and event stream cannot diverge — the non-atomic write is absent
rather than discouraged. appendEvent accepts only branded ValidatedEvents,
so an unvalidated payload cannot reach the database by any path.

Sequence numbers are assigned inside the transaction. transact() is
deliberately synchronous: an async callback could interleave awaits inside
what looks like a transaction and make the atomicity a lie."
```

---

## Self-Review

**Spec coverage for Part 1:** §2's three table-stakes items are all here — payload schema validation at write time (Task 3), atomic state+event writes (Task 5), enum-constrained columns (Task 4). The design's "make the unsafe write unrepresentable" is Task 5's `Tx` brand plus Task 3's `ValidatedEvent` brand. The `final_result_recorded` transition and typed `rejection_reason_code` are baked into the schemas (Task 2) and pinned by fixtures (Task 3). `judge_evaluation_failed` is in the event set (Task 1) with fixtures (Task 3). No cost field exists anywhere, enforced by closed schemas and a fixture that must be rejected.

**Deferred to Part 2 (engine, config, roles):** the state-transition machine, `LlmPort` and `CannedLlm`, config validation and the meta-test, personas loader, visibility contexts, engine turn loop and limits, debater and judge roles, `PiLlm`.

**Deferred to Part 3:** replay, export, CLI, docs (SPEC ≤200 lines, README, CLAUDE.md, generated SCHEMA, ISSUES.md), acceptance criteria suite, review gate.

**Placeholder scan:** no TBD/TODO. Every code step carries complete code; every fixture is written out.

**Type consistency:** `ValidatedEvent` (Task 3) is what `appendEvent` (Task 5) accepts. `DebateEvent<E>` and `PayloadFor<E>` (Task 2) are used unchanged in Tasks 3 and 5. `applySchema` (Task 4) is called by `openStore` (Task 5). `checkConstraint` is exported for the test that asserts the DDL derives from the enums. Role keys are `debater_a`/`debater_b`/`judge` throughout; `DEBATER_ROLE_KEYS` excludes `judge`, which is what makes `turn_accepted` with `role_key: "judge"` an invalid fixture.

**Known deviation from the plan skeleton:** `SqliteStore.transact` is synchronous, so the engine in Part 2 must compute LLM results *before* opening a transaction and keep transactions to pure writes. Part 2's engine tasks must state that explicitly.
