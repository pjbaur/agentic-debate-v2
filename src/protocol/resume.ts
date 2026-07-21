import type { StoredEvent } from '../store/sqlite.js';
import { DEBATER_ROLE_KEYS, type DebaterRoleKey } from '../events/enums.js';
import type {
  ConfigSnapshot, RoundStartedPayload, RoundCompletedPayload, StallDetectedPayload,
  CurveballInjectedPayload, JudgeResultRecordedPayload, JudgeResultFailedPayload, TurnAcceptedPayload,
} from '../events/types.js';
import { UsageTracker, type UsageSummary } from './usage.js';

const TERMINAL_EVENT_TYPES: ReadonlySet<string> = new Set([
  'debate_completed',
  'debate_failed',
  'debate_aborted',
]);

/** Rebuild a UsageTracker from a stored stream so a resumed run's terminal
 *  event summarizes the whole debate. Seeds from the last terminal event's
 *  usage_summary when present, then folds in usage recorded after it — see
 *  the inline comments below for why both halves are needed. */
export function rebuildUsage(events: StoredEvent[]): UsageTracker {
  const tracker = new UsageTracker();
  // Seed from the last terminal event's summary (authoritative at stop time),
  // then fold in any usage recorded AFTER it. A single resume has no post-terminal
  // work yet (exact by seed); a nested resume (resume, make progress, crash again)
  // leaves accepted turns past a stale terminal event that the seed alone would
  // miss. With no terminal event (a first crash), splitIdx stays 0 and this
  // reconstructs the whole stream. Pre-crash empty/length rejected-attempt tokens
  // are still lost (not carried on turn_rejected); timeouts carry none.
  let splitIdx = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e && TERMINAL_EVENT_TYPES.has(e.event_type)) {
      tracker.seedFrom((e.payload as { usage_summary: UsageSummary }).usage_summary);
      splitIdx = i + 1;
      break;
    }
  }
  for (const e of events.slice(splitIdx)) {
    if (e.event_type === 'turn_accepted') {
      const p = e.payload as TurnAcceptedPayload;
      tracker.record(p.role_key, p.usage);
    } else if (e.event_type === 'stall_detected') {
      // A moderator stall-detection call that found a stall carries its own
      // usage (Phase 8a); fold it into the moderator bucket. A non-stalled
      // moderator call leaves no event, so its tokens are lossy on resume — the
      // same lossy-resume model already documented above for rejected attempts.
      const p = e.payload as StallDetectedPayload;
      tracker.record('moderator', p.usage);
    } else if (e.event_type === 'curveball_injected') {
      // A moderator curveball-authoring call that produced a question carries its
      // own usage (Phase 8b); fold it into the same moderator bucket. A curveball
      // whose authoring produced no event (blank question) is lossy on resume,
      // exactly like a non-stalled call above.
      const p = e.payload as CurveballInjectedPayload;
      tracker.record('moderator', p.usage);
    } else if (e.event_type === 'judge_result_recorded') {
      // A panel judge's successful call carries its own usage (Phase 9a); fold it
      // into the judge bucket. (At judge_count === 1 no per-judge event exists, so
      // resume is byte-identical to pre-9a — the single judge's tokens were in the
      // live tracker and the terminal summary, lossy on resume exactly as before.)
      const p = e.payload as JudgeResultRecordedPayload;
      tracker.record('judge', p.usage);
    } else if (e.event_type === 'judge_result_failed') {
      // A panel judge's failed call also carries usage (unlike the aggregate
      // judge_evaluation_failed, which carries none); fold it into the judge bucket.
      const p = e.payload as JudgeResultFailedPayload;
      tracker.record('judge', p.usage);
    } else if (
      e.event_type === 'turn_rejected'
      || e.event_type === 'final_result_recorded'
      || e.event_type === 'judge_evaluation_failed'
    ) {
      tracker.recordCallOnly();
    }
  }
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
