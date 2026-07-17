import { Value } from '@sinclair/typebox/value';
import { ACTOR_TYPES, EVENT_TYPES, type ActorType, type EventType } from './enums.js';
import { EVENT_PAYLOAD_SCHEMAS } from './schemas/index.js';
import type { DebateEvent } from './types.js';

declare const validatedBrand: unique symbol;

/**
 * An event that has passed validateEvent. The brand is unforgeable outside
 * this module, and SqliteStore.appendEvent accepts nothing else — so an
 * unvalidated event cannot reach the database by any path.
 */
export type ValidatedEvent<E extends EventType = EventType> = DebateEvent<E> & {
  readonly [validatedBrand]: true;
};

export class EventValidationError extends Error {
  public readonly event_type: string;
  public readonly issues: string[];

  constructor(eventType: string, issues: string[]) {
    super(`Invalid ${eventType} event: ${issues.join('; ')}`);
    this.name = 'EventValidationError';
    this.event_type = eventType;
    this.issues = issues;
  }
}

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(EVENT_TYPES);
const ACTOR_TYPE_SET: ReadonlySet<string> = new Set(ACTOR_TYPES);

/**
 * Validate an event's envelope and its payload against the per-type schema.
 *
 * Dispatching on event_type is the whole point: the predecessor validated the
 * envelope but not the payload for its first several months, which made the
 * event store a JSON dump with extra steps.
 *
 * @throws EventValidationError with every issue found, not just the first.
 */
export function validateEvent<E extends EventType>(event: DebateEvent<E>): ValidatedEvent<E> {
  const issues: string[] = [];

  if (typeof event.debate_id !== 'string' || event.debate_id.length === 0) {
    issues.push('debate_id must be a non-empty string');
  }

  if (!EVENT_TYPE_SET.has(event.event_type)) {
    // Without a known event_type there is no schema to dispatch to, so this
    // is fatal on its own — report it alone rather than cascading.
    throw new EventValidationError(String(event.event_type), [
      `unknown event_type: ${String(event.event_type)}`,
    ]);
  }

  if (!ACTOR_TYPE_SET.has(event.actor_type as ActorType)) {
    issues.push(`unknown actor_type: ${String(event.actor_type)}`);
  }

  if (event.actor_id !== null && typeof event.actor_id !== 'string') {
    issues.push('actor_id must be a string or null');
  }

  const schema = EVENT_PAYLOAD_SCHEMAS[event.event_type];
  for (const error of Value.Errors(schema, event.payload)) {
    issues.push(`${error.path || '/'} ${error.message}`);
  }

  if (issues.length > 0) {
    throw new EventValidationError(event.event_type, issues);
  }

  return event as ValidatedEvent<E>;
}
