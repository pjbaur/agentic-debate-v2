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
 * One chunk of a streaming completion (Phase 10a). `delta` chunks carry partial
 * text in arrival order; the stream terminates with exactly one `done` chunk
 * whose `result` is shape-identical to {@link CompletionResult} — so a caller
 * records the same event-sourced result whether it consumed the batch
 * {@link LlmPort.complete} path or the streaming {@link LlmPort.stream} path.
 * This is the provider-agnostic streaming protocol: the seam must not leak the
 * underlying provider's event shape (pi-ai's `AssistantMessageEvent`), so only
 * text deltas + a terminal result are exposed — thinking/tool deltas stay
 * provider-internal, exactly as the batch path discards non-text content.
 */
export type CompletionChunk =
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'done'; readonly result: CompletionResult };

/**
 * The seam every role calls through. Two implementations exist: CannedLlm
 * (fixtures, for tests — the whole engine runs against it with zero spend) and,
 * in Part 3, PiLlm (a real pi-ai completion). Because this is the only surface
 * the engine depends on, "no agent sessions" is the only path, not a preference.
 *
 * `stream` (Phase 10a) is a live-token variant of `complete`: it yields zero or
 * more `delta` chunks then one terminal `done` chunk. It is **additive** — the
 * engine and the canned tests still call `complete`; `stream` is the streaming
 * primitive a later phase wires to a live feed. Ports without a real streaming
 * transport fall back via {@link completeAsStream}.
 */
export interface LlmPort {
  complete(req: CompletionRequest): Promise<CompletionResult>;
  stream(req: CompletionRequest): AsyncIterable<CompletionChunk>;
}

/**
 * Adapt the batch {@link LlmPort.complete} path into a streaming iterable: a
 * single terminal `done` chunk with no deltas. Ports that lack a real streaming
 * transport (and test doubles that only exercise the batch path) delegate here so
 * `stream` exists uniformly on every {@link LlmPort} without bespoke code. The
 * helper awaits `complete`, so any throw (or delegation) propagates exactly as it
 * would on the batch path.
 */
export async function* completeAsStream(
  port: LlmPort,
  req: CompletionRequest,
): AsyncIterable<CompletionChunk> {
  const result = await port.complete(req);
  yield { type: 'done', result };
}
