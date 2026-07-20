# Phase 4 — Redaction

**Size:** M. **Status:** implementer spec (GLM 5.2) — pending QA (Opus) confirmation.
**Plan brief:** PLAN §6 Phase 4 — mask/scrub sensitive stored + exported content
**without** mutating immutable events. Decide the immutability-safe model, then
implement. Redact logs too (ties to Phase 1). **Reverses** the post-gate posture
on redaction (touches visibility + export).

## Goal

Give an operator a way to mask sensitive content (secrets, PII) in the
**exported** debate and the **obs trace** — the two surfaces where free text
leaves the trust boundary — without ever mutating an immutable event. The stored
stream is the system of record and stays byte-identical; masking is a pure
read-time transform applied at the export/trace boundary from an operator policy.

## Model decision (load-bearing — flag for QA)

The brief offers two models: a read/export-time masking layer vs an append-only
`content_redacted` marker replay honors. **Decision: read/export-time masking
layer (pure function). No `content_redacted` event.**

- The goal is "mask content without mutating immutable events." A pure read-time
  transform achieves that with strictly less machinery than a marker event.
- A `content_redacted` event that replay "honors" without mutating the original
  creates a dual state (raw at rest, masked on read) — which is *exactly* what a
  read-time transform produces directly. The marker would record an *intent* to
  redact, but redaction here is policy-driven (pattern matching), not per-turn
  adjudication: there is no "this specific turn was redacted at time T" decision
  to audit, only "policy P masks every match on every read." There is nothing for
  a persisted marker to say that the policy file does not already say.
- No event ⇒ no schema/enum/DDL/fixture/`user_version` change ⇒ `gen:schema`
  produces no diff (mirrors Phase 3).
- The QA lens "no in-place mutation" is satisfied by construction: redaction
  builds a *new* array; the caller's events are untouched.

If QA holds that redaction must persist a per-turn audit trail, that is a
schema/event escalation (a future phase), not silently added here.

## Reversal (load-bearing — flag for QA)

The core framed export as "plain JSON only, redacted export deferred past the
gate" (`src/export/toJson.ts`) and SPEC §12 listed redaction as unbuilt.
**Redaction now lands** as a read-time masking layer over export + the obs trace.
It reverses the "no redaction" posture in a narrow, deliberate way:

- It is **read-only**. The masking transform runs over a *copy*; the persisted
  stream is never rewritten, and no new write path is opened (unlike Phase 3's
  prune, redaction does not even touch `transact`).
- It is **optional and off by default** — an export with no `--redact-file` is
  byte-identical to before (the byte-stability acceptance test stays green).
- It **never reveals more** — the transform only replaces matched substrings;
  it cannot synthesize or restore original content.

Documented in SPEC §14 and CLAUDE.md "Scope" in this same phase (PLAN §4).

## Scope decisions (flag for QA)

1. **Read-time masking layer, NOT a `content_redacted` event** (see Model
   decision). `EVENT_TYPES`, schemas, enums, fixtures, `user_version`, and DDL
   are all unchanged. `gen:schema` MUST produce no diff.

2. **`redaction` is an operator policy, NOT a `ConfigSnapshot` field.** It is the
   parameter set of the export/trace action, supplied at the boundary
   (`--redact-file`), exactly as retention's policy is supplied at the prune
   boundary and Phase 2's `report_cost` was not a config field. `ConfigSnapshot`
   is snapshotted into `debate_started` and governs a debate's own run; redaction
   here does not run during a debate's lifecycle (see #8), so a config field
   would be config-theater with no per-debate runtime effect. **Consequence:** the
   config meta-test stays green (still enumerates exactly 6 fields); no new
   `tests/config/redaction.test.ts` is required. If QA wants a persisted
   `redaction` config field, that is a schema/config escalation.

3. **The transform masks every string leaf inside each event's `payload`.**
   Structural event fields (`debate_id`, `sequence_number`, `event_type`,
   `actor_type`, `actor_id`, `created_at`) and the export's `debate_id` header
   are **not** masked — they are identifiers/timestamps the reader needs, not
   content, and masking them would break stream readability. Because masking only
   *replaces pattern matches*, a non-matching identifier passes through unchanged
   (a `from_state: 'running'` leaf never matches a PII pattern). If an operator's
   pattern deliberately targets an identifier, masking every leaf is the correct
   behavior (the point of the scrub).

