# Phase 10 — Streaming UI (size L; splits 10a / 10b / 10c)

> The last phase; the loop terminates SUCCESS after 10c. Reverses the SPEC's
> "core is batch" posture (doc note only — persistence is unchanged): a client
> may receive live tokens / turn transitions as they happen. The batch,
> event-sourced core stays intact; streaming is a **live view**, never a new
> debate event, never a persisted-stream change, never a new config field. It
> rides the Phase 1 observability seam's "injected side-channel, not debate
> state" posture: streaming is a runtime transport, not debate config.

Authority: `docs/post-gate/PLAN.md` §6 Phase 10. This file is the deep spec
brainstormed at entry (PLAN §3.3). The ledger tracks 10a/10b/10c as first-class
rows; `current_phase` stays the integer `10` and only advances (loop ends) once
**10c** is QA-green.

## Goal

Live streaming of a debate to a client — the largest net-new surface, delivered
as three independent sub-phases so each implement + QA pass fits the context
budget:

- **10a — streaming completion primitive.** Add a live-token completion path to
  the `LlmPort` seam (`LlmPort.stream`) implemented by `PiLlm` (over pi-ai's
  `Models.streamSimple`) and `CannedLlm` (deterministic chunked deltas for
  tests), **without touching the batch `complete()` path the canned tests and
  engine run on**. The engine is NOT wired to `stream` in 10a — this sub-phase
  ships the primitive only.
- **10b — stream feed over engine turn events.** A live feed (SSE) of engine
  transitions + per-call token deltas, reusing the Phase 1 `ObsPort` injection
  seam (a streaming sink is an `ObsPort` variant, not debate state). The engine
  may optionally call `port.stream` to forward live tokens; the persisted stream
  is byte-identical to the batch run.
- **10c — minimal client UI.** A tiny client that consumes the 10b feed (curl-
  level / a small HTML page), proving the end-to-end live view. No framework.

## Scope decisions (load-bearing; FLAG for QA)

1. **Streaming is additive at the port seam; the batch path is byte-identical.**
   `LlmPort.complete` is the only path the engine and the canned tests call. 10a
   adds `LlmPort.stream` alongside it; `complete` is **not refactored into a
   stream-collector**, and no existing call site changes. The `done` chunk's
   `result` is shape-identical to `CompletionResult`, so a future caller (10b)
   can record the same event-sourced result it would from `complete`. This is the
   load-bearing 10a invariant: **the batch path is provably unchanged** (zero
   diff to `complete`, zero new engine calls, canned tests green, gen:schema
   no-diff, no new event/config/schema/user_version).
2. **No new debate event, no config field, no schema change, no user_version
   bump — in any 10 sub-phase.** PLAN §6 Phase 10 states "Events/config: none
   persisted (streaming ≠ new debate events)". A streaming transport is a
   runtime view; persisting it would reverse event-sourcing for no audit value
   (the accepted turn is already the persisted record). So 10a/10b/10c are each
   `gen:schema` no-diff; the config meta-test field set is unchanged; the QA
   gate's event/config/schema items are N/A by construction.
