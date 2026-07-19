import { describe, it, expect } from 'vitest';
import { runWithDeadline, classifyTurn, TurnTimeoutError } from '@/protocol/limits.js';

describe('runWithDeadline', () => {
  it('returns the value when the work settles in time', async () => {
    const value = await runWithDeadline(Promise.resolve('done'), 1000);
    expect(value).toBe('done');
  });

  it('rejects with TurnTimeoutError when the work is too slow', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 50));
    await expect(runWithDeadline(slow, 10)).rejects.toBeInstanceOf(TurnTimeoutError);
  });

  it('carries the timeout value on the error', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 50));
    try {
      await runWithDeadline(slow, 10);
      throw new Error('expected a timeout');
    } catch (error) {
      expect(error).toBeInstanceOf(TurnTimeoutError);
      expect((error as TurnTimeoutError).timeoutMs).toBe(10);
    }
  });

  it('propagates a rejection from the work unchanged', async () => {
    const failing = Promise.reject(new Error('boom'));
    await expect(runWithDeadline(failing, 1000)).rejects.toThrow('boom');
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
