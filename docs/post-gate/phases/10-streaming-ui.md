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

# Sub-phase 10b — Stream feed over engine turn events

> Ships after 10a is QA-green. A live feed (SSE) of engine transitions + accepted-
> turn token deltas, reusing the Phase 1 `ObsPort` injection posture (a streaming
> sink is an injected side-channel, not debate state). The engine calls
> `port.stream` (the 10a primitive) when a feed is attached and forwards accepted-
> turn deltas; the persisted stream is byte-identical to the batch run. Surfaced
> content is accepted-turn-only per SPEC §5 (a rejected attempt, the RFD, and
> internal state are never streamed).

## Goal

A live, client-facing feed of a debate in progress: engine transitions (round /
turn / judge / lifecycle) plus accepted-turn text deltas. A 10c client (curl /
small HTML page) consumes the SSE frames this sub-phase emits. The feed is a
runtime transport — never a debate event, never persisted, never a config field,
off by default.

## Scope decisions (load-bearing; FLAG for QA)

1. **The feed is an `ObsPort`-variant side channel, not debate state.** It is
   injected through `RunDebateParams` / `ResumeDebateParams` exactly like `ObsPort`
   — never snapshotted into a debate event. "ObsPort variant" means *same
   injection posture* (injected, off-by-default, never persisted), not the same
   type: the feed carries accepted-turn **text** deltas, which `TraceEvent` is
   deliberately text-free to prevent ("even a misrouted sink cannot leak
   transcript content"). So the feed is a sibling `FeedPort`, not an `ObsPort`
   subtype. (FLAG: a literal `extends ObsPort` was rejected because it would force
   text into the text-free trace contract.)
2. **`FeedEvent = TraceEvent | turn_delta` — lifecycle markers are reused, text is
   the one addition.** The feed reuses every `TraceEvent` lifecycle kind
   (round/turn/judge/moderator/curveball/debate transitions) verbatim and adds
   exactly one text-carrying kind: `turn_delta` (an accepted-turn text fragment).
   This keeps one source of truth for lifecycle marker shapes (no drift between
   the trace and the feed) and makes `turn_delta` the sole, auditable leak surface.
3. **ACCEPTED-TURN-ONLY is the load-bearing 10b visibility decision (option (a):
   buffer + emit post-acceptance).** The engine calls `port.stream`, **buffers**
   the deltas for the in-progress turn, and emits them to the feed ONLY after
   `classifyTurn` accepts the turn; a rejected (empty / length / timeout) attempt's
   buffered deltas are discarded and never emitted. So a rejected attempt cannot
   leak even though the provider streamed its tokens. The alternative — treating
   live deltas as obs-metadata-only and streaming them in-progress with a
   "provisional" contract — was rejected: the brief's hard rule is "a rejected
   attempt is never streamed", and in-progress streaming of an un-classified turn
   violates it by definition (classification happens after the full text arrives).
   Consequence: the client sees an accepted turn's text stream out as deltas the
   instant the turn is accepted (not token-by-token while the debater is still
   generating); rejected turns show only a `turn_rejected` marker. This is the
   spec-compliant live-view experience.
4. **Judge + moderator calls are lifecycle-status-only in the feed — NO token
   deltas.** The RFD, a curveball rationale, and a stall rationale are all excluded
   by SPEC §5 / §17 and stay out of the feed exactly as they stay out of the trace.
   So the feed emits `judge_started` / `judge_completed` (ok, error_kind),
   `moderator_started` / `moderator_completed` (stalled),
   `curveball_started` / `curveball_completed` (injected) — but never streams the
   judge's or moderator's tokens. Only accepted **debater** turns carry `turn_delta`.
   The engine therefore branches complete-vs-stream ONLY in `runTurn`; the judge
   and moderator paths keep `port.complete` (no streaming, no delta surface).
5. **`feed.enabled` is the SOLE trigger for the streaming path — so off =
   byte-identical.** When `feed.enabled` is false (default), `runTurn` calls
   `port.complete` exactly as pre-10b, allocates no `FeedEvent`, and the persisted
   stream + obs trace are byte-identical to a pre-10b run. When true, `runTurn`
   calls `port.stream` + `collectStream` (buffered) and records `done.result`
   (≡ `complete` by the 10a `done`-equivalence) — so the persisted `turn_accepted`
   is byte-identical whether the feed is on or off.
6. **`collectStream` is the stream→result dual of `completeAsStream`.** A standalone
   helper in `port.ts` consumes a `CompletionChunk` iterable to its terminal `done`
   chunk and returns the result, with an optional `onDelta` observer (the engine's
   buffer hook). The `done.result` is authoritative (the provider's joined text +
   usage); a stream that ends without `done` throws (malformed transport); a
   provider `error` surfaces as a throw at the seam (10a contract) and propagates
   to `runToTerminal`'s `debate_failed` catch exactly as `complete`'s throw does.

## Events / config touched (10b)

- **None.** No new event, no enum, no config field, no schema DDL, no payload
  change, no `user_version` bump. `gen:schema` is no-diff. `FeedEvent` is a side-
  channel type (like `TraceEvent`), not a member of `EVENT_TYPES`. The config
  meta-test field set is unchanged.

## Code touched (10b)

- `src/llm/port.ts` — `collectStream(chunks, onDelta?)` helper (stream→result dual
  of `completeAsStream`).
- `src/obs/feed.ts` (new) — `FeedEvent` (= `TraceEvent | turn_delta`); `FeedPort`
  interface; `NoopFeed` / `NOOP_FEED`; `SseFeed` (SSE-framed `data: <json>\n\n`
  emission to an injectable sink; sink owns time via an ISO `ts`, mirroring
  `JsonlObs`).
- `src/protocol/engine.ts` — `feed?: FeedPort` on `RunDebateParams` /
  `ResumeDebateParams`; resolved `feed` threaded through `runToTerminal` → `drive`
  → `runTurn` / `runJudge` / `runModeratorStallCheck` / `runModeratorCurveball`;
  `feed.emit(...)` mirrors each `obs.trace(...)` lifecycle point; `runTurn`
  branches `port.stream`+`collectStream` (buffered, deltas emitted post-acceptance)
  vs `port.complete` on `feed.enabled`.
- `src/cli.ts` — `--feed` / `--feed-file <path>` flags; `buildFeed(flags)` helper
  (mirror `buildObs`); wired into `run` / `resume`.

## Visibility (10b)

**Accepted-turn-only, client-facing, side-channel.** The feed surfaces accepted
debater-turn text deltas (post-acceptance) + lifecycle markers. It NEVER carries a
rejected attempt's text, the RFD, a curveball rationale, or a stall rationale. It
is a side channel like the obs trace — it never reaches `buildDebaterContext` /
`buildJudgeContext` (`contexts.ts` is untouched); it is never persisted (no
`FeedEvent` is written to the store). SPEC §5 (debater/judge visibility) is intact
by construction: the feed is operator/client-facing telemetry, not a debater/judge
context input. (FLAG: the feed carries the debate `topic` via the reused
`debate_started` TraceEvent — the topic is the public debate subject, already in
`debate_started`, not a §5 secret. Feed-side redaction of free text is a deferred
follow-up, not added this sub-phase — the stored stream + export already own
redaction.)

## Acceptance criteria (10b)

1. `FeedPort` (`{ enabled; emit(FeedEvent) }`) + `NoopFeed` (enabled=false) +
   `SseFeed` (enabled=true, SSE frames) exist in `src/obs/feed.ts`; `FeedEvent`
   reuses `TraceEvent` and adds `turn_delta`.
2. The persisted stream is byte-identical whether the feed is off or on: a canned
   debate run with no feed vs with a `CollectorFeed` produces deep-equal
   `readStream` output (same events, same payloads, same sequence). The full
   pre-10b canned suite stays green (the off path is the unchanged `complete`
   path).
3. With a feed attached, the engine emits the ordered lifecycle sequence
   (debate_started, round_started, turn_started, turn_delta..., turn_accepted,
   ..., judge_started, judge_completed, debate_completed) — mirroring the obs
   trace kinds, with `turn_delta` interleaved before each `turn_accepted`.
4. Accepted-turn deltas carry the provider's chunking: a `CannedLlm` response with
   `chunks: ['He','llo']` yields two `turn_delta` events (`He`, `llo`) whose
   join equals the persisted `turn_accepted.text`.
5. A rejected attempt NEVER leaks: a turn rejected for `empty_output` /
   `length_exceeded` / `timeout` emits NO `turn_delta` for that attempt (the
   buffered deltas are discarded); only a `turn_rejected` marker fires.
6. The RFD, a curveball rationale, and a stall rationale NEVER appear in the feed:
   judge/moderator calls emit only lifecycle markers, no deltas and no result text.
7. No `FeedEvent` is persisted: `readStream` contains zero feed records (no `ts`,
   no `turn_delta`, no `turn_started`/`judge_started`-as-feed markers) — the
   side-channel invariant.
8. `collectStream`: consumes deltas + terminal `done`; returns `done.result`;
  `onDelta` observes each non-empty delta; throws on a stream with no `done`;
   a thrown provider error propagates.
9. `SseFeed` emits `data: <json>\n\n` frames with a sink-stamped ISO `ts`.
10. No new event/enum/config/schema/`user_version`; `gen:schema` no-diff; SPEC
    ≤200; CLAUDE Phase 10 note updated (10b landed).
11. Engine stays the moderator; `protocol/` imports `llm/port.ts` only; roles stay
    pure; no `orchestrator` module; `contexts.ts` untouched.

## QA checklist (PLAN §5) — 10b

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → **no diff** (drift meta-test green).
- [ ] **No new config field** → config meta-test field set unchanged (12); N/A.
- [ ] **No new event** → N/A by construction (`FeedEvent` is a side-channel type,
      not an `EVENT_TYPES` member).
- [ ] **Event-sourcing intact** → schema.ts untouched, `user_version` legitimately
      unchanged (no DDL/enum); persisted stream byte-identical feed-off-vs-on.
- [ ] **Visibility intact** → rejected text / RFD / rationale absent from the feed;
      feed absent from the persisted stream; `contexts.ts` untouched.
- [ ] Batch path byte-identical when feed off: `runTurn` calls `port.complete`,
      no `FeedEvent` allocated, pre-10b canned suite green.
- [ ] `done`-equivalence carries 10a → 10b: the persisted `turn_accepted` from the
      stream path ≡ the batch path for the same request.
- [ ] Adversarial refute-lens on: (a) config-theater (N/A — no config), (b)
      byte-identical-off (the central 10b invariant), (c) rejected-no-leak (the
      load-bearing visibility decision), (d) RFD/rationale-no-leak, (e)
      not-persisted (side-channel), (f) roles-pure / engine-is-moderator /
      no-orchestrator / `protocol/`→`port.ts` only.
- [ ] Docs: SPEC streaming note (≤200 cap held); CLAUDE Phase 10 reversal note.

## Branch / commit (10b)

Branch `pg-10b-stream-feed` (flat name, PLAN §8). Conventional WIP commit. Do
**not** mark 10b done or advance `current_phase` — QA (Opus) does that, and only
ends the loop after 10c.

# Sub-phase 10c — Minimal client UI

> Ships after 10b is QA-green. A minimal client that consumes the 10b feed over
> HTTP, proving the end-to-end live view. No framework, no new build tooling. The
> final sub-phase of the loop; SUCCESS termination on 10c QA-green.

## Goal

Bridge the 10b `FeedPort` (which emits `data: <json>\n\n` SSE frames to a sink)
to an HTTP source a client can actually open, then ship one tiny client that
renders the live debate. The 10b feed's default sink is `process.stderr` / a
file — neither `curl` nor an `EventSource` can consume those. 10c adds the one
missing piece: a stdlib (`node:http`) SSE server that fans the 10b feed out to
connected HTTP clients, plus a static HTML page (vanilla `EventSource`, no
framework, no build) that renders the stream. This is "consume the 10b feed,
end-to-end."

The server is a **client/transport bridge**, not a debate-state path: it holds
no state of its own, writes nothing to the store, and forwards the exact
`FeedEvent`s the engine already emits. It is the same posture as the obs/feed
side channel — injected, off-by-default, never persisted — lifted to HTTP.

## Scope decisions (load-bearing; FLAG for QA)

1. **A real HTTP source is required for `curl` / `EventSource`.** The 10b feed
   frames are SSE-shaped but its sinks are stderr/file. "A curl recipe / small
   HTML page" (the PLAN §6 10c brief) consuming the feed needs an HTTP endpoint:
   `curl -N` reads an HTTP stream; `EventSource` requires `http(s)://`. So 10c
   adds a minimal SSE server. It uses **`node:http` (stdlib) — no framework, no
   new dependency, no build tooling** (FLAG: the only new runtime surface is one
   stdlib module). (FLAG: an HTTP server is more than a "client", but it is the
   minimal honest bridge between the 10b sink and a curl/EventSource client;
   the alternative — tailing a feed file — is not `curl`-able and not
   `EventSource`-able, so it does not satisfy the brief.)
2. **The server fans out the 10b feed unchanged; it produces no new content.**
   A `FanoutFeed` is a `FeedPort` that writes each `FeedEvent` as the identical
   10b SSE frame (`feedFrame`, factored out of `SseFeed` — byte-identical) to
   every connected HTTP response. It adds/transforms nothing: the visibility
   invariants of 10b (accepted-turn-only, rejected/RFD/rationale never streamed)
   carry through verbatim, because the server forwards exactly the events the
   engine emits and nothing else. The server is the load-bearing 10c invariant:
   **the HTTP client sees the 10b feed, byte-for-frame, nothing more.**
3. **The debate runs in-process, once, on first client connect.** The `live`
   CLI command starts the HTTP server and runs ONE `runDebate` (real `PiLlm`,
   spends money — same as `run`). The debate is kicked off when the FIRST client
   opens `/feed` (so the operator's page/curl sees the debate from the start);
   a guard prevents a second run. Late clients get a live tail of subsequent
   events (no replay of events already sent — minimal; documented). This keeps
   the server stateless beyond the connected-response set + one boolean.
4. **`feedFrame` is factored out of `SseFeed` and shared.** 10b's `SseFeed`
   builds `data: {ts, ...event}\n\n`. 10c extracts that into a `feedFrame(event)`
   helper in `src/obs/feed.ts`; `SseFeed.emit` calls it, and the new `FanoutFeed`
   calls it. The refactor is behavior-preserving: `SseFeed`'s observable output
   is byte-identical, so the 10b `feed.test.ts` frame assertions stay green
   (FLAG: the one touch to 10b code is this extract — flagged so QA confirms the
   10b frame tests still pin the exact output).
5. **The HTML client is a static asset, served from disk, no build step.** A
   vanilla `feed.html` (plain `<script>`, `new EventSource('/feed')`, a `switch`
   on `kind`) renders the live debate: topic/genre header, per-speaker turn
   blocks (`turn_delta` appends accepted-turn text), lifecycle markers (round /
   judge / moderator / curveball), and a terminal status line. It ships as a
   sibling file under `src/server/`, read at runtime via `import.meta.url`
   (works under `tsx`, the `debate` runner). tsconfig compiles only `.ts`, so the
   `.html` is untouched by `tsc` (no build tooling, no asset pipeline).
6. **No persistence, no config, no event, no schema, no `user_version`.** The
   server holds connected HTTP responses + one "started" boolean; it writes
   nothing to the store. `live` reuses `runDebate` with a `FanoutFeed` injected
   exactly as `--feed` injects an `SseFeed`. So 10c is `gen:schema` no-diff; the
   config meta-test field set is unchanged (12); the QA gate's event/config/
   schema items are N/A by construction. The persisted stream is byte-identical
   to a `--feed` run (the engine is the same; only the feed sink differs).

## Events / config touched (10c)

- **None.** No new event, no enum, no config field, no schema DDL, no payload
  change, no `user_version` bump. `gen:schema` is no-diff. `FanoutFeed` is a
  `FeedPort` (side-channel type, like `SseFeed`), not an `EVENT_TYPES` member.

## Code touched (10c)

- `src/obs/feed.ts` — `feedFrame(event): string` helper extracted; `SseFeed.emit`
  uses it (behavior-preserving; byte-identical output).
- `src/server/feed-server.ts` (new) — `FanoutFeed` (writes each `FeedEvent` as
  the 10b frame to every connected response; drops closed responses; `end()`
  closes all); `createFeedServer({ port, hostname?, html, run })` → `{ server,
  feed, url, done, close }` (routes `/` → HTML, `/feed` → SSE + attach +
  start-once, else 404); `serveFeed` (listen + resolve on listening).
- `src/server/feed.html` (new, static) — vanilla `EventSource` client rendering
  the live debate (no framework, no build).
- `src/cli.ts` — `debate live <topic>` command: builds the config/prompt/personas
  (mirrors `run`), starts `serveFeed` with a `run(feed)` that calls `runDebate`
  with the `FanoutFeed`, prints the URL + a curl recipe, awaits `done`, closes.

## Visibility (10c)

**Unchanged from 10b — carried by construction.** The server forwards exactly
the `FeedEvent`s the engine emits and nothing else; it never reaches into the
store, `contexts.ts`, or the debate stream. SPEC §5 holds for the HTTP live view
for the same reason it holds for the 10b feed: accepted-turn text only (rejected
attempts' buffered deltas were already discarded before any feed emit), RFD and
rationale never streamed. The HTML client renders only what the feed carries.

## Acceptance criteria (10c)

1. `feedFrame` exists in `src/obs/feed.ts`; `SseFeed.emit` uses it; `SseFeed`'s
   observable frame output is byte-identical (the 10b `feed.test.ts` stays green).
2. `FanoutFeed implements FeedPort` (`enabled = true`): `emit` writes the 10b
   frame to every attached open response; a closed/`writableEnded` response is
   dropped; `end()` ends all responses and clears the set.
3. `createFeedServer` routes: `GET /` → `200 text/html` with the page body;
   `GET /feed` → `200 text/event-stream` (+ `Cache-Control: no-cache`,
   `Connection: keep-alive`), attaches the response, and starts the debate run
   exactly once (a guard prevents a second run); any other path → `404`.
4. End-to-end: with a fake `run(feed)` emitting a scripted `FeedEvent` sequence
   and resolving, a loopback `GET /feed` (port 0) receives the SAME frames in
   order as the 10b `SseFeed` would emit (byte-for-frame) — proving the bridge
   forwards the feed to an HTTP client unchanged.
5. The HTML page connects via `EventSource('/feed')` and renders every `kind`
   (debate_started/resumed, round_started/completed, turn_started/accepted/
   rejected, turn_delta appended per speaker, judge_started/completed,
   moderator/curveball_started/completed, debate_completed/failed/aborted)
   without a framework or build step.
6. `debate live <topic>` starts the server, prints its URL + a `curl -N` recipe,
   runs the debate on first `/feed` connect, and exits (closing the server)
   when the run completes. `--port` selects the port (default 8787).
7. No new event/enum/config/schema/`user_version`; `gen:schema` no-diff; SPEC
   ≤200; CLAUDE Phase 10 note updated (10c landed → loop terminates).
8. Engine stays the moderator; `protocol/` imports `llm/port.ts` only; roles stay
   pure; no `orchestrator` module; `contexts.ts` untouched; nothing new persisted.

## QA checklist (PLAN §5) — 10c

- [ ] `npm run test:run` green; `npx tsc --noEmit` clean.
- [ ] `npm run gen:schema` → **no diff** (drift meta-test green).
- [ ] **No new config field** → config meta-test field set unchanged (12); N/A.
- [ ] **No new event** → N/A by construction (`FanoutFeed` is a `FeedPort`
      variant, not an `EVENT_TYPES` member).
- [ ] **Event-sourcing intact** → schema.ts/store untouched, `user_version`
      legitimately unchanged (no DDL/enum); persisted stream byte-identical to a
      `--feed` run (only the sink differs).
- [ ] **Visibility carried from 10b** → server forwards engine `FeedEvent`s only;
      no rejected text / RFD / rationale reaches the HTTP client; `contexts.ts`
      untouched; nothing persisted.
- [ ] **Frame byte-identity** → `feedFrame` shared by `SseFeed` + `FanoutFeed`;
      the 10b frame assertions stay green; the loopback e2e test asserts the HTTP
      client receives the identical frames.
- [ ] Adversarial refute-lens on: (a) config-theater (N/A — no config), (b)
      server-mutates-feed (it forwards only; no transform), (c) persistence-leak
      (server writes nothing to the store), (d) visibility-leak (the HTTP client
      cannot see more than the 10b feed carries), (e) build-tooling/framework (a
      new dep sneaks in), (f) roles-pure / engine-is-moderator / no-orchestrator
      / `protocol/`→`port.ts` only.
- [ ] Docs: SPEC streaming note (≤200 cap held); CLAUDE Phase 10 note (10c landed
      → the loop terminates SUCCESS after this QA-green).

## Branch / commit (10c)

Branch `pg-10c-minimal-client-ui` (flat name, PLAN §8). Conventional WIP commit.
Do **not** mark 10c done or advance `current_phase` — QA (Opus) does that, and
marks the loop SUCCESS only after 10c QA-green.
