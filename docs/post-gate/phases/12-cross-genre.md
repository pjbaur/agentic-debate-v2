# Phase B (12) — Cross-genre debates + `debate-configs/` mechanism

> Reverses the core's single-genre dispatch (SPEC §3 + the "a debate is
> single-genre" assumption): a debate may now run its two debaters under
> **different** genres, and a whole debate can be specified by a
> `debate-configs/<name>.json` preset loaded with `--config <path>`. It is
> additive and backward-compatible by construction — genre stays a single
> `string` on `debate_started` (= the debate's nominal / **judge** genre), and
> the per-role debater genres ride two **nullable** payload fields that are
> `null` for every single-genre run. So `run --topic … --genre philosophy`
> (no `--config`, or a string-genre preset) keeps `debater_genres` and
> `debater_genre_hints` `null` — byte-identical off (the same footprint the
> Phase-6 `genre_hints` nullable snapshot has). No new event, no enum, no
> `SCHEMA_DDL` change, **no `user_version` bump**: the two fields are payload
> adds inside an existing event.

Authority: `docs/create-a-thorough-detailed-stateless-pretzel.md` Phase B (locked
plan) + the Phase B brief. This is the deep spec brainstormed at entry. It is the
second of three post-gate wave-2 phases (A judge-rejudge, **B cross-genre**, C
persona-memory) and is a **payload-only** add — unlike Phase A it changes no DDL
and bumps no `user_version`. It establishes the per-role prompt plumbing and the
`--config` file→validated-object loader that Phase C reuses.

## Goal

Let a debate's two debaters (and the judge) run under different genres, driven by
a config-file preset:

- **`debate-configs/<name>.json`** bundles `topic` + per-role `genre` + `personas`
  + optional `config`, loaded with `--config <path>` and validated **eagerly**
  (`parseDebatePreset`) so a bad preset fails before any LLM call or write — the
  exact `--redact-file` file→validated-object seam (`loadRedactionPolicyFile`).
- **Per-role debater genre.** `debate_started.genre` stays the nominal / judge
  genre; when a debater runs a different genre, its effective genre is snapshotted
  in `debater_genres`, and (when `genre_hints_enabled`) its own genre's
  `prompts/<genre>/hints.md` body is snapshotted in `debater_genre_hints` and
  applied to **that debater's** system prompt instead of the shared `genre_hints`.
- **Judge keeps the single-genre path.** `genre` = judge genre; `judge_prompt.body`
  = `prompts/<genre>/judge.md`; judge hints = shared `genre_hints`. Only debaters
  gain per-role genre (one judge rubric — a per-role judge genre buys nothing).

## Scope decisions (load-bearing; FLAG for QA)

1. **Genre stays a single `string`; per-role genre is an *additive nullable*
   field.** Changing `genre` itself to an object would break byte-identical-off
   (a default run's stored payload would change shape). Instead:
   - `debate_started.genre: string` — **unchanged**; = the nominal genre = the
     **judge's** genre.
   - **New required-nullable** `debater_genres: {debater_a, debater_b} | null` —
     `null` when both debaters' genre equals `genre` (byte-identical default);
     `{debater_a, debater_b}` (both effective genres) when a debater differs.
   - **New required-nullable** `debater_genre_hints: {debater_a: string|null,
     debater_b: string|null} | null` — `null` in the single-genre case, **and**
     when `genre_hints_enabled` is off (no hint to snapshot). Populated only when
     cross-genre **and** hints are on; each entry is that debater's resolved
     `prompts/<genre>/hints.md` body. Mirrors the `genre_hints` nullable-snapshot
     precedent (`schemas/index.ts`) exactly — a later edit to a hints file cannot
     change a past or resumed debate.
   Both fields are `Type.Union([<obj>, Type.Null()])` (required, present-as-null),
   like `genre_hints` — so a single-genre run stores them as literal `null`. This
   is the project's "byte-identical off" in the `genre_hints` sense: the sole
   footprint of the feature on an off run is those two `null` keys.
2. **The judge keeps the existing single-genre path.** Only debaters gain per-role
   genre.
3. **Effective debater genre comes from config, not persona frontmatter.** Persona
   `genre:` frontmatter stays advisory metadata (nothing dispatches on it).
   Cross-genre lets `darwin` (science) argue against `socrates` (philosophy); no
   validation forces persona/genre agreement.
4. **`debate-configs/` is a file→validated-object seam** reusing the
   `--redact-file` precedent. Read eagerly; a bad preset throws before any LLM call.
5. **Precedence: config file is the base, explicit CLI flags override it.** No flag
   given ⇒ file value ⇒ default. Realized by making `--genre`/`--persona-a`/
   `--persona-b` carry no cac-level default (so an absent flag is `undefined`,
   distinguishable from an explicit one), then layering flag ?? preset ?? default.
   An explicit `--genre` forces a single-genre run, overriding a per-role preset.
6. **A string `genre` in the preset is the single-genre shorthand** (all roles
   equal ⇒ `debater_genres` null ⇒ byte-identical). An **object** `genre`
   (`{debater_a, debater_b, judge}`) is the per-role form.

## Events / config / payload touched

- **No new event type; no `user_version` bump.** Two required-nullable payload
  fields added to `DebateStartedSchema` — `debater_genres`, `debater_genre_hints`.
  `SCHEMA_VERSION` fingerprints `SCHEMA_DDL` (the `event_type` CHECK etc.), not the
  TypeBox payload schemas, so a payload-field add leaves it unchanged. The
  `gen:schema` diff is confined to the `debate_started` payload JSON.
- **No `ConfigSnapshot` field.** Per-role genre is debate-shape, snapshotted on
  `debate_started` beside `genre`/`personas` — not a config knob. The
  `genre_hints_enabled` flag that *gates* hint resolution is unchanged, so the
  config meta-test (field count / sorted list) is untouched.

## Code touched

- **New `debate-configs/`** with an example preset (`darwin-vs-socrates.json`) and
  a short `README.md`.
- **New `src/config/preset.ts`** — `DebatePreset` type + `parseDebatePreset(unknown)`
  validator (mirrors `parseRedactionPolicy`): `{ topic: non-empty string, genre:
  string | {debater_a,debater_b,judge}, personas: {debater_a,debater_b}, config?:
  RawConfig }`. Rejects a non-object, an unknown top-level key, a missing/empty
  `topic`, a malformed `genre`/`personas` sub-object (unknown or missing keys,
  non-string values), and a non-object `config`. Field-level config validity is
  left to `validateConfig` at merge time (still before any LLM call).
- `src/events/schemas/index.ts` — the two fields on `DebateStartedSchema`.
- `src/protocol/engine.ts`
  - `RunDebateParams`: `debaterGenres?` / `debaterGenreHints?` (optional; absent ⇒
    single-genre). Threaded into the `debate_started` payload (`?? null`).
  - `runTurn` hint pick: `params.debaterGenreHints?.[roleKey] ?? genreHints` — a
    cross-genre debater gets its own genre's hint, otherwise the shared one. Judge
    call unchanged.
  - `resumeDebate` **and** `rejudgeDebate` rehydrate both fields from
    `debate_started` (`?? null`), so a cross-genre debate reopened by either path
    re-applies the snapshot, never re-reads disk.
- `src/cli.ts`
  - New `--config <path>` flag on `run` and `live`; `loadDebatePresetFile`.
  - `resolveRun(opts, preset?)` — the pure effective-run resolver (flag ?? preset
    ?? default for topic/genre/personas/config; deep-merges preset+flag config;
    parses the genre spec into nominal + per-role; computes `debaterGenres` and
    `debaterGenreHints`). Extracted so precedence is unit-testable without a
    money-spending LLM run (same reason `resolveGenreHints` was extracted).
  - `resolveDebaterGenreHints(config, debaterGenres)` — sibling of
    `resolveGenreHints`; `null` for single-genre or hints-off, else each debater's
    own-genre hint.
  - `--genre`/`--persona-a`/`--persona-b` lose their cac-level defaults (moved into
    `resolveRun`'s fallbacks) so precedence can distinguish absent from explicit.
- Reader/format sites that read `startPayload.genre` as a string stay valid
  (`stats.ts`, `reconstruct.ts`, `formatReplay`, obs). Not touched.

## Visibility

**Unchanged.** Genre and hints ride the **system** prompt only (via `composeSystem`),
never the transcript context — the exact channel `genre_hints` already uses.
`buildDebaterContext`/`buildJudgeContext` are untouched. A cross-genre debater sees
one more *system-prompt* extension (its own genre's hint); no debater or judge
**context** changes.

## Acceptance criteria

1. `debate run --config debate-configs/darwin-vs-socrates.json` runs a debate where
   debater_a is science and debater_b is philosophy; each debater's **system**
   prompt carries its own genre's hint (when `genre_hints_enabled`), the judge's
   the debate (nominal) genre's.
2. A single-genre run (`--genre philosophy`, no `--config`, or a string-genre
   preset) is byte-identical off: `debater_genres` and `debater_genre_hints` are
   `null` in the stored `debate_started`, and the string-preset path produces a
   `debate_started` payload identical to the `--genre` flag path.
3. A cross-genre debate **resumes** correctly — the snapshotted per-role hints are
   re-applied, not re-read from disk (proven by editing the hints file after start,
   as the `genre_hints` resume test does). Both reopener paths (`resumeDebate`,
   `rejudgeDebate`) rehydrate the fields.
4. CLI flags override file values; unknown preset keys are rejected before any LLM
   call.
5. No new event/enum/schema-DDL/`user_version`; `gen:schema` diff confined to the
   `debate_started` payload JSON. Config meta-test unaffected (no new config field).
6. Every shipped genre still ships a non-empty `hints.md` (no genre added here).

## Tests

- `tests/config/preset.test.ts` (new) — `parseDebatePreset` accept/reject (string
  genre, object genre, unknown top-level/sub-object keys, missing/empty topic,
  bad personas, non-object config).
- `tests/protocol/cross-genre.test.ts` (new) — per-debater hint routing via
  `port.calls` (each debater's `system` carries the right genre marker, the judge's
  the nominal), the null-both byte-identical case, resume rehydration of the
  snapshot, and a rejudge over a cross-genre judge-failed stream.
- `tests/events/schemas.test.ts` — closedness + shape of the two new sub-objects
  (both null; cross-genre object; unknown sub-key rejected; nullable per-debater
  hint).
- `tests/cli/cli.test.ts` — `resolveRun` load + precedence (flag overrides preset;
  object genre → populated `debater_genres`; hints on/off).
- Fixtures `tests/events/fixtures/debate_started/{valid,invalid}.json` — the two
  existing valid entries gain `null` fields (a null-both entry kept), one
  cross-genre valid entry added, one malformed-`debater_genres` invalid entry.
- Regenerate `SCHEMA.md`.

## QA checklist

- [ ] `npm run test:run` green; `npx tsc --noEmit --pretty false` clean.
- [ ] `npm run gen:schema` → diff confined to the `debate_started` payload JSON;
      **no `SCHEMA_VERSION` change**; drift meta-test green.
- [ ] **No `user_version` bump**, no new `EVENT_TYPES` member, no config field
      (config meta-test field count / sorted list unchanged).
- [ ] Byte-identical-off: a single-genre run stores `debater_genres` /
      `debater_genre_hints` as `null`; string-preset ≡ `--genre` flag stream.
- [ ] Cross-genre routing: each debater's `system` carries its own genre's hint;
      the judge's carries the nominal genre's; visibility (`contexts.ts`) untouched.
- [ ] Both reopener paths (`resumeDebate`, `rejudgeDebate`) rehydrate the two
      snapshot fields from `debate_started`.
- [ ] Preset: unknown keys / bad shape rejected before any LLM call; flags override
      file values.
- [ ] Docs: SPEC §20 (new, ≤200 cap held) + §3 edit + §12 drain; CLAUDE convention
      + Scope; ISSUES item deleted.

## Branch / commit

Branch `post-gate-wave-2` (on top of Phase A). Conventional commits. Phase B is
payload-only — no schema-disruptive change; wave-2 order A → **B** → C.
