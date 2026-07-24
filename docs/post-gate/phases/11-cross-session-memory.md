# Phase C (11) — Cross-session memory (persona-scoped recall)

> Reverses the core's "a debater has no memory across debates" assumption: when
> enabled, a debater's **system** prompt gains a labeled digest of **its own**
> prior debates (topic, genre, side, outcome — most-recent N). It is additive and
> backward-compatible by construction — the digest rides `composeSystem` as one
> more system-prompt extension part (exactly like `genre_hints`, Phase 6), gated
> by a new `persona_memory_enabled` `ConfigSnapshot` boolean (default **off**), and
> snapshotted into a new **nullable** `debate_started.persona_memory` field
> (`null` when off). So a default `run` (flag off) never runs a cross-debate query,
> stores `persona_memory: null`, and keeps every debater/judge prompt byte-identical
> — the same null-snapshot footprint Phase B's `debater_genres` established. No new
> event, no enum, no `SCHEMA_DDL` change, **no `user_version` bump**: the config flag
> lives inside `debate_started.config` (opaque TEXT) and the payload field is an add
> inside an existing event.

Authority: `docs/create-a-thorough-detailed-stateless-pretzel.md` Phase C (locked
plan) + the Phase C brief. This is the deep spec brainstormed at entry. It is the
last of three post-gate wave-2 phases (A judge-rejudge, B cross-genre, **C
persona-memory**) and the **only one adding a `ConfigSnapshot` field**, so it must
satisfy the anti-theater config meta-test (`tests/config/meta.test.ts`). It reuses
Phase B's "resolve-at-CLI-start-then-snapshot" pattern and the per-role
system-prompt plumbing; it is the most sensitive phase because it is the one read
that spans **other** debates' streams. Un-holds the reserved Phase-11 item.

## Goal

When enabled, a debater recalls its own past:

- **`persona_memory_enabled`** (default off) — a `ConfigSnapshot` boolean. When on,
  the CLI resolves, at start, a digest of each debater's persona's prior debates
  and snapshots it into `debate_started.persona_memory`; the engine appends that
  debater's digest to **its own** system prompt via `composeSystem`.
- **Persona-scoped, own-history-only.** A debater sees only debates where a debater
  held the **same persona `slug`** (`debate_started.personas.<role>.slug`). Never
  the opponent's history, never the judge's view.
