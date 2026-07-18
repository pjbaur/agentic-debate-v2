import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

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
