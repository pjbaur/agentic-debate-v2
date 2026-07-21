# Phase 9 — Multi-judge (size L; splits 9a / 9b)

> Reverses the core's one-judge / one-RFD posture (SPEC §9 + the judge-role
> assumptions): a debate may now be adjudicated by a **panel** of N judges whose
> per-judge RFDs are aggregated into one final RFD. It is additive and
> backward-compatible by construction — `judge_count` defaults to `1`, and the
> `judge_count === 1` path is **byte-identical** to pre-Phase-9 (one judge call,
> one `final_result_recorded.rfd`, no per-judge events). The engine still owns
> the judge phase; `judge` stays one role / one model / one usage bucket (the
> panel is N calls through it, mirroring how Phase 8 ran two moderator calls
> through one `moderator` role/bucket).

Authority: `docs/post-gate/PLAN.md` §6 Phase 9. This file is the deep spec
brainstormed at entry (PLAN §3.3). The ledger tracks 9a/9b as first-class rows;
`current_phase` stays the integer `9` and only advances to 10 once **9b** is
QA-green.

## Goal

A panel of judges renders an aggregated RFD:

- **9a — multiple judge invocations + per-judge results (+ per-judge failure
  semantics).** `judge_count` (default 1) runs N independent judge calls; each
  result is recorded as a per-judge detail event (`judge_result_recorded` /
  `judge_result_failed`), and a baseline aggregate is folded into the existing
  `final_result_recorded.rfd` (so a panel debate still completes). The write
  side.
- **9b — aggregation + RFD shape + replay/export stability.** Finalize the
  aggregate (mean vs median; rationale shape), surface the per-judge panel in
  `replay` / `export` / CLI display, and pin multi-judge replay/export
  stability + acceptance. The read side.

## Scope decisions (load-bearing; FLAG for QA)

1. **`judge_count` is a count, not a list-of-models.** PLAN §6 Phase 9 names
   `judge.panel` "(list of models)". This phase realizes it as an integer panel
   size: N judges, **each routed through the single `judge` role / `config.model
   .judge` / `judge` usage bucket** — the exact pattern Phase 8 used to run two
   moderator calls through one `moderator` role/bucket/model. A heterogeneous
   list-of-models panel (each judge a different model) is a richer follow-up that
   needs its own per-judge model + attribution story; flagged, not invented as
   the only option. Choosing between the spec's "list of models" and a count,
   with rationale (pattern parity, lower risk, homogeneous panel is a faithful
   "panel of judges"), is implementation judgment — not a blocker.
2. **Per-judge results live in NEW events, not nested in `final_result_recorded`.**
   PLAN §6 lists "`final_result_recorded` payload change" as the mechanism. This
   phase deviates: `final_result_recorded.rfd` keeps its **shape unchanged** (it
   becomes the panel *aggregate*, value-only semantics change), and per-judge
   detail goes in two new events (`judge_result_recorded`, `judge_result_failed`).
   Rationale: (a) the read side (`reconstruct`, `stats`, `replay`, `export`) reads
   `final_result_recorded.rfd` directly — keeping its shape means **zero read-side
   change in 9a** and full backward-compat (old single-judge streams still load
   and read identically); (b) new event types legitimately bump `user_version`
   via the `event_type` CHECK (mirrors Phase 8's `stall_detected` /
   `curveball_injected`), whereas a payload mutation would not and would silently
   leave old DBs readable against a shape the new code no longer expects. This is
   the load-bearing deviation from the brief; the per-judge events are queryable
   detail, exactly as `stall_detected`/`curveball_injected` are.
3. **`judge_count === 1` is byte-identical to pre-Phase-9.** The engine takes a
   fast path at N=1: it emits the aggregate (`final_result_recorded` on success,
   `judge_evaluation_failed` on failure) **directly from the single judge's
   result, with no per-judge event**. Per-judge events are emitted only when
   `judge_count > 1`. So the default-config stream, prompts, and `usage_summary`
   are byte-identical to pre-9a — the same guarantee every additive phase has
   held. (`aggregateRfd` of a single RFD is also exact: mean of one value rounded
   is itself, and a join of one rationale is the rationale itself — but the fast
   path never even calls it.)
4. **Aggregate = mean (rounded) KPIs + mechanically joined rationale (9a
   baseline).** When ≥1 judge succeeds, each KPI is the arithmetic mean across
   the successful judges, `Math.round`-ed to an integer (clamped to 1–5
   defensively); the rationale is each judge's rationale prefixed `Judge i: …`
   and joined by a blank line. This is the minimal deterministic aggregate that
   lets a panel debate complete. **9b finalizes** this: median-vs-mean, and
   whether the rationale is synthesized (a further LLM call) vs mechanically
   joined, are open refinements — flagged here, not decided in 9a. No extra LLM
   call in 9a (deterministic, no usage surprise).
