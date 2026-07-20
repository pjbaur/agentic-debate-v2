import type { DebateState, DebaterRoleKey, JudgeErrorKind } from '../events/enums.js';
import type {
  DebateCompletedPayload,
  DebateStartedPayload,
  FinalResultRecordedPayload,
  JudgeEvaluationFailedPayload,
  Rfd,
  TurnAcceptedPayload,
} from '../events/types.js';
import type { StoredEvent } from '../store/sqlite.js';
import { buildJudgeContext } from '../visibility/contexts.js';

/** The usage summary carried by every terminal event. Derived from the schema. */
export type UsageSummary = DebateCompletedPayload['usage_summary'];

export interface ReplayTurn {
  role_key: DebaterRoleKey;
  name: string;
  round: number;
  text: string;
}

export type ReplayResult =
  | { kind: 'rfd'; rfd: Rfd }
  | { kind: 'judge_failed'; error_kind: JudgeErrorKind; error_message: string }
  | { kind: 'none' };

export interface DebateReplay {
  debate_id: string;
  topic: string;
  genre: string;
  state: DebateState;
  turns: ReplayTurn[];
  transcript: string;
  result: ReplayResult;
  usage_summary: UsageSummary | null;
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayError';
  }
}

/**
 * The debate's state, read purely from its lifecycle events. debate_started
 * moves it to running; the three terminal events move it to their terminal
 * state; data events (turns, rounds, the RFD, a judge failure) leave it
 * unchanged — exactly mirroring the state machine's from/to table. This is the
 * event-sourced view of the state, so `deriveState(readStream(id))` must equal
 * `readState(id)`; the gate asserts that equality.
 */
export function deriveState(events: StoredEvent[]): DebateState {
  let state: DebateState = 'pending';
  for (const event of events) {
    switch (event.event_type) {
      case 'debate_started':
        state = 'running';
        break;
      case 'debate_completed':
        state = 'completed';
        break;
      case 'debate_aborted':
        state = 'aborted';
        break;
      case 'debate_failed':
        state = 'failed';
        break;
      case 'debate_resumed':
        state = 'running';
        break;
      default:
        break;
    }
  }
  return state;
}

const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'debate_completed',
  'debate_aborted',
  'debate_failed',
]);

/**
 * Reconstruct a debate's transcript and result from its event stream. Pure and
 * read-only: it takes the ordered StoredEvent[] and returns a view. The
 * transcript comes from buildJudgeContext — the judge's accepted-turns-only
 * view — so a replay can never show more than the judge's record, and
 * acceptance #4's "identical transcript" is a shared-code fact rather than a
 * re-implementation that could drift. (Phase 8c widened the *debater* view to
 * also surface moderator curveballs via buildDebaterContext; replay
 * intentionally stays on the stricter judge view. Moderator interventions
 * remain in the raw event stream for direct query.)
 */
export function reconstruct(events: StoredEvent[]): DebateReplay {
  const started = events.find((e) => e.event_type === 'debate_started');
  if (!started) {
    throw new ReplayError('event stream has no debate_started event');
  }
  const startPayload = started.payload as DebateStartedPayload;
  const names: Record<DebaterRoleKey, string> = {
    debater_a: startPayload.personas.debater_a.name,
    debater_b: startPayload.personas.debater_b.name,
  };

  const turns: ReplayTurn[] = events
    .filter((e) => e.event_type === 'turn_accepted')
    .map((e) => {
      const p = e.payload as TurnAcceptedPayload;
      return { role_key: p.role_key, name: names[p.role_key], round: p.round, text: p.text };
    });

  const transcript = buildJudgeContext(events, names);

  let result: ReplayResult = { kind: 'none' };
  const rfdEvent = events.find((e) => e.event_type === 'final_result_recorded');
  const judgeFailEvent = events.find((e) => e.event_type === 'judge_evaluation_failed');
  if (rfdEvent) {
    result = { kind: 'rfd', rfd: (rfdEvent.payload as FinalResultRecordedPayload).rfd };
  } else if (judgeFailEvent) {
    const p = judgeFailEvent.payload as JudgeEvaluationFailedPayload;
    result = { kind: 'judge_failed', error_kind: p.error_kind, error_message: p.error_message };
  }

  const terminal = [...events].reverse().find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
  const usage_summary = terminal
    ? (terminal.payload as { usage_summary: UsageSummary }).usage_summary
    : null;

  return {
    debate_id: started.debate_id,
    topic: startPayload.topic,
    genre: startPayload.genre,
    state: deriveState(events),
    turns,
    transcript,
    result,
    usage_summary,
  };
}
