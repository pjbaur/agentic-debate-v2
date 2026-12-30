import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import type {
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Models,
  TextContent,
} from '@earendil-works/pi-ai';
import { CONFIG_DEFAULTS } from '../config/defaults.js';
import { anthropicSignIn, type SignIn } from './anthropicSignIn.js';
import type { CompletionChunk, CompletionRequest, CompletionResult, LlmPort } from './port.js';

/** Split a "provider/model" identifier. Provider defaults to zai when absent. */
export function parseModelId(model: string): { provider: string; modelId: string } {
  const slash = model.indexOf('/');
  if (slash === -1) {
    return { provider: 'zai', modelId: model };
  }
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}

// The installed @earendil-works/pi-ai (1.10.0) has no free-standing
// `completeSimple`/`getModel` functions — those are methods on a `Models`
// collection built by `builtinModels()` (from the `providers/all` subpath).
// The injectable deps below keep the same *call shape* the reference used
// (a completion function and a model resolver), just sourced from bound
// methods of a lazily-constructed default `Models` instance instead of
// top-level exports.
type CompleteFn = Models['completeSimple'];
type StreamFn = Models['streamSimple'];
type ModelResolver = Models['getModel'];

// pi-ai retries nothing by default, so one rate-limit reply (429) would fail a
// whole debate. Five retries wait about 15 s in all, inside the turn deadline.
const CALL_OPTIONS = { maxRetries: 5 };

/** What support needs to look into a failed call, and pi-ai leaves out of its error. */
interface CallTrace {
  requestId?: string;
  /** The category of a refusal, or 'none given'. */
  refusal?: string;
}

/** Fills `trace` while a call to Anthropic runs, and asks for no summary of the thinking, which nobody here reads. */
const anthropicHooks = (trace: CallTrace) => ({
  onPayload: (payload: unknown): unknown => {
    const { thinking } = payload as { thinking?: { type: string } };
    return thinking && thinking.type !== 'disabled' ? { ...(payload as object), thinking: { ...thinking, display: 'omitted' } } : undefined;
  },
  onResponse: ({ headers }: { headers: Record<string, string> }): void => { trace.requestId = headers['request-id']; },
  onProviderStreamEvent: (event: unknown): void => {
    const { delta } = event as { delta?: { stop_reason?: string; stop_details?: { category?: string | null } | null } };
    if (delta?.stop_reason === 'refusal') trace.refusal = delta.stop_details?.category ?? 'none given';
  },
});

const traceText = ({ requestId, refusal }: CallTrace): string => {
  const parts = [...(refusal ? [`refusal category: ${refusal}`] : []), ...(requestId ? [`request: ${requestId}`] : [])];
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
};

export interface PiLlmDeps {
  completeFn?: CompleteFn;
  streamFn?: StreamFn;
  modelResolver?: ModelResolver;
  /** The `ant` sign-in, asked for when a call to Anthropic has nothing else to go by. */
  signIn?: () => Promise<SignIn | null>;
}

let defaultModels: Models | undefined;

/** Lazily built so importing this module (and unit tests that inject both
 *  deps) never pays for constructing every built-in provider. */
function getDefaultModels(): Models {
  defaultModels ??= builtinModels();
  return defaultModels;
}

/** The `ant` sign-in for a call to Anthropic. What the environment holds comes first, as in pi-ai. */
const defaultSignIn = async (): Promise<SignIn | null> =>
  (await getDefaultModels().checkAuth('anthropic')) ? null : anthropicSignIn();

/** Why `model` cannot be called from here, in a plain sentence, or null. Makes no call to a model. */
export async function modelProblem(model: string = CONFIG_DEFAULTS.model.debater_a): Promise<string | null> {
  const { provider, modelId } = parseModelId(model);
  const models = getDefaultModels();
  if (!models.getModel(provider, modelId)) return `There is no model called ${provider}/${modelId}.`;
  if (await models.checkAuth(provider)) return null;
  if (provider === 'anthropic') {
    try {
      if (await anthropicSignIn()) return null;
    } catch (error) {
      return `${provider}/${modelId} cannot be called. ${(error as Error).message}`;
    }
    return `${provider}/${modelId} needs a sign-in: run \`ant auth login\`, or set ANTHROPIC_API_KEY in the environment.`;
  }
  // pi-ai does not list the variables a provider reads, so note what it asks for.
  const names: string[] = [];
  const ctx = { env: async (name: string) => void names.push(name), fileExists: async () => false };
  await models.getProvider(provider)?.auth.apiKey?.resolve({ ctx, signal: new AbortController().signal });
  return names.length > 0
    ? `${provider}/${modelId} needs a key: set ${names.join(' or ')} in the environment.`
    : `${provider}/${modelId} needs a sign-in that is not set up here.`;
}

