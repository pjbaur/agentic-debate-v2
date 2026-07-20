import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import type { Context, Models, TextContent } from '@earendil-works/pi-ai';
import type { CompletionRequest, CompletionResult, LlmPort } from './port.js';

/** Split a "provider/model" identifier. Provider defaults to zai when absent. */
export function parseModelId(model: string): { provider: string; modelId: string } {
  const slash = model.indexOf('/');
  if (slash === -1) {
    return { provider: 'zai', modelId: model };
  }
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}

// The installed @earendil-works/pi-ai (0.80.10) has no free-standing
// `completeSimple`/`getModel` functions — those are methods on a `Models`
// collection built by `builtinModels()` (from the `providers/all` subpath).
// The injectable deps below keep the same *call shape* the reference used
// (a completion function and a model resolver), just sourced from bound
// methods of a lazily-constructed default `Models` instance instead of
// top-level exports.
type CompleteFn = Models['completeSimple'];
type ModelResolver = Models['getModel'];

export interface PiLlmDeps {
  completeFn?: CompleteFn;
  modelResolver?: ModelResolver;
}

let defaultModels: Models | undefined;

/** Lazily built so importing this module (and unit tests that inject both
 *  deps) never pays for constructing every built-in provider. */
function getDefaultModels(): Models {
  defaultModels ??= builtinModels();
  return defaultModels;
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
  private readonly modelResolver: ModelResolver;

  constructor(deps: PiLlmDeps = {}) {
    // Build the default collection at most once, and only when a dep is missing
    // — injecting both (as unit tests do) still constructs nothing.
    const models = deps.completeFn && deps.modelResolver ? undefined : getDefaultModels();
    this.completeFn = deps.completeFn ?? models!.completeSimple.bind(models);
    this.modelResolver = deps.modelResolver ?? models!.getModel.bind(models);
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const { provider, modelId } = parseModelId(req.model);
    const model = this.modelResolver(provider, modelId);
    if (!model) {
      throw new Error(`Unknown model: ${provider}/${modelId}`);
    }
    const context: Context = {
      systemPrompt: req.system,
      messages: [{ role: 'user', content: req.prompt, timestamp: Date.now() }],
    };
    const message = await this.completeFn(model, context);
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
    };
  }
}
