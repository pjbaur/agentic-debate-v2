import { Type, type TLiteral, type TUnion } from '@sinclair/typebox';
import {
  ACTOR_TYPES,
  DEBATE_STATES,
  DEBATER_ROLE_KEYS,
  JUDGE_ERROR_KINDS,
  REJECTION_REASON_CODES,
  REOPENABLE_STATES,
  ROLE_KEYS,
  STANCES,
  TERMINAL_STATES,
} from '../enums.js';

/**
 * Build a TypeBox union of string literals from a readonly tuple of strings.
 *
 * The mapped-tuple return type is load-bearing, not decoration. Without it,
 * `members.map()` widens to `TLiteral<string>[]` and `Static<>` of the result
 * is `string` — which would quietly defeat the whole point of inferring types
 * from schemas, leaving `role_key` typed as `string` instead of
 * `'debater_a' | 'debater_b'`. Task 2's type-level test pins this.
 */
export function literalUnion<T extends readonly string[]>(
  members: T,
): TUnion<{ -readonly [K in keyof T]: TLiteral<T[K] & string> }> {
  return Type.Union(
    members.map((m) => Type.Literal(m)),
  ) as TUnion<{ -readonly [K in keyof T]: TLiteral<T[K] & string> }>;
}

export const ActorTypeSchema = literalUnion(ACTOR_TYPES);
export const DebateStateSchema = literalUnion(DEBATE_STATES);
export const RoleKeySchema = literalUnion(ROLE_KEYS);
export const DebaterRoleKeySchema = literalUnion(DEBATER_ROLE_KEYS);
export const RejectionReasonCodeSchema = literalUnion(REJECTION_REASON_CODES);
export const StanceSchema = literalUnion(STANCES);
export const JudgeErrorKindSchema = literalUnion(JUDGE_ERROR_KINDS);
export const ReopenableStateSchema = literalUnion(REOPENABLE_STATES);
/**
 * The states a debate may be re-judged from (Phase A `debate_rejudged.from_state`).
 * Exactly `TERMINAL_STATES` — a debate can only be re-judged after it has
 * terminated, and a judge failure specifically leaves it `completed`. Distinct
 * from `ReopenableStateSchema` (failed|aborted), which excludes `completed`.
 */
export const RejudgeableStateSchema = literalUnion(TERMINAL_STATES);

/**
 * Token counts plus a nullable cost. `cost` is the USD total the provider
 * already computed (pi-ai's `usage.cost.total`); `null` means unknown/unpriced
 * (fixture ports, or any future port without pricing). Reused by the terminal
 * `usage_summary` (total + per-role), where the aggregate is a well-defined
 * number (a null call cost contributes 0). additionalProperties: false is what
 * makes the shape a build-time fact. Reverses the prior "no cost field"
 * convention (Phase 2).
 */
export const UsageSchema = Type.Object(
  {
    input_tokens: Type.Integer({ minimum: 0 }),
    output_tokens: Type.Integer({ minimum: 0 }),
    cost: Type.Union([Type.Number({ minimum: 0 }), Type.Null()]),
  },
  { additionalProperties: false },
);

const KpiScore = Type.Integer({ minimum: 1, maximum: 5 });

/** Three KPIs per debater, each 1-5, unweighted sum. */
export const KpisSchema = Type.Object(
  {
    clash: KpiScore,
    impact: KpiScore,
    framework_integrity: KpiScore,
  },
  { additionalProperties: false },
);

