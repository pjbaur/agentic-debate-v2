import type { StoredEvent } from '../store/sqlite.js';
import type { TurnAcceptedPayload } from '../events/types.js';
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
