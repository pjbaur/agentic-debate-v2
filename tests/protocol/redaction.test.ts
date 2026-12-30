import { RedactingObs, type TraceEvent } from '@/obs/port.js';
import { describe, it, expect } from 'vitest';
import {
  parseRedactionPolicy,
  redactEvent,
  redactEvents,
  redactText,
  redactValue,
  RedactionPolicyError,
  type RedactionPolicy,
} from '@/protocol/redaction.js';
import type { StoredEvent } from '@/store/sqlite.js';

const ev = (over: Partial<StoredEvent> & { payload: unknown }): StoredEvent => ({
  debate_id: 'd1',
  sequence_number: 1,
  event_type: 'turn_accepted',
  actor_type: 'debater',
  actor_id: 'debater_a',
  created_at: '2026-07-20T00:00:00.000Z',
  ...over,
});

describe('redactText', () => {
  it('replaces every literal occurrence with the default replacement', () => {
    const p: RedactionPolicy = { patterns: [{ match: 'secret' }] };
    expect(redactText('the secret is a secret twice', p)).toBe(
      'the [REDACTED] is a [REDACTED] twice',
    );
  });

  it('honors a custom replacement', () => {
    const p: RedactionPolicy = { patterns: [{ match: 'x', replacement: 'Y' }] };
    expect(redactText('axbxcx', p)).toBe('aYbYcY');
  });

  it('treats a $ in the replacement literally (no $& / $1 interpretation)', () => {
    const p: RedactionPolicy = { patterns: [{ match: 'tok', replacement: '$&-$1' }] };
    expect(redactText('atokb', p)).toBe('a$&-$1b');
  });

  it('applies regex patterns globally with a custom replacement', () => {
    const p: RedactionPolicy = {
      patterns: [{ match: '\\d{3}-\\d{2}-\\d{4}', is_regex: true, replacement: '[SSN]' }],
    };
    expect(redactText('ssn 111-22-3333 and 444-55-6666', p)).toBe('ssn [SSN] and [SSN]');
  });

  it('applies patterns in order, so a later pattern sees an earlier replacement', () => {
    const p: RedactionPolicy = {
      patterns: [
        { match: 'secret', replacement: 'XX' },
        { match: 'XX', replacement: 'ZZ' },
      ],
    };
    expect(redactText('a secret here', p)).toBe('a ZZ here');
  });

  it('is a no-op for an empty patterns array', () => {
    expect(redactText('unchanged', { patterns: [] })).toBe('unchanged');
  });

  it('leaves non-matching text unchanged', () => {
    const p: RedactionPolicy = { patterns: [{ match: 'nope' }] };
    expect(redactText('nothing to mask', p)).toBe('nothing to mask');
  });

  it('only removes — never reveals more (a replacement never restores the match)', () => {
    const p: RedactionPolicy = { patterns: [{ match: 'abc', replacement: 'x' }] };
    expect(redactText('zabcz', p)).not.toContain('abc');
  });
});

describe('redactValue', () => {
  const p: RedactionPolicy = { patterns: [{ match: 'hide' }] };

  it('masks string leaves inside nested objects and arrays', () => {
    const value = {
      topic: 'hide me',
      rounds: [{ text: 'please hide this' }, { text: 'clean' }],
      n: 3,
      ok: true,
      none: null,
    };
    expect(redactValue(value, p)).toEqual({
      topic: '[REDACTED] me',
      rounds: [{ text: 'please [REDACTED] this' }, { text: 'clean' }],
      n: 3,
      ok: true,
      none: null,
    });
  });

  it('returns a new structure — mutating the output does not touch the input', () => {
    const input = { a: { b: 'hide' } };
    const out = redactValue(input, p);
    expect(out).toEqual({ a: { b: '[REDACTED]' } });
    out.a.b = 'mutated';
    expect(input.a.b).toBe('hide');
  });
});

