import type { StoredEvent } from '../store/sqlite.js';
import { DEBATER_ROLE_KEYS, type DebaterRoleKey } from '../events/enums.js';
import type {
  ConfigSnapshot, RoundStartedPayload, RoundCompletedPayload, TurnAcceptedPayload,
} from '../events/types.js';
import { UsageTracker, type UsageSummary } from './usage.js';

const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'debate_completed',
  'debate_failed',
  'debate_aborted',
]);

/** Rebuild a UsageTracker from a stored stream so a resumed run's terminal
 *  event summarizes the whole debate. Seeds exactly from the last terminal
 *  event's usage_summary when present (the failed/aborted case); otherwise, for
 *  a crashed 'running' debate with no terminal event, reconstructs by-role
 *  tokens from accepted turns and the call count from every attempt + judge
 *  event. The crash case loses only the tokens of pre-crash empty/length
 *  rejected attempts (timeouts carry none) — inherent to a mid-flight crash. */
export function rebuildUsage(events: StoredEvent[]): UsageTracker {
  const tracker = new UsageTracker();
  const terminal = [...events].reverse().find((e) => TERMINAL_EVENT_TYPES.has(e.event_type));
  if (terminal) {
    tracker.seedFrom((terminal.payload as { usage_summary: UsageSummary }).usage_summary);
    return tracker;
  }
  for (const e of events) {
    if (e.event_type === 'turn_accepted') {
      const p = e.payload as TurnAcceptedPayload;
      tracker.record(p.role_key, p.usage);
    }
  }
  const callsWithoutTokens = events.filter(
    (e) => e.event_type === 'turn_rejected'
      || e.event_type === 'final_result_recorded'
      || e.event_type === 'judge_evaluation_failed',
  ).length;
  for (let i = 0; i < callsWithoutTokens; i++) tracker.recordCallOnly();
  return tracker;
}

export type NextAction =
  | { kind: 'start_round'; round: number }
  | { kind: 'run_turn'; round: number; roleKey: DebaterRoleKey }
  | { kind: 'complete_round'; round: number }
  | { kind: 'run_judge' }
  | { kind: 'complete_debate' };

/** The single next protocol step implied by the stream. Pure and total over any
 *  reachable partial stream; each action strictly advances the stream, so the
 *  driver loop that consumes it always terminates. */
export function nextAction(events: StoredEvent[], config: ConfigSnapshot): NextAction {
  const lastRound = events
    .filter((e) => e.event_type === 'round_started')
    .reduce((m, e) => Math.max(m, (e.payload as RoundStartedPayload).round), 0);

  if (lastRound === 0) return { kind: 'start_round', round: 1 };

  const completed = new Set(
    events.filter((e) => e.event_type === 'round_completed').map((e) => (e.payload as RoundCompletedPayload).round),
  );

  if (completed.has(lastRound)) {
    if (lastRound < config.max_rounds) return { kind: 'start_round', round: lastRound + 1 };
    return judgePhase(events, config);
  }

  const acceptedInRound = events.filter(
    (e) => e.event_type === 'turn_accepted' && (e.payload as TurnAcceptedPayload).round === lastRound,
  ).length;

  if (acceptedInRound < DEBATER_ROLE_KEYS.length) {
    // Non-null: acceptedInRound is in-bounds per the guard above; noUncheckedIndexedAccess
    // can't see that from a variable index.
    return { kind: 'run_turn', round: lastRound, roleKey: DEBATER_ROLE_KEYS[acceptedInRound]! };
  }
  return { kind: 'complete_round', round: lastRound };
}

function judgePhase(events: StoredEvent[], config: ConfigSnapshot): NextAction {
  if (!config.judge_enabled) return { kind: 'complete_debate' };
  const judgeDone = events.some(
    (e) => e.event_type === 'final_result_recorded' || e.event_type === 'judge_evaluation_failed',
  );
  return judgeDone ? { kind: 'complete_debate' } : { kind: 'run_judge' };
}
