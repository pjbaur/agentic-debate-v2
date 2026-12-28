import {
  REOPENABLE_STATES,
  TERMINAL_STATES,
  type DebateState,
  type EventType,
} from '../events/enums.js';

/**
 * The debate lifecycle as a table: each event's required from-state and the
 * state it produces. Data events (turns, rounds, the RFD, a judge failure)
 * stay inside running — their from and to are both 'running', so they carry
 * information without moving the lifecycle. Only debate_started and the three
 * terminal events change state.
 *
 * This is a plain table, deliberately. The engine reads it to validate and to
 * decide whether a setState is needed; there is no LLM in this decision.
 */
const raw: Record<EventType, { from: DebateState | readonly DebateState[]; to: DebateState }> = {
  debate_started: { from: 'pending', to: 'running' },
  round_started: { from: 'running', to: 'running' },
  turn_accepted: { from: 'running', to: 'running' },
  turn_rejected: { from: 'running', to: 'running' },
  round_completed: { from: 'running', to: 'running' },
  stall_detected: { from: 'running', to: 'running' },
  curveball_injected: { from: 'running', to: 'running' },
  judge_result_recorded: { from: 'running', to: 'running' },
  judge_result_failed: { from: 'running', to: 'running' },
  final_result_recorded: { from: 'running', to: 'running' },
  judge_evaluation_failed: { from: 'running', to: 'running' },
  debate_completed: { from: 'running', to: 'completed' },
  debate_failed: { from: 'running', to: 'failed' },
  debate_aborted: { from: 'running', to: 'aborted' },
  debate_resumed: { from: REOPENABLE_STATES, to: 'running' },
  // Phase A: an operator re-judge reopens a TERMINATED debate (a judge failure
  // leaves it `completed`, which REOPENABLE_STATES excludes) to run a fresh judge
  // attempt. The second `terminal → running` transition besides debate_resumed.
  debate_rejudged: { from: TERMINAL_STATES, to: 'running' },
  floor_prepared: { from: 'running', to: 'running' },
  debate_forked: { from: 'running', to: 'running' },
  challenge_raised: { from: 'running', to: 'running' },
  challenge_answered: { from: 'running', to: 'running' },
  final_line_recorded: { from: 'running', to: 'running' },
};
Object.values(raw).forEach((t) => Object.freeze(t));
export const STATE_TRANSITIONS: Readonly<
  Record<EventType, Readonly<{ from: DebateState | readonly DebateState[]; to: DebateState }>>
> = Object.freeze(raw);

const TERMINAL_SET: ReadonlySet<DebateState> = new Set(TERMINAL_STATES);

export class IllegalTransitionError extends Error {
  public readonly current: DebateState;
  public readonly eventType: EventType;
  public readonly expectedFrom: DebateState | readonly DebateState[];
  constructor(current: DebateState, eventType: EventType, expectedFrom: DebateState | readonly DebateState[]) {
    const want = Array.isArray(expectedFrom) ? expectedFrom.map((s) => `'${s}'`).join(' or ') : `'${expectedFrom}'`;
    super(`Illegal transition: ${eventType} requires state ${want}, but the debate is '${current}'`);
    this.name = 'IllegalTransitionError';
    this.current = current;
    this.eventType = eventType;
    this.expectedFrom = expectedFrom;
  }
}

/**
 * Throw unless `eventType` is legal from `current`. This is the guard the
 * engine calls before persisting any event, so a terminal debate cannot be
 * appended to and debate_started cannot re-run.
 */
export function assertLegalTransition(current: DebateState, eventType: EventType): void {
  const expectedFrom = STATE_TRANSITIONS[eventType].from;
  const legal = Array.isArray(expectedFrom) ? expectedFrom.includes(current) : current === expectedFrom;
  if (!legal) {
    throw new IllegalTransitionError(current, eventType, expectedFrom);
  }
}

export function targetState(eventType: EventType): DebateState {
  return STATE_TRANSITIONS[eventType].to;
}

/** True when the event moves the lifecycle (from !== to), so a setState is due. */
export function changesState(eventType: EventType): boolean {
  const { from, to } = STATE_TRANSITIONS[eventType];
  return from !== to;
}

export function isTerminal(state: DebateState): boolean {
  return TERMINAL_SET.has(state);
}
