import { Type, type TSchema } from '@sinclair/typebox';
import type { EventType } from '../enums.js';
import {
  ChallengeTextSchema,
  ConfigSnapshotSchema,
  DebaterRoleKeySchema,
  EPILOGUE_TEXT_MAX,
  FINAL_LINE_MAX,
  FormatSnapshotSchema,
  JudgeErrorKindSchema,
  PersonaSnapshotSchema,
  QuoteSchema,
  RejectionReasonCodeSchema,
  RejudgeableStateSchema,
  ReopenableStateSchema,
  RfdSchema,
  StanceSchema,
  UsageSchema,
} from './common.js';

const closed = { additionalProperties: false } as const;

/**
 * Per-role debater genres (Phase B). `null` for a single-genre debate (both
 * debaters share `debate_started.genre`, the nominal / judge genre) — the
 * byte-identical default; `{debater_a, debater_b}` (both effective genres) when a
 * debater runs a genre different from the nominal one. The judge always uses the
 * nominal `genre`; only debaters gain per-role genre.
 */
const DebaterGenresSchema = Type.Union([
  Type.Object(
    { debater_a: Type.String({ minLength: 1 }), debater_b: Type.String({ minLength: 1 }) },
    closed,
  ),
  Type.Null(),
]);

/**
 * Per-role debater genre-hint bodies (Phase B). `null` for a single-genre debate,
 * and also when `genre_hints_enabled` was off (no hint to snapshot). Populated only
 * when a debate is cross-genre AND hints are on: each entry is that debater's own
 * `prompts/<genre>/hints.md` body (or `null` if that genre's hints file is blank),
 * applied to that debater's system prompt instead of the shared `genre_hints`.
 * Mirrors the `genre_hints` nullable snapshot: a later edit to a hints file cannot
 * change a past or resumed debate.
 */
const DebaterGenreHintsSchema = Type.Union([
  Type.Object(
    {
      debater_a: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
      debater_b: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    },
    closed,
  ),
  Type.Null(),
]);

/**
 * Per-role persona-memory digests (Phase C). `null` when `persona_memory_enabled`
 * was off (byte-identical default). When on, each entry is that debater's persona
 * digest — a labeled list of its OWN prior debates (topic/genre/side/outcome),
 * resolved read-time at CLI start (`buildPersonaDigest`) — or `null` when that
 * persona had no prior adjudicated debates. Snapshotted so a later debate cannot
 * change a past or resumed one; both reopeners re-apply it. Mirrors
 * `debater_genre_hints`: the digest rides that debater's system prompt only, never
 * the transcript or judge context (SPEC §5 unchanged).
 */
const PersonaMemorySchema = Type.Union([
  Type.Object(
    {
      debater_a: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
      debater_b: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    },
    closed,
  ),
  Type.Null(),
]);

/**
 * The judge-attempt discriminator (Phase A). OPTIONAL and present only on a
 * re-run's judge events (`≥ 2`); it is OMITTED on the first attempt, so a normal
 * single-pass debate's judge events are byte-identical to pre-Phase-A. The engine
 * stamps `attempt = currentAttempt` and spreads it in only when `> 1`.
 */
const AttemptField = Type.Optional(Type.Integer({ minimum: 2 }));
/** How many calls `usage` adds up; omitted when it is one. */
const CallsField = Type.Optional(Type.Integer({ minimum: 2 }));
/** Who wrote a speech, when it is not the model in `debate_started.config`: one copied
 *  into a fork that runs with another model, or one written after a `resume` that was
 *  given another config. Omitted otherwise. */
const ModelField = Type.Optional(Type.String({ minLength: 1 }));

