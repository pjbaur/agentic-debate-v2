import type { RoleKey } from '../events/enums.js';
import type { CompletionChunk, CompletionRequest, CompletionResult, LlmPort } from './port.js';

export interface CannedResponse {
  text: string;
  usage?: { input_tokens: number; output_tokens: number; cost?: number | null };
  /** Milliseconds to wait before resolving. Lets a test drive the engine's
   *  turn_timeout_ms without a real slow model. */
  delayMs?: number;
  /** Optional ordered text fragments for the streaming path (Phase 10a). When
   *  present, `stream()` emits each as a `delta` chunk in order and the streamed
   *  result text is `chunks.join('')`; when absent, `stream()` emits the whole
   *  `text` as a single delta. `complete()` ignores this — the batch path is
   *  byte-identical whether or not it is set (a test wanting batch and stream to
   *  agree sets `text` to `chunks.join('')`). */
  chunks?: string[];
  /** Report the reply as cut off by the provider's output limit. */
  truncated?: true;
}

export type CannedScript = Partial<Record<RoleKey, CannedResponse[]>>;

export class CannedExhaustedError extends Error {
  public readonly role: RoleKey;
  constructor(role: RoleKey) {
    super(`CannedLlm has no more scripted responses for role '${role}'`);
    this.name = 'CannedExhaustedError';
    this.role = role;
  }
}

/**
 * A fixture-driven LlmPort. Each role has an ordered list of responses and a
 * private cursor; each complete() returns the next one. Running past the end,
 * or calling an unscripted role, throws CannedExhaustedError — a test that
 * under-specifies its script fails loudly rather than hanging or inventing
 * output.
 */
export class CannedLlm implements LlmPort {
  private readonly script: CannedScript;
  private readonly cursors = new Map<RoleKey, number>();
  /** Every request received, in order — for test assertions. */
  public readonly calls: CompletionRequest[] = [];

  constructor(script: CannedScript) {
    this.script = script;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const response = this.take(req);
    await this.awaitDelay(response);
    return {
      text: response.text,
      usage: response.usage ?? { input_tokens: 0, output_tokens: 0 },
      ...(response.truncated ? { truncated: true as const } : {}),
    };
  }

  /**
   * Live-token variant of {@link complete} (Phase 10a). Emits the scripted text
   * as ordered `delta` chunks (the `chunks` fragments, or the whole `text` as
   * one delta when no fragments are scripted) then a terminal `done` chunk
   * equivalent to what {@link complete} returns for the same response — same
   * cursor advance, same delay, same usage (incl. cost). The batch path is
   * unaffected: `complete` never reads `chunks`.
   */
  async *stream(req: CompletionRequest): AsyncIterable<CompletionChunk> {
    this.calls.push(req);
    const response = this.take(req);
    await this.awaitDelay(response);
    const chunks = response.chunks;
    let text: string;
    if (chunks && chunks.length > 0) {
      for (const chunk of chunks) {
        if (chunk) {
          yield { type: 'delta', text: chunk };
        }
      }
      text = chunks.join('');
    } else {
      text = response.text;
      if (text) {
        yield { type: 'delta', text };
      }
    }
    yield {
      type: 'done',
      result: {
        text,
        usage: response.usage ?? { input_tokens: 0, output_tokens: 0 },
        ...(response.truncated ? { truncated: true as const } : {}),
      },
    };
  }

  /**
   * Advance the per-role cursor and return the next scripted response, or throw
   * `CannedExhaustedError` when the script is spent/unscripted. Shared by
   * {@link complete} and {@link stream} so the cursor advance is identical
   * across the two paths (a mix of stream + complete calls on one role proceeds
   * in scripted order).
   */
  private take(req: CompletionRequest): CannedResponse {
    const responses = this.script[req.role] ?? [];
    const cursor = this.cursors.get(req.role) ?? 0;
    const response = responses[cursor];
    if (response === undefined) {
      throw new CannedExhaustedError(req.role);
    }
    this.cursors.set(req.role, cursor + 1);
    return response;
  }

  /** Await the optional scripted delay so a test can drive turn_timeout_ms. */
  private async awaitDelay(response: CannedResponse): Promise<void> {
    if (response.delayMs && response.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, response.delayMs));
    }
  }
}