/**
 * A real LlmPort backed by a raw pi-ai completion — no agent session, no tools.
 * The completion function and model resolver are injectable so the text/usage
 * mapping is unit-testable without a network call; the defaults are bound
 * methods of the real pi-ai `builtinModels()` collection, used by `npm run
 * smoke`. pi-ai reports a computed cost (`usage.cost.total`, USD); this adapter
 * surfaces it on the result so the engine can carry it into the persisted usage.
 */
export class PiLlm implements LlmPort {
  private readonly completeFn: CompleteFn;
  private readonly streamFn: StreamFn;
  private readonly modelResolver: ModelResolver;
  private readonly signIn: () => Promise<SignIn | null>;

  constructor(deps: PiLlmDeps = {}) {
    // Build the default collection at most once, and only when a dep is missing
    // — injecting all three (as unit tests do) still constructs nothing.
    const models = deps.completeFn && deps.streamFn && deps.modelResolver ? undefined : getDefaultModels();
    this.completeFn = deps.completeFn ?? models!.completeSimple.bind(models);
    this.streamFn = deps.streamFn ?? models!.streamSimple.bind(models);
    this.modelResolver = deps.modelResolver ?? models!.getModel.bind(models);
    this.signIn = deps.signIn ?? defaultSignIn;
  }

  async complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult> {
    const { model, context } = this.resolve(req);
    const trace: CallTrace = {};
    const message = await this.completeFn(model, context, await this.options(req, trace, signal));
    return this.mapResult(message, trace);
  }

  /**
   * Live-token variant of {@link complete} (Phase 10a). Translates the pi-ai
   * stream protocol into the provider-agnostic {@link CompletionChunk} union:
   * each `text_delta` is a `delta` chunk, the terminal `done` is a `done` chunk
   * mapped identically to {@link complete} (shared {@link mapResult}), and an
   * `error` event throws (mirroring `complete`'s throw contract). Non-text
   * content (thinking/tool deltas) is ignored — the batch path discards it too.
   */
  async *stream(req: CompletionRequest, signal?: AbortSignal): AsyncIterable<CompletionChunk> {
    const { model, context } = this.resolve(req);
    const trace: CallTrace = {};
    const events = this.streamFn(model, context, await this.options(req, trace, signal));
    for await (const event of events) {
      if (event.type === 'text_delta') {
        yield { type: 'delta', text: event.delta };
      } else if (event.type === 'done') {
        yield { type: 'done', result: this.mapResult(event.message, trace) };
      } else if (event.type === 'error') {
        throw new Error(streamErrorMessage(event) + traceText(trace));
      }
    }
  }

  private async options(req: CompletionRequest, trace: CallTrace, signal?: AbortSignal) {
    const anthropic = parseModelId(req.model).provider === 'anthropic' ? { ...anthropicHooks(trace), ...(await this.signIn()) } : {};
    return { ...CALL_OPTIONS, signal, ...(req.reasoning ? { reasoning: req.reasoning } : {}), ...anthropic };
  }

  /** Resolve the model + build the single-turn pi-ai Context for a request. */
  private resolve(req: CompletionRequest): { model: NonNullable<ReturnType<ModelResolver>>; context: Context } {
    const { provider, modelId } = parseModelId(req.model);
    const model = this.modelResolver(provider, modelId);
    if (!model) {
      throw new Error(`Unknown model: ${provider}/${modelId}`);
    }
    const context: Context = {
      systemPrompt: req.system,
      messages: [{ role: 'user', content: req.prompt, timestamp: Date.now() }],
    };
    return { model, context };
  }

  /**
   * Map a pi-ai AssistantMessage to a CompletionResult. Shared by {@link complete}
   * and {@link stream} so the streamed `done` result cannot drift from the batch
   * result: text = the joined `text` content blocks; usage tokens + the provider-
   * computed cost (Phase 2) are surfaced verbatim. Throws on an `error` or
   * `aborted` stop reason; a `length` stop sets `truncated`.
   */
  private mapResult(message: AssistantMessage, trace: CallTrace): CompletionResult {
    // The batch path returns a failed call as a message, not a throw; surface it
    // so partial or empty text is never taken for the model's reply.
    if (message.stopReason === 'error' || message.stopReason === 'aborted') {
      throw new Error(`pi-ai completion error: ${message.errorMessage || message.stopReason}${traceText(trace)}`);
    }
    const text = message.content
      .filter((block): block is TextContent => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    return {
      text,
      usage: {
        input_tokens: message.usage.input,
        output_tokens: message.usage.output,
        cost: message.usage.cost.total,
      },
      ...(message.stopReason === 'length' ? { truncated: true as const } : {}),
    };
  }
}

/** Build a readable message from a pi-ai stream `error` event's partial message. */
function streamErrorMessage(event: Extract<AssistantMessageEvent, { type: 'error' }>): string {
  const partial = event.error;
  const detail =
    typeof partial.errorMessage === 'string' && partial.errorMessage.length > 0
      ? partial.errorMessage
      : `stream ${event.reason}`;
  return `pi-ai stream error: ${detail}`;
}
