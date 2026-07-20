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

/**
 * The result of a completion. Token counts plus an optional cost. `cost` is the
 * USD total the provider already computed (pi-ai's `usage.cost.total`); it is
 * optional here so fixture ports (CannedLlm) and any unpriced model can omit it,
 * and the engine normalizes the omission to an explicit `null` at the event
 * boundary. Reverses the prior "no cost anywhere in core" convention (Phase 2).
 */
export interface CompletionResult {
  text: string;
  usage: { input_tokens: number; output_tokens: number; cost?: number | null };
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
