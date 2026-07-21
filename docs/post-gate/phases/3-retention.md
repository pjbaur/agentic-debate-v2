# Phase 3 — Retention

**Size:** M. **Status:** implementer spec (GLM 5.2) — pending QA (Opus) confirmation.
**Plan brief:** PLAN §6 Phase 3 — TTL / prune of old debate streams. `retention`
policy (max_age / max_count), a transactional whole-stream `prune`, CLI
`debate prune`. Whole debates only — never partial streams. **Reverses** the
strict-immutability framing: a whole-stream prune is an allowed operator action.

## Goal

Give an operator a transactional way to delete **whole** debate streams that have
aged out (`max_age_ms`) or fall outside a retention window (`max_count`, keep the
newest N), exposed as a `debate prune` CLI command. The stream is the system of
record; retention is the one sanctioned exception to "the stream is immutable,"
and that exception is documented as a reversal in SPEC §13 + CLAUDE.md this phase.

## Reversal (load-bearing — flag for QA)

The core framed the event stream as immutable: "every significant action is an
immutable, validated event" (SPEC §1), `transact`-only writes, sequence numbers
with no gaps. **Retention introduces a sanctioned delete path.** This phase
**reverses** the immutability framing in a narrow, deliberate way:

- The delete is **whole-stream** (a debate row + every one of its events in one
  transaction). It is never a partial-stream edit — no event mid-stream is
  removed, so no surviving stream ever has a sequence gap.
- It is an **operator action** invoked explicitly via `debate prune`, never a
  step the engine takes during a debate's own lifecycle.
- `transact` remains the only write path: the delete goes through the same
  `Tx`-branded handle as `appendEvent`/`setState`. No new write route is opened.

If QA holds that the store must never delete (immutability absolute), that is a
blocking design disagreement — escalate, do not silently revert. The reversal is
documented in SPEC §13 and CLAUDE.md "Scope" in this same phase (PLAN §4).

## Scope decisions (flag for QA)

1. **Retention is an operator policy, NOT a `ConfigSnapshot` field.** This reads
   the brief's "retention config (max_age / max_count)" as the *parameters of the
   prune operation*, not a per-debate knob. `ConfigSnapshot` is snapshotted into
   `debate_started` and governs a debate's own run; every one of its fields has a
   proven runtime effect on the loop (enforced by the config meta-test, §5 #4).
   A debate never prunes itself — retention is cross-debate policy applied
   after-the-fact. Adding it to `ConfigSnapshot` would be config-theater (no
   per-debate runtime effect) and would pollute the per-debate snapshot with a
   field that debate ignores. Mirror of Phase 2's "report_cost is not a config
   field" decision. **Consequence:** the config meta-test stays green (still
   enumerates exactly 6 fields); no new `tests/config/retention.test.ts` is
   required. If QA wants a persisted `retention` config field, that is a
   schema/config escalation, not silently added here.

2. **No `debate_pruned` event.** The brief says "decide at entry whether a
   `debate_pruned` audit row is warranted (likely an operator action, not a
   debate event)." Decision: **no event.** (a) A pruned debate's stream is gone —
   there is no stream to append an event to. (b) Every event belongs to a debate
   stream; a system-level audit row would break that invariant and would be the
   one event with no owning debate. (c) It is an operator action, not a debate
   event. Audit = the CLI prints exactly what it pruned (ids, count) and the
   operator's own logs. **Consequence:** no new event type, no new enum member,
   no new TypeBox schema, no new fixtures, no `user_version` bump, no DDL change.

3. **Age is measured on `debates.created_at`, not `updated_at` or a terminal
   payload.** `created_at` is `NOT NULL` on every debate row; `updated_at` is
   nullable and only set on state changes. Pruning by creation time is the
   intuitive TTL ("debates older than X"). `max_count` keeps the newest N by
   `created_at` ascending. Both knobs are independent: a debate is pruned if it
   matches *either* rule (union).

