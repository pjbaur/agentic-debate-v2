import { Value } from '@sinclair/typebox/value';
import { Type } from '@sinclair/typebox';
import type { DebaterRoleKey } from '../events/enums.js';
import type { CompletionRequest } from '../llm/port.js';

/**
 * The moderator is the one role that is NOT an actor. It is the engine wearing
 * a judgment hat: a pure prompt builder + parser the engine calls at decision
 * points (Phase 8: stall detection) when `moderator_enabled` is on. Like the
 * debater/judge roles it builds a {@link CompletionRequest} and parses JSON; it
 * never touches the store or a concrete port.
 *
 * The mechanical rejection loop (empty/length/timeout) stays plain code — the
 * moderator adds judgment, it does not enter the rejection loop.
 */

const StallVerdictSchema = Type.Object(
  {
    stalled: Type.Boolean(),
    rationale: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type StallVerdict = { stalled: boolean; rationale: string };

export interface StallDetectionParams {
  topic: string;
  /** The accepted-turn transcript (what the debaters see); the moderator judges
   *  this for stalls. Empty/short for the first turn. */
  transcript: string;
  /** The role key of the turn that just completed (the detection trigger). */
  roleKey: DebaterRoleKey;
  round: number;
  model: string;
  /** Persona display names, so the moderator can name a stalling speaker. */
  speakerNames: { debater_a: string; debater_b: string };
}

/**
 * Build the moderator's stall-detection completion request. Pure. The moderator
 * receives the accepted transcript and is asked for a strict JSON verdict on
 * whether the exchange has stalled (repetition, circularity, no clash). It is a
 * `moderator` role call — a routing key distinct from `judge` so the two can be
 * scripted and costed independently (both flags may be on at once).
 */
export function buildStallDetectionRequest(params: StallDetectionParams): CompletionRequest {
  const { topic, transcript, roleKey, round, model, speakerNames } = params;
  const speaker = speakerNames[roleKey];
  const prompt = [
    `You are the moderator of a structured debate on the topic: ${topic}.`,
    `Your ONLY job right now is stall detection: judge whether the exchange has stalled — e.g. a speaker repeating themselves, talking past each other with no clash, or going in circles without advancing the argument. Do NOT score or rank the debaters; do NOT decide a winner.`,
    transcript.length > 0
      ? `The debate transcript so far (accepted turns only):\n\n${transcript}`
      : 'The debate transcript so far is empty.',
    `The most recent turn was by ${speaker} (role ${roleKey}) in round ${round}.`,
    'Respond with ONLY a JSON object, no prose and no code fence, of exactly this shape:',
    '{"stalled": <true|false>, "rationale": "<one or two sentences>"}',
    'Set "stalled" to true only if the exchange is genuinely stalled; otherwise false. Keep "rationale" factual and brief.',
  ].join('\n\n');
  return {
    role: 'moderator',
    model,
    system: MODERATOR_STALL_SYSTEM,
    prompt,
  };
}

/** The fixed moderator stall-detection system instruction. */
export const MODERATOR_STALL_SYSTEM = [
  'You are a neutral debate moderator performing a narrow stall-detection judgment.',
  'You assess whether the debate has stalled — repetition, circularity, or absence of genuine clash — nothing else.',
  'You do not adjudicate, score, or favor either side.',
].join('\n');

/** Marker the runtime-effect test asserts presence/absence of. */
export const MODERATOR_STALL_MARKER = 'stall-detection judgment';

const CurveballResultSchema = Type.Object(
  {
    question: Type.String({ minLength: 1 }),
    rationale: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);
export type CurveballResult = { question: string; rationale: string };

export interface CurveballParams {
  topic: string;
  /** The accepted-turn transcript (what the debaters see). */
  transcript: string;
  /** The role key of the stalled speaker the curveball targets. */
  roleKey: DebaterRoleKey;
  round: number;
  /** The stall rationale that triggered the intervention, so the curveball can
   *  target the actual way the exchange stalled. */
  stallRationale: string;
  model: string;
  speakerNames: { debater_a: string; debater_b: string };
}

/**
 * Build the moderator's curveball-authoring completion request (Phase 8b). Pure.
 * Called only after a stall was detected (`moderator_enabled` &&
 * `question_round_enabled`). The moderator receives the accepted transcript +
 * the stall rationale and authors ONE sharp, non-leading question that reframes
 * the dispute and forces the stalled speaker to engage anew. It is a
 * `moderator` role call (same routing key + bucket as stall detection — one
 * role, mirrors `judge`); the two are scripted distinctly by call order.
 */
export function buildCurveballRequest(params: CurveballParams): CompletionRequest {
  const { topic, transcript, roleKey, round, stallRationale, model, speakerNames } = params;
  const speaker = speakerNames[roleKey];
  const prompt = [
    `You are the moderator of a structured debate on the topic: ${topic}.`,
    `The exchange has stalled and you will intervene with a single curveball question to restart genuine clash.`,
    transcript.length > 0
      ? `The debate transcript so far (accepted turns only):\n\n${transcript}`
      : 'The debate transcript so far is empty.',
    `The stall was detected on ${speaker} (role ${roleKey}) in round ${round}. Reason: ${stallRationale}`,
    'Author ONE question that reframes the dispute or exposes a hidden assumption — sharp, specific, and strictly neutral (it must not favor either side). Do not answer it; do not score or rank.',
    'Respond with ONLY a JSON object, no prose and no code fence, of exactly this shape:',
    '{"question": "<the curveball question>", "rationale": "<one sentence on why it restarts clash>"}',
  ].join('\n\n');
  return {
    role: 'moderator',
    model,
    system: MODERATOR_CURVEBALL_SYSTEM,
    prompt,
  };
}

/** The fixed moderator curveball-authoring system instruction. */
export const MODERATOR_CURVEBALL_SYSTEM = [
  'You are a neutral debate moderator authoring a single reframe question.',
  'Your question must be sharp, specific, and strictly neutral — it exposes an assumption or reframes the dispute to restart clash, without favoring either side.',
  'You ask exactly one question; you do not answer, adjudicate, or score.',
].join('\n');

/** Marker the runtime-effect test asserts presence/absence of. */
export const MODERATOR_CURVEBALL_MARKER = 'authoring a single reframe question';

function stripFence(text: string): string {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\n([\s\S]*?)\n```$/.exec(trimmed);
  return fence?.[1] ?? trimmed;
}

/**
 * Parse the moderator's stall verdict. A confused/unparseable response degrades
 * gracefully to `{ stalled: false, rationale: '' }` — a failed judgment never
 * invents a stall and never fails the debate (judgment is an enhancement; the
 * mechanical loop is plain code). The engine persists a `stall_detected` event
 * only when `stalled` is true AND `rationale` is non-empty.
 */
export function parseStallDetectionResult(text: string): StallVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(text));
  } catch {
    return { stalled: false, rationale: '' };
  }
  if (!Value.Check(StallVerdictSchema, parsed)) {
    return { stalled: false, rationale: '' };
  }
  return { stalled: parsed.stalled, rationale: parsed.rationale };
}

/**
 * Parse the moderator's curveball result. A confused/unparseable response
 * degrades gracefully to `{ question: null, rationale: '' }` — a failed
 * authoring never invents a question and never fails the debate (the engine
 * persists a `curveball_injected` event only when `question` is non-empty).
 */
export function parseCurveballResult(text: string): CurveballResult | { question: null; rationale: '' } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(text));
  } catch {
    return { question: null, rationale: '' };
  }
  if (!Value.Check(CurveballResultSchema, parsed)) {
    return { question: null, rationale: '' };
  }
  return { question: parsed.question, rationale: parsed.rationale };
}
