import type { DebateState } from '../events/enums.js';
import type {
  DebateStartedPayload,
  FinalResultRecordedPayload,
  Kpis,
} from '../events/types.js';
import { deriveState, type UsageSummary } from '../replay/reconstruct.js';
import { countsAsDebate } from '../format/lastWord.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

/**
 * Cross-debate read-side rollup (Phase 5). Pure read-only reconstruction over
 * `readStream` for every debate row — the same posture as `reconstruct` /
 * `buildExport`. It never enters `transact`, never mutates a stream, and adds no
 * event / enum / schema / config / `user_version` (gen:schema no-diff). See
 * phases/5-stats-rollups for the full scope decisions.
 */

/** Per-debate KPI mean; each field the arithmetic mean of that KPI (1–5). */
export interface KpiMeans {
  clash: number;
  impact: number;
  framework_integrity: number;
}

/** Higher unweighted KPI sum wins (SPEC §9); equal sums draw. */
export type Winner = 'debater_a' | 'debater_b' | 'draw';

/** One debate's stats, read purely from its ordered event stream. */
export interface DebateStats {
  debate_id: string;
  state: DebateState;
  topic: string;
  genre: string;
  accepted_turns: number;
  /** True iff a `final_result_recorded` event exists (judge produced a valid RFD). */
  adjudicated: boolean;
  /** True iff a `judge_evaluation_failed` event exists. */
  judge_failed: boolean;
  /** null unless adjudicated. */
  winner: Winner | null;
  /** Each debater's unweighted KPI sum (3–15); null unless adjudicated. */
  kpi_sums: { debater_a: number; debater_b: number } | null;
  /** Both debaters' raw KPIs; null unless adjudicated. Lets aggregate form means. */
  kpis: { debater_a: Kpis; debater_b: Kpis } | null;
  /** The terminal event's usage_summary, else null (pending/running debates). */
  usage_summary: UsageSummary | null;
}

/** The cross-debate rollup. Aggregated over a set of `DebateStats`. */
export interface Stats {
  debates: number;
  by_state: Record<DebateState, number>;
  adjudicated: number;
  judge_failed: number;
  wins: { debater_a: number; debater_b: number; draw: number };
  /** Per-debater mean KPI over adjudicated debates; null when none are adjudicated. */
  mean_kpi: { debater_a: KpiMeans; debater_b: KpiMeans } | null;
  accepted_turns: number;
  /** USD total across debates; null/absent cost contributes 0 (Phase 2 convention). */
  total_cost: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_llm_calls: number;
}

const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'debate_completed',
  'debate_aborted',
  'debate_failed',
]);

/** Sum a debater's three KPIs (each 1–5, so 3–15). */
export function kpiSum(k: Kpis): number {
  return k.clash + k.impact + k.framework_integrity;
}

/**
 * The winner of an RFD by the unweighted KPI-sum rule (SPEC §9): higher sum wins,
 * equal sums draw. The read side (stats, persona memory, the viewer) asks
 * `winnerOfResult`, so there is exactly one copy of "who won".
 */
export function winnerOf(rfd: { debater_a: Kpis; debater_b: Kpis }): Winner {
  const sa = kpiSum(rfd.debater_a);
  const sb = kpiSum(rfd.debater_b);
  return sa > sb ? 'debater_a' : sb > sa ? 'debater_b' : 'draw';
}

/** The winner a stored verdict names: by the scores, and at equal scores whoever the judge named (SPEC §22). */
export function winnerOfResult({ rfd, epilogue }: Pick<FinalResultRecordedPayload, 'rfd' | 'epilogue'>): Winner {
  const byScore = winnerOf(rfd);
  return byScore === 'draw' ? (epilogue?.named_winner ?? 'draw') : byScore;
}

/**
 * Extract one debate's stats from its ordered stream. Pure: reads the events,
 * returns a view, never mutates. Throws if the stream has no `debate_started`
 * (mirrors `reconstruct`'s `ReplayError` — a stream without a start is not a
 * debate). `winner` is null unless the stream is adjudicated (has an RFD); equal
 * KPI sums score a draw.
 */
