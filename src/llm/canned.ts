import type { RoleKey } from '../events/enums.js';
import type { CompletionRequest, CompletionResult, LlmPort } from './port.js';

export interface CannedResponse {
  text: string;
  usage?: { input_tokens: number; output_tokens: number; cost?: number | null };
  /** Milliseconds to wait before resolving. Lets a test drive the engine's
   *  turn_timeout_ms without a real slow model. */
  delayMs?: number;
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
    const responses = this.script[req.role] ?? [];
    const cursor = this.cursors.get(req.role) ?? 0;
    const response = responses[cursor];
    if (response === undefined) {
      throw new CannedExhaustedError(req.role);
    }
    this.cursors.set(req.role, cursor + 1);

    if (response.delayMs && response.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, response.delayMs));
    }

    return {
      text: response.text,
      usage: response.usage ?? { input_tokens: 0, output_tokens: 0 },
    };
  }
}