describe('redactEvent', () => {
  const p: RedactionPolicy = { patterns: [{ match: 'secret' }] };

  it('masks the payload but leaves every structural field intact', () => {
    const e = ev({
      sequence_number: 7,
      event_type: 'turn_accepted',
      actor_id: 'debater_b',
      payload: { text: 'a secret turn', role_key: 'debater_b' },
    });
    const out = redactEvent(e, p);
    expect(out.payload).toEqual({ text: 'a [REDACTED] turn', role_key: 'debater_b' });
    // structural fields untouched
    expect(out.debate_id).toBe('d1');
    expect(out.sequence_number).toBe(7);
    expect(out.event_type).toBe('turn_accepted');
    expect(out.actor_type).toBe('debater');
    expect(out.actor_id).toBe('debater_b');
    expect(out.created_at).toBe('2026-07-20T00:00:00.000Z');
  });

  it('never mutates the input event', () => {
    const e = ev({ payload: { text: 'secret' } });
    redactEvent(e, p);
    expect((e.payload as { text: string }).text).toBe('secret');
  });
});

describe('redactEvents', () => {
  const p: RedactionPolicy = { patterns: [{ match: 'secret' }] };

  it('masks each event and does not mutate the input array or its events', () => {
    const events = [
      ev({ sequence_number: 1, payload: { text: 'secret one' } }),
      ev({ sequence_number: 2, payload: { text: 'clean' } }),
    ];
    const out = redactEvents(events, p);
    expect(out.map((e) => (e.payload as { text: string }).text)).toEqual([
      '[REDACTED] one',
      'clean',
    ]);
    // input untouched
    expect(events.map((e) => (e.payload as { text: string }).text)).toEqual([
      'secret one',
      'clean',
    ]);
    // new array
    expect(out).not.toBe(events);
  });
});

describe('parseRedactionPolicy', () => {
  it('accepts a valid literal + regex + custom-replacement policy', () => {
    const p = parseRedactionPolicy({
      patterns: [
        { match: 'lit' },
        { match: '\\d+', is_regex: true, replacement: 'N' },
      ],
    });
    expect(p.patterns).toEqual([
      { match: 'lit' },
      { match: '\\d+', is_regex: true, replacement: 'N' },
    ]);
  });

  it('accepts an empty patterns array (no-op)', () => {
    expect(parseRedactionPolicy({ patterns: [] })).toEqual({ patterns: [] });
  });

  it.each([
    ['non-object', 'not an object', ['policy must be an object']],
    ['unknown top-level key', { patterns: [], extra: 1 }, ['policy must have exactly one key: patterns']],
    ['patterns not array', { patterns: 'x' }, ['patterns must be an array']],
    ['entry not object', { patterns: ['x'] }, ['patterns[0] must be an object']],
    ['missing match', { patterns: [{}] }, ['patterns[0] match must be a non-empty string']],
    ['empty match', { patterns: [{ match: '' }] }, ['patterns[0] match must be a non-empty string']],
    ['non-string match', { patterns: [{ match: 1 }] }, ['patterns[0] match must be a non-empty string']],
    ['unknown pattern key', { patterns: [{ match: 'x', wat: 1 }] }, ['patterns[0] unknown key: wat']],
    ['non-boolean is_regex', { patterns: [{ match: 'x', is_regex: 'yes' }] }, ['patterns[0] is_regex must be boolean']],
    ['empty replacement', { patterns: [{ match: 'x', replacement: '' }] }, ['patterns[0] replacement must be a non-empty string']],
    ['invalid regex', { patterns: [{ match: '(unclosed', is_regex: true }] }, ['patterns[0] match is not a valid regex']],
  ])('rejects %s', (_name, raw, expected) => {
    try {
      parseRedactionPolicy(raw);
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(RedactionPolicyError);
      expect((error as RedactionPolicyError).issues).toEqual(expected);
    }
  });
});

describe('RedactingObs: the reason of a failure', () => {
  it.each(['debate_failed', 'debate_aborted'] as const)('masks it in %s, as a provider may echo the prompt', (kind) => {
    const seen: TraceEvent[] = [];
    const obs = new RedactingObs({ enabled: true, trace: (e) => { seen.push(e); } }, { patterns: [{ match: 'SECRET' }] });
    obs.trace({ kind, debate_id: 'd', reason: 'provider said: SECRET plan' });
    expect(JSON.stringify(seen)).not.toContain('SECRET');
  });
});
