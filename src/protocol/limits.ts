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

/** Thrown out of a call, or before one, when the caller's `signal` stops the run. */
export class DebateStoppedError extends Error {
  constructor() {
    super('the debate was stopped by its caller');
    this.name = 'DebateStoppedError';
  }
}

/**
 * Run one call against a deadline. If the deadline wins, reject with
 * TurnTimeoutError; if `stop` fires, with DebateStoppedError, and an already
 * fired one means the call is never started. Both abort the signal the call was
 * given, because a call nobody waits for may still be billed. A port that ignores
 * the signal is simply abandoned. A result is refused when either came first, also
 * when a blocked event loop kept the timer from firing.
 */
export async function runWithDeadline<T>(
  start: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  stop?: AbortSignal,
): Promise<T> {
  if (stop?.aborted) throw new DebateStoppedError();
  const controller = new AbortController();
  const started = performance.now();
  let cutBy: Error | undefined;
  let reject!: (error: Error) => void;
  const cut = new Promise<never>((_resolve, no) => { reject = no; });
  // Reject first: the race must end with this error, not with the call's own
  // reaction to being aborted.
  const end = (error: Error): void => {
    cutBy ??= error;
    reject(cutBy);
    controller.abort(cutBy);
  };
  const onDeadline = (): void => end(new TurnTimeoutError(timeoutMs));
  const onStop = (): void => end(new DebateStoppedError());
  const timer = setTimeout(onDeadline, timeoutMs);
  stop?.addEventListener('abort', onStop, { once: true });
  // Async, so that a synchronous throw is a rejection too, and takes part in the race.
  const call = async (): Promise<T> => {
    const value = await start(controller.signal);
    if (performance.now() - started > timeoutMs) onDeadline();
    return value;
  };
  try {
    // `cut` stands first: if both have settled by now, it wins.
    const value = await Promise.race([cut, call()]);
    if (cutBy) throw cutBy;
    return value;
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener('abort', onStop);
  }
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
