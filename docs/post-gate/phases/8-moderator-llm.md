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

---

# Sub-phase 8b — Curveball / question-round injection

> 8a stood up the moderator seam (stall detection). 8b makes the moderator
> *act* on a stall: when the exchange has stalled, the moderator authors a
> **curveball** — a sharp question that reframes the dispute — recorded as a
> `curveball_injected` event. The engine still owns turn order; the curveball
> is an engine-authored intervention, and (in 8b) it does **not** reach the
> debaters — that deliberate visibility change is 8c.

## Goal (8b)

Add `question_round_enabled` (default off). When a stall is detected **and**
this flag is on, the moderator makes a second call that authors a curveball
question targeted at the stalled speaker; the result is persisted as a
`curveball_injected` event (`running → running`, engine-authored). The engine
owns turn order — the curveball does not change whose turn is next.

## Scope decisions (load-bearing; FLAG for QA) — 8b

1. **Trigger = stall-triggered, NOT independent.** The phase brief offers
   "in response to a stall (or independently)." 8b implements the
   stall-triggered path only: `moderator_enabled && question_round_enabled &&
   stall detected`. The independent path needs a cadence decision (every
   round? every N turns?) that is a product choice — not invented here.
   Consequence: `question_round_enabled` ON with `moderator_enabled` OFF is
   **inert** (no stalls are ever detected → no curveballs). Flagged, not
   blocked: choosing between two options the spec explicitly offers, with
   rationale, is implementation judgment.
2. **`curveball_injected` is a second moderator call**, distinct from the
   stall-detection call. Stall detection = a *judgment* (`{stalled, rationale}`);
   curveball = a *generation* (`{question, rationale}`). Two prompts, two JSON
   shapes, two port calls. Both route through `role: 'moderator'` (one role,
   one usage bucket, one CannedLlm queue — mirrors `judge`).
3. **Curveball target = the stalled speaker** (`role_key` of the turn that
   triggered the stall). The stalled speaker is the one repeating; the
   curveball pushes them to respond freshly. The event's `role_key` is that
   target. (Targeting the *other* speaker is the alternative; flagged.)
4. **Parse/validation failure degrades to no event** (`{question: null}` →
   skip), mirroring 8a's confused-verdict handling. A confused moderator does
   not inject a fabricated question and does not fail the debate. No
   `moderator_evaluation_failed` event in 8b either.
5. **Provider throw propagates** → `debate_failed` (same as 8a/judge). Enabling
   `question_round_enabled` adds a second failure surface per stalled turn.
6. **Curveball usage is accounted** in the existing `moderator` bucket (no new
   bucket); `rebuildUsage` folds `curveball_injected.usage` into it alongside
   `stall_detected.usage`. A curveball whose authoring produced no event (blank
   question) is lossy on resume, like a non-stalled call.
7. **Visibility UNCHANGED in 8b** (the load-bearing 8b invariant). `contexts.ts`
   is untouched; the curveball question is never appended to a debater/judge
   context. The intervention is recorded but not yet surfaced — the deliberate
   surfacing decision is 8c. A test pins the curveball text absent from both
   contexts even with the event in-stream.

## Events / config touched (8b)

- **New event** `curveball_injected`: `running → running`,
  `actor_type='engine'`, `actor_id=null`. Payload:
  `{ role_key: DebaterRoleKey, round: Integer≥1, question: String≥1,
  rationale: String≥1, usage: UsageSchema }`.
  → `EVENT_TYPES` gains a member → **`user_version` bumps** (event_type CHECK).
  Requires: TypeBox schema, `valid.json`/`invalid.json` fixtures,
  `EVENT_PAYLOAD_SCHEMAS` + `EventPayloadMap` + `STATE_TRANSITIONS` entries,
  forged-cast dies at store (existing brand path), drift meta-test green.
- **Config**: `question_round_enabled: boolean` (default false) — a real
  per-debate turn-time knob (it changes whether a second LLM call + event
  happen), same class as `moderator_enabled`/`genre_hints_enabled`. The config
  meta-test list grows by one (→ 10 fields); a
  `tests/config/question_round_enabled.test.ts` proves the runtime effect
  (flag → curveball port call / `curveball_injected` persists; off → none).
- **No new usage bucket** — curveball rides the existing `moderator` bucket.
  `rebuildUsage` gains a `curveball_injected` branch (moderator bucket).

## Visibility (8b)

**Unchanged.** `contexts.ts` untouched. `curveball_injected` is engine-internal
intervention authoring; it is never appended to a debater/judge context. The
deliberate visibility change (intervention content reaching debaters) is **8c**.
A test asserts the curveball question text never appears in a built
debater/judge context even when present in the stream.

## Acceptance criteria (8b)

1. `question_round_enabled=false` (default): byte-identical to pre-8b (no
   curveball call, no `curveball_injected` event) — even with stalls present.