4. **`debate replay` is left UNMASKED.** Replay is an operator *diagnostic* that
   prints the real transcript; the QA lens names only export. Masking replay
   would hide the content an operator needs to debug. The asymmetry is
   deliberate: export leaves the trust boundary (shared file), replay stays in
   the operator's terminal. One-line to add later if QA disagrees.

5. **Obs trace: only `topic` is masked.** `src/obs/port.ts` already guarantees
   trace records carry metadata only — never turn text or the RFD — so the sole
   residual leak surface in a trace line is `debate_started.topic`. The
   `RedactingObs` wrapper masks `topic` before delegating to the real sink. This
   is the "redact logs too (ties to Phase 1)" deliverable. No new content enters
   the trace.

6. **Regex patterns are operator-supplied; no ReDoS sandbox.** A pattern may be a
   literal substring (default, safe) or a regex (`is_regex: true`). The engine
   compiles regexes with the global flag and replaces all matches; it does not
   guard against catastrophic backtracking. An operator owns their policy file.
   The default (literal) is the safe path; regex is opt-in per pattern.

7. **`user_version` intentionally unchanged** — no enum/DDL change (Phase 2/3
   reasoning: `SCHEMA_VERSION` fingerprints `SCHEMA_DDL`, which is enum-driven; a
   new pure read module touches no DDL). Backward-compatible: a store created
   before this phase simply gains the masking helpers; nothing on disk changes.

8. **Debater/judge contexts are NOT masked this phase.** Applying masking to
   `buildDebaterContext`/`buildJudgeContext` would change what a resumed debate's
   debaters see — a genuine runtime effect on the loop, which would make
   `redaction` a legitimate `ConfigSnapshot` candidate. That is a separate
   decision (and would reverse the strict-visibility framing). Scoped out: this
   phase masks the external surfaces (export + trace), not the live/resumed
   context path. Flagged for QA.

## Things this phase does NOT do

- No new event type / enum member / TypeBox schema / fixture / `user_version`
  bump / `SCHEMA_DDL` change. (`gen:schema` MUST produce **no diff**.)
- No new `ConfigSnapshot` field (no config-theater; meta-test green by absence).
- No mutation of persisted events. The stored stream is byte-identical before and
  after a masked export.
