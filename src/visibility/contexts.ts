import type { DebaterRoleKey } from '../events/enums.js';
import type { TurnAcceptedPayload } from '../events/types.js';
import type { StoredEvent } from '../store/sqlite.js';

/**
 * Reconstruct the visible transcript from a debate's event stream: the text of
 * accepted turns only, in sequence order, labeled by speaker name.
 *
 * Both debaters and the judge see exactly this — the accepted turns and nothing
 * else. Rejected attempts (turn_rejected carries a reason code, never leaked),
 * the judge's own RFD, and all internal state are excluded by construction: the
 * function reads only turn_accepted events. This is the enforcement point for
 * the design's strict visibility rule, so it filters by event_type rather than
 * trusting callers to pass a pre-filtered stream.
 */
function acceptedTranscript(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return [...events]
    .filter((event) => event.event_type === 'turn_accepted')
    .sort((a, b) => a.sequence_number - b.sequence_number)
    .map((event) => {
      const payload = event.payload as TurnAcceptedPayload;
      const name = speakerNames[payload.role_key];
      return `${name}: ${payload.text}`;
    })
    .join('\n\n');
}

/** The context a debater is given before producing a turn. Accepted turns only. */
export function buildDebaterContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return acceptedTranscript(events, speakerNames);
}

/** The context the judge evaluates at the end. The same accepted transcript. */
export function buildJudgeContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return acceptedTranscript(events, speakerNames);
}
