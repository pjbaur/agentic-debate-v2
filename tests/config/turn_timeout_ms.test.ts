import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';

// The predecessor carried turn_timeout_ms in config but never enforced it.
// Part 3 adds the runtime-effect test (a slow canned response is rejected as
// timeout); here we pin the validation boundary.
describe('turn_timeout_ms', () => {
  it('rejects 0 at validation time', () => {
    expect(() => validateConfig({ turn_timeout_ms: 0 })).toThrow(ConfigValidationError);
  });
  it('rejects a negative value', () => {
    expect(() => validateConfig({ turn_timeout_ms: -1 })).toThrow(ConfigValidationError);
  });
  it('accepts a positive value', () => {
    expect(validateConfig({ turn_timeout_ms: 1 }).turn_timeout_ms).toBe(1);
  });
  it('defaults when absent', () => {
    expect(validateConfig({}).turn_timeout_ms).toBe(60_000);
  });
});

describe('turn_timeout_ms — runtime effect', () => {
  it('a response slower than the deadline is rejected as timeout', async () => {
    const { store } = await runWith(
      { turn_timeout_ms: 10, max_retries_per_turn: 1 },
      { debater_a: [{ text: 'slow', delayMs: 50 }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('timeout');
    store.close();
  });
});
