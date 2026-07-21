# Phase 2 — Cost/pricing

**Size:** M. **Status:** implementer spec (GLM 5.2) — pending QA (Opus) confirmation.
**Plan brief:** PLAN §6 Phase 2 — surface pi-ai's already-computed `usage.cost`
end-to-end; carry it on the port's `usage`, thread into `turn_accepted.usage` and
the `debate_completed` summary, explicit `null` when unavailable; CLI/export
report it. **Reverses** the "No cost field anywhere" convention.

## Goal

Carry the per-call cost pi-ai already computes (`AssistantMessage.usage.cost.total`,
a USD amount) through the port seam, into the persisted `turn_accepted` event and
the terminal `usage_summary`, and surface it in the CLI replay/export. This is the
foundation Phase 5 (stats/rollups) aggregates.

## Reversal (load-bearing — flag for QA)

This phase **reverses** a core convention: "No cost field anywhere" (CLAUDE.md) and
SPEC §… "no cost field". Both docs are edited in this same phase (PLAN §4). The
reversal is deliberate and scoped: cost is treated exactly like token counts —
usage data carried on `usage` — not as a new event, role concern, or moderator
concept. The engine still does no pricing math of its own; it surfaces a number
pi-ai already computed.

If QA holds that cost must NOT be persisted (side-channel only, like Phase 1 obs),
that is a blocking design disagreement — escalate, do not silently revert.

## Scope decisions (flag for QA)

1. **Field name `cost`, unit USD, type `number | null`.** Mirrors pi-ai's field
   name. `null` = unknown/unpriced (e.g. `CannedLlm`, or any future port without
   pricing); a number = pi-ai's `usage.cost.total`. The existing `invalid.json`
   fixtures reject a `cost_usd` field (wrong name) — those stay valid-as-invalid
   precisely because the real field is `cost`, not `cost_usd`.

2. **`cost` is OPTIONAL on `CompletionResult.usage` (`cost?: number | null`), but
   REQUIRED (nullable) on the persisted `UsageSchema`.** Rationale: making it
   required on the port result would force every test fixture and `CannedLlm` to
   set it; instead the engine normalizes `result.usage.cost ?? null` when building
   a `turn_accepted`. PiLlm always sets a number; omissions become explicit `null`
   at the event boundary. One normalization site, one place to audit.

3. **Aggregate cost is a well-defined number, not nullable at runtime.** Per-role
   and total `cost` in `usage_summary` = sum of numeric call costs; a `null` call
   cost contributes 0. The schema types these `number | null` (shared
   `UsageSchema`); `UsageTracker` always emits a number. An aggregate sum is
   well-defined even when some inputs are unknown.

