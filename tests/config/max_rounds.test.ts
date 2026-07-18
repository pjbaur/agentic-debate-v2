import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';

// Validation-boundary behavior. Part 3 adds the runtime-effect case
// (a debate with max_rounds: 1 runs exactly one round) once the engine exists.
describe('max_rounds', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ max_rounds: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative value', () => {
    expect(() => validateConfig({ max_rounds: -1 })).toThrow(ConfigValidationError);
  });
  it('rejects a non-integer', () => {
    expect(() => validateConfig({ max_rounds: 2.5 })).toThrow(ConfigValidationError);
  });
  it('accepts 1', () => {
    expect(validateConfig({ max_rounds: 1 }).max_rounds).toBe(1);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).max_rounds).toBe(3);
  });
});

describe('max_rounds — runtime effect', () => {
  it('runs exactly one round when max_rounds is 1', async () => {
    const { types } = await runWith(
      { max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(types.filter((t) => t === 'round_started')).toHaveLength(1);
    expect(types.filter((t) => t === 'round_completed')).toHaveLength(1);
  });
});
