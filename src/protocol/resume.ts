import type { StoredEvent } from '../store/sqlite.js';
import { DEBATER_ROLE_KEYS, type DebaterRoleKey } from '../events/enums.js';
import { FLOOR_AFTER_ROUND, formatOf, isFork } from '../format/lastWord.js';
import type {
  ChallengeAnsweredPayload, ChallengeRaisedPayload, ConfigSnapshot, FinalLineRecordedPayload, FinalResultRecordedPayload, FloorPreparedPayload, RoundStartedPayload, RoundCompletedPayload, StallDetectedPayload,
  CurveballInjectedPayload, JudgeEvaluationFailedPayload, JudgeResultRecordedPayload, JudgeResultFailedPayload, TurnAcceptedPayload, TurnRejectedPayload,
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
  // A fork starts counting after its debate_forked: the copied turns were paid for
  // by the parent.
  let splitIdx = events.findIndex((e) => e.event_type === 'debate_forked') + 1;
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
    } else if (e.event_type === 'floor_prepared') {
      const p = e.payload as FloorPreparedPayload;
      tracker.record('moderator', p.usage, p.calls);
    } else if (e.event_type === 'challenge_answered') {
      const p = e.payload as ChallengeAnsweredPayload;
      tracker.record(p.role_key, p.usage);
    } else if (e.event_type === 'final_line_recorded') {
      const p = e.payload as FinalLineRecordedPayload;
      tracker.record(p.role_key, p.usage, p.calls);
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
    } else if (e.event_type === 'final_result_recorded' || e.event_type === 'judge_evaluation_failed') {
      // Only a `last_word_v1` verdict says what it used; a classic one is a call without tokens.
      const p = e.payload as FinalResultRecordedPayload | JudgeEvaluationFailedPayload;
      if (p.usage) tracker.record('judge', p.usage, p.calls);
      else tracker.recordCallOnly();
    } else if (e.event_type === 'turn_rejected') {
      tracker.recordCallOnly();
    } else if (e.event_type === 'debate_rejudged') {
      // Phase A: reopening a debate for a fresh judge attempt makes NO LLM call —
      // it is an operator action. Explicit no-op branch (the fresh attempt's judge
      // calls fold via their own events above). Because the seed is always the LAST
      // terminal event and only post-terminal events are folded, an attempt's
      // aggregate can never be double-counted with the seed — so at judge_count=1
      // (and whenever the seed covers the attempt) a rejudge adds no phantom call.
      // (A crash-after-aggregate PANEL resume still counts N per-judge record()s
      // plus the aggregate's recordCallOnly() — the pre-existing Phase-9 lossy
      // resume model, independent of rejudge.)
    }
  }
  return tracker;
}

/** The attempts already rejected of the turn the stream ends in. Reopening a debate is
 *  an event of its own, so after an explicit resume there are none. */
export function trailingRejections(events: StoredEvent[]): TurnRejectedPayload[] {
  let from = events.length;
  while (events[from - 1]?.event_type === 'turn_rejected') from--;
  return events.slice(from).map((e) => e.payload as TurnRejectedPayload);
}

/** The current judge attempt number, a pure function of the stream: the first
 *  pass is attempt 1; each `debate_rejudged` opens a new attempt (Phase A). */
export function currentAttempt(events: StoredEvent[]): number {
  return 1 + events.filter((e) => e.event_type === 'debate_rejudged').length;
}

/** The events belonging to the current judge attempt window: everything after
 *  the last `debate_rejudged` (or the whole stream when never rejudged). The
 *  judge phase scopes "how many judges have run?" and "is the judge done?" to
 *  this window so a re-run starts a fresh panel instead of seeing the prior
 *  attempt's judge events as already-done (Phase A). */
export function eventsInCurrentAttempt(events: StoredEvent[]): StoredEvent[] {
  let lastRejudgeIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.event_type === 'debate_rejudged') {
      lastRejudgeIdx = i;
      break;
    }
  }
  return events.slice(lastRejudgeIdx + 1);
}

export type NextAction =
  | { kind: 'start_round'; round: number }
  | { kind: 'run_turn'; round: number; roleKey: DebaterRoleKey }
  | { kind: 'complete_round'; round: number }
  // `last_word_v1` steps; never returned for a classic debate.
  | { kind: 'prepare_floor' }
  | { kind: 'answer_challenge'; roleKey: DebaterRoleKey }
  | { kind: 'final_line'; roleKey: DebaterRoleKey }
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
    const step = formatOf(events) ? formatStep(events, lastRound, config) : null;
    if (step) return step;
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

/** What the format inserts after a completed round, if it is still to be done. */
function formatStep(events: StoredEvent[], lastRound: number, config: ConfigSnapshot): NextAction | null {
  const find = (type: string) => events.find((e) => e.event_type === type);
  if (lastRound === FLOOR_AFTER_ROUND) {
    if (!isFork(events)) return find('floor_prepared') ? null : { kind: 'prepare_floor' };
    const challenge = find('challenge_raised');
    if (challenge && !find('challenge_answered')) {
      return { kind: 'answer_challenge', roleKey: (challenge.payload as ChallengeRaisedPayload).role_key };
    }
  }
  if (lastRound === config.max_rounds) {
    const sealed = events
      .filter((e) => e.event_type === 'final_line_recorded')
      .map((e) => (e.payload as FinalLineRecordedPayload).role_key);
    const roleKey = DEBATER_ROLE_KEYS.find((role) => !sealed.includes(role));
    if (roleKey) return { kind: 'final_line', roleKey };
  }
  return null;
}

function judgePhase(events: StoredEvent[], config: ConfigSnapshot): NextAction {
  if (!config.judge_enabled) return { kind: 'complete_debate' };
  // Phase A: scope the "judge done?" check to the current attempt window (events
  // after the last debate_rejudged). A prior attempt's aggregate is outside the
  // window, so a re-judged debate re-enters run_judge for a fresh attempt. With no
  // debate_rejudged the window is the whole stream (single-pass unchanged).
  const judgeDone = eventsInCurrentAttempt(events).some(
    (e) => e.event_type === 'final_result_recorded' || e.event_type === 'judge_evaluation_failed',
  );
  return judgeDone ? { kind: 'complete_debate' } : { kind: 'run_judge' };
}
