import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';
import { runWith, RFD } from './_runtime.js';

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
  it('has a model for the words to the loser only when one is given', () => {
    expect(validateConfig({}).model).not.toHaveProperty('advice');
    expect(validateConfig({ model: { advice: 'x/y' } }).model).toEqual({ ...CONFIG_DEFAULTS.model, advice: 'x/y' });
    expect(() => validateConfig({ model: { advice: '' } })).toThrow(ConfigValidationError);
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
    expect(() => validateConfig({ model: { audience: 'x' } as object })).toThrow(
      ConfigValidationError,
    );
  });
});

describe('model — runtime effect', () => {
  it('each per-role override reaches that role’s port call', async () => {
    const { port } = await runWith(
      { model: { debater_a: 'openai/gpt-a', debater_b: 'anthropic/claude-b', judge: 'zai/glm-judge' }, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(port.calls.find((c) => c.role === 'debater_a')?.model).toBe('openai/gpt-a');
    expect(port.calls.find((c) => c.role === 'debater_b')?.model).toBe('anthropic/claude-b');
    expect(port.calls.find((c) => c.role === 'judge')?.model).toBe('zai/glm-judge');
  });
});
