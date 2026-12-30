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
  /**
   * Let the model think before it answers, where it can. Left out: the provider decides.
   * The thinking costs tokens and time, and is never part of `text`.
   */
  reasoning?: 'low' | 'medium' | 'high';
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
  /** Set only when the provider cut the reply off at its output limit, so
   *  `text` is not a finished reply. */
  truncated?: true;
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
 *
 * `signal` aborts the call once nobody waits for it any more. It is an argument
 * and not a request field, so it can never reach a prompt or a snapshot. A port
 * may ignore it: the engine stops waiting either way.
 */
export interface LlmPort {
  complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult>;
  stream(req: CompletionRequest, signal?: AbortSignal): AsyncIterable<CompletionChunk>;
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
  signal?: AbortSignal,
): AsyncIterable<CompletionChunk> {
  const result = await port.complete(req, signal);
  yield { type: 'done', result };
}

/**
 * Consume a streaming completion to its terminal `done` chunk and return the
 * result — the stream→result dual of {@link completeAsStream}. The `done.result`
 * is authoritative (Phase 10a): it is the provider's joined text + usage, so a
 * caller that streams + collects records the same result as one that used the
 * batch {@link LlmPort.complete} path. Optional `onDelta` observes each non-empty
 * `delta` chunk's text in arrival order WITHOUT buffering — Phase 10b's engine
 * uses it as the hook to buffer accepted-turn deltas for the live feed (emitting
 * them only after classification), and ignores the buffer on rejection.
 *
 * Throws if the stream ends without a `done` chunk (a malformed transport). A
 * provider `error` is surfaced as a thrown Error by the port at the seam (per the
 * 10a contract), so it propagates from here exactly as it would from `complete`.
 */
export async function collectStream(
  chunks: AsyncIterable<CompletionChunk>,
  onDelta?: (text: string) => void,
): Promise<CompletionResult> {
  let result: CompletionResult | null = null;
  for await (const chunk of chunks) {
    if (chunk.type === 'delta') {
      if (chunk.text.length > 0) onDelta?.(chunk.text);
    } else {
      result = chunk.result;
    }
  }
  if (result === null) {
    throw new Error('collectStream: stream ended without a done chunk');
  }
  return result;
}
