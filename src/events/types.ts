import type { Static } from '@sinclair/typebox';
import type { ActorType, EventType } from './enums.js';
import type {
  ConfigSnapshotSchema,
  FormatSnapshotSchema,
  KpisSchema,
  PersonaSnapshotSchema,
  RfdSchema,
  UsageSchema,
} from './schemas/common.js';
import type {
  ChallengeAnsweredSchema,
  ChallengeRaisedSchema,
  DebateAbortedSchema,
  DebateCompletedSchema,
  DebateFailedSchema,
  DebateForkedSchema,
  DebateRejudgedSchema,
  DebateResumedSchema,
  DebateStartedSchema,
  FinalLineRecordedSchema,
  FinalResultRecordedSchema,
  FloorPreparedSchema,
  JudgeEvaluationFailedSchema,
  JudgeResultFailedSchema,
  JudgeResultRecordedSchema,
  RoundCompletedSchema,
  CurveballInjectedSchema,
  RoundStartedSchema,
  StallDetectedSchema,
  TurnAcceptedSchema,
  TurnRejectedSchema,
} from './schemas/index.js';

/**
 * Every type below is inferred from its schema with Static<>. The type is
 * derived, not parallel, so schema and type cannot drift — which is the
 * failure the predecessor's hand-maintained narrative schema doc suffered.
 */
export type UsageTotals = Static<typeof UsageSchema>;
export type Kpis = Static<typeof KpisSchema>;
export type Rfd = Static<typeof RfdSchema>;
export type PersonaSnapshot = Static<typeof PersonaSnapshotSchema>;
export type ConfigSnapshot = Static<typeof ConfigSnapshotSchema>;
export type FormatSnapshot = Static<typeof FormatSnapshotSchema>;

export type DebateStartedPayload = Static<typeof DebateStartedSchema>;
export type RoundStartedPayload = Static<typeof RoundStartedSchema>;
export type TurnAcceptedPayload = Static<typeof TurnAcceptedSchema>;
export type TurnRejectedPayload = Static<typeof TurnRejectedSchema>;
export type RoundCompletedPayload = Static<typeof RoundCompletedSchema>;
export type StallDetectedPayload = Static<typeof StallDetectedSchema>;
export type CurveballInjectedPayload = Static<typeof CurveballInjectedSchema>;
export type JudgeResultRecordedPayload = Static<typeof JudgeResultRecordedSchema>;
export type JudgeResultFailedPayload = Static<typeof JudgeResultFailedSchema>;
export type FinalResultRecordedPayload = Static<typeof FinalResultRecordedSchema>;
export type JudgeEvaluationFailedPayload = Static<typeof JudgeEvaluationFailedSchema>;
export type DebateCompletedPayload = Static<typeof DebateCompletedSchema>;
export type DebateFailedPayload = Static<typeof DebateFailedSchema>;
export type DebateAbortedPayload = Static<typeof DebateAbortedSchema>;
export type DebateResumedPayload = Static<typeof DebateResumedSchema>;
export type DebateRejudgedPayload = Static<typeof DebateRejudgedSchema>;
export type FloorPreparedPayload = Static<typeof FloorPreparedSchema>;
export type DebateForkedPayload = Static<typeof DebateForkedSchema>;
export type ChallengeRaisedPayload = Static<typeof ChallengeRaisedSchema>;
export type ChallengeAnsweredPayload = Static<typeof ChallengeAnsweredSchema>;
export type FinalLineRecordedPayload = Static<typeof FinalLineRecordedSchema>;
export type Epilogue = NonNullable<FinalResultRecordedPayload['epilogue']>;

export interface EventPayloadMap {
  debate_started: DebateStartedPayload;
  round_started: RoundStartedPayload;
  turn_accepted: TurnAcceptedPayload;
  turn_rejected: TurnRejectedPayload;
  round_completed: RoundCompletedPayload;
  stall_detected: StallDetectedPayload;
  curveball_injected: CurveballInjectedPayload;
  judge_result_recorded: JudgeResultRecordedPayload;
  judge_result_failed: JudgeResultFailedPayload;
  final_result_recorded: FinalResultRecordedPayload;
  judge_evaluation_failed: JudgeEvaluationFailedPayload;
  debate_completed: DebateCompletedPayload;
  debate_failed: DebateFailedPayload;
  debate_aborted: DebateAbortedPayload;
  debate_resumed: DebateResumedPayload;
  debate_rejudged: DebateRejudgedPayload;
  floor_prepared: FloorPreparedPayload;
  debate_forked: DebateForkedPayload;
  challenge_raised: ChallengeRaisedPayload;
  challenge_answered: ChallengeAnsweredPayload;
  final_line_recorded: FinalLineRecordedPayload;
}

export type PayloadFor<E extends EventType> = EventPayloadMap[E];

/** An event as constructed by a caller, before validation. */
export interface DebateEvent<E extends EventType = EventType> {
  debate_id: string;
  event_type: E;
  actor_type: ActorType;
  /** Role key for debater/judge actors; null for the engine and the audience. */
  actor_id: string | null;
  payload: PayloadFor<E>;
}