export const DebateStartedSchema = Type.Object(
  {
    topic: Type.String({ minLength: 1 }),
    genre: Type.String({ minLength: 1 }),
    config: ConfigSnapshotSchema,
    personas: Type.Object(
      { debater_a: PersonaSnapshotSchema, debater_b: PersonaSnapshotSchema },
      closed,
    ),
    judge_prompt: Type.Object(
      { path: Type.String({ minLength: 1 }), body: Type.String({ minLength: 1 }) },
      closed,
    ),
    /** The per-genre hint body snapshotted when `genre_hints_enabled` was on at
     *  start (Phase 6); `null` when the flag was off. Mirrors `judge_prompt`:
     *  a later edit to `prompts/<genre>/hints.md` cannot change what a past or
     *  resumed debate saw. */
    genre_hints: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    /** Per-role debater genres (Phase B). `null` = single-genre (both debaters
     *  share `genre`), byte-identical default; populated when a debater runs a
     *  different genre. See `DebaterGenresSchema`. */
    debater_genres: DebaterGenresSchema,
    /** Per-role debater genre-hint bodies (Phase B), snapshotted when cross-genre
     *  and `genre_hints_enabled`; `null` otherwise. See `DebaterGenreHintsSchema`. */
    debater_genre_hints: DebaterGenreHintsSchema,
    /** Per-role persona-memory digests (Phase C), snapshotted when
     *  `persona_memory_enabled`; `null` when off (byte-identical default). See
     *  `PersonaMemorySchema`. */
    persona_memory: PersonaMemorySchema,
    /** Present only for a formatted debate; the key is omitted otherwise, so a
     *  classic debate's payload is byte-identical to before the format existed. */
    format: Type.Optional(FormatSnapshotSchema),
    /** Present only when the debate was copied in from a recording (`importStream`),
     *  and in the forks of such a copy: it was not run here, so stats and persona
     *  memory pass over it. The key is omitted for every debate that was. */
    imported: Type.Optional(Type.Literal(true)),
  },
  closed,
);

export const RoundStartedSchema = Type.Object(
  {
    round: Type.Integer({ minimum: 1 }),
    speaker_order: Type.Array(DebaterRoleKeySchema, {
      minItems: 2,
      maxItems: 2,
      uniqueItems: true,
    }),
  },
  closed,
);

export const TurnAcceptedSchema = Type.Object(
  {
    role_key: DebaterRoleKeySchema,
    round: Type.Integer({ minimum: 1 }),
    text: Type.String({ minLength: 1 }),
    usage: UsageSchema,
    model: ModelField,
  },
  closed,
);

export const TurnRejectedSchema = Type.Object(
  {
    role_key: DebaterRoleKeySchema,
    round: Type.Integer({ minimum: 1 }),
    attempt: Type.Integer({ minimum: 1 }),
    rejection_reason_code: RejectionReasonCodeSchema,
  },
  closed,
);

export const RoundCompletedSchema = Type.Object(
  { round: Type.Integer({ minimum: 1 }) },
  closed,
);

/**
 * A moderator stall-detection judgment that found the exchange stalled (Phase 8a,
 * `moderator_enabled`). Authored by the engine (`actor_type='engine'`,
 * `actor_id=null`) — the moderator is the engine wearing a judgment hat, not an
 * actor. `role_key`/`round` identify the turn that triggered detection; `usage`
 * is the moderator call's cost (reconstructable on resume, like `turn_accepted`).
 * A `running → running` data event: it carries information without moving the
 * lifecycle, and it never reaches a debater/judge context (visibility intact).
 */
export const StallDetectedSchema = Type.Object(
  {
    role_key: DebaterRoleKeySchema,
    round: Type.Integer({ minimum: 1 }),
    rationale: Type.String({ minLength: 1 }),
    usage: UsageSchema,
  },
  closed,
);

/**
 * A moderator-authored curveball injected after a stall (Phase 8b,
 * `question_round_enabled` + a detected stall). Authored by the engine
 * (`actor_type='engine'`, `actor_id=null`) — the moderator acting on its own
 * stall judgment, still not an actor. `role_key`/`round` identify the stalled
 * speaker the curveball targets; `question` is the reframing prompt; `usage` is
 * the authoring call's cost. A `running → running` data event: the engine still
 * owns turn order, so it carries information without moving the lifecycle. In
 * 8b it is engine-internal — never appended to a debater/judge context (the
 * deliberate visibility change is 8c).
 */
export const CurveballInjectedSchema = Type.Object(
  {
    role_key: DebaterRoleKeySchema,
    round: Type.Integer({ minimum: 1 }),
    question: Type.String({ minLength: 1 }),
    rationale: Type.String({ minLength: 1 }),
    usage: UsageSchema,
  },
  closed,
);

