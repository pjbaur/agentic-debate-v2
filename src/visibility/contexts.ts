import type { DebaterRoleKey } from '../events/enums.js';
import type { ChallengeAnsweredPayload, ChallengeRaisedPayload, CurveballInjectedPayload, TurnAcceptedPayload } from '../events/types.js';
import { formatOf, oneLine } from '../format/lastWord.js';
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
 * A visitor's challenge and its answer (`last_word_v1`) were said in the room, so
 * both views carry them. The stance marker, the floor options, the sealed final
 * lines and the epilogue appear in neither.
 *
 * Both functions filter by event_type rather than trusting callers to pass a
 * pre-filtered stream; this is the enforcement point for the visibility rule.
 */

/** One ordered line of a rendered transcript, keyed by its stream position. */
interface TranscriptLine {
  seq: number;
  text: string;
}

/** One thing said in the room, by a debater or by a visitor. */
export type RoomLine =
  | { kind: 'turn'; seq: number; role_key: DebaterRoleKey; round: number; text: string }
  | { kind: 'challenge'; seq: number; role_key: DebaterRoleKey; quote: string; case: string; text: string }
  | { kind: 'answer'; seq: number; role_key: DebaterRoleKey; text: string };

/**
 * Everything a debater or the judge may know was said, in stream order. In a
 * formatted debate each speech is one line, so that none can carry a line that looks
 * like the next speech. A classic debate keeps its text as it is.
 */
export function roomLines(events: readonly StoredEvent[]): RoomLine[] {
  const said = formatOf(events) ? oneLine : (text: string): string => text;
  return events.flatMap((event): RoomLine[] => {
    const seq = event.sequence_number;
    switch (event.event_type) {
      case 'turn_accepted': {
        const { role_key, round, text } = event.payload as TurnAcceptedPayload;
        return [{ kind: 'turn', seq, role_key, round, text: said(text) }];
      }
      case 'challenge_raised': {
        const { role_key, ...raised } = event.payload as ChallengeRaisedPayload;
        const [quote, text] = [said(raised.quote), said(raised.text)];
        return [{ kind: 'challenge', seq, role_key, quote, case: text, text: `You said "${quote}" ${text}` }];
      }
      case 'challenge_answered': {
        const { role_key, text } = event.payload as ChallengeAnsweredPayload;
        return [{ kind: 'answer', seq, role_key, text: said(text) }];
      }
      default:
        return [];
    }
  });
}

/** Spoken lines: `<speaker>: <text>`, in sequence order. */
function spokenLines(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): TranscriptLine[] {
  return roomLines(events).map((line) => {
    const name = speakerNames[line.role_key];
    return { seq: line.seq, text: `${line.kind === 'challenge' ? `A reader, to ${name}` : name}: ${line.text}` };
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
  return render([...spokenLines(events, speakerNames), ...curveballLines(events, speakerNames)]);
}

/** The context the judge evaluates: what was said in the room, nothing else. */
export function buildJudgeContext(
  events: StoredEvent[],
  speakerNames: Record<DebaterRoleKey, string>,
): string {
  return render(spokenLines(events, speakerNames));
}
