import { describe, it, expect } from 'vitest';
import { UsageTracker } from '@/protocol/usage.js';

describe('UsageTracker', () => {
  it('starts at zero across all roles', () => {
    const s = new UsageTracker().summary();
    expect(s.total).toEqual({ input_tokens: 0, output_tokens: 0, cost: 0 });
    expect(s.llm_call_count).toBe(0);
    expect(s.by_role.judge).toEqual({ input_tokens: 0, output_tokens: 0, cost: 0 });
  });

  it('accumulates per role and totals across roles', () => {
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 10, output_tokens: 5, cost: 0.1 });
    t.record('debater_b', { input_tokens: 20, output_tokens: 8, cost: 0.2 });
    t.record('debater_a', { input_tokens: 3, output_tokens: 2, cost: 0.03 });
    const s = t.summary();
    expect(s.by_role.debater_a).toEqual({ input_tokens: 13, output_tokens: 7, cost: 0.13 });
    expect(s.by_role.debater_b).toEqual({ input_tokens: 20, output_tokens: 8, cost: 0.2 });
    expect(s.total).toEqual({ input_tokens: 33, output_tokens: 15, cost: 0.33 });
    expect(s.llm_call_count).toBe(3);
  });

  it('folds the moderator bucket into the total (Phase 8a)', () => {
    // total = Σ by_role must hold with the new moderator bucket, not just the
    // three original roles — otherwise a moderator call's tokens vanish from the
    // aggregate. Pin a non-zero moderator record flowing into total.
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 10, output_tokens: 5, cost: 0.25 });
    t.record('moderator', { input_tokens: 7, output_tokens: 3, cost: 0.5 });
    const s = t.summary();
    expect(s.by_role.moderator).toEqual({ input_tokens: 7, output_tokens: 3, cost: 0.5 });
    expect(s.total).toEqual({ input_tokens: 17, output_tokens: 8, cost: 0.75 });
    expect(s.llm_call_count).toBe(2);
  });

  it('counts a call with no usable result without adding tokens', () => {
    const t = new UsageTracker();
    t.record('debater_a', { input_tokens: 5, output_tokens: 5, cost: 0.5 });
    t.recordCallOnly();
    const s = t.summary();
    expect(s.llm_call_count).toBe(2);
    expect(s.total).toEqual({ input_tokens: 5, output_tokens: 5, cost: 0.5 });
  });

  it('returns an independent snapshot each call', () => {
    const t = new UsageTracker();
    const first = t.summary();
    t.record('judge', { input_tokens: 1, output_tokens: 1, cost: 0.01 });
    expect(first.total).toEqual({ input_tokens: 0, output_tokens: 0, cost: 0 });
  });

  it('seedFrom replaces totals and call count', () => {
    const t = new UsageTracker();
    t.seedFrom({
      total: { input_tokens: 30, output_tokens: 12, cost: 0.9 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5, cost: 0.3 },
        debater_b: { input_tokens: 12, output_tokens: 6, cost: 0.4 },
        judge: { input_tokens: 8, output_tokens: 1, cost: 0.2 },
        moderator: { input_tokens: 0, output_tokens: 0, cost: 0 },
      },
      llm_call_count: 3,
    });
    t.record('judge', { input_tokens: 1, output_tokens: 1, cost: 0.05 });
    const s = t.summary();
    expect(s.llm_call_count).toBe(4);
    expect(s.total.input_tokens).toBe(31);
    expect(s.total.cost).toBe(0.95);
    expect(s.by_role.judge.input_tokens).toBe(9);
    expect(s.by_role.judge.cost).toBe(0.25);
  });

  it('treats an absent or null call cost as 0 in the aggregate', () => {
    const t = new UsageTracker();
    // cost omitted (e.g. CannedLlm), cost null (unpriced model), cost a number.
    t.record('debater_a', { input_tokens: 1, output_tokens: 1 });
    t.record('debater_b', { input_tokens: 1, output_tokens: 1, cost: null });
    t.record('judge', { input_tokens: 1, output_tokens: 1, cost: 0.07 });
    const s = t.summary();
    expect(s.by_role.debater_a.cost).toBe(0);
    expect(s.by_role.debater_b.cost).toBe(0);
    expect(s.by_role.judge.cost).toBe(0.07);
    expect(s.total.cost).toBe(0.07);
  });

  it('seedFrom defends against a pre-cost summary (no cost field)', () => {
    const t = new UsageTracker();
    // A terminal event written before Phase 2 lacks `cost`; seedFrom must not
    // propagate undefined into the accumulator.
    t.seedFrom({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      total: { input_tokens: 5, output_tokens: 5 } as any,
      by_role: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        debater_a: { input_tokens: 5, output_tokens: 5 } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        debater_b: { input_tokens: 0, output_tokens: 0 } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        judge: { input_tokens: 0, output_tokens: 0 } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        moderator: { input_tokens: 0, output_tokens: 0 } as any,
      },
      llm_call_count: 1,
    });
    t.record('judge', { input_tokens: 1, output_tokens: 1, cost: 0.02 });
    const s = t.summary();
    expect(s.total.cost).toBe(0.02);
    expect(s.by_role.debater_a.cost).toBe(0);
  });
});
