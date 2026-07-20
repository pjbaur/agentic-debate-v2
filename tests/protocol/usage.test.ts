import { describe, it, expect } from 'vitest';
import { UsageTracker } from '@/protocol/usage.js';

describe('UsageTracker', () => {
  it('starts at zero across all roles', () => {
    const s = new UsageTracker().summary();
    expect(s.total).toEqual({ input_tokens: 0, output_tokens: 0 });
    expect(s.llm_call_count).toBe(0);
    expect(s.by_role.judge).toEqual({ input_tokens: 0, output_tokens: 0 });
  });

  it('accumulates per role and totals across roles', () => {
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 10, output_tokens: 5 });
    t.record('debater_b', { input_tokens: 20, output_tokens: 8 });
    t.record('debater_a', { input_tokens: 3, output_tokens: 2 });
    const s = t.summary();
    expect(s.by_role.debater_a).toEqual({ input_tokens: 13, output_tokens: 7 });
    expect(s.by_role.debater_b).toEqual({ input_tokens: 20, output_tokens: 8 });
    expect(s.total).toEqual({ input_tokens: 33, output_tokens: 15 });
    expect(s.llm_call_count).toBe(3);
  });

  it('counts a call with no usable result without adding tokens', () => {
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 5, output_tokens: 5 });
    t.recordCallOnly();
    const s = t.summary();
    expect(s.llm_call_count).toBe(2);
    expect(s.total).toEqual({ input_tokens: 5, output_tokens: 5 });
  });

  it('returns an independent snapshot each call', () => {
    const t = new UsageTracker();
    const first = t.summary();
    t.record('judge', { input_tokens: 1, output_tokens: 1 });
    expect(first.total).toEqual({ input_tokens: 0, output_tokens: 0 });
  });

  it('seedFrom replaces totals and call count', () => {
    const t = new UsageTracker();
    t.seedFrom({
      total: { input_tokens: 30, output_tokens: 12 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5 },
        debater_b: { input_tokens: 12, output_tokens: 6 },
        judge: { input_tokens: 8, output_tokens: 1 },
      },
      llm_call_count: 3,
    });
    t.record('judge', { input_tokens: 1, output_tokens: 1 });
    const s = t.summary();
    expect(s.llm_call_count).toBe(4);
    expect(s.total.input_tokens).toBe(31);
    expect(s.by_role.judge.input_tokens).toBe(9);
  });
});
