import { completeAsStream, type CompletionChunk, type CompletionRequest, type CompletionResult, type LlmPort } from '../llm/port.js';
import { runWithDeadline } from '../protocol/limits.js';

/** Providers limit parallel requests, so everything shares two places. */
export const MAX_CALLS_IN_FLIGHT = 2;
/** From the moment a call is really made, retries of the provider included. */
export const CALL_DEADLINE_MS = 120_000;

/**
 * An LlmPort that lets at most `MAX_CALLS_IN_FLIGHT` calls through at once; later
 * ones wait in the order they came, and one whose `signal` fires while it waits is
 * never made. A late call fails with TurnTimeoutError, which the engine treats as
 * its own deadline, but keeps its place until the provider lets go of it: until
 * then it is still in flight.
 */
export class LimitedLlm implements LlmPort {
  private inFlight = 0;
  private readonly waiting: { start: () => void; signal: AbortSignal | undefined }[] = [];
  private readonly port: LlmPort;
  private readonly deadlineMs: number;

  constructor(port: LlmPort, deadlineMs: number = CALL_DEADLINE_MS) {
    this.port = port;
    this.deadlineMs = deadlineMs;
  }

  async complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult> {
    const queued = this.inFlight >= MAX_CALLS_IN_FLIGHT;
    await new Promise<void>((start) => {
      this.waiting.push({ start, signal });
      this.next();
    });
    // The caller's deadline may have passed while the process was busy; let its timer fire before anything is paid for.
    if (queued) await new Promise((r) => setTimeout(r));
    let call: Promise<CompletionResult> | undefined;
    try {
      return await runWithDeadline((cut) => (call = this.port.complete(req, cut)), this.deadlineMs, signal);
    } finally {
      void Promise.resolve(call).catch(() => {}).finally(() => {
        this.inFlight--;
        this.next();
      });
    }
  }

  stream(req: CompletionRequest, signal?: AbortSignal): AsyncIterable<CompletionChunk> {
    return completeAsStream(this, req, signal);
  }

  private next(): void {
    while (this.inFlight < MAX_CALLS_IN_FLIGHT) {
      const first = this.waiting.shift();
      if (!first) return;
      if (first.signal?.aborted) continue;
      this.inFlight++;
      first.start();
    }
  }
}
