import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';

describe('validateConfig', () => {
  it('returns the defaults for an empty config', () => {
    expect(validateConfig({})).toEqual(CONFIG_DEFAULTS);
  });

  it('returns the defaults for undefined', () => {
    expect(validateConfig(undefined)).toEqual(CONFIG_DEFAULTS);
  });

  it('merges a partial config over the defaults', () => {
    const result = validateConfig({ max_rounds: 5, model: { judge: 'openai/gpt-x' } });
    expect(result.max_rounds).toBe(5);
    expect(result.model.judge).toBe('openai/gpt-x');
    expect(result.model.debater_a).toBe(CONFIG_DEFAULTS.model.debater_a);
    expect(result.max_retries_per_turn).toBe(CONFIG_DEFAULTS.max_retries_per_turn);
  });

  it('rejects a non-object config', () => {
    expect(() => validateConfig(42)).toThrow(ConfigValidationError);
    expect(() => validateConfig([])).toThrow(ConfigValidationError);
  });

  it('rejects an unknown top-level config field (e.g. a typo)', () => {
    expect(() => validateConfig({ max_round: 5 } as object)).toThrow(ConfigValidationError);
  });
});
