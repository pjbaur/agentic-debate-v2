import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';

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
