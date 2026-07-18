import { Value } from '@sinclair/typebox/value';
import { ACTOR_TYPES, EVENT_TYPES, type ActorType, type EventType } from './enums.js';
import { EVENT_PAYLOAD_SCHEMAS } from './schemas/index.js';
import type { DebateEvent } from './types.js';

declare const validatedBrand: unique symbol;

/**
 * An event that has passed validateEvent. The guarantee is layered, not a
 * single mechanism:
 *
 * - The `[validatedBrand]` type gives compile-time ergonomics: functions
 *   that require a ValidatedEvent won't accept a plain DebateEvent by
 *   accident, and that catches the common, unintentional misuse.
 * - It does NOT make the brand unforgeable. ValidatedEvent is a structural
 *   subtype of DebateEvent, so a caller can write `raw as ValidatedEvent`
 *   in one step with zero diagnostics — no `as unknown as` needed. That is
 *   a standard limitation of TypeScript branded types, not a bug here.
 * - The runtime fact is the module-private `validatedEvents` WeakSet.
 *   validateEvent registers the exact object it returns. assertValidated
 *   checks membership by object identity, so a deliberate `as` cast
 *   produces an object the registry never saw and gets rejected at the
 *   store boundary. A structurally-identical clone (e.g. `{...validated}`)
 *   is likewise treated as unvalidated — that's intended, since the clone
 *   never went through validateEvent either.
 */
export type ValidatedEvent<E extends EventType = EventType> = DebateEvent<E> & {
  readonly [validatedBrand]: true;
};

const validatedEvents = new WeakSet<object>();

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

export class UnvalidatedEventError extends Error {
  constructor() {
    super('Event did not come from validateEvent — it is not registered as validated.');
    this.name = 'UnvalidatedEventError';
  }
}

/**
 * Assert that `event` is the exact object returned by validateEvent.
 *
 * This is the runtime enforcement behind ValidatedEvent: the type brand
 * alone can be forged with a cast, but only validateEvent adds an object
 * to the registry, so a forged cast or a structural clone fails here.
 *
 * @throws UnvalidatedEventError if `event` was never returned by validateEvent.
 */
export function assertValidated(event: object): void {
  if (!validatedEvents.has(event)) {
    throw new UnvalidatedEventError();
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
    // is fatal on its own — there's no payload schema to keep checking
    // against. But envelope issues already accumulated (e.g. a blank
    // debate_id) must still be reported, not discarded.
    issues.push(`unknown event_type: ${String(event.event_type)}`);
    throw new EventValidationError(String(event.event_type), issues);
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

  validatedEvents.add(event);
  return event as ValidatedEvent<E>;
}