3. **The streaming chunk protocol is a small discriminated union, not the raw
   pi-ai event protocol.** `CompletionChunk = { type:'delta'; text } | { type:
   'done'; result: CompletionResult }`. This keeps `LlmPort` provider-agnostic
   (the seam must not leak pi-ai's `AssistantMessageEvent` shape — `protocol/`
   imports `llm/port.ts` only, never `llm/pi.ts`, per the guardrails). `PiLlm`
   translates pi-ai's `text_delta`/`done`/`error` events into this union; an
   `error` event propagates as a throw (mirrors `complete`'s throw contract). 10a
   does NOT surface thinking/tool deltas — text deltas only (the engine records
   text; thinking is provider-internal, as in the batch path).
4. **`CannedLlm.stream` is deterministic and driveable.** An optional
   `chunks?: string[]` on `CannedResponse` splits the scripted text into ordered
   deltas; when absent, the whole `text` is one delta. The terminal `done.result`
   is equivalent to what `complete` returns for the same scripted response (same
   cursor advance, same delay, same usage). This lets 10b tests assert live-token
   ordering without a network. `complete` ignores `chunks` (byte-identical).
5. **`completeAsStream` is the shared fallback.** A standalone helper in
   `port.ts` adapts any batch `complete` into a one-chunk stream (a single
   `done`, no deltas). Ports/ports-without-a-real-transport and test doubles that
   only exercise the batch path delegate to it, so `stream` exists uniformly on
   every `LlmPort` without bespoke code. (`CannedLlm` and `PiLlm` override with
   real streaming; the two `ThrowingLlm` test fakes delegate — their `complete`
   throw/delegate behavior is inherited for free.)
6. **`PiLlm`'s message→result mapping is extracted once.** `complete` and
   `stream` share a private `mapResult(AssistantMessage): CompletionResult` so the
   streamed `done` cannot drift from the batch result. The extract is behavior-
   preserving and pinned by the existing `pi.test.ts` assertions (text join,
   usage keys, cost surfacing); `complete`'s observable output is unchanged.

## Events / config touched (10a)

- **None.** No new event, no enum, no config field, no schema DDL, no payload
  change, no `user_version` bump. `gen:schema` is no-diff. This is a code-only
  addition to the `LlmPort` seam + its two implementations + the two `ThrowingLlm`
  test fakes.

## Code touched (10a)

- `src/llm/port.ts` — `CompletionChunk` type; `stream(req)` method on `LlmPort`;
  `completeAsStream(port, req)` helper.
- `src/llm/pi.ts` — `streamFn` injectable dep (default `models.streamSimple`);
  private `mapResult` (shared with `complete`); `stream(req)` async generator
  translating pi-ai `text_delta`/`done`/`error` → `CompletionChunk` (error throws).
- `src/llm/canned.ts` — optional `chunks?: string[]` on `CannedResponse`;
  `stream(req)` async generator (ordered chunk deltas or one whole-text delta,
  then `done` equivalent to `complete`).
- `tests/protocol/{resume-debate,engine}.test.ts` — the two `ThrowingLlm` fakes
  gain `stream` delegating to `completeAsStream` (inherits throw/delegate).

## Visibility (10a)

**Unchanged.** 10a touches only the LLM transport seam; it does not touch
`contexts.ts`, the engine, the store, or any event. Nothing is streamed to any
debater/judge context in 10a (the engine does not call `stream`). The QA gate's
visibility item is N/A by construction; the visibility-relevant work is 10b
(surfacing) and it must still show only accepted-turn content per SPEC §5.

## Acceptance criteria (10a)

1. `LlmPort` gains `stream(req): AsyncIterable<CompletionChunk>`; both `PiLlm`
   and `CannedLlm` implement it; the two `ThrowingLlm` test fakes implement it.
2. The batch path is byte-identical: `complete()` is unchanged on both ports;
   no engine call site changes; the full canned test suite stays green; the
   `complete`-vs-`stream` `done.result` is equivalent for the same request.
3. `CannedLlm.stream`: with `chunks` emits those deltas in order then `done`
   (text = `chunks.join('')`); without `chunks` emits one whole-text delta then
   `done` (text = `text`); `done.usage` matches `complete`'s (incl. cost); the
   cursor advances identically to `complete`; exhaustion throws
   `CannedExhaustedError`; `calls` records the request.
4. `PiLlm.stream`: `text_delta` → `delta` chunk; `done` → `done` chunk whose
   `result` maps identically to `complete` (shared `mapResult`); `error` → throw;
   unknown model throws (mirrors `complete`). Unit-tested with an injected fake
   `streamFn` (no network).
5. `completeAsStream(port, req)` yields exactly one `done` chunk (no deltas) with
   the batch result.
6. No new event/enum/config/schema/`user_version`; `gen:schema` no-diff; SPEC
   ≤200; CLAUDE reversal note (streaming = additive view, not batch reversal of
   persistence).
7. Engine stays the moderator; `protocol/` imports `llm/port.ts` only; roles stay
   pure; no `orchestrator` module.

## QA checklist (PLAN §5) — 10a

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → **no diff** (drift meta-test green).
- [ ] **No new config field** → config meta-test field set unchanged (12); N/A.
- [ ] **No new event** → N/A by construction (streaming is not a debate event).
- [ ] **Event-sourcing intact** → schema.ts untouched, `user_version`
      legitimately unchanged (no DDL/enum); persisted stream byte-identical.
- [ ] Batch path byte-identical: `complete` zero-diff, engine call sites
      unchanged, canned suite green.
- [ ] `complete`-vs-`stream` equivalence pinned by tests (same `done.result`).
- [ ] Adversarial refute-lens on: (a) config-theater (N/A — no config), (b)
      batch-path-unchanged (the central 10a invariant), (c) `done`-equivalence,
      (d) provider-leak (`LlmPort` carries no pi-ai types; `protocol/` imports
      `port.ts` only), (e) error propagation (stream `error`/throw mirrors
      `complete`), (f) roles-pure / engine-is-moderator / no-orchestrator.
- [ ] Docs: SPEC streaming note (≤200 cap held); CLAUDE Phase 10 reversal note.

## Branch / commit (10a)

Branch `pg-10a-streaming-completion` (flat name, PLAN §8). Conventional WIP
commit. Do **not** mark 10a done or advance `current_phase` — QA (Opus) does
that, and only ends the loop after 10c.

---

# Sub-phase 10b — Stream feed over engine turn events (spec stub)

> Ships after 10a is QA-green. A live feed (SSE) of engine transitions + token
> deltas, reusing the Phase 1 `ObsPort` seam (a streaming sink is an `ObsPort`
> variant — injected, not debate state). The engine may optionally call
> `port.stream` to forward live tokens; the persisted stream stays byte-identical
> to the batch run. Surfaced content is accepted-turn-only per SPEC §5 (a rejected
> attempt / RFD / internal state is never streamed). Deep spec brainstormed at
> 10b entry.

## Scope decisions (10b, provisional — finalize at entry)

- **Read/live-side only.** No new event/config/schema/user_version. The feed is a
  runtime transport built on the obs seam + the 10a `stream` primitive.
- **Accepted-turn visibility only.** Live deltas that are later rejected must not
  leak (stream the delta only after the turn is accepted, or treat live deltas as
  obs-metadata-only). This is the load-bearing 10b visibility decision.

# Sub-phase 10c — Minimal client UI (spec stub)

> Ships after 10b is QA-green. A minimal client (curl recipe / small HTML page)
> consuming the 10b feed, proving the end-to-end live view. No framework, no new
> build tooling. Deep spec brainstormed at 10c entry; loop ends on 10c QA-green.