export function computeDebateStats(events: StoredEvent[]): DebateStats {
  const started = events.find((e) => e.event_type === 'debate_started');
  if (!started) {
    throw new Error('event stream has no debate_started event');
  }
  const startPayload = started.payload as DebateStartedPayload;

  const rfdEvent = events.find((e) => e.event_type === 'final_result_recorded');
  const judgeFailEvent = events.find((e) => e.event_type === 'judge_evaluation_failed');
  const adjudicated = rfdEvent !== undefined;
  // Phase A: a re-judged debate has BOTH attempt 1's judge_evaluation_failed and
  // attempt 2's final_result_recorded. The RFD wins (a successful attempt stops
  // re-judging, so there is exactly one), so the debate is adjudicated, NOT
  // judge-failed — otherwise it would double-count as both. A never-rejudged
  // failure (no RFD) still reads judge_failed = true.
  const judge_failed = judgeFailEvent !== undefined && rfdEvent === undefined;

  let winner: Winner | null = null;
  let kpi_sums: { debater_a: number; debater_b: number } | null = null;
  let kpis: { debater_a: Kpis; debater_b: Kpis } | null = null;
  if (rfdEvent) {
    const result = rfdEvent.payload as FinalResultRecordedPayload;
    const { rfd } = result;
    winner = winnerOfResult(result);
    kpi_sums = { debater_a: kpiSum(rfd.debater_a), debater_b: kpiSum(rfd.debater_b) };
    kpis = { debater_a: rfd.debater_a, debater_b: rfd.debater_b };
  }

  const terminal = [...events].reverse().find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
  const usage_summary = terminal
    ? (terminal.payload as { usage_summary: UsageSummary }).usage_summary
    : null;

  return {
    debate_id: started.debate_id,
    state: deriveState(events),
    topic: startPayload.topic,
    genre: startPayload.genre,
    accepted_turns: events.filter((e) => e.event_type === 'turn_accepted').length,
    adjudicated,
    judge_failed,
    winner,
    kpi_sums,
    kpis,
    usage_summary,
  };
}

const EMPTY_BY_STATE: Record<DebateState, number> = {
  pending: 0,
  running: 0,
  completed: 0,
  aborted: 0,
  failed: 0,
};

/**
 * Pure cross-debate rollup. Empty input → an all-zero `Stats` with
 * `mean_kpi: null` (no throw). Wins and mean-KPI are computed over the
 * adjudicated subset only, so a judge failure (no scores) never enters win or
 * mean math. Cost totals follow Phase 2: a null/absent `cost` contributes 0, so
 * the total is always a well-defined number. Non-terminal debates (no terminal
 * event) contribute 0 tokens / 0 calls / 0 cost.
 */
export function aggregate(items: DebateStats[]): Stats {
  const by_state = { ...EMPTY_BY_STATE };
  const wins = { debater_a: 0, debater_b: 0, draw: 0 };
  let adjudicated = 0;
  let judge_failed = 0;
  let accepted_turns = 0;
  let total_cost = 0;
  let total_input_tokens = 0;
  let total_output_tokens = 0;
  let total_llm_calls = 0;

  // Per-KPI accumulators for the mean (adjudicated debates only).
  const sumA = { clash: 0, impact: 0, framework_integrity: 0 };
  const sumB = { clash: 0, impact: 0, framework_integrity: 0 };

  for (const it of items) {
    by_state[it.state] += 1;
    accepted_turns += it.accepted_turns;
    if (it.judge_failed) judge_failed += 1;
    if (it.adjudicated) {
      adjudicated += 1;
      if (it.winner === 'debater_a') wins.debater_a += 1;
      else if (it.winner === 'debater_b') wins.debater_b += 1;
      else wins.draw += 1;
      const a = it.kpis!.debater_a;
      const b = it.kpis!.debater_b;
      sumA.clash += a.clash;
      sumA.impact += a.impact;
      sumA.framework_integrity += a.framework_integrity;
      sumB.clash += b.clash;
      sumB.impact += b.impact;
      sumB.framework_integrity += b.framework_integrity;
    }
    if (it.usage_summary) {
      const u = it.usage_summary;
      if (typeof u.total.cost === 'number') total_cost += u.total.cost;
      total_input_tokens += u.total.input_tokens;
      total_output_tokens += u.total.output_tokens;
      total_llm_calls += u.llm_call_count;
    }
  }

  const mean_kpi =
    adjudicated === 0
      ? null
      : {
          debater_a: {
            clash: sumA.clash / adjudicated,
            impact: sumA.impact / adjudicated,
            framework_integrity: sumA.framework_integrity / adjudicated,
          },
          debater_b: {
            clash: sumB.clash / adjudicated,
            impact: sumB.impact / adjudicated,
            framework_integrity: sumB.framework_integrity / adjudicated,
          },
        };

  return {
    debates: items.length,
    by_state,
    adjudicated,
    judge_failed,
    wins,
    mean_kpi,
    accepted_turns,
    total_cost,
    total_input_tokens,
    total_output_tokens,
    total_llm_calls,
  };
}

/**
 * Read-only cross-debate rollup over a store: every debate row's stream →
 * `computeDebateStats` → `aggregate`. Never enters `transact`; reads only. The
 * stored streams are untouched and remain byte-identical.
 *
 * Forks are left out: they repeat their parent's speakers and opening, so counting
 * them would let one debate vote several times. So are debates imported from a
 * recording, which were not run here.
 */
export function rollup(store: SqliteStore): Stats {
  const items = store
    .listDebates()
    .map((row) => store.readStream(row.id))
    // Empty when another process pruned it since the list was read.
    .filter((events) => events.length > 0 && countsAsDebate(events))
    .map(computeDebateStats);
  return aggregate(items);
}