/**
 * One panel judge's successful RFD (Phase 9a, `judge_count > 1`). Authored by
 * `actor_type='judge'`, `actor_id='judge'`. `judge_index` is the judge's
 * 0-based position in the panel (0..judge_count-1); `rfd` is its raw scores;
 * `usage` is the call's cost (reconstructable on resume, like `turn_accepted`).
 * A `running → running` data event: the engine still owns the judge phase, and
 * the AGGREGATE that completes adjudication is carried by `final_result_recorded`.
 * At `judge_count === 1` the engine takes a byte-identical fast path and emits
 * NO per-judge event — only the aggregate.
 */
export const JudgeResultRecordedSchema = Type.Object(
  {
    judge_index: Type.Integer({ minimum: 0 }),
    rfd: RfdSchema,
    usage: UsageSchema,
    attempt: AttemptField,
  },
  closed,
);

/**
 * One panel judge's parse/validation failure (Phase 9a, `judge_count > 1`).
 * Authored by `actor_type='judge'`, `actor_id='judge'`. A failed judge is
 * non-fatal: the panel continues and the aggregate folds only the successful
 * judges; only when ALL N judges fail does the engine emit a single
 * `judge_evaluation_failed` (acceptance #11 preserved). Carries `usage` so a
 * failed judge's cost is recoverable on resume (unlike the aggregate
 * `judge_evaluation_failed`, which carries none).
 */
export const JudgeResultFailedSchema = Type.Object(
  {
    judge_index: Type.Integer({ minimum: 0 }),
    error_kind: JudgeErrorKindSchema,
    error_message: Type.String({ minLength: 1 }),
    usage: UsageSchema,
    attempt: AttemptField,
  },
  closed,
);

const nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
const EpilogueText = Type.String({ minLength: 1, maxLength: EPILOGUE_TEXT_MAX });
const TurnSeq = Type.Integer({ minimum: 1 });

/** The judge's words beside the scores (`last_word_v1` only). Any part that was
 *  missing, too long or not a verbatim quote is null. `named_winner` breaks a tie
 *  and nothing else: unequal sums decide on their own. */
const EpilogueSchema = Type.Object(
  {
    crux: nullable(EpilogueText),
    turning_point: nullable(Type.Object({ turn_seq: TurnSeq, quote: QuoteSchema, effect: EpilogueText }, closed)),
    best_line: nullable(Type.Object({ turn_seq: TurnSeq, quote: QuoteSchema }, closed)),
    to_the_loser: nullable(EpilogueText),
    named_winner: nullable(DebaterRoleKeySchema),
  },
  closed,
);

/** `usage` and `calls` here and in `judge_evaluation_failed`: what the judge of a
 *  `last_word_v1` debate used, so that a resume can count it. Omitted for a classic one. */
export const FinalResultRecordedSchema = Type.Object(
  {
    rfd: RfdSchema, epilogue: Type.Optional(EpilogueSchema), usage: Type.Optional(UsageSchema), calls: CallsField, attempt: AttemptField,
    /** Who wrote the words to the loser, when it is not the model `debate_started.config` has for them. */
    advice_model: ModelField,
    /** Why the model of `config.model.advice` did not write them, as its provider put it. */
    advice_error: Type.Optional(Type.String({ minLength: 1 })),
  },
  closed,
);

/** Two awkward cases for one sentence of each speaker. A confused reply leaves
 *  `options` empty; the event still marks the floor as reached. */
export const FloorPreparedSchema = Type.Object(
  {
    options: Type.Array(
      Type.Object(
        {
          role_key: DebaterRoleKeySchema,
          turn_seq: TurnSeq,
          quote: QuoteSchema,
          cases: Type.Tuple([ChallengeTextSchema, ChallengeTextSchema]),
        },
        closed,
      ),
      { maxItems: 2 },
    ),
    usage: UsageSchema,
    calls: CallsField,
  },
  closed,
);

/** Everything before this event was copied from `parent_id`, up to `parent_seq`. */
export const DebateForkedSchema = Type.Object(
  { parent_id: Type.String({ minLength: 1 }), parent_seq: TurnSeq },
  closed,
);

