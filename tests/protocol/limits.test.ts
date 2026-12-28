import { describe, it, expect } from 'vitest';
import { classifyTurn, DebateStoppedError, runWithDeadline, TurnTimeoutError } from '@/protocol/limits.js';

describe('runWithDeadline', () => {
  it('returns the value when the work settles in time', async () => {
    const value = await runWithDeadline(() => Promise.resolve('done'), 1000);
    expect(value).toBe('done');
  });

  it('rejects with TurnTimeoutError when the work is too slow', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 50));
    await expect(runWithDeadline(() => slow, 10)).rejects.toBeInstanceOf(TurnTimeoutError);
  });

  it('carries the timeout value on the error', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 50));
    try {
      await runWithDeadline(() => slow, 10);
      throw new Error('expected a timeout');
    } catch (error) {
      expect(error).toBeInstanceOf(TurnTimeoutError);
      expect((error as TurnTimeoutError).timeoutMs).toBe(10);
    }
  });

  it('propagates a rejection from the work unchanged', async () => {
    const failing = Promise.reject(new Error('boom'));
    await expect(runWithDeadline(() => failing, 1000)).rejects.toThrow('boom');
  });

  /** Work that ends only by being aborted, as a real provider call does. */
  const hang = (seen: AbortSignal[]) => (signal: AbortSignal) => {
    seen.push(signal);
    return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted by provider'))));
  };

  it('aborts the call when the deadline wins, and still reports the timeout', async () => {
    const seen: AbortSignal[] = [];
    await expect(runWithDeadline(hang(seen), 10)).rejects.toBeInstanceOf(TurnTimeoutError);
    expect(seen[0]!.aborted).toBe(true);
  });

  it('aborts the call when the caller stops the run, and starts none after that', async () => {
    const seen: AbortSignal[] = [];
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 5);
    await expect(runWithDeadline(hang(seen), 5_000, stop.signal)).rejects.toBeInstanceOf(DebateStoppedError);
    expect(seen[0]!.aborted).toBe(true);
    await expect(runWithDeadline(hang(seen), 5_000, stop.signal)).rejects.toBeInstanceOf(DebateStoppedError);
    expect(seen).toHaveLength(1);
  });

  it('refuses a result that comes back from a call which stopped the run', async () => {
    const stop = new AbortController();
    const start = () => { stop.abort(); return Promise.resolve('late'); };
    await expect(runWithDeadline(start, 5_000, stop.signal)).rejects.toBeInstanceOf(DebateStoppedError);
  });

  it('leaves no unhandled rejection when the call stops the run and then throws', async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', note);
    try {
      const stop = new AbortController();
      const start = (): Promise<string> => { stop.abort(); throw new Error('sync'); };
      await expect(runWithDeadline(start, 5_000, stop.signal)).rejects.toBeInstanceOf(DebateStoppedError);
      await new Promise((r) => setTimeout(r, 5));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });

  it('passes on a synchronous throw', async () => {
    await expect(runWithDeadline(() => { throw new Error('sync'); }, 1_000)).rejects.toThrow('sync');
  });

  it('counts the time a blocked event loop took, so a late answer is a timeout', async () => {
    let given: AbortSignal | undefined;
    const start = (signal: AbortSignal) => {
      given = signal;
      const until = performance.now() + 30;
      while (performance.now() < until);
      return Promise.resolve('late');
    };
    await expect(runWithDeadline(start, 10)).rejects.toBeInstanceOf(TurnTimeoutError);
    expect(given!.aborted).toBe(true);
  });

  it('leaves the signal of a finished call alone', async () => {
    const stop = new AbortController();
    let given: AbortSignal | undefined;
    await runWithDeadline((signal) => { given = signal; return Promise.resolve(1); }, 5_000, stop.signal);
    stop.abort();
    expect(given!.aborted).toBe(false);
  });
});

describe('classifyTurn', () => {
  it('accepts non-empty text within the length limit', () => {
    expect(classifyTurn('a real turn', 100)).toEqual({ accepted: true });
  });

  it('rejects empty text as empty_output', () => {
    expect(classifyTurn('', 100)).toEqual({ accepted: false, code: 'empty_output' });
  });

  it('rejects whitespace-only text as empty_output', () => {
    expect(classifyTurn('   \n\t ', 100)).toEqual({ accepted: false, code: 'empty_output' });
  });

  it('rejects over-length text as length_exceeded', () => {
    expect(classifyTurn('x'.repeat(101), 100)).toEqual({ accepted: false, code: 'length_exceeded' });
  });

  it('accepts text exactly at the limit', () => {
    expect(classifyTurn('x'.repeat(100), 100)).toEqual({ accepted: true });
  });
});
