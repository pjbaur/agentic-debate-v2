# Phase 6 — Second genre + `genre_hints_enabled` flag

Size **M**. PLAN §6 brief. Branch `pg-6-second-genre` (flat name per §8).

## Goal

1. Ship a **second genre** (`science`) beyond `philosophy`: two new personas +
   `prompts/science/{judge,hints}.md`. Exercises the already-built genre dispatch
   (`prompts/<genre>/judge.md`, CLI `--genre`). Mostly data.
2. Deliver the **`genre_hints_enabled`** extension flag **with** a proven prompt
   effect (the config-theater guard). When true, a genre hint is appended to the
   debater + judge system prompts; when false (default) prompts are byte-identical
   to today.

## Scope decisions (load-bearing)

- **`genre_hints_enabled` is a real `ConfigSnapshot` field** (boolean, default
  `false`), not an operator side-channel. Unlike retention/redaction/stats (which
  run outside a debate's lifecycle), this flag changes what a debate *sends to its
  LLMs at turn time* — a genuine per-debate runtime effect, so it belongs on the
  config that is snapshotted into `debate_started`. The config meta-test gets a
  `tests/config/genre_hints_enabled.test.ts` proving the flag reaches the port
  call (system prompt contains the hint when on, lacks it when off).
- **The genre hint is a per-genre file `prompts/<genre>/hints.md`, and its body is
  snapshotted into `debate_started` as `genre_hints: string | null`** — mirroring
  `judge_prompt`. Reason: a later edit to `hints.md` must not change what a past
  debate (or a resumed one) saw; snapshotting the body preserves that invariant
  exactly as `judge_prompt` already does. `null` when the flag is off.
- **One hint file per genre, applied to both debaters and the judge.** Genre-level
  guidance is useful to both sides; a single authoring surface keeps it data-driven.
- **Backward compatible, no `user_version` bump.** `genre_hints` is a payload-field
  add on `DebateStartedSchema`; `SCHEMA_VERSION` fingerprints the store DDL only
  (payload column is opaque TEXT), so the drift guard is unaffected — same
  reasoning as Phases 2/4. `gen:schema` will diff (new field + new config field);
  that regenerated `SCHEMA.md` is committed.
- **`genre_hints_enabled` and `genre_hints` are both REQUIRED in their schemas.**
  The engine is the only writer and always emits them (`genre_hints_enabled` via
  `validateConfig` defaults; `genre_hints: null` when off). Old streams lack both
  and are read without revalidation (forward-compatible). Fixtures + typed test
  config literals are updated to the new required shape.

## Events / config touched

- **Config:** new field `genre_hints_enabled: boolean` → `CONFIG_DEFAULTS`,
  `RawConfig`, `validateConfig` merge, `ConfigSnapshotSchema`, config meta-test
  enumeration, CLI flag.
- **Payload:** new required `genre_hints: string | null` on `DebateStartedSchema`
  → `DebateStartedPayload`, fixtures, `gen:schema`.
- **No new event type, enum, store DDL, or `user_version` change.**

## Build

- `src/config/defaults.ts` / `validate.ts` — add the field.
- `src/events/schemas/common.ts` — `genre_hints_enabled` on `ConfigSnapshotSchema`.
- `src/events/schemas/index.ts` — `genre_hints` on `DebateStartedSchema`.
- `src/roles/{debater,judge}.ts` — optional `genreHints` param; append to `system`
  when a non-empty string.
- `src/protocol/engine.ts` — `RunDebateParams.genreHints?`; snapshot into
  `debate_started` payload; thread into both role builders; rehydrate on resume.
- `src/cli.ts` — `--genre-hints` flag → `genre_hints_enabled`; when on, read
  `prompts/${genre}/hints.md` and pass `genreHints` (off → `null`).
- Data: `personas/{darwin,curie}.md` (genre `science`); `prompts/science/judge.md`;
  `prompts/science/hints.md`; `prompts/philosophy/hints.md`.

## Acceptance criteria

1. `debate run --genre science --persona-a darwin --persona-b curie` loads and runs
   (exercised against `CannedLlm` in tests; real run is smoke-only).
2. Both new personas parse + validate against `PersonaSnapshotSchema` (genre `science`).
3. `genre_hints_enabled: false` (default) → debater + judge requests' `system` are
   byte-identical to pre-Phase-6 (no hint text).
4. `genre_hints_enabled: true` → debater + judge requests' `system` contain the
   genre hint body (proven at the port boundary via `CannedLlm.calls`).
5. `genre_hints` is snapshotted into `debate_started` (non-null when on, `null`
   when off); resume rehydrates and re-applies it.
6. Visibility unchanged: the hint is part of the system prompt sent to the LLM; it
   is never added to the accepted-turn transcript or any debater/judge *context*
   beyond the system message (contexts still read only `turn_accepted`).

## QA checklist (full-rigor gate)

- `npm run test:run` green; `npx tsc --noEmit` clean; `npm run gen:schema` no diff
  after commit; config meta-test green (7 fields, all with runtime-effect blocks);
  debate_started valid/invalid fixtures updated; SPEC ≤200 lines; CLAUDE + SPEC
  reversal edits landed; no stray `*.db`.
- Adversarial lens target: **config-theater** — the flag provably changes a port
  call; and **persona-snapshot correctness** — new personas validate + snapshot;
  and **visibility** — the hint never leaks into contexts or the stored transcript.

## Flags for QA

1. `genre_hints_enabled` is a ConfigSnapshot field (NOT operator policy) because it
   has a per-debate turn-time effect — distinct from retention/redaction/stats. The
   config meta-test pins exactly 7 fields now.
2. `genre_hints` payload field is the snapshot of the hint body (mirror of
   `judge_prompt`); required, `null` when off. No `user_version` bump (payload-field
   add; Phase 2/4 reasoning).
3. Second-genre personas/judge are data; no protocol change. CLI `--genre science`
   selects `prompts/science/judge.md` (existing dispatch).
4. The hint is applied to debater + judge **system** prompts only; it is not stored
   as turn text and not appended to the transcript context.
