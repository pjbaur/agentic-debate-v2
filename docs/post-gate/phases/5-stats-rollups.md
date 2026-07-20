# Phase 5 — Stats / rollups

**Size:** M. **Reverses:** lean-core posture (doc note only). **Events/config:**
none — pure read-side. **Branch:** `pg-5-stats-rollups` (flat name per PLAN §8).
**Predecessor:** consumes Phase 2 cost (nullable `usage.cost`, summed with
null→0) and Phase 1's nothing (stats reads the stream, not the obs trace).

## Goal

Aggregate metrics **across** stored debates: debate counts by lifecycle state,
win/draw tallies by role slot, per-debater mean KPI, total accepted turns, and
cost / token / llm-call rollups — all from read-only reconstruction of the
stored streams. Surface as `debate stats`. The plan brief names "win rates, KPI
trends, cost rollups"; this delivers exactly those.

## Scope

- **Read-side only.** Stats reads `listDebates()` + `readStream(id)` for each
  debate row. It never enters `transact`, never calls `appendEvent` /
  `setState` / `deleteStream`, never mutates a stream. It is a pure view, the
  same posture as `reconstruct` / `buildExport`.
- **No new event, enum, schema, fixture, DDL, or `user_version` change.**
  `gen:schema` produces no diff. `EVENT_PAYLOAD_SCHEMAS` and `EVENT_TYPES` are
  untouched.
- **Not a `ConfigSnapshot` field.** A debate never computes its own rollup, so
  a config field would be config-theater (mirror of retention / redaction /
  report_cost). The config meta-test still enumerates exactly 6 fields; there
  is no `tests/config/stats.test.ts`.
- **No LLM in stats.** `stats.ts` imports only types from `store/sqlite.js`
  plus `deriveState` from `replay/reconstruct.js`. `protocol/` continues to
  import `llm/port.js` only (via the engine). No module named `orchestrator`.
- **Operator output, not persisted.** A rollup is computed on demand from the
  live streams; it is never written anywhere. There is no audit event — the
  data is fully reconstructable from the streams at any time.

### Scope decisions (flagged for QA)

1. **Winner is derived at read time, never stored.** SPEC §9 scores each
   debater by the unweighted sum of three 1–5 KPIs. The natural, mechanical
   reading of "summed unweighted" is: higher sum wins; equal sums draw. There
   is no `winner` field anywhere in the stream — the winner is a pure function
   of the stored RFD's KPIs. This is the *only* sensible derivation from the
   authoritative stored scores; it is not a product guess. If QA wants a
   persisted winner field, that is a schema/event escalation, not this phase.
2. **Wins are by role slot (`debater_a` / `debater_b`), not by persona.** A
   persona can occupy either slot across debates (and the RFD scores by role
   key). The rollup therefore tallies slot-wins, which is exactly what the
   stored KPIs reference. A persona-grouped win rate is a *different* query
   (would need persona→slot join) and is out of scope here.
3. **Cost rollup follows Phase 2's null→0 convention.** A debate whose terminal
   `usage_summary.total.cost` is `null` (unpriced model / legacy pre-cost
   stream) contributes 0 to the cross-debate total; the total is always a
   well-defined number. Non-terminal debates (pending / running — no terminal
   event) contribute 0 tokens / 0 calls / 0 cost.
4. **Adjudicated ≠ completed.** "Adjudicated" = a `final_result_recorded` event
   exists (judge produced a valid RFD). A completed debate can be
   non-adjudicated (`judge_enabled: false`, or `judge_evaluation_failed`). Wins
   / mean-KPI are computed over the adjudicated set only; `judge_evaluation_failed`
   counts are reported separately. This keeps a judge failure (no scores) from
   silently entering win/mean math.
5. **No filtering flags this phase.** No `--genre` / `--state` / `--since`
   filters. The brief asks for the rollup; filters are an additive follow-up.
   Logged here so the omission is a decision, not an oversight.

## Design

### Types (`src/protocol/stats.ts`)

