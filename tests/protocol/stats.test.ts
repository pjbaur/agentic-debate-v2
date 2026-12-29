import { describe, it, expect } from 'vitest';
import { aggregate, computeDebateStats, winnerOfResult } from '@/protocol/stats.js';
import type { StoredEvent } from '@/store/sqlite.js';
import type { Kpis } from '@/events/types.js';

// Minimal StoredEvent builder. computeDebateStats reads the event stream shape
// directly (no validation); sequence_number/created_at are opaque to it.
let seq = 0;
function ev(
  debate_id: string,
  event_type: string,
  payload: unknown,
  actor_type = 'engine',
): StoredEvent {
  return {
    debate_id,
    sequence_number: ++seq,
    event_type,
    actor_type,
    actor_id: null,
    payload,
    created_at: '2026-07-20T00:00:00.000Z',
  };
}

const PERSONA = { slug: 's', version: 'v', name: 'S', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are S.' };
const CONFIG = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };

function started(id: string, topic = 'T', genre = 'philosophy'): StoredEvent {
  return ev(id, 'debate_started', {
    topic,
    genre,
    config: CONFIG,
    personas: { debater_a: { ...PERSONA, slug: 'a', name: 'A' }, debater_b: { ...PERSONA, slug: 'b', name: 'B' } },
    judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
    genre_hints: null,
  });
}

