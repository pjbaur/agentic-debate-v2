# Phase 8 — Moderator LLM (size L; splits 8a / 8b / 8c)

> Highest-risk post-gate protocol change. Reverses the core-identity line
> "No moderator LLM exists in the core" (CLAUDE.md + SPEC) — but only narrowly:
> the engine **gains optional LLM judgment calls**; the mechanical rejection loop
> (empty / length / timeout) and turn order **stay plain code** (PLAN §4). The
> engine remains the moderator; it now consults an LLM for *judgment*, it does not
> hand the loop to one.

Authority: `docs/post-gate/PLAN.md` §6 Phase 8. This file is the deep spec
brainstormed at entry (PLAN §3.3). The ledger tracks 8a/8b/8c as first-class
rows; `current_phase` stays the integer `8` (the driver does `$1 + 1` arithmetic
on it) and only advances to 9 once **8c** is QA-green.

## Goal

Add the moderator *judgment* layer the core omitted:

- **8a — stall detection.** After an accepted turn, an optional moderator LLM
  call judges whether the exchange has stalled (repetition / no clash / circular).
  A `stall_detected` event records the finding. No intervention yet — purely
  observational; it stands up the moderator seam + the `moderator_enabled` flag.
- **8b — curveball / question-round injection.** `question_round_enabled` gates a
  moderator-authored intervention (a curveball question / a question round)
  injected in response to a stall (or independently). New event(s) e.g.
  `curveball_injected`; the engine still owns turn order.
- **8c — transcript integration + explicit visibility rules.** The intervention's
  content is (or is not) surfaced to the debaters under tested rules; the
  visibility change is explicit, documented, and tested.

## Scope decisions (load-bearing; FLAG for QA)

1. **`moderator` becomes a RoleKey** (`ROLE_KEYS += 'moderator'`), mirroring how
   `judge` is the third role. It is an **LLM-routing role only** — model
   selection (`config.model.moderator`), CannedLlm script key, the
   `CompletionRequest.role` value, and a usage bucket. It is **never an
   `actor_id`**: the stall detection is authored by `actor_type='engine'`,
   `actor_id=null` (the engine wearing a judgment hat). This is the type-honest
   way to let CannedLlm script moderator responses distinctly from judge
   responses (the two are independent — `moderator_enabled` and `judge_enabled`
   can both be on). Ripples into: `config.model.moderator`, `UsageSummary` bucket.
   Does **not** bump `user_version` (ROLE_KEYS is a TypeBox union validated inside
   the opaque payload column, not a SQLite CHECK) — only the new `EVENT_TYPES`
   member `stall_detected` touches `SCHEMA_DDL`.
2. **Detection point = after every accepted turn** (when `moderator_enabled`).
   Per-turn is the simplest, most responsive hook (inside `runTurn`, right after
   `turn_accepted` persists) and the easiest to test. A per-round cadence is a
   defensible alternative; flagged, not invented as the only option.
3. **Moderator sees the accepted-turn transcript** (`buildDebaterContext` output).
   The moderator is engine-internal, so feeding it the accepted transcript is not
   a visibility leak (it is not a debater/judge context).
4. **Moderator output is JSON `{"stalled": bool, "rationale": str}`.** Parse
   failure / validation failure degrades gracefully to `{stalled:false}` — a
   confused moderator does **not** fail the debate and produces no event (mirrors
   "judgment is an enhancement; the mechanical loop is plain code"). No
   `moderator_evaluation_failed` event in 8a (deferred — 8b/8c if needed).
5. **Moderator provider throw propagates** → `runToTerminal` catch →
   `debate_failed`, identical to how a judge provider throw is handled. Enabling
   `moderator_enabled` therefore adds a failure surface; flagged (graceful
   skip is the alternative QA may prefer).
6. **Moderator cost is accounted** in `usage_summary` via a new `moderator`
   bucket (so `total = Σ by_role` still holds). `rebuildUsage` reconstructs the
   moderator bucket from `stall_detected.usage`; a **non-stalled** moderator call
   records usage in the live tracker but leaves no event, so its tokens are
   **lossy on resume** — identical to the existing lossy-resume model for
   rejected-attempt tokens (documented in `resume.ts`).
7. **`question_round_enabled` is NOT added in 8a** — it lands in 8b. 8a adds only
   `moderator_enabled`.

