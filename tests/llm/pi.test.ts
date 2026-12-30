import { describe, it, expect } from 'vitest';
import { parseModelId, PiLlm } from '@/llm/pi.js';

describe('parseModelId', () => {
  it('splits provider/model', () => {
    expect(parseModelId('zai/glm-5.1')).toEqual({ provider: 'zai', modelId: 'glm-5.1' });
  });
  it('keeps a model id that itself contains a slash', () => {
    expect(parseModelId('openai/org/model-x')).toEqual({ provider: 'openai', modelId: 'org/model-x' });
  });
  it('defaults the provider to zai when there is no slash', () => {
    expect(parseModelId('glm-5.1')).toEqual({ provider: 'zai', modelId: 'glm-5.1' });
  });
});

describe('PiLlm.complete (injected completion fn — no network)', () => {
  it('maps the assistant message text and usage into a CompletionResult', async () => {
    // Inject a fake that stands in for the pi-ai completion; shape mirrors the
    // real AssistantMessage/Usage as confirmed from the installed
    // @earendil-works/pi-ai types (node_modules/@earendil-works/pi-ai/dist/types.d.ts).
    const fakeComplete = async () => ({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'the answer' },
        { type: 'text', text: 'continued' },
      ],
      usage: { input: 100, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 140, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop',
    });
    const fakeGetModel = () => ({}) as unknown;
    const llm = new PiLlm({ completeFn: fakeComplete as never, modelResolver: fakeGetModel as never });
    const result = await llm.complete({ role: 'debater_a', model: 'zai/glm-5.1', system: 'sys', prompt: 'go' });
    expect(result.text).toBe('the answer\ncontinued');
    expect(result.usage).toEqual({ input_tokens: 100, output_tokens: 40, cost: 0 });
  });

  it('surfaces the pi-ai computed cost (usage.cost.total) onto the result', async () => {
    const fakeComplete = async () => ({
      role: 'assistant',
      content: [{ type: 'text', text: 'x' }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0, total: 0.03 } },
      stopReason: 'stop',
    });
    const llm = new PiLlm({ completeFn: fakeComplete as never, modelResolver: (() => ({})) as never });
    const result = await llm.complete({ role: 'judge', model: 'm', system: 's', prompt: 'p' });
    expect(result.usage.cost).toBe(0.03);
    expect(Object.keys(result.usage).sort()).toEqual(['cost', 'input_tokens', 'output_tokens']);
  });

  it('asks pi-ai to retry a rate-limited or failed request, on both paths', async () => {
    const seen: unknown[] = [];
    const message = { role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: { input: 1, output: 1, cost: { total: 0 } }, stopReason: 'stop' };
    const llm = new PiLlm({
      completeFn: (async (_m: unknown, _c: unknown, options: unknown) => (seen.push(options), message)) as never,
      streamFn: (async function* (_m: unknown, _c: unknown, options: unknown) { seen.push(options); yield { type: 'done', message }; }) as never,
      modelResolver: (() => ({})) as never,
    });
    const request = { role: 'judge' as const, model: 'm', system: 's', prompt: 'p' };
    await llm.complete(request);
    for await (const _chunk of llm.stream(request)) void _chunk;
    expect(seen).toEqual([{ maxRetries: 5 }, { maxRetries: 5 }]);

    // The abort signal is one more option, on both paths.
    seen.length = 0;
    const { signal } = new AbortController();
    await llm.complete(request, signal);
    for await (const _chunk of llm.stream(request, signal)) void _chunk;
    expect(seen.map((o) => (o as { signal?: AbortSignal }).signal === signal)).toEqual([true, true]);
  });

  it('lets the model reason only when the request asks for it, on both paths', async () => {
    const seen: unknown[] = [];
    const message = { role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: { input: 1, output: 1, cost: { total: 0 } }, stopReason: 'stop' };
    const llm = new PiLlm({
      completeFn: (async (_m: unknown, _c: unknown, options: unknown) => (seen.push(options), message)) as never,
      streamFn: (async function* (_m: unknown, _c: unknown, options: unknown) { seen.push(options); yield { type: 'done', message }; }) as never,
      modelResolver: (() => ({})) as never,
    });
    const request = { role: 'debater_a' as const, model: 'm', system: 's', prompt: 'p', thinking: 'high' as const };
    await llm.complete(request);
    for await (const _chunk of llm.stream(request)) void _chunk;
    expect(seen).toEqual([{ maxRetries: 5, reasoning: 'high' }, { maxRetries: 5, reasoning: 'high' }]);
  });

  it('throws a clear error when the model resolver finds nothing', async () => {
    const fakeComplete = async () => {
      throw new Error('should not be called');
    };
    const fakeGetModel = () => undefined;
    const llm = new PiLlm({ completeFn: fakeComplete as never, modelResolver: fakeGetModel as never });
    await expect(llm.complete({ role: 'debater_b', model: 'zai/unknown-model', system: 's', prompt: 'p' })).rejects.toThrow(
      /unknown model/i,
    );
  });
});
