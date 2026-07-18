import type { RejectionReasonCode } from '../events/enums.js';

/**
 * Thrown by runWithDeadline when a turn's LLM call exceeds turn_timeout_ms. The
 * engine catches this specific type and maps it to rejection_reason_code
 * 'timeout' — never a substring match on an error message, which is the
 * predecessor bug this typing prevents.
 */
export class TurnTimeoutError extends Error {
  public readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Turn exceeded turn_timeout_ms=${timeoutMs}`);
    this.name = 'TurnTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Race `work` against a deadline. If the deadline wins, reject with
 * TurnTimeoutError; the underlying call is not cancellable (we simply abandon
 * its result), which matches the design's Promise.race approach. The timer is
 * always cleared so a resolved race never leaves a dangling timeout.
 */
export function runWithDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TurnTimeoutError(timeoutMs)), timeoutMs);
  });
  return Promise.race([work, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Classify a completed turn by its text. Empty (or whitespace-only) output and
 * over-length output are the two mechanical rejections the engine detects after
 * a call returns; timeout is detected separately, before a result exists.
 */
export function classifyTurn(
  text: string,
  maxTurnLength: number,
): { accepted: true } | { accepted: false; code: RejectionReasonCode } {
  if (text.trim().length === 0) {
    return { accepted: false, code: 'empty_output' };
  }
  if (text.length > maxTurnLength) {
    return { accepted: false, code: 'length_exceeded' };
  }
  return { accepted: true };
}