5. **Per-judge failure is non-fatal; only total panel failure records
   `judge_evaluation_failed`.** Each judge independently parses/validates; a
   failed judge is `judge_result_failed` and the panel continues. The aggregate
   folds only the **successful** judges. If **all** N judges fail (0 successes),
   the engine emits one `judge_evaluation_failed` (preserving SPEC acceptance #11:
   the debate still `debate_completed`, never `debate_failed`) whose `error_kind`
   is the first failure's and whose `error_message` notes the panel failed. At
   N=1 this collapses to the pre-9a single-failure path (byte-identical).
6. **`judge_result_recorded` / `judge_result_failed` carry `usage`** (tokens +
   nullable cost), so per-judge cost is **fully recoverable on resume** (unlike
   the pre-9a `judge_evaluation_failed`, which carries none and is lossy). They
   fold into the existing `judge` bucket — no new bucket. The aggregate events
   (`final_result_recorded` / `judge_evaluation_failed`) stay usage-less and
   `recordCallOnly` on resume (the per-judge events already accounted the spend;
   at N=1 there are no per-judge events, so resume is byte-identical to pre-9a).
7. **Provider throw propagates** → `runToTerminal` catch → `debate_failed`,
   identical to the pre-9a judge + Phase 8 moderator behavior. A panel of N
   multiplies the failure surface per debate (N calls); flagged (graceful skip of
   a throwing judge is the alternative QA may prefer — not chosen; a throw mid-
   panel fails the debate, consistent with the single-judge contract).
8. **`judge_enabled: false` short-circuits the whole phase** — `judge_count` is
   inert without `judge_enabled` (no judges run, no events), exactly as
   `question_round_enabled` is inert without `moderator_enabled`. Pinned by a
   test.

## Events / config touched (9a)

- **New event** `judge_result_recorded`: `running → running`,
  `actor_type='judge'`, `actor_id='judge'`. Payload:
  `{ judge_index: Integer≥0, rfd: RfdSchema, usage: UsageSchema }`.
- **New event** `judge_result_failed`: `running → running`, `actor_type='judge'`,
  `actor_id='judge'`. Payload:
  `{ judge_index: Integer≥0, error_kind: JudgeErrorKind, error_message: String≥1,
  usage: UsageSchema }`.
- Each → `EVENT_TYPES` gains a member → **`SCHEMA_VERSION` / `user_version`
  bumps** (the `event_type` CHECK changes; one fingerprint change covers both).
  Requires: TypeBox schemas, `valid.json`/`invalid.json` fixtures,
  `EVENT_PAYLOAD_SCHEMAS` + `EventPayloadMap` + `STATE_TRANSITIONS` entries,
  forged-cast dies at the store (existing brand path), drift meta-test green.
- **Config**: `judge_count: integer ≥ 1` (default 1) — a real per-debate
  turn-time knob (it changes how many judge calls + which events fire), same
  class as `moderator_enabled`/`genre_hints_enabled`. The config meta-test list
  grows by one (→ 12 incl `model`); a `tests/config/judge_count.test.ts` proves
  the runtime effect (N=1 byte-identical; N=3 → 3 `judge_result_recorded` + 1
  aggregate `final_result_recorded`; boundary 0 rejected).
- **`roles/judge.ts`** gains a pure `aggregateRfd(rfds: Rfd[]): Rfd` (no
  store/llm import — roles stay pure; the engine calls it).
- **No new usage bucket** — per-judge calls ride the existing `judge` bucket;
  `rebuildUsage` gains `judge_result_recorded`/`judge_result_failed` branches.
- **`final_result_recorded` payload shape UNCHANGED** (`{rfd}`) — it now carries
  the aggregate; `judge_evaluation_failed` shape UNCHANGED. No fixture change to
  those two events; `reconstruct`/`stats`/`replay`/`export` read-side untouched.

## Visibility (9a)

**Unchanged.** `contexts.ts` is untouched: `buildDebaterContext` /
`buildJudgeContext` read only `turn_accepted` (+ `curveball_injected` for
debaters, per 8c). The per-judge events are engine/judge-internal adjudication
detail; they are never appended to a debater/judge context. A test asserts a
per-judge RFD's rationale never appears in a built debater/judge context even
when `judge_result_recorded` events are in-stream.

## Acceptance criteria (9a)

1. `judge_count=1` (default): the event stream, prompt bytes, and
   `usage_summary` are **byte-identical** to pre-9a (one judge call, one
   `final_result_recorded.rfd` = that judge's RFD, **no** `judge_result_recorded`
   / `judge_result_failed` events). A failed single judge emits
   `judge_evaluation_failed` byte-identical to pre-9a.
2. `judge_count=N>1`: the engine makes N judge calls; each success persists one
   `judge_result_recorded` (indexed 0..N-1, running→running) and each failure
   persists one `judge_result_failed`; after the Nth, exactly one aggregate
   `final_result_recorded` (mean-rolled KPIs + joined rationale over the
   successes) is emitted, then `debate_completed`.
3. Partial panel: if some but not all judges fail, the aggregate folds only the
   successful judges and the debate still `final_result_recorded` + completes.
