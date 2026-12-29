import { randomUUID } from 'node:crypto';
import type { DebaterRoleKey } from '../events/enums.js';
import { CHALLENGE_TEXT_MAX, QUOTE_MAX } from '../events/schemas/common.js';
import type { ConfigSnapshot, DebateEvent, DebateStartedPayload, RoundCompletedPayload, RoundStartedPayload, TurnAcceptedPayload } from '../events/types.js';
import { validateEvent } from '../events/validate.js';
import { assertFormatConfig, findVerbatim, FLOOR_AFTER_ROUND, formatOf, isFork, oneLine } from '../format/lastWord.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

export interface Challenge {
  role_key: DebaterRoleKey;
  /** Sequence number of the challenged turn in the PARENT stream. */
  turn_seq: number;
  quote: string;
  text: string;
}

export class ForkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForkError';
  }
}

/** Belongs to the shared beginning: the start, and round 1 without its rejected attempts. */
function isPrefix(e: StoredEvent): boolean {
  switch (e.event_type) {
    case 'debate_started':
      return true;
    case 'round_started':
    case 'turn_accepted':
    case 'round_completed':
      return (e.payload as RoundStartedPayload | TurnAcceptedPayload | RoundCompletedPayload).round <= FLOOR_AFTER_ROUND;
    default:
      return false;
  }
}

/**
 * Hold a speaker to one sentence: copy the parent's opening round into a new
 * debate and put the challenge to it, in one transaction. The parent is only
 * read. Makes no call; drive the returned debate with `resumeDebate`.
 *
 * `config` is what the fork runs with; without it, the parent's. A copied opening
 * that was written by another model than the fork's then says so.
 */
export function forkWithChallenge(
  store: SqliteStore,
  parentId: string,
  challenge: Challenge,
  debateId: string = randomUUID(),
  config?: ConfigSnapshot,
): string {
  if (config) assertFormatConfig(config);
  const parent = store.readStream(parentId);
  if (parent.length === 0) throw new ForkError(`no debate to challenge: ${parentId}`);
  if (!formatOf(parent)) throw new ForkError(`debate ${parentId} has no format that takes a challenge`);
  if (isFork(parent)) throw new ForkError(`debate ${parentId} already carries a challenge; challenge its parent instead`);
  const prefix = parent.filter(isPrefix);
  const last = prefix.at(-1)!;
  if (last.event_type !== 'round_completed') throw new ForkError(`the openings of debate ${parentId} are not finished`);

  // Rejected attempts are not copied, so the turn may sit at another number here.
  const index = prefix.findIndex(
    (e) => e.event_type === 'turn_accepted' && e.sequence_number === challenge.turn_seq
      && (e.payload as TurnAcceptedPayload).role_key === challenge.role_key,
  );
  if (index === -1) throw new ForkError('the challenged sentence is not from an opening by that speaker');
  const quote = findVerbatim(oneLine((prefix[index]!.payload as TurnAcceptedPayload).text), oneLine(challenge.quote));
  if (quote === null || quote.length > QUOTE_MAX) throw new ForkError('the quote is not a sentence the speaker said');
  const text = oneLine(challenge.text);
  if (text.length === 0 || text.length > CHALLENGE_TEXT_MAX) {
    throw new ForkError(`the case must be 1 to ${CHALLENGE_TEXT_MAX} characters long`);
  }

  const forked: DebateEvent<'debate_forked'> = {
    debate_id: debateId, event_type: 'debate_forked', actor_type: 'engine', actor_id: null,
    payload: { parent_id: parentId, parent_seq: last.sequence_number },
  };
  const raised: DebateEvent<'challenge_raised'> = {
    debate_id: debateId, event_type: 'challenge_raised', actor_type: 'audience', actor_id: null,
    payload: { role_key: challenge.role_key, turn_seq: index + 1, quote, text },
  };
  const { model: writers } = (parent[0]!.payload as DebateStartedPayload).config;
  const underConfig = (e: StoredEvent): unknown => {
    if (config && e.event_type === 'debate_started') return { ...(e.payload as DebateStartedPayload), config };
    if (config && e.event_type === 'turn_accepted') {
      const p = e.payload as TurnAcceptedPayload;
      const model = p.model ?? writers[p.role_key];
      return model === config.model[p.role_key] ? p : { ...p, model };
    }
    return e.payload;
  };
  const copied = prefix.map((e) => ({
    debate_id: debateId, event_type: e.event_type, actor_type: e.actor_type, actor_id: e.actor_id, payload: underConfig(e),
  }) as DebateEvent);
  const events = [...copied, forked, raised].map((e) => validateEvent(e as DebateEvent));
  store.transact((tx) => {
    // Deleted while this was prepared: a fork must not outlive its parent.
    if (store.readState(parentId) === null) throw new ForkError(`no debate to challenge: ${parentId}`);
    store.createDebate(tx, debateId, 'pending');
    for (const event of events) store.appendEvent(tx, event);
    store.setState(tx, debateId, 'running');
  });
  return debateId;
}
