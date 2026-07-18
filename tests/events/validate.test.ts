import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVENT_TYPES } from '@/events/enums.js';
import {
  validateEvent,
  EventValidationError,
  assertValidated,
  UnvalidatedEventError,
  type ValidatedEvent,
} from '@/events/validate.js';
import type { DebateEvent } from '@/events/types.js';

const FIXTURES = fileURLToPath(new URL('./fixtures', import.meta.url));

function readFixture(eventType: string, kind: 'valid' | 'invalid'): unknown[] {
  const path = join(FIXTURES, eventType, `${kind}.json`);
  return JSON.parse(readFileSync(path, 'utf-8')) as unknown[];
}

describe('validateEvent', () => {
  it('has a fixture directory for every event type', () => {
    // The predecessor's per-type valid/invalid fixture pattern, kept. This
    // meta-assertion is what stops a new event type from shipping untested.
    const dirs = readdirSync(FIXTURES).sort();
    expect(dirs).toEqual([...EVENT_TYPES].sort());
    for (const eventType of EVENT_TYPES) {
      expect(existsSync(join(FIXTURES, eventType, 'valid.json'))).toBe(true);
      expect(existsSync(join(FIXTURES, eventType, 'invalid.json'))).toBe(true);
    }
  });

  for (const eventType of EVENT_TYPES) {
    it(`accepts every valid ${eventType} fixture`, () => {
      const cases = readFixture(eventType, 'valid');
      expect(cases.length).toBeGreaterThan(0);
      for (const payload of cases) {
        const event = {
          debate_id: 'd1',
          event_type: eventType,
          actor_type: 'engine',
          actor_id: null,
          payload,
        } as unknown as DebateEvent;
        expect(() => validateEvent(event), JSON.stringify(payload)).not.toThrow();
      }
    });

    it(`rejects every invalid ${eventType} fixture`, () => {
      const cases = readFixture(eventType, 'invalid');
      expect(cases.length).toBeGreaterThan(0);
      for (const payload of cases) {
        const event = {
          debate_id: 'd1',
          event_type: eventType,
          actor_type: 'engine',
          actor_id: null,
          payload,
        } as unknown as DebateEvent;
        expect(() => validateEvent(event), JSON.stringify(payload)).toThrow(
          EventValidationError,
        );
      }
    });
  }

  it('rejects an unknown event type', () => {
    const event = {
      debate_id: 'd1',
      event_type: 'debate_vibed',
      actor_type: 'engine',
      actor_id: null,
      payload: {},
    } as unknown as DebateEvent;
    expect(() => validateEvent(event)).toThrow(/unknown event_type/i);
  });

  it('rejects an unknown actor type', () => {
    const event = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'moderator',
      actor_id: null,
      payload: { round: 1 },
    } as unknown as DebateEvent;
    expect(() => validateEvent(event)).toThrow(/unknown actor_type/i);
  });

  it('rejects a blank debate_id', () => {
    const event = {
      debate_id: '',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    } as unknown as DebateEvent;
    expect(() => validateEvent(event)).toThrow(/debate_id/i);
  });

  it('reports every schema issue, not just the first', () => {
    const event = {
      debate_id: 'd1',
      event_type: 'turn_accepted',
      actor_type: 'debater',
      actor_id: 'debater_a',
      payload: { role_key: 'debater_z', round: 0, text: '', usage: {} },
    } as unknown as DebateEvent;
    try {
      validateEvent(event);
      throw new Error('expected validateEvent to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EventValidationError);
      expect((error as EventValidationError).issues.length).toBeGreaterThan(1);
      expect((error as EventValidationError).event_type).toBe('turn_accepted');
    }
  });

  it('returns the event so it can be passed straight to the store', () => {
    const event: DebateEvent = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    };
    expect(validateEvent(event)).toMatchObject({ event_type: 'round_completed' });
  });

  it('reports a blank debate_id alongside an unknown event type', () => {
    const event = {
      debate_id: '',
      event_type: 'debate_vibed',
      actor_type: 'engine',
      actor_id: null,
      payload: {},
    } as unknown as DebateEvent;
    try {
      validateEvent(event);
      throw new Error('expected validateEvent to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EventValidationError);
      const issues = (error as EventValidationError).issues;
      expect(issues.some((i) => /debate_id/.test(i))).toBe(true);
      expect(issues.some((i) => /unknown event_type/.test(i))).toBe(true);
    }
  });

  it('registers events it validates, so assertValidated accepts them', () => {
    const event: DebateEvent = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    };
    const validated = validateEvent(event);
    expect(() => assertValidated(validated)).not.toThrow();
  });

  it('rejects an event forged with a cast rather than validated', () => {
    // The brand alone cannot stop this cast — TypeScript permits it in one
    // step because ValidatedEvent is a structural subtype of DebateEvent.
    // The registry is what makes the guarantee real.
    const forged = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    } as ValidatedEvent;
    expect(() => assertValidated(forged)).toThrow(UnvalidatedEventError);
  });

  it('rejects a structural clone of a validated event', () => {
    const event: DebateEvent = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    };
    const validated = validateEvent(event);
    const clone = { ...validated };
    expect(() => assertValidated(clone)).toThrow(UnvalidatedEventError);
  });

  it('does not register an event that failed validation', () => {
    const bad = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 0 },
    } as unknown as DebateEvent;
    expect(() => validateEvent(bad)).toThrow(EventValidationError);
    expect(() => assertValidated(bad)).toThrow(UnvalidatedEventError);
  });
});
