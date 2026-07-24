import { describe, it, expect } from 'vitest';
import { reconstruct, deriveState, ReplayError } from '@/replay/reconstruct.js';
import type { StoredEvent } from '@/store/sqlite.js';

const RFD = {
  debater_a: { clash: 4, impact: 3, framework_integrity: 5 },
  debater_b: { clash: 3, impact: 4, framework_integrity: 2 },
  rationale: 'A engaged directly.',
};
const USAGE = {
  total: { input_tokens: 42, output_tokens: 19 },
  by_role: {
    debater_a: { input_tokens: 10, output_tokens: 5 },
    debater_b: { input_tokens: 12, output_tokens: 6 },
    judge: { input_tokens: 20, output_tokens: 8 },
  },
  llm_call_count: 3,
};

let seq = 0;
function ev(event_type: string, payload: unknown, actor_type = 'engine', actor_id: string | null = null): StoredEvent {
  return { debate_id: 'd1', sequence_number: ++seq, event_type, actor_type, actor_id, payload, created_at: '2026-07-19T00:00:00.000Z' };
}

/** A complete, judged, one-round debate stream in order. */
function completedStream(): StoredEvent[] {
  seq = 0;
  return [
    ev('debate_started', {
      topic: 'Is the examined life worth living?',
      genre: 'philosophy',
      config: { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } },
      personas: {
        debater_a: { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
        debater_b: { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
      },
      judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
      genre_hints: null,
    }),
    ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
    ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 10, output_tokens: 5 } }, 'debater', 'debater_a'),
    ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 12, output_tokens: 6 } }, 'debater', 'debater_b'),
    ev('round_completed', { round: 1 }),
    ev('final_result_recorded', { rfd: RFD }, 'judge', 'judge'),
    ev('debate_completed', { usage_summary: USAGE }),
  ];
}

describe('deriveState', () => {
  it('is pending for an empty stream', () => {
    expect(deriveState([])).toBe('pending');
  });
  it('is running after debate_started with no terminal event', () => {
    seq = 0;
    expect(deriveState([ev('debate_started', {} as unknown)])).toBe('running');
  });
  it('is completed / aborted / failed on the matching terminal event', () => {
    seq = 0;
    expect(deriveState([ev('debate_started', {}), ev('debate_completed', {})])).toBe('completed');
    seq = 0;
    expect(deriveState([ev('debate_started', {}), ev('debate_aborted', {})])).toBe('aborted');
    seq = 0;
    expect(deriveState([ev('debate_started', {}), ev('debate_failed', {})])).toBe('failed');
  });
  it('debate_resumed moves a terminal debate back to running', () => {
    const events = [
      { event_type: 'debate_started' },
      { event_type: 'debate_aborted' },
      { event_type: 'debate_resumed' },
    ] as unknown as StoredEvent[];
    expect(deriveState(events)).toBe('running');
  });
});

