import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';

// The predecessor let max_retries_per_turn: 0 through, and the retry loop body
// then never executed, producing a silent nonsense debate. 0 must be rejected.
describe('max_retries_per_turn', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ max_retries_per_turn: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative value', () => {
    expect(() => validateConfig({ max_retries_per_turn: -3 })).toThrow(ConfigValidationError);
  });
  it('accepts 1', () => {
    expect(validateConfig({ max_retries_per_turn: 1 }).max_retries_per_turn).toBe(1);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).max_retries_per_turn).toBe(2);
  });
});

describe('max_retries_per_turn — runtime effect', () => {
  it('exhausting the attempts aborts the debate', async () => {
    const { state, types } = await runWith(
      { max_retries_per_turn: 2 },
      { debater_a: [{ text: '' }, { text: '' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(state).toBe('aborted');
    expect(types.filter((t) => t === 'turn_rejected')).toHaveLength(2);
    expect(types).not.toContain('debate_completed');
  });
});
