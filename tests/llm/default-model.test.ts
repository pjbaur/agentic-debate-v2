import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { describe, expect, it } from 'vitest';
import { validateConfig } from '../../src/config/validate.js';
import { parseModelId } from '../../src/llm/pi.js';

describe('the default models', () => {
  it('exist in the installed pi-ai registry, so a run without --model can start', () => {
    const { model } = validateConfig({});
    for (const id of Object.values(model)) {
      const { provider, modelId } = parseModelId(id);
      expect(builtinModels().getModel(provider as 'zai', modelId as never), id).toBeDefined();
    }
  });
});
