import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';

// Both modes are first-class. Part 3 adds the runtime-effect tests (true
// records an RFD; false completes with no RFD and no judge invocation). The
// predecessor never had a judge-disabled integration test — gap #5, open for
// months. Here we pin that both values validate and neither is coerced.
describe('judge_enabled', () => {
  it('accepts true', () => {
    expect(validateConfig({ judge_enabled: true }).judge_enabled).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ judge_enabled: false }).judge_enabled).toBe(false);
  });
  it('defaults to true when absent', () => {
    expect(validateConfig({}).judge_enabled).toBe(true);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ judge_enabled: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

describe('judge_enabled — runtime effect', () => {
  it('true records an RFD', async () => {
    const { types } = await runWith(
      { judge_enabled: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(types).toContain('final_result_recorded');
  });

  it('false completes with no RFD and never calls the judge', async () => {
    const { types, port, state } = await runWith(
      { judge_enabled: false, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] },
    );
    expect(state).toBe('completed');
    expect(types).not.toContain('final_result_recorded');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
  });
});
