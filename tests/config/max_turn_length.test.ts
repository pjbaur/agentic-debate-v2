import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';

describe('max_turn_length', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ max_turn_length: 0 })).toThrow(ConfigValidationError);
  });
  it('accepts a positive value', () => {
    expect(validateConfig({ max_turn_length: 100 }).max_turn_length).toBe(100);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).max_turn_length).toBe(4_000);
  });
});

describe('max_turn_length — runtime effect', () => {
  it('an over-length turn is rejected as length_exceeded', async () => {
    const { store } = await runWith(
      { max_turn_length: 20, max_retries_per_turn: 1 },
      { debater_a: [{ text: 'x'.repeat(50) }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('length_exceeded');
    store.close();
  });
});
