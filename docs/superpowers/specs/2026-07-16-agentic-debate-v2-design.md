# agentic-debate-v2 — Core Design

Design for a greenfield rebuild of `agentic-debate`, applying `docs/RETROSPECTIVE-2026-07-09.md` from the predecessor repo. Section references (§N) point at that retrospective.

## Premise

The predecessor shipped a working, well-tested system in the wrong order: features were built on a core whose basic invariants — validated events, atomic writes, enforced limits — were not yet true, and an external review then forced a six-phase remediation of exactly those invariants. This build inverts that order. It delivers the smallest end-to-end debate with those invariants true from the first commit, stops at an adversarial review gate, and treats every feature the predecessor has as a separate decision made after the gate.

Predecessor: `../agentic-debate` (reference only; no shared git history). Lineage: `ai-debate-v1` → `agentic-debate` → `agentic-debate-v2`.

## Decisions

| Decision | Choice | Source |
|---|---|---|
| Rebuild mode | Greenfield. Existing code is reference; personas/prompts copied as data, not source. | §95 |
| Scope | Core only, stop at the review gate. | §95 |
| Storage | SQLite (better-sqlite3). | §7 |
| Personas | Markdown loader (frontmatter + body), 2 personas, one genre. | §95, "What went right" |
| Review gate | Multi-agent adversarial review, blocking, at acceptance-criteria pass. | §6 |
| LLM invocation | Raw `pi-ai` completion calls. No agent sessions for any role. | §8 |
| Repo | `../agentic-debate-v2`, local-only, no remote. | — |

## Scope

**In:** one genre (philosophy), generic naming, 2 Markdown personas (Socrates, Nietzsche), SQLite storage, TypeBox-validated events, atomic state+event writes, enforced limits (timeout/length/retry), canned-LLM replay tests, replay, JSON export, CLI to run a debate.

**Out, deferred past the gate as separate decisions:** moderator LLM judgment calls (stall detection, curveball injection — see below), observability sinks, rollups, stats CLI, pricing/cost accounting, redaction workflow, retention policy, debate resumption, prompt/format extension flags (`question_round_enabled`, `strict_core_text_only`, `apply_modern_context`, `genre_hints_enabled`), second genre, multi-judge, cross-session memory, streaming UI.

Scope is the deliverable. §1 identifies feature-expansion-before-hardening as the root cause of the predecessor's remediation debt; keeping this list short is the design.

### No moderator LLM in the core

The core has no moderator model call. The engine is the moderator: it owns turn order and rejects turns for mechanical failures only (empty output, length exceeded, timeout) — all deterministic, no model needed. The judgment calls that would need a model (stall assessment, curveball content) are feature expansion and produce no events in the core set, so nothing invokes a moderator LLM.

§4's "moderator LLM session invoked *by* the engine only for judgment calls" describes the shape those calls take when they arrive post-gate: a `roles/moderator.ts` prompt builder calling the same `LlmPort`, with the engine deciding when to ask. Nothing about that is precluded; it is simply not built yet. Consequence: `prompts/philosophy/` contains `judge.md` only, and `roles/` is `debater.ts` and `judge.ts`.

This is the distinction §4 says the predecessor's spec conflated — "moderator" the LLM role versus "moderator" the protocol owner. Here the protocol owner is code, and the LLM role does not exist yet.

## Architecture

A deterministic protocol engine in plain TypeScript owns the debate. It has no LLM in the loop. It calls an LLM port for the things that genuinely need a model: debater turns, moderator judgment calls, the judge's final evaluation. §4 predicted the predecessor's 1,205-line `orchestrator.ts` and the 8-module split it eventually needed; that post-split layout is this build's starting shape, by intent.

```
src/
  protocol/   machine.ts    state transitions
              engine.ts     turn sequencing, retry loop, lifecycle
              limits.ts     timeout, length, retry enforcement
  events/     schemas/*.ts  TypeBox schema per event type
              types.ts      Static<> inferred from schemas
              validate.ts   dispatch on event_type, validate payload
  store/      sqlite.ts     transact / appendEvent / setState / readStream
              migrations/
  llm/        port.ts       LlmPort interface
              pi.ts         raw pi-ai completion
              canned.ts     fixture-driven, for tests
  roles/      debater.ts    judge.ts      prompt builders (no moderator — see Scope)
  personas/   loader.ts     frontmatter + body, snapshotted at debate start
  visibility/ contexts.ts   debater-context, judge-context
  replay/     export/       cli.ts
```

Dependency rules:

- `protocol/` imports `llm/port.ts` (the interface), never `llm/pi.ts`. The port is injected.
- `roles/` never touches `store/`. Roles build prompts and call the port.
- No module named `orchestrator`.