export const RfdSchema = Type.Object(
  {
    debater_a: KpisSchema,
    debater_b: KpisSchema,
    rationale: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

/**
 * The persona as it existed when the debate started. Snapshotted so a later
 * edit to personas/<slug>.md can never change what a past debate saw.
 */
export const PersonaSnapshotSchema = Type.Object(
  {
    slug: Type.String({ minLength: 1 }),
    version: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 1 }),
    genre: Type.String({ minLength: 1 }),
    context: Type.String({ minLength: 1 }),
    principles: Type.Array(Type.String({ minLength: 1 })),
    prompt: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const ConfigSnapshotSchema = Type.Object(
  {
    max_rounds: Type.Integer({ minimum: 1 }),
    max_retries_per_turn: Type.Integer({ minimum: 1 }),
    turn_timeout_ms: Type.Integer({ minimum: 1 }),
    max_turn_length: Type.Integer({ minimum: 1 }),
    judge_enabled: Type.Boolean(),
    /** Opt-in (Phase 9): panel size. `1` (default) = single judge,
     *  byte-identical to pre-Phase-9. `>1` runs N judges (each routed through
     *  the `judge` role + `config.model.judge` + the `judge` usage bucket) whose
     *  per-judge RFDs are aggregated into the single `final_result_recorded.rfd`.
     *  Inert without `judge_enabled`. */
    judge_count: Type.Integer({ minimum: 1 }),
    moderator_enabled: Type.Boolean(),
    /** Opt-in (Phase 8b): when a stall is detected (requires moderator_enabled),
     *  the moderator authors a curveball question, persisted as a
     *  curveball_injected event. Off by default → no curveball call, byte-identical. */
    question_round_enabled: Type.Boolean(),
    genre_hints_enabled: Type.Boolean(),
    strict_core_text_only: Type.Boolean(),
    apply_modern_context: Type.Boolean(),
    /** Opt-in (Phase C): append a labeled digest of the persona's OWN prior
     *  debates (topic/genre/side/outcome) to that debater's system prompt. Off by
     *  default → no cross-debate query, `persona_memory` snapshotted as `null`,
     *  prompts byte-identical. Resolved read-time at CLI start and snapshotted into
     *  `debate_started.persona_memory`; the engine never reads across debates. */
    persona_memory_enabled: Type.Boolean(),
    model: Type.Object(
      {
        debater_a: Type.String({ minLength: 1 }),
        debater_b: Type.String({ minLength: 1 }),
        judge: Type.String({ minLength: 1 }),
        moderator: Type.String({ minLength: 1 }),
        /** Writes the words to the loser of `last_word_v2` and later; left out, the judge's model does. */
        advice: Type.Optional(Type.String({ minLength: 1 })),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

/** Length caps for `last_word_v1` text that comes from a model reply or a visitor. */
export const QUOTE_MAX = 300;
export const CHALLENGE_TEXT_MAX = 200;
export const FINAL_LINE_MAX = 200;
export const EPILOGUE_TEXT_MAX = 600;

/** A verbatim piece of an accepted turn; the engine checks the "verbatim" part. */
export const QuoteSchema = Type.String({ minLength: 1, maxLength: QUOTE_MAX });
export const ChallengeTextSchema = Type.String({ minLength: 1, maxLength: CHALLENGE_TEXT_MAX });

const SideSchema = Type.Object(
  {
    /** The short line a viewer reads ("Tell them."). */
    label: Type.String({ minLength: 1, maxLength: 80 }),
    /** The instruction the debater gets ("Argue FOR telling them ..."). */
    stance: Type.String({ minLength: 1, maxLength: 400 }),
  },
  { additionalProperties: false },
);

/** `debate_started.format`: everything the format needs that is not a constant of
 *  its version. `cards` are the short persona bodies, snapshotted like `genre_hints`. */
export const FormatSnapshotSchema = Type.Object(
  {
    /** The version of the texts. v2 is v1 in plainer words, v3 is v2 with another task for a questioned speaker; the old ones stay, for the debates that ran under them. */
    id: Type.Union([Type.Literal('last_word_v1'), Type.Literal('last_word_v2'), Type.Literal('last_word_v3')]),
    sides: Type.Object({ debater_a: SideSchema, debater_b: SideSchema }, { additionalProperties: false }),
    cards: Type.Object(
      { debater_a: Type.String({ minLength: 1 }), debater_b: Type.String({ minLength: 1 }) },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);