```ts
export type Winner = 'debater_a' | 'debater_b' | 'draw';

export interface DebateStats {
  debate_id: string;
  state: DebateState;
  topic: string;
  genre: string;
  accepted_turns: number;
  adjudicated: boolean;                 // final_result_recorded present
  judge_failed: boolean;                // judge_evaluation_failed present
  winner: Winner | null;                // null unless adjudicated
  kpi_sums: { debater_a: number; debater_b: number } | null;
  usage_summary: UsageSummary | null;   // terminal event's, else null
}

export interface Stats {
  debates: number;
  by_state: Record<DebateState, number>;
  adjudicated: number;
  judge_failed: number;
  wins: { debater_a: number; debater_b: number; draw: number };
  mean_kpi: { debater_a: KpiMeans; debater_b: KpiMeans } | null; // null if 0 adjudicated
  accepted_turns: number;
  total_cost: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_llm_calls: number;
}

interface KpiMeans { clash: number; impact: number; framework_integrity: number }
```

### Pure functions

- `computeDebateStats(events: StoredEvent[]): DebateStats` — single debate from
  its ordered stream. `topic`/`genre` from `debate_started`; `state` via
  `deriveState`; `accepted_turns` = count of `turn_accepted`; `adjudicated` /
  `judge_failed` flags from event presence; `winner`/`kpi_sums` from the RFD
  (sum each debater's three KPIs, compare); `usage_summary` from the terminal
  event if any. Throws on a stream with no `debate_started` (mirrors
  `reconstruct`'s `ReplayError`). A stream with a RFD but KPI sums equal → draw.
- `aggregate(stats: DebateStats[]): Stats` — pure cross-debate rollup. Empty
  input → all-zero `Stats` with `mean_kpi: null` (no throw).
- `rollup(store: SqliteStore): Stats` — thin read-only wrapper:
  `store.listDebates()` then `aggregate(store.readStream(r.id).map(computeDebateStats))`.
  Equivalent to `aggregate(store.listDebates().map(r => computeDebateStats(store.readStream(r.id))))`.
  Never `transact`.

### CLI (`debate stats`)

`debate stats [--db <path>] [--json]`. `runStats(dbPath): string` renders a
human summary (counts, win line, mean-KPI line, totals); `--json` emits
`JSON.stringify(Stats, null, 2)`. Read-only; opens/closes the store.

## Acceptance criteria

1. `computeDebateStats` correctly extracts every field from a seeded stream,
   including winner-by-sum, draw on tie, and `null` winner when not adjudicated.
2. `aggregate` sums across debates: by-state counts, win/draw tallies,
   mean-KPI over adjudicated only, total tokens/cost/calls with null-cost→0.
3. Empty library → all-zero `Stats`, `mean_kpi: null`, no throw.
4. `rollup(store)` result equals `aggregate(listDebates.map(readStream→compute))`
   — pure/read path equivalence.
5. Stats never calls `transact` (verified: no import of write paths; adversarial
   grep clean).
6. `debate stats` against a seeded multi-debate file store prints a human
   summary; `--json` round-trips through `JSON.parse` to the same `Stats`.
7. Full suite green, `tsc` clean, `gen:schema` no diff, SPEC ≤ 200 lines.

## QA checklist (Opus full-rigor gate)

- [ ] `test:run` green; `tsc --noEmit` clean; `gen:schema` no diff.
- [ ] Config meta-test green (still 6 fields; no `stats`/`report_stats` key).
- [ ] No new event/enum/fixture/`user_version` — `EVENT_TYPES` unchanged.
- [ ] Read-only invariant: stats touches no write path; no `transact`. A seeded
      library is byte-identical before and after `debate stats`.
- [ ] Event-sourcing invariant: no mutation of input `StoredEvent[]` (pure
      extraction; `readStream` still yields the same objects).
- [ ] Visibility invariant: stats reads only persisted event fields; it does
      not see rejected attempts / obs traces / debater-judge contexts.
- [ ] Adversarial refute-lens on "read-only, derived-not-stored": refute each
      claim — (a) any write path reachable; (b) winner stored anywhere; (c)
      null cost producing NaN / undefined; (d) a judge-failed debate entering
      win math; (e) a non-terminal debate inflating cost totals.
- [ ] SPEC §15 added compactly (≤ cap); §12 drops `stats/rollups`; §2 CLI adds
      `stats`. CLAUDE doc note. `docs/ISSUES.md` reflects any new open item.

## Sub-phase split

None — size M fits one implement + one QA pass under the context budget.
