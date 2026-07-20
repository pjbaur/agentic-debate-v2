import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith } from './_runtime.js';
import type { CannedScript } from '@/llm/canned.js';
import type { FinalResultRecordedPayload, JudgeResultRecordedPayload } from '@/events/types.js';

// Three distinct panel RFDs so each judge call (CannedLlm advances the judge
// cursor per call) returns a different score, exercising real aggregation.
const rfd = (aClash: number, rationale: string) =>
  JSON.stringify({
    debater_a: { clash: aClash, impact: 3, framework_integrity: 3 },
    debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
    rationale,
  });
const J1 = rfd(3, 'j1');
const J2 = rfd(4, 'j2');
const J3 = rfd(5, 'j3');

const panelScript = (judges: string[]): CannedScript => ({
  debater_a: [{ text: 'A' }],
  debater_b: [{ text: 'B' }],
  judge: judges.map((text) => ({ text })),
});

describe('judge_count', () => {
  it('accepts 1', () => {
    expect(validateConfig({ judge_count: 1 }).judge_count).toBe(1);
  });
  it('accepts a panel > 1', () => {
    expect(validateConfig({ judge_count: 3 }).judge_count).toBe(3);
  });
  it('defaults to 1 when absent', () => {
    expect(validateConfig({}).judge_count).toBe(1);
  });
  it('rejects 0 (boundary)', () => {
    expect(() => validateConfig({ judge_count: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative panel', () => {
    expect(() => validateConfig({ judge_count: -2 })).toThrow(ConfigValidationError);
  });
  it('rejects a non-integer', () => {
    expect(() => validateConfig({ judge_count: 2.5 })).toThrow(ConfigValidationError);
  });
  it('rejects a non-number', () => {
    expect(() => validateConfig({ judge_count: 'three' as unknown as number })).toThrow(ConfigValidationError);
  });
});

describe('judge_count — runtime effect', () => {
  it('N=1 is byte-identical to pre-Phase-9: one judge call, final_result_recorded, no per-judge event', async () => {
    const { types, port, events } = await runWith(
      { judge_count: 1, max_rounds: 1 },
      panelScript([J1]),
    );
    expect(port.calls.filter((c) => c.role === 'judge')).toHaveLength(1);
    expect(types.filter((t) => t === 'judge_result_recorded')).toHaveLength(0);
    expect(types.filter((t) => t === 'judge_result_failed')).toHaveLength(0);
    expect(types.filter((t) => t === 'final_result_recorded')).toHaveLength(1);
    // The aggregate is the single judge's RFD verbatim (clash 3, no join prefix).
    const frr = events.find((e) => e.event_type === 'final_result_recorded')!.payload as FinalResultRecordedPayload;
    expect(frr.rfd.debater_a.clash).toBe(3);
    expect(frr.rfd.rationale).toBe('j1');
  });

  it('N=3 runs three judges, records three judge_result_recorded, then one aggregate final_result_recorded', async () => {
    const { types, port, events, state } = await runWith(
      { judge_count: 3, max_rounds: 1 },
      panelScript([J1, J2, J3]),
    );
    expect(state).toBe('completed');
    expect(port.calls.filter((c) => c.role === 'judge')).toHaveLength(3);
    expect(types.filter((t) => t === 'judge_result_recorded')).toHaveLength(3);
    expect(types.filter((t) => t === 'judge_result_failed')).toHaveLength(0);
    expect(types.filter((t) => t === 'final_result_recorded')).toHaveLength(1);

    // Per-judge events are indexed 0..2 and carry each judge's raw RFD.
    const perJudge = events
      .filter((e) => e.event_type === 'judge_result_recorded')
      .map((e) => e.payload as JudgeResultRecordedPayload);
    expect(perJudge.map((p) => p.judge_index)).toEqual([0, 1, 2]);
    expect(perJudge.map((p) => p.rfd.debater_a.clash)).toEqual([3, 4, 5]);

    // The aggregate is the mean: (3 + 4 + 5) / 3 = 4; rationales joined + labeled.
    const frr = events.find((e) => e.event_type === 'final_result_recorded')!.payload as FinalResultRecordedPayload;
    expect(frr.rfd.debater_a.clash).toBe(4);
    expect(frr.rfd.rationale).toBe('Judge 1: j1\n\nJudge 2: j2\n\nJudge 3: j3');
  });

  it('is inert without judge_enabled (no judge calls, no judge events)', async () => {
    const { types, port, state } = await runWith(
      { judge_count: 3, judge_enabled: false, max_rounds: 1 },
      panelScript([J1, J2, J3]),
    );
    expect(state).toBe('completed');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
    expect(types).not.toContain('judge_result_recorded');
    expect(types).not.toContain('final_result_recorded');
  });

  it('a partial panel (1 of 2 fails) still aggregates the successful judge', async () => {
    const { types, events, state } = await runWith(
      { judge_count: 2, max_rounds: 1 },
      panelScript([J1, 'not json at all']),
    );
    expect(state).toBe('completed');
    expect(types.filter((t) => t === 'judge_result_recorded')).toHaveLength(1);
    expect(types.filter((t) => t === 'judge_result_failed')).toHaveLength(1);
    expect(types.filter((t) => t === 'final_result_recorded')).toHaveLength(1);
    // Aggregate folds only the one success (clash 3, verbatim — single success).
    const frr = events.find((e) => e.event_type === 'final_result_recorded')!.payload as FinalResultRecordedPayload;
    expect(frr.rfd.debater_a.clash).toBe(3);
  });

  it('total panel failure records judge_evaluation_failed, never debate_failed (acceptance #11)', async () => {
    const { types, state } = await runWith(
      { judge_count: 2, max_rounds: 1 },
      panelScript(['not json', 'also not json']),
    );
    expect(state).toBe('completed');
    expect(types.filter((t) => t === 'judge_result_failed')).toHaveLength(2);
    expect(types.filter((t) => t === 'judge_result_recorded')).toHaveLength(0);
    expect(types.filter((t) => t === 'final_result_recorded')).toHaveLength(0);
    expect(types.filter((t) => t === 'judge_evaluation_failed')).toHaveLength(1);
    expect(types.filter((t) => t === 'debate_failed')).toHaveLength(0);
    expect(types.at(-1)).toBe('debate_completed');
  });
});
