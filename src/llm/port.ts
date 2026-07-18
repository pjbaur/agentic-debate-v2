import type { RoleKey } from '../events/enums.js';

/**
 * One LLM completion. The engine builds this and hands it to a port; it never
 * touches a provider SDK directly. `model` is a "provider/model" identifier.
 * There is no timeout field: the deadline is the engine's concern, enforced by
 * racing the returned promise, not the port's.
 */
export interface CompletionRequest {
  role: RoleKey;
  model: string;
  system: string;
  prompt: string;
}

/** The result of a completion. Token counts only — no cost anywhere in core. */
export interface CompletionResult {
  text: string;
  usage: { input_tokens: number; output_tokens: number };
}

/**
 * The seam every role calls through. Two implementations exist: CannedLlm
 * (fixtures, for tests — the whole engine runs against it with zero spend) and,
 * in Part 3, PiLlm (a real pi-ai completion). Because this is the only surface
 * the engine depends on, "no agent sessions" is the only path, not a preference.
 */
export interface LlmPort {
  complete(req: CompletionRequest): Promise<CompletionResult>;
}