2. `moderator_enabled=true && question_round_enabled=true`: after a stall is
   detected, the engine makes one curveball moderator call; a non-blank
   question persists exactly one `curveball_injected` (running→running)
   carrying the target `role_key`/`round`/`question`/`rationale`/`usage`.
3. `moderator_enabled=true && question_round_enabled=false`: stalls are
   detected (8a) but **no** curveball call, **no** `curveball_injected` — the
   flag is the sole cause of the curveball (moderator_enabled held constant).
4. `question_round_enabled=true && moderator_enabled=false`: inert — no stalls,
   no curveballs (Scope #1).
5. `curveball_injected` round-trips validate/persist/replay/export; forged cast
   rejected at the store boundary; state machine running→running; `nextAction`
   ignores it (loop terminates with curveballs in-stream).
6. Curveball usage lands in the `moderator` bucket; resume reconstructs it from
   `curveball_injected` events; `total = Σ by_role` still holds.
7. Engine stays the moderator: turn order + mechanical rejection untouched;
   `protocol/` imports `llm/port.ts` only; `roles/moderator.ts` stays pure;
   no `orchestrator` module.
8. Visibility intact (above).

## QA checklist (PLAN §5) — 8b

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → diff is exactly: new `curveball_injected` row +
      the `question_round_enabled` config field; drift meta-test green.
- [ ] **user_version bumped** (new `EVENT_TYPES` member changes `SCHEMA_DDL`).
      SchemaDriftError fires for a pre-8b DB.
- [ ] Config meta-test green (10 fields); `question_round_enabled` has a proven
      runtime effect (flag is the sole cause, moderator_enabled held constant).
- [ ] `curveball_injected` schema + valid/invalid fixtures; forged cast dies.
- [ ] State machine: `curveball_injected` running→running; `nextAction`
      terminates with curveballs in-stream.
- [ ] Visibility: curveball question absent from debater/judge context.
- [ ] Adversarial refute-lens on: (a) config-theater (flag truly gates the
      call, AND the moderator_enabled-coupling is honest), (b)
      byte-identical-when-off, (c) visibility, (d) `total=Σby_role`, (e)
      roles-pure / engine-is-moderator / turn-order-untouched.
- [ ] Docs: SPEC §17 (8b curveball + `question_round_enabled` +
      `curveball_injected`), §4 config row; CLAUDE Phase 8b note; ≤200-line cap.

## Branch / commit (8b)

Branch `pg-8b-curveball-injection` (flat name, PLAN §8). Conventional WIP
commit. Do **not** mark 8b done or advance `current_phase` — QA (Opus) does
that, and only advances `current_phase` to 9 after 8c.

---

# Sub-phase 8c — Transcript integration + explicit visibility rules

> 8a recorded stalls; 8b recorded curveballs; **neither reached the debaters.**
> 8c is the deliberate, narrow visibility widening that makes a curveball
> *functional*: the stalled speaker must see the question to respond to it. This
> is the one phase in the post-gate build that edits the core's hard visibility
> rule (SPEC §5), so the rule is made explicit, asymmetric, and tested.

## Goal (8c)

Surface an injected `curveball_injected` question to the **debaters** via
`buildDebaterContext`, interleaved by `sequence_number` as a labeled moderator
line. Define and test who sees what:

- **Debaters (both)** see the accepted-turn transcript **plus** each curveball
  question, labeled `Moderator (question for <target speaker>): <question>` in
  sequence order.
- **The judge** sees the accepted-turn transcript **only** — unchanged. The
  judge evaluates debater arguments, not moderator prompts.
- `stall_detected` stays engine-internal (never surfaced) — 8a's rule unchanged.
- The curveball **rationale** stays internal; only the **question** text
  surfaces (rationale is moderator reasoning, like the stall rationale).

## Scope decisions (load-bearing; FLAG for QA) — 8c

1. **Surfacing is NOT gated by a new flag.** A curveball event only exists when
   `question_round_enabled` produced it; a second "visibility" flag would be
   config-theater (off → no events → nothing to surface, identical stream).
   `question_round_enabled` already gates the whole feature, so the debater
   context is byte-identical to pre-8c whenever the flag is off. No new
   `ConfigSnapshot` field, no new event, no schema change, **no `user_version`
   bump** — 8c is a pure visibility-layer edit in `contexts.ts`.
2. **BOTH debaters see the curveball** (symmetric), not only the targeted
   speaker. In a real moderated debate both sides hear the moderator's question;
   symmetry is fairer and keeps the next speaker's context coherent (they see
   why the stalled speaker pivots). Surfacing to the targeted speaker only is the
   alternative; flagged.
3. **The judge context is UNCHANGED** (accepted turns only). The judge scores
   debater argument merit; a moderator prompt is not debater argument.
   Surfacing it to the judge would let the moderator's framing contaminate
   evaluation. This deliberate debater/judge asymmetry is the load-bearing 8c
   invariant and reverses SPEC §5's "debaters and the judge see exactly the
   accepted-turn transcript" **narrowly** (debaters see one more labeled thing;
   the judge does not).