function turn(id: string, role_key: 'debater_a' | 'debater_b'): StoredEvent {
  return ev(id, 'turn_accepted', { role_key, round: 1, text: 'arg', usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 'debater');
}

function rfd(id: string, a: Kpis, b: Kpis): StoredEvent {
  return ev(id, 'final_result_recorded', { rfd: { debater_a: a, debater_b: b, rationale: 'ok' } }, 'judge');
}

function usageSummary(cost: number | null, input_tokens: number, output_tokens: number, calls: number) {
  return {
    total: { input_tokens, output_tokens, cost },
    by_role: {
      debater_a: { input_tokens: 1, output_tokens: 1, cost: null },
      debater_b: { input_tokens: 1, output_tokens: 1, cost: null },
      judge: { input_tokens: 1, output_tokens: 1, cost: null },
    },
    llm_call_count: calls,
  };
}

function completed(id: string, summary: ReturnType<typeof usageSummary>): StoredEvent {
  return ev(id, 'debate_completed', { usage_summary: summary });
}

describe('computeDebateStats', () => {
  it('derives winner by unweighted KPI sum and carries the raw KPIs', () => {
    seq = 0;
    const events = [
      started('d1'),
      turn('d1', 'debater_a'),
      turn('d1', 'debater_b'),
      rfd('d1', { clash: 4, impact: 3, framework_integrity: 5 }, { clash: 3, impact: 4, framework_integrity: 2 }),
      completed('d1', usageSummary(0.5, 100, 50, 4)),
    ];
    const s = computeDebateStats(events);
    expect(s.debate_id).toBe('d1');
    expect(s.state).toBe('completed');
    expect(s.topic).toBe('T');
    expect(s.genre).toBe('philosophy');
    expect(s.accepted_turns).toBe(2);
    expect(s.adjudicated).toBe(true);
    expect(s.judge_failed).toBe(false);
    expect(s.winner).toBe('debater_a'); // 12 vs 9
    expect(s.kpi_sums).toEqual({ debater_a: 12, debater_b: 9 });
    expect(s.kpis).not.toBeNull();
    expect(s.usage_summary?.total.cost).toBe(0.5);
  });

  it('scores a draw when the sums are equal', () => {
    seq = 0;
    const events = [
      started('d2'),
      rfd('d2', { clash: 3, impact: 3, framework_integrity: 3 }, { clash: 4, impact: 4, framework_integrity: 1 }),
      completed('d2', usageSummary(0, 0, 0, 0)),
    ];
    // both sum to 9 → draw
    expect(computeDebateStats(events).winner).toBe('draw');
  });

  it('breaks equal scores by the winner the judge named, as the viewer does', () => {
    const rfd = { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'r' };
    const named = (named_winner: 'debater_a' | 'debater_b' | null) => ({ crux: null, turning_point: null, best_line: null, to_the_loser: null, named_winner });
    expect(winnerOfResult({ rfd, epilogue: named('debater_b') })).toBe('debater_b');
    expect(winnerOfResult({ rfd, epilogue: named(null) })).toBe('draw');
    expect(winnerOfResult({ rfd: { ...rfd, debater_a: { ...rfd.debater_a, clash: 4 } }, epilogue: named('debater_b') })).toBe('debater_a');
    expect(winnerOfResult({ rfd })).toBe('draw');
  });

  it('leaves winner null when there is no RFD (judge disabled)', () => {
    seq = 0;
    const events = [started('d3'), turn('d3', 'debater_a'), completed('d3', usageSummary(0, 5, 5, 1))];
    const s = computeDebateStats(events);
    expect(s.adjudicated).toBe(false);
    expect(s.winner).toBeNull();
    expect(s.kpi_sums).toBeNull();
    expect(s.kpis).toBeNull();
  });

  it('flags judge_evaluation_failed and keeps winner null', () => {
    seq = 0;
    const events = [
      started('d4'),
      ev('d4', 'judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'bad json' }, 'judge'),
      completed('d4', usageSummary(0, 0, 0, 1)),
    ];
    const s = computeDebateStats(events);
    expect(s.judge_failed).toBe(true);
    expect(s.adjudicated).toBe(false);
    expect(s.winner).toBeNull();
  });

  it('a re-judged debate counts as adjudicated, not judge-failed (Phase A — no double-count)', () => {
    seq = 0;
    // attempt 1 failed judging + completed; a rejudge then recorded a valid RFD.
    // Both the stale judge_evaluation_failed and the new RFD are in the stream; the
    // RFD wins, so the debate is adjudicated and NOT judge-failed.
    const events = [
      started('d1'),
      turn('d1', 'debater_a'),
      turn('d1', 'debater_b'),
      ev('d1', 'judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'bad' }, 'judge'),
      completed('d1', usageSummary(0.1, 10, 5, 3)),
      ev('d1', 'debate_rejudged', { from_state: 'completed' }),
      rfd('d1', { clash: 4, impact: 3, framework_integrity: 5 }, { clash: 3, impact: 4, framework_integrity: 2 }),
      completed('d1', usageSummary(0.2, 20, 10, 4)),
    ];
    const s = computeDebateStats(events);
    expect(s.adjudicated).toBe(true);
    expect(s.judge_failed).toBe(false); // NOT both — the later RFD wins
    expect(s.winner).toBe('debater_a');

    // And the rollup does not tally it under judge_failed.
    const roll = aggregate([s]);
    expect(roll.adjudicated).toBe(1);
    expect(roll.judge_failed).toBe(0);
  });

  it('throws on a stream with no debate_started', () => {
    expect(() => computeDebateStats([ev('x', 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'a', usage: { input_tokens: 1, output_tokens: 1, cost: null } })])).toThrow(/debate_started/);
  });

  it('reports null usage_summary for a non-terminal (pending) debate', () => {
    seq = 0;
    const s = computeDebateStats([started('d5')]);
    expect(s.usage_summary).toBeNull();
    expect(s.state).toBe('running');
  });
});

describe('aggregate', () => {
  it('tallies wins, by-state, mean-KPI (adjudicated only) and cost (null→0)', () => {
    seq = 0;
    const items = [
      computeDebateStats([
        started('d1'),
        turn('d1', 'debater_a'),
        rfd('d1', { clash: 4, impact: 3, framework_integrity: 5 }, { clash: 3, impact: 4, framework_integrity: 2 }), // a 12 b 9 → a
        completed('d1', usageSummary(0.5, 100, 50, 4)),
      ]),
      computeDebateStats([
        started('d2'),
        rfd('d2', { clash: 2, impact: 2, framework_integrity: 2 }, { clash: 5, impact: 5, framework_integrity: 5 }), // a 6 b 15 → b
        completed('d2', usageSummary(null, 200, 60, 5)), // unpriced → contributes 0 cost
      ]),
    ];
    const s = aggregate(items);
    expect(s.debates).toBe(2);
    expect(s.by_state.completed).toBe(2);
    expect(s.adjudicated).toBe(2);
    expect(s.wins).toEqual({ debater_a: 1, debater_b: 1, draw: 0 });
    // mean a: (4+2)/2, (3+2)/2, (5+2)/2
    expect(s.mean_kpi?.debater_a).toEqual({ clash: 3, impact: 2.5, framework_integrity: 3.5 });
    // mean b: (3+5)/2, (4+5)/2, (2+5)/2
    expect(s.mean_kpi?.debater_b).toEqual({ clash: 4, impact: 4.5, framework_integrity: 3.5 });
    expect(s.accepted_turns).toBe(1);
    expect(s.total_cost).toBe(0.5); // null cost → 0
    expect(s.total_input_tokens).toBe(300);
    expect(s.total_output_tokens).toBe(110);
    expect(s.total_llm_calls).toBe(9);
  });

  it('excludes a judge-failed debate from wins and mean-KPI, counts it separately', () => {
    seq = 0;
    const items = [
      computeDebateStats([
        started('d1'),
        rfd('d1', { clash: 5, impact: 5, framework_integrity: 5 }, { clash: 1, impact: 1, framework_integrity: 1 }),
        completed('d1', usageSummary(0.1, 10, 5, 2)),
      ]),
      computeDebateStats([
        started('d2'),
        ev('d2', 'judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'bad' }, 'judge'),
        completed('d2', usageSummary(0.1, 10, 5, 1)),
      ]),
    ];
    const s = aggregate(items);
    expect(s.adjudicated).toBe(1);
    expect(s.judge_failed).toBe(1);
    expect(s.wins).toEqual({ debater_a: 1, debater_b: 0, draw: 0 });
    // mean over the single adjudicated debate
    expect(s.mean_kpi?.debater_a).toEqual({ clash: 5, impact: 5, framework_integrity: 5 });
  });

  it('an empty library yields all-zero Stats with null mean_kpi (no throw)', () => {
    const s = aggregate([]);
    expect(s.debates).toBe(0);
    expect(s.by_state).toEqual({ pending: 0, running: 0, completed: 0, aborted: 0, failed: 0 });
    expect(s.wins).toEqual({ debater_a: 0, debater_b: 0, draw: 0 });
    expect(s.mean_kpi).toBeNull();
    expect(s.total_cost).toBe(0);
    expect(s.total_llm_calls).toBe(0);
  });

  it('a non-terminal debate contributes 0 tokens/calls/cost', () => {
    seq = 0;
    const s = aggregate([computeDebateStats([started('d1')])]); // running, no terminal event
    expect(s.by_state.running).toBe(1);
    expect(s.total_input_tokens).toBe(0);
    expect(s.total_llm_calls).toBe(0);
    expect(s.total_cost).toBe(0);
  });
});
