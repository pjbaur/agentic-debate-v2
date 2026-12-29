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

const KPI_KEYS = ['clash', 'impact', 'framework_integrity'] as const;
type Side = 'debater_a' | 'debater_b';

/** One side's per-KPI score totals over the panel (integers). */
function kpiTotals(rfds: Rfd[], side: Side): Kpis {
  const total = (key: (typeof KPI_KEYS)[number]): number => rfds.reduce((acc, r) => acc + r[side][key], 0);
  return { clash: total('clash'), impact: total('impact'), framework_integrity: total('framework_integrity') };
}

const sumOf = (k: Kpis): number => k.clash + k.impact + k.framework_integrity;

/**
 * Round each side's KPI means to integers so that the sign of (A sum − B sum)
 * equals the sign of the unrounded (A total − B total). Rounding each mean
 * alone can flip or erase the winner, so where it disagrees, move one KPI at a
 * time to its other neighbouring integer — the mean closest to .5 first, ties
 * going to the leading side and then KPI order. A rounded KPI is always the
 * floor or ceiling of its mean, so it stays in 1–5. Integer arithmetic only.
 */
function roundPanelKpis(totals: Record<Side, Kpis>, n: number): Record<Side, Kpis> {
  const out: Record<Side, Kpis> = { debater_a: { ...totals.debater_a }, debater_b: { ...totals.debater_b } };
  for (const side of ['debater_a', 'debater_b'] as const) {
    for (const key of KPI_KEYS) out[side][key] = Math.round(totals[side][key] / n);
  }

  /** Move `side` one step in `dir`; returns how much extra rounding that costs
   *  and applies it, or null if no KPI can move that way. */
  const cheapest = (side: Side, dir: 1 | -1): { cost: number; apply: () => void } | null => {
    let best: { cost: number; apply: () => void } | null = null;
    for (const key of KPI_KEYS) {
      const rem = totals[side][key] % n;
      const floor = (totals[side][key] - rem) / n;
      if (rem === 0 || out[side][key] !== (dir === 1 ? floor : floor + 1)) continue;
      const cost = dir === 1 ? n - 2 * rem : 2 * rem - n;
      if (best === null || cost < best.cost) best = { cost, apply: () => (out[side][key] += dir) };
    }
    return best;
  };

  const diff = sumOf(totals.debater_a) - sumOf(totals.debater_b);
  if (diff === 0) {
    // Equal totals: both sides must show the same sum.
    if (sumOf(out.debater_a) !== sumOf(out.debater_b)) {
      const target = Math.round(sumOf(totals.debater_a) / n);
      for (const side of ['debater_a', 'debater_b'] as const) {
        while (sumOf(out[side]) !== target) cheapest(side, sumOf(out[side]) < target ? 1 : -1)!.apply();
      }
    }
  } else {
    const [lead, trail]: [Side, Side] = diff > 0 ? ['debater_a', 'debater_b'] : ['debater_b', 'debater_a'];
    // Always terminates: ceil-sum of the leader exceeds floor-sum of the other.
    while (sumOf(out[lead]) <= sumOf(out[trail])) {
      const up = cheapest(lead, 1);
      const down = cheapest(trail, -1);
      (up !== null && (down === null || up.cost <= down.cost) ? up : down!).apply();
    }
  }
  return out;
}

/**
 * Fold a panel's successful judge RFDs into the single aggregate RFD carried by
 * `final_result_recorded` (Phase 9a). Pure: no store/llm. A single input is
 * returned EXACTLY (mean of one value rounded is itself; a join of one rationale
 * is the rationale) — so the `judge_count === 1` fast path and the panel path
 * agree, though the fast path never calls this. For >1: each KPI is the
 * arithmetic mean rounded to an integer, with the rounding adjusted so the
 * aggregate's winner (or draw) is the one the unrounded totals give
 * ({@link roundPanelKpis}); the rationale is each judge's rationale prefixed
 * `Judge i:` and joined by a blank line. No extra LLM call.
 */
export function aggregateRfd(rfds: Rfd[]): Rfd {
  if (rfds.length === 1) return rfds[0]!;
  const kpis = roundPanelKpis(
    { debater_a: kpiTotals(rfds, 'debater_a'), debater_b: kpiTotals(rfds, 'debater_b') },
    rfds.length,
  );
  const rationale = rfds
    .map((r, i) => `Judge ${i + 1}: ${r.rationale}`)
    .join('\n\n');
  return { debater_a: kpis.debater_a, debater_b: kpis.debater_b, rationale };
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