- No masking of `debate replay`, of debater/judge contexts, or of structural
  event fields (#3, #4, #8).
- No persisted audit trail of what was redacted (#1).
- No redaction engine inside the core loop; no LLM; no store write.

## Build

### `src/protocol/redaction.ts` (new) — pure

```ts
export interface RedactionPattern {
  match: string;          // non-empty; literal substring, or regex source w/ is_regex
  is_regex?: boolean;     // default false → literal substring replace-all
  replacement?: string;   // default '[REDACTED]'
}
export interface RedactionPolicy {
  patterns: RedactionPattern[];   // applied in array order; may be empty (no-op)
}

export class RedactionPolicyError extends Error { /* issues: string[] */ }

/** Apply one policy's patterns to a string, in order. Pure. */
export function redactText(text: string, policy: RedactionPolicy): string;

/** Recurse a JSON-ish value; mask every string leaf; return a NEW structure. */
export function redactValue<T>(value: T, policy: RedactionPolicy): T;

/** Return a NEW StoredEvent: payload masked, structural fields copied as-is. */
export function redactEvent(event: StoredEvent, policy: RedactionPolicy): StoredEvent;

/** Map redactEvent over a stream. Never mutates the input array or its events. */
export function redactEvents(events: StoredEvent[], policy: RedactionPolicy): StoredEvent[];

/** Validate a parsed-but-untrusted object into a RedactionPolicy; throw on malformed. */
export function parseRedactionPolicy(raw: unknown): RedactionPolicy;
```

Semantics:

- `redactText`: for each pattern in order — literal uses
  `text.split(match).join(replacement)` (`$`-safe, replaces all occurrences);
  regex uses `new RegExp(match, 'g')` with a *function* replacement
  `() => replacement` (so `$&`/`$1` in the replacement are not interpreted).
  Empty patterns array ⇒ `text` unchanged. Non-matching pattern ⇒ unchanged.
- `redactValue`: recurse arrays/objects, string leaf ⇒ `redactText`, numbers /
  booleans / null ⇒ as-is. Returns a fresh structure (does not mutate input).
- `redactEvent`: `{ ...event, payload: redactValue(event.payload, policy) }`.
  Never touches the input event.
- `parseRedactionPolicy`: `raw` must be a plain object with exactly one key
  `patterns` (unknown top-level keys are rejected, mirroring `validateConfig`).
  `patterns` must be an array; each entry a plain object with a non-empty string
  `match`, optional boolean `is_regex`, optional non-empty string `replacement`
  (unknown pattern keys rejected). A regex `match` must compile (`new RegExp`);
  otherwise `RedactionPolicyError`. An empty `patterns: []` is valid (no-op).

`protocol/` imports no LLM port (redaction has no LLM); it imports only types
from `../store/sqlite.js` (`StoredEvent`), like retention imports only the store.

### `src/export/toJson.ts` (edit)

- `buildExport(debateId, events, policy?)` — when `policy` is passed, the events
  are first passed through `redactEvents(events, policy)`; otherwise the path is
  unchanged (byte-identical to before). `state` is still derived — but from the
  *masked* events when a policy is given (state lives in event types / lifecycle
  fields, which redaction never touches, so masking cannot perturb derived
  state).
- `exportDebate(store, debateId, policy?)` threads the optional policy into
  `buildExport`.
- `toJson` is unchanged (it serializes whatever `DebateExport` it is given).

### `src/obs/port.ts` (edit)

A new `RedactingObs implements ObsPort`:

```ts
export class RedactingObs implements ObsPort {
  constructor(private readonly inner: ObsPort, private readonly policy: RedactionPolicy) {}
  get enabled(): boolean { return this.inner.enabled; }
  trace(event: TraceEvent): void {
    // mask the only content-bearing trace field (topic); clone, never mutate
    this.inner.trace('topic' in event ? { ...event, topic: redactText(event.topic, this.policy) } : event);
  }
}
```

`topic` is the sole free-text field on any `TraceEvent` (port.ts already
guarantees no turn text / RFD). Non-`topic` kinds pass through untouched.

### `src/cli.ts` (edit)

- `loadRedactionPolicyFile(path): RedactionPolicy` — read the file, `JSON.parse`,
  `parseRedactionPolicy`. Throws on missing/unreadable/malformed.
- `runExport(dbPath, id, policyPath?)` — optional policy path; when set, load +
  pass to `exportDebate`.
- `buildObs(flags)` — gains an optional `redactFile`; when both `--trace` and
  `--redact-file` are set, the constructed sink is wrapped in `RedactingObs`.
  `--redact-file` without `--trace` is a no-op (nothing to wrap; the sink stays
  disabled), consistent with "file alone is not enough" (existing test).
- `buildCli`: `export <id>` gains `--redact-file <path>`; `run` and `resume`
  gain `--redact-file <path>` (masks the trace topic; requires `--trace`). Parse
  errors load the policy eagerly so a malformed file fails the command, not
  silently at first emit.

The store is opened/closed around the call like the existing read paths.

## Tests

- `tests/protocol/redaction.test.ts` — pure table:
  - `redactText`: literal replaces one and all occurrences; default replacement
    `'[REDACTED]'`; custom replacement; regex match (e.g. SSN `\d{3}-\d{2}-\d{4}`);
    patterns applied in order (a later pattern can match an earlier replacement
    text); `$` in replacement is literal (function-replace); empty policy ⇒
    unchanged; non-matching ⇒ unchanged.
  - `redactValue`: recurses nested objects + arrays; string leaves masked;
    numbers/booleans/null untouched; returns a new structure (mutating the output
    does not affect the input).
  - `redactEvent`: payload masked, structural fields
    (`debate_id`/`sequence_number`/`event_type`/`actor_type`/`actor_id`/
    `created_at`) intact; input event not mutated.
  - `redactEvents`: each event masked; input array + events not mutated.
  - `parseRedactionPolicy`: valid (literal + regex + custom replacement + empty
    `patterns: []`); rejects non-object, non-array `patterns`, entry without
    `match`, empty `match`, non-string `match`, unknown top-level key, unknown
    pattern key, non-boolean `is_regex`, and a regex that does not compile.
- `tests/export/toJson.test.ts` (extend) — against a seeded debate whose topic /
  turn text / rationale contain a secret token:
  - `exportDebate(store, id, policy)` masks topic, turn text, and rationale; the
    secret substring is **absent** from `toJson(...)` output.
  - the **stored stream is untouched**: `store.readStream(id)` still contains the
    plaintext token after a masked export (immutability).
  - no-policy export is byte-identical to the pre-phase output (byte-stability
    preserved).
  - derived `state` is unchanged by masking.
- `tests/obs/port.test.ts` (extend):
  - `RedactingObs` masks `topic` on a `debate_started` record and delegates the
    masked record to the inner sink.
  - a non-`topic` kind (e.g. `turn_accepted`) passes through unchanged.
  - `enabled` mirrors the inner sink; the input record is not mutated.
- `tests/cli/cli.test.ts` (extend):
  - `runExport(db, id, policyPath)` masks the secret in the printed JSON.
  - `runExport` with a missing / malformed policy file throws (the command sets
    `exitCode = 1`).
  - `buildObs({ trace: true, redactFile: <path> })` returns an enabled sink whose
    `trace` masks `topic`; `buildObs({ redactFile: <path> })` (no `--trace`) stays
    disabled.

## Acceptance criteria

1. `mise exec -- npm run test:run` green, no network.
2. `mise exec -- npx tsc --noEmit --pretty false` clean.
3. `mise exec -- npm run gen:schema` — **no diff** (no schema/enum/DDL change);
   drift meta-test green.
4. `user_version` unchanged (no enum/DDL change) — schema-version tests green.
5. Redaction tests above all green; **immutability asserted** (stored stream
   unchanged after a masked export; input arrays/events not mutated by the pure
   helpers).
6. SPEC.md ≤ 200 lines; SPEC §14 + CLAUDE.md "Scope" reversal present (read-time
   masking layer; optional/off by default; never mutates events).
7. No `orchestrator` module; `protocol/redaction.ts` imports no LLM port
   (`protocol/` still imports only `llm/port.ts` via the engine; redaction adds
   no `llm/pi.ts` import); roles untouched; no new event/enum/schema.

## QA checklist (Opus gate)

- [ ] Model lens: read-time masking layer (no `content_redacted` event);
      `EVENT_TYPES` / schemas / enums / fixtures / `user_version` / DDL all
      unchanged; `gen:schema` no-diff; drift meta-test green.
- [ ] Immutability lens: a masked export never mutates the stored stream
      (`readStream` still has plaintext); pure helpers never mutate inputs;
      no new write path / no `transact` touched.
- [ ] Visibility lens (the named QA lens): masked content **truly absent** from
      export bytes (secret substring not present in `toJson` output);
      redaction **never reveals more** (pure replace, no synthesis); the obs
      trace's `topic` is masked; replay + contexts deliberately unmasked (#4/#8)
      and flagged.
- [ ] Config-theater lens: **no** new `ConfigSnapshot` field (Scope #2); meta-test
      still enumerates exactly 6 fields; no `redaction` key in
      `ConfigSnapshotSchema` (negative check).
- [ ] Byte-stability lens: no-policy export is byte-identical to the pre-phase
      output (the existing byte-stability test stays green); masking is off by
      default.
- [ ] Footgun lens: regex is operator-supplied policy (no ReDoS sandbox);
      default is literal; malformed policy file fails the CLI command loudly.
- [ ] Docs: SPEC §14 + CLAUDE.md "Scope"/"Conventions" reversal present;
      `SCHEMA.md` unchanged (no diff); `docs/ISSUES.md` unchanged unless an open
      item surfaced.
