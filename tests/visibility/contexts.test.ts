import { describe, it, expect } from 'vitest';
import type { StoredEvent } from '@/store/sqlite.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';

const NAMES = { debater_a: 'Socrates', debater_b: 'Nietzsche' } as const;

function stored(seq: number, eventType: string, payload: unknown): StoredEvent {
  return {
    debate_id: 'd1',
    sequence_number: seq,
    event_type: eventType,
    actor_type: 'engine',
    actor_id: null,
    payload,
    created_at: '2026-07-17T00:00:00Z',
  };
}

// A stream with two accepted turns, one rejected attempt in between, and a
// final RFD. Debaters must see only the two accepted turns.
const STREAM: StoredEvent[] = [
  stored(1, 'debate_started', {}),
  stored(2, 'round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
  stored(3, 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(4, 'turn_rejected', { role_key: 'debater_b', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }),
  stored(5, 'turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(6, 'final_result_recorded', { rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'judge reasoning that debaters must never see' } }),
];

describe('buildDebaterContext', () => {
  it('includes only accepted turns, in sequence order', () => {
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).toContain('Socrates: The examined life.');
    expect(context).toContain('Nietzsche: God is dead.');
  });

  it('never exposes a rejected attempt', () => {
    // There is no rejected text to leak here (rejections carry a code, not
    // text), but the reason code and the concept of a rejected attempt must
    // not appear either.
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).not.toContain('empty_output');
    expect(context).not.toContain('attempt');
    expect(context).not.toContain('rejected');
  });

  it('never exposes judge reasoning', () => {
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).not.toContain('judge reasoning that debaters must never see');
    expect(context).not.toContain('framework_integrity');
  });

  it('returns an empty string when no turns have been accepted yet', () => {
    const preTurns = STREAM.slice(0, 2);
    expect(buildDebaterContext(preTurns, NAMES)).toBe('');
  });

  it('orders turns by sequence number even if the input is shuffled', () => {
    const shuffled = [STREAM[4], STREAM[2]] as StoredEvent[];
    const context = buildDebaterContext(shuffled, NAMES);
    expect(context.indexOf('Socrates')).toBeLessThan(context.indexOf('Nietzsche'));
  });
});

describe('buildJudgeContext', () => {
  it('includes every accepted turn', () => {
    const context = buildJudgeContext(STREAM, NAMES);
    expect(context).toContain('Socrates: The examined life.');
    expect(context).toContain('Nietzsche: God is dead.');
  });

  it('does not include rejected attempts or the RFD it is about to produce', () => {
    const context = buildJudgeContext(STREAM, NAMES);
    expect(context).not.toContain('empty_output');
    expect(context).not.toContain('judge reasoning that debaters must never see');
  });
});