4. **"optional `report_cost`" (brief) is read as "the reporting is the added
   deliverable", NOT a new config field.** Cost surfaces unconditionally in the
   persisted events, replay, and export — like tokens. Adding a config flag to
   toggle *display* would be config-theater (no data effect; cost is always
   captured). No new `ConfigSnapshot` field is added → config meta-test (§5 #4) is
   N/A by construction. If QA wants a `report_cost` config toggle, that is a
   schema/config escalation, not silently added here.

5. **`user_version` is intentionally NOT bumped** (deviation from the brief's
   "Schema change → user_version bump" assumption). `SCHEMA_VERSION` is the
   fingerprint of `SCHEMA_DDL`, which is generated solely from the enum unions
   (`EVENT_TYPES`/`ACTOR_TYPES`/`DEBATE_STATES`) — see
   `src/store/schema.ts`. Adding a payload field changes the TypeBox event schema
   (and the generated `SCHEMA.md`) but touches neither the DDL nor any enum, so
   the fingerprint is unchanged. Payload-shape validation already happens at the
   store boundary via `validateEvent`; `user_version` is not the mechanism that
   versions it. Backward-compatible with pre-cost streams: a `turn_accepted` or
   `usage_summary` written before this phase simply lacks `cost`, which
   `UsageTracker` reads as `undefined → 0` and the engine never revalidates stored
   events on read. The drift meta-test (`tests/docs/schema.test.ts`) stays green
   because `SCHEMA.md` is regenerated and committed in this phase.

## Things this phase does NOT do

- No new event type, no new enum member, no `ConfigSnapshot` field, no
  `user_version` bump, no `SCHEMA_DDL` change. (`gen:schema` MUST produce a diff —
  the `UsageSchema` payload changed — and that regenerated `SCHEMA.md` is
  committed.)
- No pricing math in the core. The number is pi-ai's; the engine only threads and
  sums it.
- No per-call cost breakdown (input/output/cache) — single scalar `cost` only.
- No stats aggregation, no redaction of cost (Phases 5, 4).
- Cost never reaches debater/judge contexts (it rides on `usage`, which is engine
  metadata, never in `buildDebaterContext`/`buildJudgeContext`).

## Build

### `src/llm/port.ts` (edit)

`CompletionResult.usage` gains an optional nullable cost:

```ts
export interface CompletionResult {
  text: string;
  usage: { input_tokens: number; output_tokens: number; cost?: number | null };
}
```

Doc comment updated — cost is now carried (reversal of "no cost anywhere").

### `src/llm/pi.ts` (edit)

`complete` maps pi-ai's computed cost onto the result:

```ts
usage: {
  input_tokens: message.usage.input,
  output_tokens: message.usage.output,
  cost: message.usage.cost.total,
},
```

(pi-ai's `Usage.cost.total` is always populated for a resolved model, so this is a
number in the real path.) Doc comment updated — no longer "deliberately discards".

### `src/events/schemas/common.ts` (edit)

`UsageSchema` gains a required nullable `cost`:

```ts
export const UsageSchema = Type.Object(
  {
    input_tokens: Type.Integer({ minimum: 0 }),
    output_tokens: Type.Integer({ minimum: 0 }),
    cost: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
  },
  { additionalProperties: false },
);
```

Because `UsageSummarySchema` (schemas/index.ts) reuses `UsageSchema` for `total`
and each `by_role`, the cost field propagates to `debate_completed`,
`debate_failed`, and `debate_aborted` payloads automatically. Doc comment updated.

### `src/protocol/usage.ts` (edit)

`UsageTracker` accumulates cost alongside tokens:

- Per-role accumulator gains `cost: number`.
- `record(role, usage)` param type widens to `Tokens & { cost?: number | null }`;
  `this.byRole[role].cost += usage.cost ?? 0`.
- `summary()`: each `by_role.*.cost` and `total.cost` emitted as a number (sum of
  roles).
- `seedFrom(summary)`: copies `cost` from each role and total, defending against
  pre-cost summaries (`summary.X.cost ?? 0`).

### `src/protocol/engine.ts` (edit)

- `runTurn`: `turnUsage` typed as `UsageTotals` (import from `events/types`) and
  built explicitly: `{ input_tokens, output_tokens, cost: result.usage.cost ?? null }`.
  This is the single normalization site (Scope #2). It flows unchanged into the
  `turn_accepted` payload, the `usage.record(roleKey, turnUsage)` call, and the
  `turn_accepted` trace.
- `runJudge`: `usage.record('judge', result.usage)` unchanged at the call site —
  `record` now accepts the optional cost. (No `turn_accepted` for the judge; its
  cost only enters the summary.)

### `src/cli.ts` (edit)

`formatReplay`'s usage line reports total cost:

```
usage: N calls, X in / Y out tokens, $<total.cost> cost
```

`export` already dumps the full event stream, so cost reaches it automatically
(no `toJson` change). `run`/`resume` spend money regardless; no new flag.

### `src/llm/canned.ts` (edit)

`CannedResponse.usage` widens to `{ input_tokens; output_tokens; cost?: number | null }`
so a test can script a cost; `complete` returns it as-is (default still
`{ input_tokens: 0, output_tokens: 0 }`, cost omitted → engine normalizes `null`).

## Tests

- `tests/llm/pi.test.ts` — the two cost assertions flip: PiLlm now SURFACES
  `usage.cost` (=`message.usage.cost.total`), and `result.usage` keys include
  `cost`. The "discards cost" test becomes a "surfaces cost" test.
- `tests/llm/canned.test.ts` — canned omits cost by default (engine-normalized to
  `null`); add a case scripting `cost` and assert it passes through.
- `tests/protocol/usage.test.ts` — `UsageTracker` accumulates cost (numeric sum,
  `null`→0); `seedFrom` round-trips cost; totals include `cost`.
- `tests/protocol/engine.test.ts` — a canned run with a scripted per-role cost
  produces a `debate_completed` whose `usage_summary.total.cost` equals the sum,
  and `turn_accepted` events carry `cost` (number when scripted, else `null`).
- `tests/events/fixtures/turn_accepted/{valid,invalid}.json` — valid adds `cost`;
  invalid gains a negative-cost case (rejected by `minimum: 0`).
- `tests/events/fixtures/debate_completed/{valid,invalid}.json` — valid adds
  `cost` to `total` and each `by_role`; invalid gains a negative-cost case.
- `tests/events/fixtures/debate_failed/` + `debate_aborted/` — valid adds `cost`
  (they reuse `UsageSummarySchema`).
- `tests/replay/reconstruct.test.ts` + any typed payload literal — add `cost` to
  hand-built usage objects where the compiler requires it (tsc will flag each).
- `tests/docs/schema.test.ts` — stays green after `gen:schema` + commit.
- **Config-theater lens:** no new config field → assert no `cost`/`report_cost`
  key appears in `ConfigSnapshotSchema` (negative check).
- **Export byte-stability lens:** re-exporting a stored debate with cost-bearing
  events is deterministic (existing `toJson` determinism; cost is just another
  payload field).

## Acceptance criteria

1. `mise exec -- npm run test:run` green, no network.
2. `mise exec -- npx tsc --noEmit --pretty false` clean.
3. `mise exec -- npm run gen:schema` — regenerates `SCHEMA.md` with `cost` on
   `UsageSchema`; the regenerated file is committed (drift meta-test green).
4. `user_version` unchanged (no enum/DDL change) — asserted implicitly by the
   schema-version tests still passing.
5. Cost-threading + aggregation tests above all green.
6. SPEC.md ≤ 200 lines; SPEC + CLAUDE reversals of "no cost field" present.
7. No `orchestrator` module; `protocol/` imports only `llm/port.ts`; roles still
   pure (cost lives in `port.ts` + `protocol/` + schemas, never in `roles/`).

## QA checklist (Opus gate)

- [ ] Reversal lens: "No cost field anywhere" is edited in BOTH CLAUDE.md and
      SPEC.md this phase; the reversal is scoped (usage data only, no
      moderator/pricing-math creep).
- [ ] Event-sourcing lens: `UsageSchema` changed; `user_version` intentionally
      unchanged (fingerprint keys on DDL/enums — Scope #5); backward-compatible
      with pre-cost streams (cost reads as undefined→0/null); `gen:schema` diff
      committed; drift meta-test green.
- [ ] Config-theater lens: NO new config field (Scope #4); cost proven to reach
      the `turn_accepted` + `usage_summary` payloads (behavior-tested).
- [ ] Aggregation lens: `null` call cost contributes 0; total/by_role cost is a
      well-defined number; `seedFrom` defends against pre-cost summaries.
- [ ] Visibility lens: cost rides on engine `usage` metadata only; never in
      `buildDebaterContext`/`buildJudgeContext`; trace records carry it (operator
      side channel) but it is also a persisted event field by design (not a leak —
      it is usage data, like tokens).
- [ ] Docs: SPEC/CLAUDE reversal present; `SCHEMA.md` regenerated; `docs/ISSUES.md`
      unchanged unless an open item surfaced.