- **Mechanical digest, no LLM synthesis.** Each listed debate contributes its
  **topic, genre, which side (persona role slot), and outcome** — won / lost / drew
  by the **unweighted KPI-sum winner rule** (SPEC §9, the same rule `stats.ts`
  uses). It does **not** summarize *what* the debater argued (no stored position
  summary exists; an LLM call in a read path is forbidden — Phase 9b: "no LLM
  synthesis — keeps replay/export pure + deterministic"). The digest is a pure,
  deterministic reduction over existing streams.
- **Resolved read-time at CLI start, then snapshotted.** Like Phase B's per-role
  hints, `buildPersonaDigest` reads *other* debates' streams **once, at start, in
  the CLI** — the engine hot path stays single-stream (it never reads across
  debates). The result is snapshotted into `debate_started.persona_memory`, so
  `resume`/`rejudge` replay the snapshot rather than re-querying a store that may
  have changed.

## Scope decisions (load-bearing; FLAG for QA)

1. **Persona-scoped, own-history-only.** Match on `personas.<role>.slug`. A debater
   never sees the opponent's or the judge's history. The narrowest reversal of the
   HELD Phase-11 item — recall of one's own past only.
2. **System-prompt channel, NOT the transcript — SPEC §5 is *not* structurally
   reversed.** The digest rides `composeSystem` (`src/roles/debater.ts`) as another
   extension part, exactly like `genre_hints`. It never enters
   `buildDebaterContext` / `buildJudgeContext` (`src/visibility/contexts.ts`
   **untouched**). SPEC §5 governs the *transcript / judge context*; the recall is
   engine-injected system-prompt metadata. The **judge context is unchanged** — the
   judge sees nothing new. Precedent: Phase 8c widened §5 narrowly for debaters
   while leaving the judge context alone; here even the debater *transcript* is
   unchanged — only the system prompt grows.
3. **Fixed compose order.** The debater system prompt composes
   `base → genreHints → strictCoreText → modernContext → personaMemory` (persona
   memory last). `composeSystem` drops null/empty/whitespace parts, so all-off is
   byte-identical to the base persona prompt.
4. **Mechanical, deterministic, no LLM.** Outcome via the shared KPI-sum winner
   rule extracted from `stats.ts` (`winnerOf` / `kpiSum`, now exported — one winner
   rule, no second copy). Same store ⇒ same digest.
5. **Config-flag gated, default off (byte-identical).** `persona_memory_enabled`
   off ⇒ no `buildPersonaDigest` call (no cross-debate query), `persona_memory`
   snapshotted as `null`, prompts byte-identical. The flag is the SOLE cause of the
   digest being resolved (`resolvePersonaMemory` returns `null` when off).
6. **Bounded recall (cap 3).** `DEFAULT_PERSONA_MEMORY_CAP = 3` most-recent matching
   debates keeps the prompt bounded and the query cheap. Nothing is silently
   dropped: when more match, an injected `log` sink (off by default, like the
   `ObsPort`) is notified of the drop count. A persona with no prior adjudicated
   debates ⇒ `null` (no empty block).
7. **Only adjudicated debates count.** An entry needs an outcome, so only debates
   with a `final_result_recorded` (RFD present) are listed. A completed-but-
   unadjudicated debate (judge disabled, or `judge_evaluation_failed` with no later
   RFD) contributes nothing. A re-judged debate (Phase A) whose attempt-2 succeeded
   lists that RFD (RFD wins over the stale failure).

## Events / config / payload touched

- **No new event type; no `user_version` bump.** `schema.ts` is untouched, so
  `SCHEMA_VERSION = schemaFingerprint(SCHEMA_DDL)` is unchanged (the flag rides the
  opaque `config` TEXT column; the payload field is an add inside `debate_started`).
- **New `ConfigSnapshot` field `persona_memory_enabled: boolean` (default false).**
  The one config-field add across all three wave-2 phases → it must satisfy the
  anti-theater meta-test (`tests/config/meta.test.ts`). Requires ALL of:
  1. `CONFIG_DEFAULTS.persona_memory_enabled = false` (`src/config/defaults.ts`).
  2. `RawConfig.persona_memory_enabled?: boolean` + the `validateConfig` merge block
     (`src/config/defaults.ts`, `src/config/validate.ts`).
  3. `ConfigSnapshotSchema` gains `persona_memory_enabled: Type.Boolean()`
     (`src/events/schemas/common.ts`).
  4. `tests/config/persona_memory_enabled.test.ts` (new) containing the literal
     substring **`runtime effect`** — proves the flag makes the digest reach the
     debater `system` via `port.calls` (and that `resolvePersonaMemory` returns the
     digest only when the flag is on — the flag, not a separately-threaded param, is
     the cause).
  5. `'persona_memory_enabled'` added to the sorted list in `meta.test.ts`.
  6. SPEC §4 config-table row; both `debate_started` valid fixtures gain the field;
     `SCHEMA.md` regenerated.
- **New nullable payload `persona_memory` on `DebateStartedSchema`** —
  `{ debater_a: string | null; debater_b: string | null } | null`, `null` default
  (byte-identical off). Mirrors `genre_hints` / `debater_genre_hints`: a later
  debate cannot change a past/resumed one (snapshot), and each debater's digest is
  independently `null` when that persona has no prior debates. `Static<>` derives
  `DebateStartedPayload` — no hand-written type.

## Code touched

- **New `src/memory/digest.ts`** (pure read-side, like `src/protocol/stats.ts`):
  - `buildPersonaDigest(store, personaSlug, opts?): string | null` — `listDebates()`
    (reversed for most-recent-first) → for each stream with a `debate_started` and a
    `final_result_recorded`, for each debater role whose snapshot `slug` matches →
    an entry `{ topic, genre, role, outcome }` (outcome via the shared winner rule)
    → the most-recent `cap` entries formatted under a labeled header → `null` when
    none. `opts = { cap?, log? }`; `log` (off by default) is notified when entries
    are dropped beyond the cap.
  - The **only** new cross-debate read besides `stats` / `retention`. O(all debates)
    scan (same posture as `stats.rollup`); bounded output. Persona slug is not
    indexed — a linear scan of `personas.<role>.slug`, fine at this scale (a future
    index is a separate decision).
- `src/protocol/stats.ts` — export `kpiSum` + a new `winnerOf(rfd): Winner` helper;
  `computeDebateStats` uses `winnerOf` (no behavior change — one winner rule shared
  with the digest).
- `src/roles/debater.ts` — `DebaterTurnParams` gains `personaMemory?: string | null`;
  `buildDebaterRequest` adds it to the `composeSystem` parts list **after** the
  genre/flag parts (`[genreHints, strictCoreText, modernContext, personaMemory]`).
- `src/protocol/engine.ts` — `RunDebateParams` gains
  `personaMemory?: { debater_a: string | null; debater_b: string | null } | null`;
  threaded into the `debate_started` payload (`persona_memory: … ?? null`) and into
  `buildDebaterRequest` at the turn call site (`params.personaMemory?.[roleKey] ??
  null`). **Both** reopeners rehydrate the snapshot: `resumeDebate` and
  `rejudgeDebate` set `personaMemory: sp.persona_memory ?? null` (as Phase B did for
  its two fields) — a memory-enabled debate resumed/re-judged re-applies the
  snapshot, never a fresh query.
- `src/cli.ts` — new pure `resolvePersonaMemory(config, store, personaA, personaB)`
  (sibling of `resolveDebaterGenreHints`): `null` when the flag is off (no query);
  otherwise `{ debater_a: buildPersonaDigest(store, personaA.slug), debater_b: … }`.
  New `--persona-memory` flag on `run`/`live` → `persona_memory_enabled: true` in
  `flagsToRawConfig`. `runDebateCommand` / `runLiveCommand` load personas first, call
  `resolvePersonaMemory`, and pass `personaMemory` to `runDebate`.
- **`src/visibility/contexts.ts` — untouched** (the whole point of decision 2).

## Visibility

The one SPEC edit: §5 gains a sentence that genre hints and persona memory ride the
**system** prompt (via `composeSystem`), injected by the engine — never the
transcript or judge context. The judge sees nothing new; a debater sees one more
labeled block about **its own** past. `buildJudgeContext` stays accepted-turns-only;
`buildDebaterContext` is unchanged (unlike Phase 8c, persona memory does not touch
the transcript at all). A test asserts a memory block never appears in any judge
`prompt` (extends the acceptance #10 visibility guard).

## Acceptance criteria

1. With `--persona-memory` and prior completed debates for a persona, that debater's
   **system** prompt contains a labeled digest of its own past debates
   (topic/genre/side/outcome); the opponent's and judge's prompts do **not** contain
   that debater's history.
2. Off (default) ⇒ no cross-debate query, `persona_memory` is `null`, prompts and
   the stored stream are byte-identical to the flag-off baseline (the additive
   null-snapshot footprint of Phase B — a default run stores `persona_memory: null`).
3. The digest is deterministic (same store ⇒ same digest) and contains no LLM output
   — a pure reduction over existing streams.
4. A memory-enabled debate **resumes** replaying the snapshot, not a fresh query
   (add/edit debates after start ⇒ the resumed prompt is unchanged). Holds for
   `rejudge` too.
5. The digest is bounded to the cap; a persona with no prior adjudicated debates ⇒
   `null` (no empty block). A drop beyond the cap notifies the injected `log`.
6. Config meta-test green (new field has a `runtime effect` test + sorted-list
   entry); `gen:schema` diff confined to the `debate_started` payload + the config
   sub-schema (**no `SCHEMA_VERSION` change**).
7. Judge context unchanged — a memory block never appears in any judge `prompt`.

## QA checklist

- [ ] `npm run test:run` green; `npx tsc --noEmit --pretty false` clean.
- [ ] `npm run gen:schema` → diff confined to `debate_started` (the new
      `persona_memory` payload field) + the `config` sub-schema (the new
      `persona_memory_enabled` boolean); **no `SCHEMA_VERSION` / DDL / enum change**;
      drift meta-test green.
- [ ] **No `user_version` bump**, no new `EVENT_TYPES` member.
- [ ] Config meta-test: `persona_memory_enabled` has a `runtime effect` test file +
      sorted-list entry; the flag is the SOLE cause of the digest
      (`resolvePersonaMemory` off ⇒ null, no query).
- [ ] Byte-identical-off: default run stores `persona_memory: null`; debater/judge
      prompts unchanged (null personaMemory ⇒ base system prompt).
- [ ] Digest: matches by slug, outcome correct (won/lost/drew via the shared
      winner rule), recency cap, `null` when none, deterministic.
- [ ] Both reopeners (`resumeDebate`, `rejudgeDebate`) rehydrate `persona_memory`.
- [ ] Visibility: `contexts.ts` untouched; a memory block never appears in a judge
      `prompt` (nor in a debater transcript/prompt — only the debater `system`).
- [ ] Docs: SPEC §21 (new, ≤200 cap held — older sections compressed) + §5 edit +
      §4 row; CLAUDE convention + Scope; ISSUES item deleted.

## Branch / commit

Branch `post-gate-wave-2` (on top of Phase B). Conventional commits. Phase C is
config + payload only — no schema-disruptive change; wave-2 order A → B → **C**.
