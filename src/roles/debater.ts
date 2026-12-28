import type { DebaterRoleKey } from '../events/enums.js';
import type { PersonaSnapshot } from '../events/types.js';
import type { CompletionRequest } from '../llm/port.js';

/** Why the previous attempt at this turn was rejected. Numbers and a kind only:
 *  there is deliberately no field that could carry the rejected text (SPEC §5). */
export type RetryReason =
  | { kind: 'empty' }
  | { kind: 'too_long'; length: number; limit: number }
  | { kind: 'cut_off'; limit: number }
  /** One of the length reasons, known only from the stream after a resume. */
  | { kind: 'over_limit'; limit: number; words: number | null }
  | { kind: 'too_slow'; timeoutMs: number }
  | { kind: 'too_many_words'; words: number; limit: number }
  | { kind: 'no_stance' }
  | { kind: 'wrong_word_count'; words: number; wanted: number };

export function retryNote(reason: RetryReason): string {
  const lead = 'Your previous attempt was not accepted: ';
  switch (reason.kind) {
    case 'empty':
      return `${lead}it was empty. Reply with your turn as plain text.`;
    case 'too_long':
      return `${lead}it was ${reason.length} characters long and the limit is ${reason.limit}. Reply with a shorter turn.`;
    case 'cut_off':
      return `${lead}it was cut off before it finished. The limit is ${reason.limit} characters. Reply with a shorter, complete turn.`;
    case 'over_limit':
      return `${lead}it was too long. The limit is ${reason.limit} characters${reason.words === null ? '' : ` and ${reason.words} words`}. Reply with a shorter, complete turn.`;
    case 'too_slow':
      return `${lead}it was too slow (the time limit is ${reason.timeoutMs} ms). Reply more briefly.`;
    case 'too_many_words':
      return `${lead}it was ${reason.words} words long and the limit is ${reason.limit}. Reply with a shorter turn.`;
    case 'no_stance':
      return `${lead}its first line was not exactly one of the three words STAND, NARROW or WITHDRAW, followed by your reply on a new line.`;
    case 'wrong_word_count':
      return `${lead}it had ${reason.words} words. Write exactly ${reason.wanted} words and nothing else.`;
  }
}

export interface DebaterTurnParams {
  /** Set on attempts 2 and later; absent leaves the request byte-identical. */
  retryReason?: RetryReason | null;
  persona: PersonaSnapshot;
  roleKey: DebaterRoleKey;
  topic: string;
  /** The visible transcript (accepted turns only); empty for the first turn. */
  transcript: string;
  model: string;
  /** Optional per-genre hint (Phase 6 `genre_hints_enabled`). Appended to the
   *  system message only when it is a non-empty string; absent/null leaves the
   *  request byte-identical to the pre-flag run. */
  genreHints?: string | null;
  /** Optional strict-core-text instruction (Phase 7 `strict_core_text_only`). */
  strictCoreText?: string | null;
  /** Optional modern-context instruction (Phase 7 `apply_modern_context`). */
  modernContext?: string | null;
  /** Optional persona-memory digest of THIS debater's own prior debates (Phase C
   *  `persona_memory_enabled`). Appended to the system prompt only when it is a
   *  non-empty string; absent/null leaves the request byte-identical to the
   *  pre-flag run. Rides the system prompt — never the transcript/judge context. */
  personaMemory?: string | null;
}

/**
 * Build the completion request for one debater turn. Pure: it neither calls the
 * port nor touches the store. The persona's prompt is the system message; the
 * user prompt carries the topic and the transcript so far. Debaters receive the
 * full accepted transcript as context, which is what the design's "no sessions"
 * decision replaces the predecessor's session state with.
 */
