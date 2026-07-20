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
