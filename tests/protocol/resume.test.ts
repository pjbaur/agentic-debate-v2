import { describe, it, expect } from 'vitest';
import { rebuildUsage } from '@/protocol/resume.js';
import type { StoredEvent } from '@/store/sqlite.js';

function ev(event_type: string, payload: unknown, seq: number): StoredEvent {
  return { debate_id: 'd1', sequence_number: seq, event_type, actor_type: 'engine', actor_id: null, payload, created_at: 't' };
}

describe('rebuildUsage', () => {
  it('seeds exactly from the last terminal event summary', () => {
    const summary = {
      total: { input_tokens: 42, output_tokens: 19 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5 },
        debater_b: { input_tokens: 12, output_tokens: 6 },
        judge: { input_tokens: 20, output_tokens: 8 },
      },
      llm_call_count: 3,
    };
    const events = [
      ev('debate_started', {}, 1),
      ev('debate_aborted', { reason: 'retry_exhausted: …', usage_summary: summary }, 2),
    ];
    expect(rebuildUsage(events).summary()).toEqual(summary);
  });

  it('reconstructs from accepted turns when no terminal event exists', () => {
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5 } }, 3),
      ev('turn_rejected', { role_key: 'debater_b', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }, 4),
    ];
    const s = rebuildUsage(events).summary();
    expect(s.by_role.debater_a).toEqual({ input_tokens: 10, output_tokens: 5 });
    expect(s.llm_call_count).toBe(2); // one accepted + one rejected call
  });
});
