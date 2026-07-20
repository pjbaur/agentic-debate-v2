import { Value } from '@sinclair/typebox/value';
import type { JudgeErrorKind } from '../events/enums.js';
import { RfdSchema } from '../events/schemas/common.js';
import type { Rfd } from '../events/types.js';
import type { CompletionRequest } from '../llm/port.js';
import { composeSystem } from './debater.js';

export interface JudgeParams {
  /** The judge system prompt (prompts/philosophy/judge.md body). */
  judgeSystem: string;
  topic: string;
  transcript: string;
  /** Persona display names, so the judge can map them to the role keys it must emit. */
  debaterNames: { debater_a: string; debater_b: string };
  model: string;
  /** Optional per-genre hint (Phase 6 `genre_hints_enabled`); appended to the
   *  system message only when a non-empty string. */
  genreHints?: string | null;
  /** Optional strict-core-text instruction (Phase 7 `strict_core_text_only`). */
  strictCoreText?: string | null;
  /** Optional modern-context instruction (Phase 7 `apply_modern_context`). */
  modernContext?: string | null;
}

export function buildJudgeRequest(params: JudgeParams): CompletionRequest {
  const { judgeSystem, topic, transcript, debaterNames, model, genreHints, strictCoreText, modernContext } = params;
  const prompt = [
    `Topic: ${topic}`,
    `In this transcript, "${debaterNames.debater_a}" is debater_a and "${debaterNames.debater_b}" is debater_b. Use those role keys in your JSON, not the names.`,
    `Transcript:\n\n${transcript}`,
    'Score each debater on three KPIs — clash, impact, framework_integrity — each an integer from 1 to 5.',
    'Respond with ONLY a JSON object, no prose and no code fence, of exactly this shape:',
    '{"debater_a":{"clash":N,"impact":N,"framework_integrity":N},"debater_b":{"clash":N,"impact":N,"framework_integrity":N},"rationale":"..."}',
  ].join('\n\n');
  return {
    role: 'judge',
    model,
    system: composeSystem(judgeSystem, [genreHints, strictCoreText, modernContext]),
    prompt,
  };
}

export type JudgeResult =
  | { ok: true; rfd: Rfd }
  | { ok: false; error_kind: JudgeErrorKind; error_message: string };

/**
 * Strip a single surrounding Markdown code fence, if present. Models commonly
 * wrap JSON in ```json ... ```; genuine prose still fails JSON.parse below and
 * becomes a parse_error.
 */
function stripFence(text: string): string {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\n([\s\S]*?)\n```$/.exec(trimmed);
  return fence?.[1] ?? trimmed;
}

/**
 * Parse the judge's response into an RFD or a typed failure. The judge gets one
 * attempt; a parse failure or a schema-validation failure both surface as a
 * JudgeResult the engine turns into a judge_evaluation_failed event — never a
 * failed debate (design acceptance #11).
 */
export function parseJudgeResponse(text: string): JudgeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(text));
  } catch (error) {
    return { ok: false, error_kind: 'parse_error', error_message: (error as Error).message };
  }
  if (!Value.Check(RfdSchema, parsed)) {
    const first = [...Value.Errors(RfdSchema, parsed)][0];
    const message = first ? `${first.path || '/'} ${first.message}` : 'RFD failed schema validation';
    return { ok: false, error_kind: 'validation_error', error_message: message };
  }
  return { ok: true, rfd: parsed as Rfd };
}
