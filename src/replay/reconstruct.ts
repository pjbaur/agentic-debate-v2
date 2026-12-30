import type { DebateState, DebaterRoleKey, JudgeErrorKind } from '../events/enums.js';
import type {
  DebateCompletedPayload,
  DebateStartedPayload,
  Epilogue,
  FinalLineRecordedPayload,
  FinalResultRecordedPayload,
  JudgeEvaluationFailedPayload,
  JudgeResultFailedPayload,
  JudgeResultRecordedPayload,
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
  // `attempt` (Phase A) is present only when the surfaced result came from a
  // re-judge (attempt ≥ 2); omitted for a normal single-pass debate.
  // `epilogue` is present only for a `last_word_v1` debate.
  | { kind: 'rfd'; rfd: Rfd; epilogue?: Epilogue; attempt?: number }
  | { kind: 'judge_failed'; error_kind: JudgeErrorKind; error_message: string; attempt?: number }
  | { kind: 'none' };

/**
 * One panel judge's adjudication, surfaced for the operator (Phase 9b). The
 * per-judge events (`judge_result_recorded` / `judge_result_failed`) are
 * adjudication detail that 9a left queryable only in the raw stream; 9b lifts
 * them into this read-side view so `replay` can show how the panel voted
 * alongside the aggregate `result`. Empty at `judge_count === 1` (no per-judge
 * events are emitted), so the default debate's replay is byte-identical to
 * pre-9b. Never enters a debater/judge context — this is the operator view only.
 */
export interface PanelJudgeRecorded {
  judge_index: number;
  kind: 'recorded';
  rfd: Rfd;
  /** The judge attempt this per-judge event belongs to (Phase A); present only
   *  for a re-judged attempt (≥ 2). Lets an operator tell the panels of a
   *  re-judged debate apart. Omitted for the first pass. */
  attempt?: number;
}
export interface PanelJudgeFailed {
  judge_index: number;
  kind: 'failed';
  error_kind: JudgeErrorKind;
  error_message: string;
  attempt?: number;
}
export type PanelJudge = PanelJudgeRecorded | PanelJudgeFailed;

export interface DebateReplay {
  debate_id: string;
  topic: string;
  genre: string;
  state: DebateState;
  turns: ReplayTurn[];
  transcript: string;
  result: ReplayResult;
  /** Per-judge panel results in stream order; empty unless `judge_count > 1`. */
  panel: PanelJudge[];
  usage_summary: UsageSummary | null;
  /** The sealed last lines (`last_word_v1`); absent when there are none. */
  final_lines?: { name: string; text: string }[];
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
      case 'debate_rejudged':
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
 * transcript comes from buildJudgeContext — the judge's view of what was said in
 * the room — so a replay can never show more than the judge's record, and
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

  // RFD wins over a stale failure: after a re-judge, attempt 1's
  // judge_evaluation_failed and attempt 2's final_result_recorded coexist; the RFD
  // (there is only one — a successful attempt stops re-judging) is the outcome.
  // With no RFD, the LAST failure is the outcome: a re-judge that fails again
  // leaves one judge_evaluation_failed per attempt, and the latest attempt's is
  // the current one. `attempt` is surfaced from the winning event when present
  // (Phase A).
  let result: ReplayResult = { kind: 'none' };
  const rfdEvent = events.find((e) => e.event_type === 'final_result_recorded');
  const judgeFailEvent = [...events].reverse().find((e) => e.event_type === 'judge_evaluation_failed');
  if (rfdEvent) {
    const p = rfdEvent.payload as FinalResultRecordedPayload;
    result = { kind: 'rfd', rfd: p.rfd, ...(p.epilogue ? { epilogue: p.epilogue } : {}), ...(p.attempt !== undefined ? { attempt: p.attempt } : {}) };
  } else if (judgeFailEvent) {
    const p = judgeFailEvent.payload as JudgeEvaluationFailedPayload;
    result = { kind: 'judge_failed', error_kind: p.error_kind, error_message: p.error_message, ...(p.attempt !== undefined ? { attempt: p.attempt } : {}) };
  }

  const terminal = [...events].reverse().find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
  const usage_summary = terminal
    ? (terminal.payload as { usage_summary: UsageSummary }).usage_summary
    : null;

  // Phase 9b: lift the per-judge panel events into a read-side view. The stream
  // is sequence-ordered, so the filter preserves panel order (judge 0, 1, …).
  // Empty at judge_count === 1 — the fast path emits no per-judge events — so a
  // default debate's replay carries an empty panel (byte-identical to pre-9b).
  // Phase A: the panel spans ALL attempts (queryable), each entry tagged with its
  // `attempt` when present (≥ 2) so an operator can tell a re-judged debate's
  // panels apart. Omitted for the first pass → byte-identical to pre-A.
  const panel: PanelJudge[] = events
    .filter((e) => e.event_type === 'judge_result_recorded' || e.event_type === 'judge_result_failed')
    .map((e): PanelJudge => {
      if (e.event_type === 'judge_result_recorded') {
        const p = e.payload as JudgeResultRecordedPayload;
        return { judge_index: p.judge_index, kind: 'recorded', rfd: p.rfd, ...(p.attempt !== undefined ? { attempt: p.attempt } : {}) };
      }
      const p = e.payload as JudgeResultFailedPayload;
      return { judge_index: p.judge_index, kind: 'failed', error_kind: p.error_kind, error_message: p.error_message, ...(p.attempt !== undefined ? { attempt: p.attempt } : {}) };
    });

  const final_lines = events
    .filter((e) => e.event_type === 'final_line_recorded')
    .map((e) => e.payload as FinalLineRecordedPayload)
    .map((p) => ({ name: names[p.role_key], text: p.text }));

  return {
    debate_id: started.debate_id,
    topic: startPayload.topic,
    genre: startPayload.genre,
    state: deriveState(events),
    turns,
    transcript,
    result,
    panel,
    usage_summary,
    ...(final_lines.length > 0 ? { final_lines } : {}),
  };
}