4. **Question text surfaces; rationale does not.** The rationale is the
   moderator's internal reasoning for the intervention (mirrors the
   `stall_detected` rationale, which is also never surfaced). Surfacing only the
   actionable question keeps the debater context focused and the disclosure
   minimal.
5. **No new event, enum, payload, or config field.** 8c reuses `curveball_injected`
   as-authored in 8b. `gen:schema` is no-diff; `user_version` is unchanged.
6. **Replay stays on the judge's accepted-turns-only view.**
   `reconstruct.ts` builds `transcript` from `buildJudgeContext` (unchanged) so
   acceptance #4 ("replay reconstructs the same transcript the judge saw") holds
   and replay never exceeds the judge's record. Moderator interventions remain
   queryable in the raw event stream. The stale comment in `reconstruct.ts`
   claiming parity with "what the debaters saw" is corrected (it was true
   pre-8c; 8c widens the debater view past it). Flagged: an operator running
   `debate replay` does not see curveballs in the transcript string — surfacing
   them in replay is a deliberate non-goal this sub-phase (the events are in the
   stream for direct query).

## Events / config touched (8c)

- **None new.** No new event, no new enum, no payload change, no config field,
  no DDL, no `user_version` bump. The change is confined to the read-side
  visibility layer (`src/visibility/contexts.ts`) plus two comment/label
  accuracy fixes (`src/roles/moderator.ts` transcript label,
  `src/replay/reconstruct.ts` parity comment).

## Visibility (8c) — the explicit rule

`buildDebaterContext` reads `turn_accepted` **and** `curveball_injected`,
merged by `sequence_number`, rendering each curveball as a single line
`Moderator (question for <speakerNames[role_key]>): <payload.question>`. The
curveball appears at its stream position — immediately after the accepted turn
that triggered the stall, before the next turn — so the stalled speaker
encounters the reframe before their next attempt.

`buildJudgeContext` reads `turn_accepted` only — byte-identical to pre-8c.

`stall_detected` is read by neither context (engine-internal).

## Acceptance criteria (8c)

1. A `curveball_injected` event in the stream surfaces its **question** text in
   `buildDebaterContext`, labeled `Moderator (question for <target>): <question>`,
   at the position dictated by `sequence_number`.
2. The curveball **rationale** never appears in `buildDebaterContext`.
3. `buildJudgeContext` never contains a curveball question (or rationale), even
   when `curveball_injected` events are in the stream.
4. `stall_detected` rationales never appear in either context (8a rule intact).
5. With no `curveball_injected` events in the stream, `buildDebaterContext` is
   byte-identical to pre-8c (the change is inert without 8b's events).
6. Multiple curveballs interleave with accepted turns in correct sequence order.
7. No new event / enum / config field / schema change / `user_version` bump;
   `gen:schema` is no-diff. `protocol/` imports `llm/port.ts` only;
   `roles/moderator.ts` stays pure; no `orchestrator` module; engine stays the
   moderator (turn order + mechanical rejection untouched).
8. The debater/judge asymmetry is explicit + tested (debater sees curveball,
   judge does not).

## QA checklist (PLAN §5) — 8c

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → **no diff** (8c touches no schema); drift meta-test green.
- [ ] **`user_version` unchanged** — no DDL/enum/event change this sub-phase.
- [ ] No new config field → config meta-test field set unchanged (no new
      `tests/config/<field>.test.ts`).
- [ ] Visibility rule explicit + tested: curveball question present in
      `buildDebaterContext` (labeled, ordered); rationale absent; absent from
      `buildJudgeContext`; byte-identical debater context with no curveballs.
- [ ] The 8b `question_round_enabled` visibility block is flipped to the 8c rule
      (was "absent from both"; now "present in debater, absent from judge").
- [ ] `stall_detected` still surfaces to neither context.
- [ ] Adversarial refute-lens on: (a) judge-leak (curveball truly cannot reach
      the judge context), (b) rationale-leak (only the question surfaces),
      (c) stall-leak (`stall_detected` still hidden), (d) byte-identical-off
      (no curveballs → pre-8c debater bytes), (e) ordering (sequence-correct
      interleave), (f) no-new-event/schema/user_version.
- [ ] Docs: SPEC §5 (narrow visibility carve-out) + §17 (8c clause); CLAUDE.md
      Phase 8c note; ≤200-line SPEC cap held.

## Branch / commit (8c)

Branch `pg-8c-transcript-visibility` (flat name, PLAN §8). Conventional WIP
commit. Do **not** mark 8c done or advance `current_phase` — QA (Opus) does
that, and only advances `current_phase` to 9 after 8c QA-green (this is the
final 8 sub-phase).
