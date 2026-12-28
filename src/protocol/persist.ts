import type { DebateState, EventType } from '../events/enums.js';
import { validateEvent } from '../events/validate.js';
import type { DebateEvent } from '../events/types.js';
import type { SqliteStore } from '../store/sqlite.js';
import { assertLegalTransition, changesState, targetState } from './machine.js';

/** Where a driver is: which stream (by when it was started), and the last sequence
 *  number it has read or written there. */
export interface StreamCursor {
  start: string;
  last: number;
}

/**
 * Persist the opening debate_started event: create the debate row (pending),
 * append the validated event, and move to running — all in one transaction, so
 * a failure leaves neither a half-created debate nor an orphan event. The legal
 * transition and the validation happen before the transaction opens, since the
 * transaction callback must stay synchronous. `cursor` is set to the new stream.
 */
export function persistStart(store: SqliteStore, event: DebateEvent<'debate_started'>, cursor?: StreamCursor): DebateState {
  assertLegalTransition('pending', 'debate_started');
  const validated = validateEvent(event);
  store.transact((tx) => {
    store.createDebate(tx, event.debate_id, 'pending');
    const last = store.appendEvent(tx, validated);
    store.setState(tx, event.debate_id, 'running');
    if (cursor) Object.assign(cursor, { start: store.readStream(event.debate_id)[0]!.created_at, last });
  });
  return 'running';
}

/**
 * Persist any subsequent event. assertLegalTransition runs first (the store
 * enforces payload validity, not lifecycle legality), then the event is
 * validated, then appended — and the state is advanced only when the event
 * actually moves the lifecycle. Returns the state after the event.
 *
 * `cursor` is where the caller believes the stream ends. It is checked inside the
 * transaction and moved on success, so of two drivers of one debate only one can
 * append; the other stops with StreamMovedError.
 */
export function persistEvent<E extends EventType>(
  store: SqliteStore,
  currentState: DebateState,
  event: DebateEvent<E>,
  cursor?: StreamCursor,
): DebateState {
  assertLegalTransition(currentState, event.event_type);
  const validated = validateEvent(event);
  const next = targetState(event.event_type);
  const appended = store.transact((tx) => {
    const seq = store.appendEvent(tx, validated, cursor);
    if (changesState(event.event_type)) {
      store.setState(tx, event.debate_id, next);
    }
    return seq;
  });
  if (cursor) cursor.last = appended;
  return next;
}
