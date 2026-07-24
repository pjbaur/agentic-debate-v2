import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { persistStart, persistEvent } from '@/protocol/persist.js';
import { IllegalTransitionError } from '@/protocol/machine.js';
import type { DebateEvent } from '@/events/types.js';

const STARTED: DebateEvent<'debate_started'> = {
  debate_id: 'd1',
  event_type: 'debate_started',
  actor_type: 'engine',
  actor_id: null,
  payload: {
    topic: 'T',
    genre: 'philosophy',
    config: {
      max_rounds: 1,
      max_retries_per_turn: 1,
      turn_timeout_ms: 1000,
      max_turn_length: 100,
      judge_enabled: true,
      judge_count: 1,
      genre_hints_enabled: false,
      strict_core_text_only: false,
      apply_modern_context: false,
      persona_memory_enabled: false,
      moderator_enabled: false,
      question_round_enabled: false,
      model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' },
    },
    personas: {
      debater_a: { slug: 's', version: 'v', name: 'S', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
      debater_b: { slug: 'n', version: 'v', name: 'N', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'p' },
    },
    judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    genre_hints: null,
    debater_genres: null,
    debater_genre_hints: null,
    persona_memory: null,
  },
};

describe('persistStart', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('creates the debate, appends debate_started, and moves to running', () => {
    const state = persistStart(store, STARTED);
    expect(state).toBe('running');
    expect(store.readState('d1')).toBe('running');
    const stream = store.readStream('d1');
    expect(stream).toHaveLength(1);
    expect(stream[0]?.event_type).toBe('debate_started');
    expect(stream[0]?.sequence_number).toBe(1);
  });
});

describe('persistEvent', () => {
  let store: SqliteStore;
  beforeEach(() => {
    store = openStore(':memory:');
    persistStart(store, STARTED);
  });
  afterEach(() => store.close());

  it('appends a data event without changing state', () => {
    const state = persistEvent(store, 'running', {
      debate_id: 'd1', event_type: 'round_started', actor_type: 'engine', actor_id: null,
      payload: { round: 1, speaker_order: ['debater_a', 'debater_b'] },
    });
    expect(state).toBe('running');
    expect(store.readState('d1')).toBe('running');
    expect(store.readStream('d1')).toHaveLength(2);
  });

  it('moves to a terminal state on a terminal event', () => {
    const state = persistEvent(store, 'running', {
      debate_id: 'd1', event_type: 'debate_completed', actor_type: 'engine', actor_id: null,
      payload: { usage_summary: { total: { input_tokens: 0, output_tokens: 0, cost: 0 }, by_role: { debater_a: { input_tokens: 0, output_tokens: 0, cost: 0 }, debater_b: { input_tokens: 0, output_tokens: 0, cost: 0 }, judge: { input_tokens: 0, output_tokens: 0, cost: 0 }, moderator: { input_tokens: 0, output_tokens: 0, cost: 0 } }, llm_call_count: 0 } },
    });
    expect(state).toBe('completed');
    expect(store.readState('d1')).toBe('completed');
  });

  it('rejects an illegal transition before writing anything', () => {
    // A turn_accepted from a terminal state must not persist.
    persistEvent(store, 'running', {
      debate_id: 'd1', event_type: 'debate_completed', actor_type: 'engine', actor_id: null,
      payload: { usage_summary: { total: { input_tokens: 0, output_tokens: 0, cost: 0 }, by_role: { debater_a: { input_tokens: 0, output_tokens: 0, cost: 0 }, debater_b: { input_tokens: 0, output_tokens: 0, cost: 0 }, judge: { input_tokens: 0, output_tokens: 0, cost: 0 }, moderator: { input_tokens: 0, output_tokens: 0, cost: 0 } }, llm_call_count: 0 } },
    });
    const before = store.readStream('d1').length;
    expect(() => persistEvent(store, 'completed', {
      debate_id: 'd1', event_type: 'turn_accepted', actor_type: 'debater', actor_id: 'debater_a',
      payload: { role_key: 'debater_a', round: 1, text: 't', usage: { input_tokens: 0, output_tokens: 0, cost: 0 } },
    })).toThrow(IllegalTransitionError);
    expect(store.readStream('d1')).toHaveLength(before);
  });
});
