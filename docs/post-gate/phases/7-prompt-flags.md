# Phase 7 — Prompt/format extension flags (`strict_core_text_only`, `apply_modern_context`)

Size **S/M**. PLAN §6 brief. Branch `pg-7-prompt-flags` (flat name per §8).

## Goal

Ship the remaining opt-in prompt-extension flags — `strict_core_text_only` and
`apply_modern_context` — each **with** a proven runtime prompt effect (the
config-theater guard). When true, a fixed instruction is appended to the debater
+ judge **system** prompts; when false (the default) prompts are byte-identical
to today. Mirrors the Phase 6 `genre_hints_enabled` seam. (`genre_hints_enabled`
→ Phase 6; `question_round_enabled` → Phase 8.)

## Scope decisions (load-bearing)

- **Both flags are real `ConfigSnapshot` fields** (boolean, default `false`),
  not operator side-channels. Like `genre_hints_enabled`, each changes what a
  debate *sends to its LLMs at turn time* — a genuine per-debate runtime effect —
  so each belongs on the config that is snapshotted into `debate_started`. The
  config meta-test gets a `tests/config/<field>.test.ts` per flag proving the
  flag reaches the port call (system prompt carries the instruction when on,
  lacks it when off). The meta-test enumeration grows from 7 → 9 fields.
- **No new payload snapshot field, unlike Phase 6.** `genre_hints` needed a
  `debate_started.genre_hints` snapshot because the hint *body* came from a data
  file (`prompts/<genre>/hints.md`) the flag alone does not capture. These two
  flags' instruction bodies are **pure constants** of the flag (on → fixed
  string, off → nothing), so `config` — already snapshotted into
  `debate_started.config` and rehydrated by `resumeDebate` — fully determines the
  prompt. A redundant snapshot field would be cargo-culting Phase 6; the right
  call is to snapshot only what is not already captured.
- **Resolution lives in the engine, driven by `config`** (not a separately
  threaded param or a CLI file-read like `resolveGenreHints`). The engine
  already holds `config`; a pure roles helper maps `config` → the two
  instruction bodies. This makes the meta-test's flag→effect proof *stronger*
  than Phase 6's: `runWith({ strict_core_text_only: true }, script)` is the only
  way the marker appears — no separate param can take the credit.
- **One instruction body per flag, applied to both debaters and the judge.**
  Each body addresses both audiences (debaters: how to argue; judge: how to
  weigh it), so the same string is appended to all three system prompts — the
  same single-authoring-surface choice Phase 6 made for genre hints.
- **`strict_core_text_only` ships as a PROMPT flag only this phase.** The
  persona-loader docstring/test comments defer "the strict_core_text_only flag
  will add both the feature and the parser support" for nested `canonical_texts`
  frontmatter. PLAN §6 scopes this phase's build as "debater/judge prompt
  builders honor the flags" — a prompt effect. The canonical_texts *parser*
  support (nested frontmatter + a `canonical_texts` persona field) is a separate,
  still-deferred data concern; the loader comments are updated to say so rather
  than promise it here. FLAG for QA.
- **Backward compatible, no `user_version` bump.** Two boolean fields on
  `ConfigSnapshotSchema`; `SCHEMA_VERSION` fingerprints the store DDL only
  (payload column is opaque TEXT), so the drift guard is unaffected — same
  reasoning as Phases 2/4/6. `gen:schema` will diff (the `config` block gains two
  fields); that regenerated `SCHEMA.md` is committed.
- **Both flags REQUIRED on `ConfigSnapshotSchema`.** The engine/`validateConfig`
  always emit them (defaults `false`). Old streams lack them and are read
  without revalidation (forward-compatible). Every TS `ConfigSnapshot` literal
  and the `debate_started` JSON fixtures are updated to the new required shape.

## Events / config touched

- **Config:** two new fields `strict_core_text_only: boolean`,
  `apply_modern_context: boolean` → `CONFIG_DEFAULTS`, `RawConfig`,
  `validateConfig` merge, `ConfigSnapshotSchema`, config meta-test enumeration,
  CLI flags.
