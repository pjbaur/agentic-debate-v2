import { describe, expect, it } from 'vitest';
import type { CompletionRequest, CompletionResult, LlmPort } from '@/llm/port.js';
import { LimitedLlm, MAX_CALLS_IN_FLIGHT } from '@/play/limiter.js';
import { runWithDeadline, TurnTimeoutError } from '@/protocol/limits.js';

const req = (prompt: string): CompletionRequest => ({ role: 'judge', model: 'm', system: 's', prompt });
const tick = () => new Promise((r) => setTimeout(r, 10));

/** Calls end only when told to; with `deaf`, not even when they are aborted. */
class HeldLlm implements LlmPort {
  readonly started: string[] = [];
  private readonly open = new Map<string, { resolve: (r: CompletionResult) => void; reject: (e: Error) => void }>();
  constructor(private readonly deaf = false) {}
  complete({ prompt }: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult> {
    this.started.push(prompt);
    return new Promise((resolve, reject) => {
      this.open.set(prompt, { resolve, reject });
      if (!this.deaf) signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  }
  async *stream(): AsyncGenerator<never> {}
  end(prompt: string, error?: Error): void {
    const call = this.open.get(prompt)!;
    if (error) call.reject(error); else call.resolve({ text: prompt, usage: { input_tokens: 0, output_tokens: 0 } });
  }
}

describe('LimitedLlm', () => {
  it('lets two calls through and the rest wait in order, also after a failure', async () => {
    const held = new HeldLlm();
    const port = new LimitedLlm(held);
    const calls = ['1', '2', '3', '4'].map((p) => port.complete(req(p)).then((r) => r.text, (e: Error) => e.message));
    await tick();
    expect(MAX_CALLS_IN_FLIGHT).toBe(2);
    expect(held.started).toEqual(['1', '2']);
    held.end('2', new Error('no luck'));
    await tick();
    expect(held.started).toEqual(['1', '2', '3']);
    held.end('1'); held.end('3');
    await tick();
    held.end('4');
    expect(await Promise.all(calls)).toEqual(['1', 'no luck', '3', '4']);
  });

  it('starts the clock of a call when the call starts, not while it waits', async () => {
    const held = new HeldLlm();
    const port = new LimitedLlm(held, 60);
    const late = ['1', '2'].map((p) => port.complete(req(p)).catch((e: unknown) => e));
    const third = port.complete(req('3'));
    for (const error of await Promise.all(late)) expect(error).toBeInstanceOf(TurnTimeoutError);
    await tick();
    held.end('3');
    expect((await third).text).toBe('3');
  });

  it('never makes a queued call whose deadline passed while the process was busy', async () => {
    const held = new HeldLlm();
    const port = new LimitedLlm(held);
    const first = ['1', '2'].map((p) => port.complete(req(p)));
    await tick();
    const late = runWithDeadline((signal) => port.complete(req('3'), signal), 10).catch((e: unknown) => e);
    held.end('1');
    const busy = performance.now();
    while (performance.now() - busy < 40);
    expect(await late).toBeInstanceOf(TurnTimeoutError);
    held.end('2');
    await Promise.all(first);
    await tick();
    expect(held.started).toEqual(['1', '2']);
    const next = port.complete(req('4'));
    await tick();
    held.end('4');
    expect((await next).text).toBe('4');
  });

  it('counts a call the provider has not let go of', async () => {
    const held = new HeldLlm(true);
    const port = new LimitedLlm(held, 20);
    await Promise.all(['1', '2'].map((p) => port.complete(req(p)).catch(() => {})));
    const third = port.complete(req('3'));
    await tick();
    expect(held.started).toEqual(['1', '2']);
    held.end('1');
    await tick();
    expect(held.started).toEqual(['1', '2', '3']);
    held.end('3');
    await third;
  });

  it('never makes a call that was stopped while it waited', async () => {
    const held = new HeldLlm();
    const port = new LimitedLlm(held);
    const stop = new AbortController();
    void port.complete(req('1')); void port.complete(req('2'));
    void port.complete(req('stopped'), stop.signal);
    void port.complete(req('4'));
    await tick();
    stop.abort();
    held.end('1');
    await tick();
    expect(held.started).toEqual(['1', '2', '4']);
  });
});
