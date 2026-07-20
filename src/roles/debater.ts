import type { DebaterRoleKey } from '../events/enums.js';
import type { PersonaSnapshot } from '../events/types.js';
import type { CompletionRequest } from '../llm/port.js';

export interface DebaterTurnParams {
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
}

/**
 * Build the completion request for one debater turn. Pure: it neither calls the
 * port nor touches the store. The persona's prompt is the system message; the
 * user prompt carries the topic and the transcript so far. Debaters receive the
 * full accepted transcript as context, which is what the design's "no sessions"
 * decision replaces the predecessor's session state with.
 */
export function buildDebaterRequest(params: DebaterTurnParams): CompletionRequest {
  const { persona, roleKey, topic, transcript, model, genreHints } = params;
  const opening = transcript.length === 0;
  const prompt = [
    `The debate topic is: ${topic}`,
    opening
      ? 'You speak first. Open the debate with your position.'
      : `The debate so far:\n\n${transcript}\n\nRespond with your next turn.`,
    'Speak in your own voice. Do not narrate stage directions or label your own name.',
  ].join('\n\n');
  return { role: roleKey, model, system: withHint(persona.prompt, genreHints), prompt };
}

/**
 * Append the genre hint to a system prompt. Centralized so the debater and judge
 * builders stay in lockstep: a non-empty hint is separated by a blank line; any
 * other value (null/undefined/empty) returns the base unchanged — the
 * byte-identical-when-off contract the runtime-effect test pins.
 */
export function withHint(system: string, genreHints: string | null | undefined): string {
  const hint = genreHints?.trim();
  return hint ? `${system}\n\n${hint}` : system;
}