## Events / config touched (8a)

- **New event** `stall_detected`: `running → running`, `actor_type='engine'`,
  `actor_id=null`. Payload:
  `{ role_key: DebaterRoleKey, round: Integer≥1, rationale: String≥1, usage: UsageSchema }`.
  → `EVENT_TYPES` gains a member → **`SCHEMA_VERSION` / `user_version` bumps**
  (event_type CHECK). Requires: TypeBox schema, `valid.json`/`invalid.json`
  fixtures, `EVENT_PAYLOAD_SCHEMAS` + `EventPayloadMap` + `STATE_TRANSITIONS`
  entries, forged-cast dies at store (existing brand path), drift meta-test green.
- **Config**: `moderator_enabled: boolean` (default false) — a real per-debate
  turn-time knob (it changes whether an LLM call happens), same class as
  `genre_hints_enabled`/`strict_core_text_only`, distinct from
  retention/redaction/stats. `config.model.moderator: string` (default
  `DEFAULT_MODEL`) nested under `model`. The config meta-test list grows by one
  (`moderator_enabled`); a `tests/config/moderator_enabled.test.ts` proves the
  runtime effect (flag → moderator port call happens / stall_detected persists;
  off → no moderator call, byte-identical stream).
- **`UsageSummary.by_role`** gains a `moderator` bucket (3 terminal-event payload
  schemas + their fixtures updated; `seedFrom` guards `?? {0,0,0}` for pre-8a
  streams so old DBs still load).

## Visibility (8a)

**Unchanged.** `contexts.ts` is untouched: `buildDebaterContext` /
`buildJudgeContext` read only `turn_accepted`. `stall_detected` is never appended
to a debater/judge context — it is engine-internal detection. The deliberate
visibility change (intervention content reaching debaters) is **8c**, not 8a. A
test asserts the stall_detected rationale never appears in a built debater/judge
context even when present in the stream.

## Acceptance criteria (8a)

1. `moderator_enabled=false` (default): a debate's event stream, prompt bytes,
   and usage_summary are **byte-identical** to pre-8a (no moderator call, no
   `stall_detected` event, moderator bucket all-zero).
2. `moderator_enabled=true`: after each accepted turn the engine makes one
   moderator port call; a stalled judgment persists exactly one `stall_detected`
   (running→running) carrying the triggering `role_key`/`round`/`rationale`/`usage`.
3. `stall_detected` round-trips through validate/persist/replay/export; a forged
   cast is rejected at the store boundary.
4. Moderator usage lands in the `moderator` bucket; `total = Σ by_role`
   (incl. moderator) holds; resume reconstructs the moderator bucket from
   `stall_detected` events.
5. Engine stays the moderator: mechanical rejection (empty/length/timeout) and
   turn order are plain code, untouched; `protocol/` imports `llm/port.ts` only;
   `roles/moderator.ts` is pure (no store/llm import); no `orchestrator` module.
6. Visibility intact (above).

## QA checklist (PLAN §5) — 8a

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → diff is exactly: new `stall_detected` row + the
      `moderator` model/bucket additions; drift meta-test green.
- [ ] **user_version bumped** (new `EVENT_TYPES` member changes `SCHEMA_DDL`).
      SchemaDriftError correctly fires for a pre-8a DB.
- [ ] Config meta-test green; `moderator_enabled` has a proven runtime effect.
- [ ] `stall_detected` schema + valid/invalid fixtures; forged cast dies at store.
- [ ] State machine: `stall_detected` is running→running (no illegal transition);
      `nextAction` still terminates (it ignores `stall_detected`).
- [ ] Visibility: stall_detected rationale absent from debater/judge context.
- [ ] Adversarial refute-lens on: (a) config-theater (flag truly gates a call),
      (b) byte-identical-when-off, (c) visibility, (d) `total=Σby_role` with the
      new bucket, (e) roles-pure / engine-is-moderator.
- [ ] Docs: SPEC (new event + config + moderator reversal; ≤200-line cap),
      CLAUDE reversal of "No moderator LLM exists in the core".

## Branch / commit

Branch `pg-8a-stall-detection` (flat name, PLAN §8). Conventional WIP commit.
Do **not** mark 8a done or advance `current_phase` — QA (Opus) does that, and
only advances `current_phase` to 9 after 8c.
