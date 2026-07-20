import { describe, it, expect } from 'vitest';
import type { CompletionRequest } from '@/llm/port.js';
import { CannedLlm, CannedExhaustedError } from '@/llm/canned.js';

function req(role: CompletionRequest['role'], prompt = 'go'): CompletionRequest {
  return { role, model: 'canned/test', system: 'sys', prompt };
}

describe('CannedLlm', () => {
  it('returns the scripted responses for a role in order', async () => {
    const llm = new CannedLlm({
      debater_a: [{ text: 'first' }, { text: 'second' }],
    });
    expect((await llm.complete(req('debater_a'))).text).toBe('first');
    expect((await llm.complete(req('debater_a'))).text).toBe('second');
  });

  it('tracks a separate cursor per role', async () => {
    const llm = new CannedLlm({
      debater_a: [{ text: 'a1' }],
      debater_b: [{ text: 'b1' }],
      judge: [{ text: 'j1' }],
    });
    expect((await llm.complete(req('debater_b'))).text).toBe('b1');
    expect((await llm.complete(req('debater_a'))).text).toBe('a1');
    expect((await llm.complete(req('judge'))).text).toBe('j1');
  });

  it('defaults usage to zero when a response omits it', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'x' }] });
    expect((await llm.complete(req('judge'))).usage).toEqual({ input_tokens: 0, output_tokens: 0 });
  });

  it('passes through supplied usage', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'x', usage: { input_tokens: 9, output_tokens: 4 } }] });
    expect((await llm.complete(req('judge'))).usage).toEqual({ input_tokens: 9, output_tokens: 4 });
  });

  it('passes through a scripted cost when supplied', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'x', usage: { input_tokens: 9, output_tokens: 4, cost: 0.0123 } }] });
    expect((await llm.complete(req('judge'))).usage).toEqual({ input_tokens: 9, output_tokens: 4, cost: 0.0123 });
  });

  it('throws when a role has no more scripted responses', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'only' }] });
    await llm.complete(req('debater_a'));
    await expect(llm.complete(req('debater_a'))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('throws when a role was never scripted', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'only' }] });
    await expect(llm.complete(req('judge'))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('honors a response delay so the engine timeout can be exercised later', async () => {
    // The delay is what a Part 3 test will race against turn_timeout_ms. Here
    // we only prove the delay is actually awaited.
    const llm = new CannedLlm({ debater_a: [{ text: 'slow', delayMs: 30 }] });
    const started = performance.now();
    await llm.complete(req('debater_a'));
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
  });

  it('records the requests it received, for assertions', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'x' }] });
    await llm.complete(req('debater_a', 'the prompt'));
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.prompt).toBe('the prompt');
    expect(llm.calls[0]?.role).toBe('debater_a');
  });
});