- **Roles:** new pure helpers in `src/roles/debater.ts` — the two instruction
  constants, `resolvePromptFlags(config)`, and a generalized `composeSystem`
  (of which `withHint` becomes a thin wrapper, preserving its exact behavior);
  both builders gain optional `strictCoreText` / `modernContext` params.
- **Engine:** `runTurn` / `runJudge` resolve the two bodies from `params.config`
  and thread them into the builders. No new `RunDebateParams` field.
- **No new event type, enum, store DDL, payload field, or `user_version` change.**

## Build

- `src/config/defaults.ts` / `validate.ts` — add the two fields (default `false`).
- `src/events/schemas/common.ts` — two `Type.Boolean()` on `ConfigSnapshotSchema`.
- `src/roles/debater.ts` — constants + `resolvePromptFlags` + `composeSystem`;
  `withHint(system, h) = composeSystem(system, [h])`; `DebaterTurnParams` gains
  `strictCoreText?` / `modernContext?`; builder composes `[genreHints,
  strictCoreText, modernContext]`.
- `src/roles/judge.ts` — `JudgeParams` gains the same two; builder composes the
  same list (imports `composeSystem`).
- `src/protocol/engine.ts` — resolve once per turn/judge from `config`; thread.
- `src/cli.ts` — `--strict-core-text-only`, `--apply-modern-context` →
  `RawConfig`; `RunFlags` + `flagsToRawConfig` + the `run` action wiring.
- Update every TS `ConfigSnapshot` literal + the `debate_started` JSON fixtures
  to the new required shape; update `tests/config/meta.test.ts` enumeration.
- Update `src/personas/loader.ts` + `tests/personas/loader.test.ts` comments:
  `strict_core_text_only` shipped Phase 7 as a prompt flag; canonical_texts
  parser support remains deferred.

## Acceptance criteria

1. `strict_core_text_only: false` (default) → debater + judge `system` are
   byte-identical to pre-Phase-7 (no instruction text).
2. `strict_core_text_only: true` → debater + judge `system` contain the strict
   core text instruction (proven at the port boundary via `CannedLlm.calls`).
3. `apply_modern_context: false` (default) → byte-identical.
4. `apply_modern_context: true` → debater + judge `system` contain the modern
   context instruction.
5. Both flags on together → both instructions present (order: persona base,
   genre hints, strict core text, modern context).
6. Visibility unchanged: the instructions ride the system prompt only; they are
   never added to the accepted-turn transcript or any debater/judge *context*
   (`contexts.ts` still reads only `turn_accepted`).
7. Resume re-applies the flags (rehydrated from `debate_started.config`).

## QA checklist (full-rigor gate)

- `npm run test:run` green; `npx tsc --noEmit` clean; `npm run gen:schema` no
  diff after commit; config meta-test green (9 fields, all with runtime-effect
  blocks); `debate_started` valid/invalid fixtures updated; SPEC ≤200 lines;
  CLAUDE + SPEC reversal edits landed; no stray `*.db`.
- Adversarial lens target: **config-theater per flag** — each flag provably
  changes a port call, driven by `config` (not a separately-passed param); and
  **visibility** — instructions never leak into contexts or the transcript; and
  **byte-identical-when-off** — off is the exact pre-Phase-7 prompt.

## Flags for QA

1. Both flags are `ConfigSnapshot` fields (NOT operator policy) because each has
   a per-debate turn-time effect — same class as `genre_hints_enabled`, distinct
   from retention/redaction/stats. The meta-test pins exactly 9 fields now.
2. NO payload snapshot field (unlike Phase 6's `genre_hints`): the instruction
   body is a constant of the flag, and `config` is already snapshotted into
   `debate_started`. No `user_version` bump (config-field add; Phase 2/4/6
   reasoning).
3. Resolution is in the engine from `config` (no CLI file-read, no
   `RunDebateParams` field) — so the flag→effect proof needs no separate
   "resolved body" block; `runWith({ <flag>: true })` is the sole cause.
4. `strict_core_text_only` is PROMPT-ONLY this phase; the deferred
   `canonical_texts` parser support is untouched (parser still rejects nested
   frontmatter) — loader comments updated honestly. A parser/persona-schema
   escalation is a separate phase.
5. Instructions are applied to debater + judge **system** prompts only; never
   stored as turn text, never appended to transcript context.
