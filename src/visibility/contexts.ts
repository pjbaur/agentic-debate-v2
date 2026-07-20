import type { DebaterRoleKey } from '../events/enums.js';
import type { CurveballInjectedPayload, TurnAcceptedPayload } from '../events/types.js';
import type { StoredEvent } from '../store/sqlite.js';

/**
 * Reconstruct the visible transcript from a debate's event stream.
 *
 * There are two views, and Phase 8c makes them deliberately asymmetric:
 *
 * - The **judge** sees the accepted-turn transcript only (`buildJudgeContext`):
 *   rejected attempts (turn_rejected carries a reason code, never leaked), the
 *   judge's own RFD, all internal state, AND moderator interventions are
 *   excluded by construction. The judge evaluates debater argument merit, not
 *   moderator prompts.
 * - The **debaters** see the accepted-turn transcript PLUS each moderator
 *   curveball question (`buildDebaterContext`, Phase 8c): a curveball is
 *   surfaced so the stalled speaker can respond to the reframe. Only the
 *   question text surfaces — the curveball rationale and every stall_detected
 *   rationale stay engine-internal.
 *
 * Both functions filter by event_type rather than trusting callers to pass a
 * pre-filtered stream; this is the enforcement point for the visibility rule.
 */

/** One ordered line of a rendered transcript, keyed by its stream position. */
interface TranscriptLine {
  seq: number;
  text: string;
}

/** Accepted-turn lines: `<speaker>: <text>`, in sequence order. */
function acceptedLines(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): TranscriptLine[] {
  return events
    .filter((event) => event.event_type === 'turn_accepted')
    .map((event) => {
      const payload = event.payload as TurnAcceptedPayload;
      return {
        seq: event.sequence_number,
        text: `${speakerNames[payload.role_key]}: ${payload.text}`,
      };
    });
}

/**
 * Moderator curveball lines (Phase 8c): one per `curveball_injected`, rendered
 * `Moderator (question for <target>): <question>`. Only the question surfaces;
 * the rationale is moderator reasoning and stays internal. Both debaters see
 * every curveball (symmetric) regardless of which speaker it targets.
 */
function curveballLines(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): TranscriptLine[] {
  return events
    .filter((event) => event.event_type === 'curveball_injected')
    .map((event) => {
      const payload = event.payload as CurveballInjectedPayload;
      const target = speakerNames[payload.role_key];
      return {
        seq: event.sequence_number,
        text: `Moderator (question for ${target}): ${payload.question}`,
      };
    });
}

function render(lines: TranscriptLine[]): string {
  return [...lines].sort((a, b) => a.seq - b.seq).map((line) => line.text).join('\n\n');
}

/**
 * The context a debater is given before producing a turn: accepted turns plus
 * moderator curveball questions (Phase 8c), merged in sequence order. The
 * curveball appears at its stream position so the stalled speaker meets the
 * reframe before their next attempt.
 */
export function buildDebaterContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return render([...acceptedLines(events, speakerNames), ...curveballLines(events, speakerNames)]);
}

/** The context the judge evaluates: the accepted-turn transcript only. */
export function buildJudgeContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return render(acceptedLines(events, speakerNames));
}