### LLM port

```ts
interface LlmPort {
  complete(req: CompletionRequest): Promise<CompletionResult>
}
// CompletionRequest:  { role, model, system, prompt }
// CompletionResult:   { text, usage: { input_tokens, output_tokens } }
```

Two implementations: `PiLlm` (raw `pi-ai` completion) and `CannedLlm` (fixtures keyed by role and turn index).

`usage` is token counts only. The deadline is enforced by the engine, not the port, so `CompletionRequest` carries no timeout.

**Correction (2026-07-16).** An earlier draft justified omitting cost by saying it "needs a pricing table, which is out of scope." That reasoning was wrong: `pi-ai`'s `Usage` type already carries a computed `cost` breakdown, so the number is free at the port boundary. Cost is still out of the core, but for the honest reason — surfacing it requires decisions this build is deliberately not making yet (which events carry it, what happens for models absent from `pi-ai`'s registry, whether the CLI reports it). The core therefore has no cost field at all, rather than one that is permanently `null` as in the predecessor (gap #7). `PiLlm` discards `usage.cost`; adding it post-gate is a config field like any other and arrives with the boundary tests §3 demands.

This single seam does three jobs at once:

1. **§8** — no session lifecycle, no `waitForIdle`, no tool plumbing for roles that don't need it. Debaters receive the full transcript as context per turn, which is what the predecessor effectively did through a heavier abstraction.
2. **§10** — the canned-LLM replay test is free on day one. The full engine runs deterministically in tests with zero spend.
3. **§2/§3** — timeout becomes `Promise.race([port.complete(req), deadline(ms)])` inside the engine. The predecessor needed Phase 2 to implement this as a race against `agent.prompt + waitForIdle`; here it is one line against one call.

Real LLM calls live behind an explicit `npm run smoke` and cost money only on request.

## Events and state

State machine: `pending → running → { completed | failed | aborted }`. Terminal states are terminal.

| Event | Transition | Payload carries |
|---|---|---|
| `debate_started` | pending → running | config snapshot, persona snapshots, prompt versions |
| `round_started` | running → running | round number, speaker order |
| `turn_accepted` | running → running | speaker, round, text, usage |
| `turn_rejected` | running → running | speaker, round, `rejection_reason_code`, attempt number |
| `round_completed` | running → running | round number |
| `final_result_recorded` | running → running | RFD, KPI scores |
| `judge_evaluation_failed` | running → running | `error_kind`, `error_message` |
| `debate_completed` | running → completed | usage summary (token counts, no cost) |
| `debate_failed` | running → failed | reason, preserved state |
| `debate_aborted` | running → aborted | reason, preserved state |

Three predecessor fixes are baked in rather than retrofitted:

- `final_result_recorded` is `running → running` from the first commit. The RFD is a data event mid-debate; `debate_completed` carries the lifecycle transition. (Predecessor gap #4, fixed in Phase 3.)
- `rejection_reason_code` is a typed enum (`empty_output`, `length_exceeded`, `timeout`) from the first commit. Never a string match on an error message. (Predecessor gap #2, fixed in Phase 2.)
- `judge_evaluation_failed` exists in the core event set. (Predecessor gap #10, fixed in Phase 5.) **Added 2026-07-16, after the design was approved:** with no agent sessions there is no structured tool-call path, so the judge returns JSON text that can fail to parse or fail validation. Without this event the only outcome is `debate_failed` — throwing away a debate whose turns all succeeded because the evaluator emitted bad JSON. The judge gets one attempt; on parse or validation failure the engine emits `judge_evaluation_failed` with a typed `error_kind` (`parse_error` | `validation_error`) and proceeds to `debate_completed`. A debate that completes without an RFD is already a legal, tested state — it is what `judge_enabled: false` produces. Re-running the judge append-only is post-gate.

### Validation

Every event type has a TypeBox schema written **before the first persist call exists** (§2). `types.ts` infers from the schemas via `Static<>` — the type is derived, not parallel, so schema and type cannot drift. `validateEvent` dispatches on `event_type` and validates the payload against the per-type schema. An event that fails validation never reaches the store.

§2's framing: an event store that accepts malformed payloads is a JSON dump with extra steps.

## Storage

SQLite via better-sqlite3. §7's argument holds — one writer, no external readers, and the operational tax of Postgres (docker-compose, drizzle migrations, `db:reset`, a gated smoke path) buys nothing here.

The entire store API:

```ts
transact<T>(fn: (tx: Tx) => T): T
appendEvent(tx: Tx, event: ValidatedEvent): void
setState(tx: Tx, id: DebateId, state: DebateState): void
readStream(id: DebateId): ValidatedEvent[]        // ordered by sequence_number
```

`appendEvent` and `setState` require a transaction handle. There is no non-atomic path to misuse. §2 asks for the transaction helper to be part of the storage layer's initial API; this goes further and makes the unsafe write unrepresentable. better-sqlite3 transactions are synchronous, so the atomicity is real rather than a promise-chain convention.

**Correction (2026-07-16), found in review of Task 3.** An earlier draft said the `ValidatedEvent` brand made it so "an unvalidated event cannot reach the database by any path." That was an overclaim. `ValidatedEvent` is `DebateEvent & { brand }`, a structural subtype, so TypeScript permits `raw as ValidatedEvent` in a single step with no diagnostics and no audit-visible `as unknown as` — the standard limitation of every TypeScript brand, confirmed in review by compiling against this repo's own strict `tsconfig`. The guarantee is therefore layered rather than purely type-level: the brand gives compile-time ergonomics and catches accidental misuse, and a module-private `WeakSet` registry inside `validateEvent` makes it a runtime fact. `appendEvent` calls `assertValidated`, which rejects any object the registry never saw — so a forged cast dies at the store boundary instead of being persisted. The registry keys on object identity, so a structural clone of a validated event is correctly treated as unvalidated.

`sequence_number` is assigned inside the transaction. With one writer, gaps and races are impossible.

**Enum constraints.** SQLite has no `pgEnum`. The TypeScript union that feeds the TypeBox schemas also generates the `CHECK` constraints for `event_type`, `actor_type`, and `state`. Defined once, enforced at the DB boundary. (Predecessor: free-text columns until Phase 1.)

**No test gate.** SQLite removes the condition that produced `RUN_DB_SMOKE=1`, so the real storage path runs in every test — §10's complaint answered by deleting the cause rather than adding testcontainers.

## Personas and genre

Personas are Markdown: YAML frontmatter plus a prompt body, in `personas/`, version-controlled via git, read at runtime, and snapshotted into the event store on `debate_started`. The predecessor's "What went right" names this pattern as simple, auditable, and correct; it is kept unchanged.

Generic naming from the first commit (§5). The predecessor shipped philosophy-specific names and then paid for a six-phase rename (DB column drops, persona schema migration, `era` → `context`, `doctrine` → `principles`). §5's verdict is that the generalization itself was right — the rhetoric genre did use the generic machinery — and only the rename churn was waste. So the post-rename names are the day-one names: frontmatter is `name`, `genre`, `context`, `principles`, and role keys are generic (`debater_a`, `debater_b`, `judge`).

`genre` selects the prompt set: `prompts/<genre>/judge.md`. The core ships `philosophy` only, and only `judge.md` (see "No moderator LLM in the core"). Cross-genre debates and the `debate-configs/` mechanism are out of scope. The dispatch path exists because §5 says the genericity earned its keep and cost nothing to have upfront; the second genre does not.

Core personas: Socrates and Nietzsche. Two personas is the minimum a debate needs, and the loader is indifferent to how many exist — the predecessor's remaining 24 port later as data, with no code change.

## Config

§3's rule: no config field merges without a test that proves its runtime effect, including boundary values (0, absent, maximum). A config schema is not enforcement; only behavior tests are.

A rule that lives only in a doc is the rule the predecessor had and broke twice (`turn_timeout_ms` unenforced; `max_retries_per_turn = 0` producing a silent nonsense debate). So the rule is mechanical: a **meta-test** enumerates keys off the config schema at runtime and asserts each has a corresponding `tests/config/<field>.test.ts`. Adding a field without a behavior test turns the suite red. Both predecessor bugs ship past a code reviewer; neither ships past this.

Core config surface — every field is one the core loop reads:

| Field | Required boundary tests |
|---|---|
| `max_rounds` | 0 rejected at validation; 1 runs exactly one round; max honored |
| `max_retries_per_turn` | 0 rejected at validation; 1 retries once then rejects |
| `turn_timeout_ms` | canned port delays past deadline → `turn_rejected(timeout)` |
| `max_turn_length` | over-limit output → `turn_rejected(length_exceeded)` |
| `judge_enabled` | true → RFD recorded; false → debate completes with no RFD |
| `model.debater_a` / `model.debater_b` / `model.judge` | absent → default model; set → override reaches the port |

`judge_enabled: false` has integration tests from the first commit. That is predecessor gap #5, open since May — an untested config branch, which §3 identifies as where regressions live.

## Testing

- `tests/events/` — per-type `valid.json` / `invalid.json` fixtures. The predecessor's pattern, kept; §10 named it worth keeping.
- `tests/config/` — one file per field, enforced by the meta-test.
- `tests/protocol/` — engine against `CannedLlm`: full debate; retry exhaustion → clean abort with preserved state; timeout; judge enabled and disabled.
- `tests/store/` — real SQLite: transaction rollback leaves no orphan event; sequence ordering.
- `tests/visibility/` — debaters never see rejected attempts, judge reasoning, or internal state.

Protocol behavior no longer depends on manual smoke debates (§10). Real-LLM verification stays available behind `npm run smoke`.

## Documentation

§9: status lives in too many files and it drifts. Four files:

- `SPEC.md` — the contract, capped at ~200 lines. §9 is specific that the predecessor's 595-line spec "locked extension decisions before any debate ran." The cap is a constraint, not a target: extension decisions stay out until something forces them.
- `README.md` — orientation.
- `CLAUDE.md` — project instructions.
- `SCHEMA.md` — generated from the schema definition by a script, or absent. Never hand-maintained alongside an authoritative executable schema. (Predecessor gap #8 was drift between exactly these two.)

Not present: `KNOWN-GAPS.md`, `NEXT-STEPS.md`, dated `OPEN-ITEMS-*.md`, `PLAN-*.md`.

**Deviation from §9.** §9 wants issues/PRs for everything with a lifecycle. This repo is local-only by decision, so there is no issue tracker. Approximation: a single `docs/ISSUES.md` holding **only open items**. A resolved item is *deleted*, not annotated. The predecessor's KNOWN-GAPS drifted precisely because resolved rows stayed and accumulated status prose; git history already records what was fixed and when. One file, open-only, is weaker than issues and is recorded here as a known compromise rather than an equivalent.

## Acceptance criteria

The §14 analog. Both judge modes are enumerated explicitly — the predecessor's §14 did not distinguish them, and that omission is traceable to gap #5 sitting open for two months.

1. A debate runs end-to-end against `CannedLlm`, deterministically, with no network.
2. A debate runs end-to-end against `PiLlm` with real personas.
3. All persisted events validate against their TypeBox schemas.
4. Replay from the event stream reconstructs an identical transcript.
5. JSON export is stable and complete.
6. Retry exhaustion aborts cleanly with state preserved.
7. For every config boundary value, the debate either completes or aborts cleanly (§6's property-style framing).
8. `judge_enabled: true` records an RFD with KPI scores for both debaters.
9. `judge_enabled: false` completes with no RFD and no judge invocation.
10. Debaters never receive rejected attempts, judge reasoning, or internal state.
11. A judge returning unparseable or invalid JSON yields `judge_evaluation_failed` followed by `debate_completed` — never `debate_failed`.

## Build order

The order is the deliverable. §95: nearly everything the predecessor had to remediate traces back to inverting it.

1. Event schemas (TypeBox) + validator. Before any persist call exists.
2. SQLite store: transact-only API, CHECK constraints from the shared union, sequence assignment.
3. Protocol engine + state machine against `CannedLlm`. No real LLM yet.
4. Config validation + meta-test + per-field boundary tests.
5. Roles + `PiLlm` port. First real debate.
6. Replay + export.
7. Acceptance criteria pass.
8. **Gate: multi-agent adversarial review. Blocking.**

### The gate

At acceptance-criteria pass, before any feature work, a multi-agent adversarial review sweeps the core with distinct lenses:

- **Config theater** — does every field have a proven runtime effect at every boundary?
- **Event-sourcing invariants** — can any path diverge state from the event stream? Any non-atomic write? Any unvalidated payload?
- **Protocol state machine** — any transition reachable that the machine forbids? Any terminal state that isn't?
- **Visibility** — can a debater's context ever contain a rejected attempt, judge reasoning, or internal state?

Reviewers are prompted to refute. Findings are blocking and fixed before anything else. §6: the predecessor's Codex review surfaced retry-zero, the unenforced timeout, and the non-atomic writes — all findable by an adversarial pass over the core loop, and all found two feature-bursts too late. This puts that pass on schedule instead of leaving it to luck.

## What is carried over unchanged

From the retrospective's "What went right":

- Spec-driven acceptance criteria giving "done" a concrete meaning.
- Personas as versioned Markdown, snapshotted into the event store at debate start.
- Strict visibility rules stated up front and enforced in code.
- Judge as silent observer: no per-turn scoring, one final RFD.
- Moderator rejects only for mechanical failures (empty output, length exceeded, timeout). Qualitative evaluation happens once, at the end, via the judge.
- Per-event-type `valid.json` / `invalid.json` fixtures.
- Evaluation: three KPIs (Clash, Impact, Framework Integrity) per debater, each 1–5, unweighted sum.