export function buildDebaterRequest(params: DebaterTurnParams): CompletionRequest {
  const { persona, roleKey, topic, transcript, model, genreHints, strictCoreText, modernContext, personaMemory, retryReason } = params;
  const opening = transcript.length === 0;
  const prompt = [
    `The debate topic is: ${topic}`,
    opening
      ? 'You speak first. Open the debate with your position.'
      : `The debate so far:\n\n${transcript}\n\nRespond with your next turn.`,
    'Speak in your own voice. Do not narrate stage directions or label your own name.',
    ...(retryReason ? [retryNote(retryReason)] : []),
  ].join('\n\n');
  return {
    role: roleKey,
    model,
    system: composeSystem(persona.prompt, [genreHints, strictCoreText, modernContext, personaMemory]),
    prompt,
  };
}

/**
 * Append zero or more extension bodies to a system prompt, separated by blank
 * lines. The single composer the debater and judge builders share so every
 * prompt-extension flag (genre hints, strict core text, modern context) is
 * applied in one defined order. A part that is null/undefined/empty/whitespace
 * is dropped, so "every flag off" returns the base unchanged — the
 * byte-identical-when-off contract the runtime-effect tests pin.
 */
export function composeSystem(base: string, parts: Array<string | null | undefined>): string {
  const extras = parts
    .map((p) => p?.trim())
    .filter((p): p is string => typeof p === 'string' && p.length > 0);
  return extras.length === 0 ? base : `${base}\n\n${extras.join('\n\n')}`;
}

/**
 * Append the genre hint to a system prompt. Thin wrapper over `composeSystem`
 * kept for the single-extension case (judge.ts imports it). Behavior is
 * unchanged: a non-empty hint is separated by a blank line; any other value
 * returns the base unchanged.
 */
export function withHint(system: string, genreHints: string | null | undefined): string {
  return composeSystem(system, [genreHints]);
}

/**
 * The strict-core-text instruction body (Phase 7 `strict_core_text_only`).
 * Audience-neutral: it tells debaters how to argue and the judge how to weigh
 * it, so the same body is appended to all three system prompts — the same
 * single-authoring choice the genre hint makes.
 */
export const STRICT_CORE_TEXT_INSTRUCTION = [
  'STRICT CORE TEXT MODE is on: every claim must be grounded strictly in the speaker’s own core source material and established doctrine — no assertion that cannot be traced to that core text.',
  'Debaters: do not invent support; if a point exceeds your core text, say so explicitly rather than reaching past it. Test your opponent’s claims against their core text instead of importing outside authority.',
  'Judge: weigh framework_integrity partly on whether each side stayed within its core text versus reaching past it.',
].join('\n');

/**
 * The modern-context instruction body (Phase 7 `apply_modern_context`).
 * Audience-neutral, applied to all three system prompts like the bodies above.
 */
export const MODERN_CONTEXT_INSTRUCTION = [
  'MODERN CONTEXT MODE is on: arguments should be translated into a present-day frame so a contemporary reader finds them legible and relevant — map historical or technical concepts to modern analogues and show why the argument matters now.',
  'Debaters: keep your own voice and doctrine intact; reframe the application, not the substance.',
  'Judge: credit effective translation to a modern context as part of impact.',
].join('\n');

/** Marker substrings the runtime-effect tests assert presence/absence of. */
export const STRICT_CORE_TEXT_MARKER = 'STRICT CORE TEXT MODE';
export const MODERN_CONTEXT_MARKER = 'MODERN CONTEXT MODE';

/**
 * Resolve the two Phase 7 prompt-flag instruction bodies from the config flags.
 * Pure: the instruction is a constant of each flag (on → the fixed body, off →
 * `null`). Takes a structural slice of `ConfigSnapshot` (not the whole type) so
 * the role layer does not import config. The engine calls this with `config`;
 * resume re-applies the flags for free because they ride `debate_started.config`.
 */
export function resolvePromptFlags(config: {
  strict_core_text_only?: boolean;
  apply_modern_context?: boolean;
}): { strictCoreText: string | null; modernContext: string | null } {
  return {
    strictCoreText: config.strict_core_text_only ? STRICT_CORE_TEXT_INSTRUCTION : null,
    modernContext: config.apply_modern_context ? MODERN_CONTEXT_INSTRUCTION : null,
  };
}
