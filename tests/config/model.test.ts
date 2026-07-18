import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';

describe('model', () => {
  it('defaults all three roles when absent', () => {
    expect(validateConfig({}).model).toEqual(CONFIG_DEFAULTS.model);
  });
  it('overrides a single role and defaults the rest', () => {
    const model = validateConfig({ model: { debater_a: 'openai/gpt-x' } }).model;
    expect(model.debater_a).toBe('openai/gpt-x');
    expect(model.debater_b).toBe(CONFIG_DEFAULTS.model.debater_b);
    expect(model.judge).toBe(CONFIG_DEFAULTS.model.judge);
  });
  it('rejects an empty model identifier', () => {
    expect(() => validateConfig({ model: { judge: '' } })).toThrow(ConfigValidationError);
  });
  it('rejects a model that is a string instead of an object', () => {
    expect(() => validateConfig({ model: 'gpt-4' as unknown as object })).toThrow(
      ConfigValidationError,
    );
  });
  it('rejects an unknown model role', () => {
    expect(() => validateConfig({ model: { moderator: 'x' } as object })).toThrow(
      ConfigValidationError,
    );
  });
});
