import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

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
