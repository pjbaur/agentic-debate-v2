import { Value } from '@sinclair/typebox/value';
import type { JudgeErrorKind } from '../events/enums.js';
import { RfdSchema } from '../events/schemas/common.js';
import type { Kpis, Rfd } from '../events/types.js';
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
 * Fold a panel's successful judge RFDs into the single aggregate RFD carried by
 * `final_result_recorded` (Phase 9a). Pure: no store/llm. A single input is
 * returned EXACTLY (mean of one value rounded is itself; a join of one rationale
 * is the rationale) — so the `judge_count === 1` fast path and the panel path
 * agree, though the fast path never calls this. For >1: each KPI is the
 * arithmetic mean `Math.round`-ed to an integer and clamped to 1–5; the
 * rationale is each judge's rationale prefixed `Judge i:` and joined by a blank
 * line. This is the minimal deterministic aggregate; 9b may finalize mean-vs-
 * median / a synthesized rationale. No extra LLM call.
 */
export function aggregateRfd(rfds: Rfd[]): Rfd {
  if (rfds.length === 1) return rfds[0]!;
  const kpiKeys = ['clash', 'impact', 'framework_integrity'] as const;
  const mean = (key: (typeof kpiKeys)[number], side: 'debater_a' | 'debater_b'): number => {
    const sum = rfds.reduce((acc, r) => acc + r[side][key], 0);
    const rounded = Math.round(sum / rfds.length);
    return Math.min(5, Math.max(1, rounded));
  };
  const kpisFor = (side: 'debater_a' | 'debater_b'): Kpis => ({
    clash: mean('clash', side),
    impact: mean('impact', side),
    framework_integrity: mean('framework_integrity', side),
  });
  const rationale = rfds
    .map((r, i) => `Judge ${i + 1}: ${r.rationale}`)
    .join('\n\n');
  return { debater_a: kpisFor('debater_a'), debater_b: kpisFor('debater_b'), rationale };
}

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
