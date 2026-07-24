import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import type { Static } from '@sinclair/typebox';
import { EVENT_TYPES } from '@/events/enums.js';
import { EVENT_PAYLOAD_SCHEMAS } from '@/events/schemas/index.js';
import { DebaterRoleKeySchema } from '@/events/schemas/common.js';
import { validateEvent } from '@/events/validate.js';
import type { DebateEvent } from '@/events/types.js';

describe('EVENT_PAYLOAD_SCHEMAS', () => {
  it('has a schema for every event type and no extras', () => {
    expect(Object.keys(EVENT_PAYLOAD_SCHEMAS).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('rejects unknown properties on every schema', () => {
    // additionalProperties: false is what stops a typo'd payload field from
    // being silently persisted. Assert it holds for all of them at once.
    for (const eventType of EVENT_TYPES) {
      const schema = EVENT_PAYLOAD_SCHEMAS[eventType] as { additionalProperties?: unknown };
      expect(schema.additionalProperties, `${eventType} must be closed`).toBe(false);
    }
  });

  it('validates a well-formed turn_accepted payload', () => {
    const payload = {
      role_key: 'debater_a',
      round: 1,
      text: 'Virtue is knowledge.',
      usage: { input_tokens: 100, output_tokens: 50, cost: 0.02 },
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted, payload)).toBe(true);
  });

  it('accepts a turn_accepted usage with a null cost (unpriced/fixture)', () => {
    const payload = {
      role_key: 'debater_a', round: 1, text: 't',
      usage: { input_tokens: 1, output_tokens: 1, cost: null },
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted, payload)).toBe(true);
  });

  it('rejects a turn_accepted usage with a negative or non-nullable cost', () => {
    const base = { role_key: 'debater_a' as const, round: 1, text: 't' };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted,
      { ...base, usage: { input_tokens: 1, output_tokens: 1, cost: -0.01 } })).toBe(false);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted,
      { ...base, usage: { input_tokens: 1, output_tokens: 1, cost: '0.01' } })).toBe(false);
  });

  it('rejects a turn_accepted payload carrying an unknown cost_usd field', () => {
    // The cost field is `cost`, not `cost_usd`. A closed schema rejects the typo.
    const payload = {
      role_key: 'debater_a',
      round: 1,
      text: 'Virtue is knowledge.',
      usage: { input_tokens: 100, output_tokens: 50, cost_usd: 0.02 },
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_accepted, payload)).toBe(false);
  });

  it('rejects a turn_rejected payload whose reason is a free-text string', () => {
    const payload = {
      role_key: 'debater_a',
      round: 1,
      attempt: 1,
      rejection_reason_code: 'LLM call exceeded turn_timeout_ms=5000',
    };
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.turn_rejected, payload)).toBe(false);
  });

  it('preserves literal types through literalUnion, so Static<> is a union not string', () => {
    // A type-level assertion. If literalUnion widens to TLiteral<string>,
    // Static<> yields `string` and every inferred payload type silently
    // loosens — the exact drift that inferring from schemas is meant to stop.
    type RoleKeyFromSchema = Static<typeof DebaterRoleKeySchema>;
    const ok: RoleKeyFromSchema = 'debater_a';
    // @ts-expect-error 'judge' is not a debater role key
    const bad: RoleKeyFromSchema = 'judge';
    expect(ok).toBe('debater_a');
    expect(bad).toBe('judge');
  });

  it('constrains KPI scores to 1-5 integers', () => {
    const rfd = (clash: number) => ({
      rfd: {
        debater_a: { clash, impact: 3, framework_integrity: 3 },
        debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
        rationale: 'because',
      },
    });
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(5))).toBe(true);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(0))).toBe(false);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(6))).toBe(false);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, rfd(3.5))).toBe(false);
  });

  it('accepts a debate_resumed payload and rejects an unknown from_state', () => {
    expect(() => validateEvent({
      debate_id: 'd1', event_type: 'debate_resumed', actor_type: 'engine', actor_id: null,
      payload: { from_state: 'failed' },
    })).not.toThrow();
    expect(() => validateEvent({
      debate_id: 'd1', event_type: 'debate_resumed', actor_type: 'engine', actor_id: null,
      payload: { from_state: 'completed' },
    } as unknown as DebateEvent<'debate_resumed'>)).toThrow();
  });

  it('debate_rejudged accepts every terminal from_state (incl. completed) but rejects a live one (Phase A)', () => {
    // Unlike debate_resumed, debate_rejudged reopens a `completed` debate (a judge
    // failure leaves it completed). Its from_state is TERMINAL_STATES, not the
    // 2-member reopenable set.
    for (const from_state of ['completed', 'failed', 'aborted']) {
      expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.debate_rejudged, { from_state })).toBe(true);
    }
    for (const from_state of ['running', 'pending']) {
      expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.debate_rejudged, { from_state })).toBe(false);
    }
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.debate_rejudged, {})).toBe(false);
  });

  it('debate_started requires debater_genres/debater_genre_hints, both nullable (Phase B)', () => {
    // A minimal single-genre debate_started with the two Phase-B fields as null:
    // the byte-identical-off shape. Reuse the persona/config sub-shapes minimally.
    const persona = { slug: 's', version: 'v', name: 'S', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' };
    const config = {
      max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1, max_turn_length: 1,
      judge_enabled: true, judge_count: 1, moderator_enabled: false, question_round_enabled: false,
      genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false,
      persona_memory_enabled: false,
      model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' },
    };
    const base = {
      topic: 'T', genre: 'philosophy', config,
      personas: { debater_a: persona, debater_b: persona },
      judge_prompt: { path: 'p', body: 'b' }, genre_hints: null, persona_memory: null,
    };
    const S = EVENT_PAYLOAD_SCHEMAS.debate_started;
    // Both fields null (single-genre) is valid.
    expect(Value.Check(S, { ...base, debater_genres: null, debater_genre_hints: null })).toBe(true);
    // Cross-genre object form is valid; per-debater hint is nullable.
    expect(Value.Check(S, {
      ...base,
      debater_genres: { debater_a: 'science', debater_b: 'philosophy' },
      debater_genre_hints: { debater_a: 'SCI', debater_b: null },
    })).toBe(true);
    // Omitting either field is rejected (both are required, present-as-null).
    expect(Value.Check(S, { ...base, debater_genre_hints: null })).toBe(false);
    expect(Value.Check(S, { ...base, debater_genres: null })).toBe(false);
    // The sub-objects are closed: an unknown key or a missing role is rejected.
    expect(Value.Check(S, { ...base, debater_genres: { debater_a: 'science', debater_b: 'x', judge: 'y' }, debater_genre_hints: null })).toBe(false);
    expect(Value.Check(S, { ...base, debater_genres: { debater_a: 'science' }, debater_genre_hints: null })).toBe(false);
    // A blank (empty-string) debater genre is rejected (minLength 1).
    expect(Value.Check(S, { ...base, debater_genres: { debater_a: '', debater_b: 'philosophy' }, debater_genre_hints: null })).toBe(false);
  });

  it('debate_started requires persona_memory, nullable per-role, closed (Phase C)', () => {
    const persona = { slug: 's', version: 'v', name: 'S', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' };
    const config = {
      max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1, max_turn_length: 1,
      judge_enabled: true, judge_count: 1, moderator_enabled: false, question_round_enabled: false,
      genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false,
      persona_memory_enabled: false,
      model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' },
    };
    const base = {
      topic: 'T', genre: 'philosophy', config,
      personas: { debater_a: persona, debater_b: persona },
      judge_prompt: { path: 'p', body: 'b' }, genre_hints: null,
      debater_genres: null, debater_genre_hints: null,
    };
    const S = EVENT_PAYLOAD_SCHEMAS.debate_started;
    // null (flag off) is valid — the byte-identical-off shape.
    expect(Value.Check(S, { ...base, persona_memory: null })).toBe(true);
    // Per-role digest object, each entry nullable (no history for that persona).
    expect(Value.Check(S, { ...base, persona_memory: { debater_a: 'DIGEST-A', debater_b: null } })).toBe(true);
    // Omitting the field is rejected (required, present-as-null).
    expect(Value.Check(S, base)).toBe(false);
    // Closed: an unknown key or a missing role is rejected.
    expect(Value.Check(S, { ...base, persona_memory: { debater_a: 'A', debater_b: 'B', judge: 'X' } })).toBe(false);
    expect(Value.Check(S, { ...base, persona_memory: { debater_a: 'A' } })).toBe(false);
    // A blank (empty-string) digest is rejected (minLength 1) — off is null, not "".
    expect(Value.Check(S, { ...base, persona_memory: { debater_a: '', debater_b: null } })).toBe(false);
  });

  it('the judge events carry an OPTIONAL attempt>=2 — omitted validates, 1 or non-integer rejected (Phase A)', () => {
    // Byte-identical-off hinges on this: attempt is omitted on the first pass, so
    // a normal run's judge payloads are unchanged; a re-run stamps >=2.
    const frr = (extra: object = {}) => ({ rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'r' }, ...extra });
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, frr())).toBe(true); // omitted
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, frr({ attempt: 2 }))).toBe(true);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, frr({ attempt: 1 }))).toBe(false); // below min
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.final_result_recorded, frr({ attempt: 2.5 }))).toBe(false); // non-integer
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.judge_evaluation_failed, { error_kind: 'parse_error', error_message: 'x', attempt: 3 })).toBe(true);
    expect(Value.Check(EVENT_PAYLOAD_SCHEMAS.judge_evaluation_failed, { error_kind: 'parse_error', error_message: 'x', attempt: 1 })).toBe(false);
  });
});
