import type { DebateState, EventType } from '../events/enums.js';
import { validateEvent } from '../events/validate.js';
import type { DebateEvent } from '../events/types.js';
import type { SqliteStore } from '../store/sqlite.js';
import { assertLegalTransition, changesState, targetState } from './machine.js';

/**
 * Persist the opening debate_started event: create the debate row (pending),
 * append the validated event, and move to running — all in one transaction, so
 * a failure leaves neither a half-created debate nor an orphan event. The legal
 * transition and the validation happen before the transaction opens, since the
 * transaction callback must stay synchronous.
 */
export function persistStart(store: SqliteStore, event: DebateEvent<'debate_started'>): DebateState {
  assertLegalTransition('pending', 'debate_started');
  const validated = validateEvent(event);
  store.transact((tx) => {
    store.createDebate(tx, event.debate_id, 'pending');
    store.appendEvent(tx, validated);
    store.setState(tx, event.debate_id, 'running');
  });
  return 'running';
}

/**
 * Persist any subsequent event. assertLegalTransition runs first (the store
 * enforces payload validity, not lifecycle legality), then the event is
 * validated, then appended — and the state is advanced only when the event
 * actually moves the lifecycle. Returns the state after the event.
 */
export function persistEvent<E extends EventType>(
  store: SqliteStore,
  currentState: DebateState,
  event: DebateEvent<E>,
): DebateState {
  assertLegalTransition(currentState, event.event_type);
  const validated = validateEvent(event);
  const next = targetState(event.event_type);
  store.transact((tx) => {
    store.appendEvent(tx, validated);
    if (changesState(event.event_type)) {
      store.setState(tx, event.debate_id, next);
    }
  });
  return next;
}
