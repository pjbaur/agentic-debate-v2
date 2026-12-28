/**
 * Single source of truth for every closed set of string values in the system.
 *
 * These unions feed three consumers that must never disagree:
 *   1. TypeBox schemas (src/events/schemas/)
 *   2. SQLite CHECK constraints (src/store/schema.ts)
 *   3. TypeScript types (below)
 *
 * The predecessor kept these as free text in the database until a migration
 * added pgEnum, and kept rejection reasons as error-message substrings until a
 * later phase typed them. Both classes of bug are unrepresentable if every
 * consumer derives from this file.
 */

export const EVENT_TYPES = [
  'debate_started',
  'round_started',
  'turn_accepted',
  'turn_rejected',
  'round_completed',
  'stall_detected',
  'curveball_injected',
  // Phase 9 panel adjudication: per-judge detail events. `final_result_recorded`
  // carries the panel AGGREGATE; these carry each judge's raw RFD (or failure)
  // so the panel is auditable. running→running, actor_type='judge'.
  'judge_result_recorded',
  'judge_result_failed',
  'final_result_recorded',
  'judge_evaluation_failed',
  'debate_completed',
  'debate_failed',
  'debate_aborted',
  'debate_resumed',
  // Phase A (post-gate wave 2): an operator `debate rejudge` reopens a debate
  // whose judge attempt FAILED (which left it `completed`) to run a fresh judge
  // attempt, append-only. `from ∈ TERMINAL_STATES → running`, engine-authored.
  // Distinct from `debate_resumed` (crash recovery, failed|aborted only): a
  // successfully-adjudicated debate is never re-judged.
  'debate_rejudged',
  // `last_word_v1` format events, all running→running. `floor_prepared` is viewer
  // material only; `debate_forked` marks a stream copied from a parent's prefix;
  // `challenge_raised` is the one event an audience member authors.
  'floor_prepared',
  'debate_forked',
  'challenge_raised',
  'challenge_answered',
  'final_line_recorded',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const ACTOR_TYPES = ['engine', 'debater', 'judge', 'audience'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const DEBATE_STATES = [
  'pending',
  'running',
  'completed',
  'failed',
  'aborted',
] as const;
export type DebateState = (typeof DEBATE_STATES)[number];

export const REJECTION_REASON_CODES = [
  'empty_output',
  'length_exceeded',
  'timeout',
  // Only a challenge answer (`last_word_v1`) can earn this: its marker line was
  // missing, so the engine cannot say which stance was taken. Payload-only.
  'unparseable_stance',
] as const;
export type RejectionReasonCode = (typeof REJECTION_REASON_CODES)[number];

// `moderator` (Phase 8) is an LLM-routing role only — model selection
// (`config.model.moderator`), the CannedLlm script key, the CompletionRequest
// role value, and a usage bucket. It is NEVER an `actor_id`: a moderator
// judgment is authored by `actor_type='engine'` (the engine wearing a judgment
// hat), so it does not appear in ACTOR_TYPES.
export const ROLE_KEYS = ['debater_a', 'debater_b', 'judge', 'moderator'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** The two role keys that take debate turns, in fixed alternating order. */
export const DEBATER_ROLE_KEYS = ['debater_a', 'debater_b'] as const;
export type DebaterRoleKey = (typeof DEBATER_ROLE_KEYS)[number];

/** Terminal states. A debate in one of these accepts no further transitions. */
export const TERMINAL_STATES = ['completed', 'failed', 'aborted'] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];

/** Terminal states a stopped debate may be reopened from via debate_resumed. */
export const REOPENABLE_STATES = ['failed', 'aborted'] as const;
export type ReopenableState = (typeof REOPENABLE_STATES)[number];

// Payload-only: this set feeds no SQL CHECK constraint.
export const JUDGE_ERROR_KINDS = ['parse_error', 'validation_error', 'timeout'] as const;
export type JudgeErrorKind = (typeof JUDGE_ERROR_KINDS)[number];

/** What a challenged speaker does with their own sentence (`last_word_v1`). Payload-only. */
export const STANCES = ['stand', 'narrow', 'withdraw'] as const;
export type Stance = (typeof STANCES)[number];