4. Total panel failure: all N judges fail → one `judge_evaluation_failed` (no
   `final_result_recorded`) then `debate_completed` (acceptance #11 preserved).
5. `judge_result_recorded` / `judge_result_failed` round-trip
   validate/persist/replay/export; a forged cast is rejected at the store
   boundary; both are running→running; `nextAction` ignores them (the loop
   terminates with per-judge events in-stream; resume re-enters the panel at the
   right index).
6. Per-judge usage lands in the `judge` bucket; `total = Σ by_role` holds;
   `rebuildUsage` reconstructs the judge bucket from
   `judge_result_recorded`/`judge_result_failed` events on resume; at N=1 resume
   is byte-identical to pre-9a.
7. Engine stays the moderator / judge-phase owner: turn order + mechanical
   rejection untouched; `protocol/` imports `llm/port.ts` only; `roles/judge.ts`
   stays pure (no store/llm import); no `orchestrator` module.
8. Visibility intact (above).

## QA checklist (PLAN §5) — 9a

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → diff is exactly: two new event rows +
      `judge_result_recorded`/`judge_result_failed` schemas + the `judge_count`
      config field; drift meta-test green.
- [ ] **user_version bumped** (two new `EVENT_TYPES` members change `SCHEMA_DDL`).
      SchemaDriftError fires for a pre-9a DB.
- [ ] Config meta-test green (12 fields); `judge_count` has a proven runtime
      effect (N=1 byte-identical; N=3 → per-judge events + aggregate; 0 rejected;
      inert without `judge_enabled`).
- [ ] `judge_result_recorded` / `judge_result_failed` schemas + valid/invalid
      fixtures; forged cast dies at store.
- [ ] State machine: both new events running→running; `nextAction` terminates
      with per-judge events in-stream and re-enters at the right index on resume.
- [ ] Visibility: per-judge RFD rationale absent from debater/judge context.
- [ ] Adversarial refute-lens on: (a) config-theater (`judge_count` truly gates
      call count + per-judge events; N=1 byte-identical), (b) byte-identical-at-1,
      (c) visibility, (d) `total=Σby_role` with N judge calls in one bucket, (e)
      partial-vs-total failure semantics, (f) roles-pure / engine-owns-judge-phase.
- [ ] Docs: SPEC §9 (panel + aggregate) + §12 (drop multi-judge) + §18 (new,
      ≤200 cap held); CLAUDE Phase 9 reversal note.

## Branch / commit (9a)

Branch `pg-9a-multi-judge-invoke` (flat name, PLAN §8). Conventional WIP commit.
Do **not** mark 9a done or advance `current_phase` — QA (Opus) does that, and
only advances `current_phase` to 10 after 9b.

---

# Sub-phase 9b — Aggregation + RFD shape + replay/export stability

> 9a shipped the write side (panel calls, per-judge detail events, a baseline
> aggregate, byte-identical-at-1). 9b is the **read side**: surface the panel in
> the human-facing reconstructions, finalize the aggregate decisions, and pin
> multi-judge replay/export stability + acceptance.

## Goal (9b)

- **Surface the per-judge panel.** `reconstruct` / `buildExport` / CLI `replay`
  show the per-judge RFDs (and failures) alongside the aggregate RFD, so an
  operator can see how the panel voted. (9a left these queryable only in the raw
  stream / `export` JSON events; `replay` showed only the aggregate.)
- **Finalize the aggregate.** Decide mean vs median KPIs (9a shipped mean) and
  the rationale shape (9a shipped a mechanical join; an LLM-synthesized rationale
  is the richer alternative — decide, with a flagged rationale).
- **Pin stability + acceptance.** Multi-judge replay reconstructs identically;
  export is stable; a resumed mid-panel debate completes with the same aggregate
  as a non-resumed one.

## Scope decisions (load-bearing; FLAG for QA) — 9b

1. **Read-side only.** 9b touches `reconstruct.ts`, `stats.ts` (if it should
   expose panel width), `cli.ts` display, and the aggregate helper — no new
   event/enum/config/schema/`user_version` (gen:schema no-diff). Mirrors 8c's
   pure read-side posture.
2. **The judge context is unchanged** — the panel is adjudication detail; it does
   not enter `buildJudgeContext`/`buildDebaterContext`. Surfacing is to the
   operator (replay/export), not to the debaters/judge.
3. **`stats` may grow a panel dimension** (e.g. mean panel agreement / dissent) —
   additive, read-only; decide at entry.

## Acceptance criteria (9b)

1. `debate replay` of an N>1 debate shows each per-judge RFD (and any
   `judge_result_failed`) plus the aggregate, in sequence.
2. `debate export` carries the per-judge events (already true from 9a) and the
   aggregate; re-export is byte-stable.
3. The aggregate decision (mean/median, rationale shape) is finalized, documented
   in SPEC §9/§18, and tested at the boundary.
4. A debate resumed mid-panel (crash after k<N judges) completes with an
   aggregate over the same N judges as a non-resumed run (resume-stable).
5. No new event/enum/config/schema/`user_version`; `gen:schema` no-diff; SPEC ≤200.

## Branch / commit (9b)

Branch `pg-9b-aggregation-replay` (flat name, PLAN §8). Conventional WIP commit.
9b is the **final** 9 sub-phase — QA marks Phase 9 done and advances
`current_phase` to 10 only after 9b QA-green.