4. **A retention policy with neither knob is a no-op that prunes nothing**, and
   the **CLI refuses to run with no knob** (errors "specify --max-age-ms or
   --max-count") so an unguarded `debate prune` can never wipe the store. The
   library function returns `[]` for an empty policy rather than throwing — only
   the CLI guards against operator footguns.

5. **`now` is injected as `number` (epoch ms), not read inside the core.** The
   selection function takes `nowMs` as a parameter so its behavior is deterministic
   and testable without time travel; the CLI supplies `Date.now()`. (Plain code,
   not a workflow script — `Date` is legal here; injecting it is a testability
   choice, not a constraint.)

6. **`user_version` intentionally unchanged** — no enum/DDL change (Phase 2's
   reasoning applies: `SCHEMA_VERSION` fingerprints `SCHEMA_DDL`, which is
   enum-driven; a new read/delete method touches no DDL). Backward-compatible: a
   store created before this phase simply gains the new methods on its existing
   handle.

## Things this phase does NOT do

- No new event type / enum member / TypeBox schema / fixture / `user_version`
  bump / `SCHEMA_DDL` change. (`gen:schema` MUST produce **no diff**.)
- No new `ConfigSnapshot` field (no config-theater; meta-test green by absence).
- No partial-stream prune. A debate is either fully present or fully gone.
- No scheduled/background eviction — `prune` runs when an operator calls it.
- No redaction of pruned debate ids, no stats impact, no cascade into other
  stores (single SQLite file).
- No `debate_pruned` event (see Scope #2).

## Build

### `src/store/sqlite.ts` (edit)

Two new methods, mirroring the existing `appendEvent`/`setState`/`readStream`
discipline:

- `deleteStream(_tx: Tx, debateId: string): void` — **requires the Tx handle.**
  Deletes all of the debate's events, then the debate row, in the caller's
  transaction. (The `events.debate_id` FK has no `ON DELETE CASCADE`, so events
  must go first; deleting both explicitly also survives a future FK relaxation.)
  Idempotent for an unknown id: deleting zero rows is not an error (an operator
  re-running prune after a partial failure should not abort the batch).
- `listDebates(): DebateRow[]` — **read-only, no Tx** (matches `readStream`/
  `readState`). Returns `{ id, state, created_at, updated_at }` for every debate
  row, ordered by `created_at ASC`. This is what the retention selector reads.

A new exported `DebateRow` interface (id, state, created_at, updated_at) sits
beside `StoredEvent`.

### `src/protocol/retention.ts` (new)

Pure selection + one transactional delete. No LLM, no store mutation outside
`transact`:

```ts
export interface RetentionPolicy {
  max_age_ms?: number;   // prune debates older than (now - max_age_ms) by created_at
  max_count?: number;    // keep at most the newest N; prune the rest
}

// Pure: given the debate rows + a policy + now(epoch ms), the ids to prune.
export function selectForPrune(rows: DebateRow[], policy: RetentionPolicy, nowMs: number): string[];

// Atomic: select then delete every candidate stream in ONE transaction.
// Returns the pruned ids (created_at ASC). Empty policy → [] (no throw).
export function prune(store: SqliteStore, policy: RetentionPolicy, nowMs: number): string[];
```

`selectForPrune`: rows are already `created_at ASC`. A row is pruned if
(`max_age_ms` set AND `Date.parse(row.created_at) < nowMs - max_age_ms`) OR
(`max_count` set AND its index from oldest ≥ rows.length - max_count, i.e. it is
not among the newest `max_count`). Union of the two sets, de-duped, stable order
(oldest-first). `prune` calls `selectForPrune(store.listDebates(), ...)` then
runs a single `store.transact((tx) => pruned.forEach(id => store.deleteStream(tx, id)))`.

### `src/cli.ts` (edit)

New subcommand:

```
debate prune [--db <path>] (--max-age-ms <n> | --max-count <n>)... [--dry-run]
```

- `runPrune(dbPath, policy, nowMs, dryRun): { planned: string[]; pruned: string[] }`
  — `dryRun` runs `selectForPrune` only (no transaction); otherwise runs `prune`.
  The action requires at least one knob or it errors out (Scope #4). Prints the
  planned/pruned ids and the count; sets `process.exitCode = 1` on misuse.
- The `buildCli` function gains a `prune` command with `--db`, `--max-age-ms`,
  `--max-count`, `--dry-run`. Numeric flags arrive as strings and are coerced.

The store is opened/closed around the call like `runReplay`/`runExport`.

## Tests

- `tests/store/sqlite.test.ts` — `deleteStream` removes the debate row AND all its
  events; idempotent on an unknown id (no throw); **requires a Tx** (calling it
  outside `transact` throws "write attempted outside a transaction"); `listDebates`
  returns every debate with `created_at` ASC and includes `state`/`updated_at`;
  other debates are untouched.
- `tests/protocol/retention.test.ts` — `selectForPrune` pure table:
  - `max_age_ms` alone prunes only the old (cutoff computed from `nowMs`); recent
    debates kept.
  - `max_count` alone keeps the newest N, prunes the rest in oldest-first order.
  - both set → union (no duplicate ids, stable oldest-first).
  - empty policy → `[]`.
  - malformed policy (`max_count: 0`) → keeps nobody extra / well-defined (a
    `max_count` of 0 means keep none → prune all); `max_age_ms: 0` → prune all
    older than `now` (boundary). These are specified, not left undefined.
  - `prune` deletes exactly the selected streams in one transaction (assert the
    surviving rows; assert a surviving debate's stream is intact and sequence is
    contiguous — no orphan / no gap); returns the pruned ids oldest-first.
- `tests/cli/cli.test.ts` — `runPrune` against a seeded multi-debate file store:
  - `--max-count 1` leaves exactly the newest debate; older gone (replay/export
    of a pruned id now throws "no debate").
  - `--dry-run` returns the plan and deletes nothing (a "would-prune" id still
    replays successfully).
  - no knob → misuse path (returns empty / signals error; does not wipe).

## Acceptance criteria

1. `mise exec -- npm run test:run` green, no network.
2. `mise exec -- npx tsc --noEmit --pretty false` clean.
3. `mise exec -- npm run gen:schema` — **no diff** (no schema/enum/DDL change);
   drift meta-test green.
4. `user_version` unchanged (no enum/DDL change) — schema-version tests still green.
5. Retention tests above all green; whole-stream atomicity + no-orphan/no-gap
   asserted.
6. SPEC.md ≤ 200 lines; SPEC §13 + CLAUDE.md "Scope" reversal present (whole-stream
   prune is the sanctioned exception to immutability).
7. No `orchestrator` module; `protocol/retention.ts` imports `llm/port.ts`? — it
   imports no LLM port at all (no LLM in retention); `protocol/` still imports
   only `llm/port.ts` (retention adds no `llm/pi.ts` import); roles untouched.

## QA checklist (Opus gate)

- [ ] Reversal lens: SPEC §13 + CLAUDE.md "Scope" edited this phase; the
      immutability reversal is scoped (whole-stream only, operator-invoked,
      `transact`-only, never partial, no surviving stream has a sequence gap).
- [ ] Event-sourcing lens: **no** new event/enum/schema/fixture/`user_version`/
      DDL; `deleteStream` is `Tx`-branded (transact-only); delete is whole-stream
      (events then debate row); no orphan events; surviving streams remain
      contiguous; `gen:schema` no-diff; drift meta-test green.
- [ ] Config-theater lens: **no** new `ConfigSnapshot` field (Scope #1); the
      config meta-test still enumerates exactly 6 fields; no `retention` key in
      `ConfigSnapshotSchema` (negative check).
- [ ] No-`debate_pruned`-event lens (Scope #2): `EVENT_TYPES` unchanged; the
      store gained a delete method, not a new event kind; forge-cast guard
      unaffected.
- [ ] Footgun lens: CLI refuses to run with no policy knob (Scope #4); `--dry-run`
      deletes nothing; empty library policy is a no-op `[]` not a wipe.
- [ ] Docs: SPEC/CLAUDE reversal present; `SCHEMA.md` unchanged (no diff);
      `docs/ISSUES.md` unchanged unless an open item surfaced.
