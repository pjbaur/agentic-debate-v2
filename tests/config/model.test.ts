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

describe('model — runtime effect', () => {
  it('the per-role override reaches the port', async () => {
    const { port } = await runWith(
      { model: { debater_a: 'openai/gpt-x', debater_b: 'zai/glm-5.1', judge: 'zai/glm-5.1' }, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const aCall = port.calls.find((c) => c.role === 'debater_a');
    expect(aCall?.model).toBe('openai/gpt-x');
  });
});