describe('reconstruct', () => {
  it('rebuilds the labeled transcript from accepted turns only, in order', () => {
    const r = reconstruct(completedStream());
    expect(r.transcript).toBe('Socrates: The examined life.\n\nNietzsche: God is dead.');
    expect(r.turns.map((t) => `${t.name}#${t.round}`)).toEqual(['Socrates#1', 'Nietzsche#1']);
  });

  it('carries topic, genre, terminal state, and usage summary', () => {
    const r = reconstruct(completedStream());
    expect(r.topic).toBe('Is the examined life worth living?');
    expect(r.genre).toBe('philosophy');
    expect(r.state).toBe('completed');
    expect(r.usage_summary?.llm_call_count).toBe(3);
  });

  it('reports the RFD when one was recorded', () => {
    const r = reconstruct(completedStream());
    expect(r.result.kind).toBe('rfd');
    if (r.result.kind === 'rfd') expect(r.result.rfd.debater_a.clash).toBe(4);
  });

  it('reports a judge failure instead of an RFD', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'not json' }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    expect(r.result.kind).toBe('judge_failed');
    if (r.result.kind === 'judge_failed') expect(r.result.error_kind).toBe('parse_error');
  });

  it('reports no result when the judge was disabled', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    expect(reconstruct(stream).result.kind).toBe('none');
  });

  it('excludes a rejected attempt from the transcript', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_rejected', { role_key: 'debater_a', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'Real Socrates turn', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    expect(r.transcript).toContain('Real Socrates turn');
    expect(r.transcript).not.toContain('empty_output');
    expect(r.turns).toHaveLength(2);
  });

  it('throws ReplayError when the stream has no debate_started', () => {
    expect(() => reconstruct([])).toThrow(ReplayError);
  });

  it('surfaces the per-judge panel in stream order (Phase 9b)', () => {
    seq = 0;
    const stream: StoredEvent[] = [
      ev('debate_started', completedStream()[0]!.payload),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      ev('judge_result_recorded', { judge_index: 0, rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'j0' }, usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 'judge', 'judge'),
      ev('judge_result_recorded', { judge_index: 1, rfd: { debater_a: { clash: 5, impact: 5, framework_integrity: 5 }, debater_b: { clash: 1, impact: 1, framework_integrity: 1 }, rationale: 'j1' }, usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 'judge', 'judge'),
      ev('judge_result_failed', { judge_index: 2, error_kind: 'parse_error', error_message: 'boom', usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 'judge', 'judge'),
      ev('final_result_recorded', { rfd: RFD }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    // Three panel entries in stream order: recorded, recorded, failed.
    expect(r.panel.map((p) => p.kind)).toEqual(['recorded', 'recorded', 'failed']);
    expect(r.panel.map((p) => p.judge_index)).toEqual([0, 1, 2]);
    const [j0, , j2] = r.panel;
    expect(j0!.kind).toBe('recorded');
    if (j0!.kind === 'recorded') expect(j0!.rfd.debater_a.clash).toBe(3);
    expect(j2!.kind).toBe('failed');
    if (j2!.kind === 'failed') {
      expect(j2!.error_kind).toBe('parse_error');
      expect(j2!.error_message).toBe('boom');
    }
    // The aggregate result is still the final_result_recorded RFD (unchanged shape).
    expect(r.result.kind).toBe('rfd');
  });

  it('has an empty panel when no per-judge events exist (judge_count=1 is byte-identical to pre-9b)', () => {
    // The single-judge stream (completedStream) has only final_result_recorded.
    expect(reconstruct(completedStream()).panel).toEqual([]);
  });

  it('surfaces a re-judged debate as the attempt-2 RFD and tags per-attempt panels (Phase A)', () => {
    seq = 0;
    const kpis = { clash: 3, impact: 3, framework_integrity: 3 };
    const start = completedStream()[0]!.payload;
    const stream: StoredEvent[] = [
      ev('debate_started', start),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      // attempt 1: a 2-judge panel that all failed → judge_evaluation_failed (no attempt field).
      ev('judge_result_failed', { judge_index: 0, error_kind: 'parse_error', error_message: 'a1-0', usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 'judge', 'judge'),
      ev('judge_result_failed', { judge_index: 1, error_kind: 'parse_error', error_message: 'a1-1', usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 'judge', 'judge'),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: '2/2 panel judges failed. First: a1-0' }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
      // rejudge → attempt 2: a fresh 2-judge panel that succeeded (attempt:2 stamped).
      ev('debate_rejudged', { from_state: 'completed' }),
      ev('judge_result_recorded', { judge_index: 0, rfd: { debater_a: kpis, debater_b: kpis, rationale: 'a2-0' }, usage: { input_tokens: 1, output_tokens: 1, cost: null }, attempt: 2 }, 'judge', 'judge'),
      ev('judge_result_recorded', { judge_index: 1, rfd: { debater_a: kpis, debater_b: kpis, rationale: 'a2-1' }, usage: { input_tokens: 1, output_tokens: 1, cost: null }, attempt: 2 }, 'judge', 'judge'),
      ev('final_result_recorded', { rfd: { debater_a: kpis, debater_b: kpis, rationale: 'agg' }, attempt: 2 }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    // The RFD (only one — the successful attempt) wins over the stale failure.
    expect(r.result.kind).toBe('rfd');
    if (r.result.kind === 'rfd') expect(r.result.attempt).toBe(2);
    // The panel spans both attempts, each tagged: attempt-1 failures (no attempt),
    // attempt-2 successes (attempt 2).
    expect(r.panel.map((p) => p.kind)).toEqual(['failed', 'failed', 'recorded', 'recorded']);
    expect(r.panel.map((p) => p.attempt)).toEqual([undefined, undefined, 2, 2]);
    expect(r.state).toBe('completed');
  });

  it('surfaces the LAST judge failure after a re-judge that fails again (Phase A)', () => {
    seq = 0;
    const start = completedStream()[0]!.payload;
    const stream: StoredEvent[] = [
      ev('debate_started', start),
      ev('round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_a'),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 1, output_tokens: 1 } }, 'debater', 'debater_b'),
      ev('round_completed', { round: 1 }),
      // attempt 1: the judge fails (no attempt field).
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'a1 not json' }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
      // rejudge → attempt 2: fails AGAIN, with a different error kind (attempt:2 stamped).
      ev('debate_rejudged', { from_state: 'completed' }),
      ev('judge_evaluation_failed', { error_kind: 'validation_error', error_message: 'a2 boom', attempt: 2 }, 'judge', 'judge'),
      ev('debate_completed', { usage_summary: USAGE }),
    ];
    const r = reconstruct(stream);
    // The surfaced failure must be attempt 2's — not attempt 1's stale one.
    expect(r.result.kind).toBe('judge_failed');
    if (r.result.kind === 'judge_failed') {
      expect(r.result.attempt).toBe(2);
      expect(r.result.error_kind).toBe('validation_error');
      expect(r.result.error_message).toBe('a2 boom');
    }
  });

  it('reports the last terminal usage_summary across a resume', () => {
    const usageA = { total: { input_tokens: 1, output_tokens: 1 }, by_role: { debater_a: { input_tokens: 1, output_tokens: 1 }, debater_b: { input_tokens: 0, output_tokens: 0 }, judge: { input_tokens: 0, output_tokens: 0 } }, llm_call_count: 1 };
    const usageB = { total: { input_tokens: 9, output_tokens: 9 }, by_role: { debater_a: { input_tokens: 3, output_tokens: 3 }, debater_b: { input_tokens: 3, output_tokens: 3 }, judge: { input_tokens: 3, output_tokens: 3 } }, llm_call_count: 3 };
    const events = [
      { debate_id: 'd1', sequence_number: 1, event_type: 'debate_started', actor_type: 'engine', actor_id: null, created_at: 't',
        payload: { topic: 'T', genre: 'g', config: {}, personas: { debater_a: { name: 'A' }, debater_b: { name: 'B' } }, judge_prompt: { path: 'p', body: 'b' } } },
      { debate_id: 'd1', sequence_number: 2, event_type: 'debate_aborted', actor_type: 'engine', actor_id: null, created_at: 't', payload: { reason: 'r', usage_summary: usageA } },
      { debate_id: 'd1', sequence_number: 3, event_type: 'debate_resumed', actor_type: 'engine', actor_id: null, created_at: 't', payload: { from_state: 'aborted' } },
      { debate_id: 'd1', sequence_number: 4, event_type: 'debate_completed', actor_type: 'engine', actor_id: null, created_at: 't', payload: { usage_summary: usageB } },
    ] as unknown as StoredEvent[];
    expect(reconstruct(events).usage_summary).toEqual(usageB);
    expect(reconstruct(events).state).toBe('completed');
  });
});