/** `turn_seq` is a sequence number in THIS stream, not the parent's. */
export const ChallengeRaisedSchema = Type.Object(
  { role_key: DebaterRoleKeySchema, turn_seq: TurnSeq, quote: QuoteSchema, text: ChallengeTextSchema },
  closed,
);

export const ChallengeAnsweredSchema = Type.Object(
  { role_key: DebaterRoleKeySchema, stance: StanceSchema, text: Type.String({ minLength: 1 }), usage: UsageSchema, model: ModelField },
  closed,
);

/** A sealed last line. Empty when the speaker never produced one: it cannot stop a debate. */
export const FinalLineRecordedSchema = Type.Object(
  { role_key: DebaterRoleKeySchema, text: Type.String({ maxLength: FINAL_LINE_MAX }), usage: UsageSchema, calls: CallsField, model: ModelField },
  closed,
);

export const JudgeEvaluationFailedSchema = Type.Object(
  {
    error_kind: JudgeErrorKindSchema,
    error_message: Type.String({ minLength: 1 }),
    usage: Type.Optional(UsageSchema),
    calls: CallsField,
    attempt: AttemptField,
  },
  closed,
);

/**
 * An operator re-opening a terminated debate to re-run its failed judge attempt
 * (Phase A `debate rejudge`). Authored by the engine (`actor_type='engine'`,
 * `actor_id=null`). `from_state` is the terminal state the debate was in when
 * `rejudge` was invoked (`completed` after a judge failure; `failed`/`aborted`
 * are also re-judgeable). A `terminal → running` transition (the second
 * `terminal → running` besides `debate_resumed`) that reopens the judge phase;
 * the fresh attempt's judge events append after it, carrying `attempt ≥ 2`.
 */
export const DebateRejudgedSchema = Type.Object(
  { from_state: RejudgeableStateSchema },
  closed,
);

const UsageSummarySchema = Type.Object(
  {
    total: UsageSchema,
    by_role: Type.Object(
      {
        debater_a: UsageSchema,
        debater_b: UsageSchema,
        judge: UsageSchema,
        moderator: UsageSchema,
      },
      closed,
    ),
    llm_call_count: Type.Integer({ minimum: 0 }),
  },
  closed,
);

export const DebateCompletedSchema = Type.Object(
  { usage_summary: UsageSummarySchema },
  closed,
);

export const DebateFailedSchema = Type.Object(
  {
    reason: Type.String({ minLength: 1 }),
    usage_summary: UsageSummarySchema,
  },
  closed,
);

export const DebateAbortedSchema = Type.Object(
  {
    reason: Type.String({ minLength: 1 }),
    usage_summary: UsageSummarySchema,
  },
  closed,
);

export const DebateResumedSchema = Type.Object(
  { from_state: ReopenableStateSchema },
  closed,
);

/**
 * Event type to payload schema. validateEvent dispatches on this map, so an
 * event type absent here cannot be persisted at all.
 */
export const EVENT_PAYLOAD_SCHEMAS: Record<EventType, TSchema> = {
  debate_started: DebateStartedSchema,
  round_started: RoundStartedSchema,
  turn_accepted: TurnAcceptedSchema,
  turn_rejected: TurnRejectedSchema,
  round_completed: RoundCompletedSchema,
  stall_detected: StallDetectedSchema,
  curveball_injected: CurveballInjectedSchema,
  judge_result_recorded: JudgeResultRecordedSchema,
  judge_result_failed: JudgeResultFailedSchema,
  final_result_recorded: FinalResultRecordedSchema,
  judge_evaluation_failed: JudgeEvaluationFailedSchema,
  debate_completed: DebateCompletedSchema,
  debate_failed: DebateFailedSchema,
  debate_aborted: DebateAbortedSchema,
  debate_resumed: DebateResumedSchema,
  debate_rejudged: DebateRejudgedSchema,
  floor_prepared: FloorPreparedSchema,
  debate_forked: DebateForkedSchema,
  challenge_raised: ChallengeRaisedSchema,
  challenge_answered: ChallengeAnsweredSchema,
  final_line_recorded: FinalLineRecordedSchema,
};
