import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { runDebate } from '@/protocol/engine.js';
import { CannedLlm } from '@/llm/canned.js';
import { buildExport, exportDebate, toJson } from '@/export/toJson.js';
import type { RedactionPolicy } from '@/protocol/redaction.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

async function seed(store: SqliteStore): Promise<void> {
  const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
  await runDebate({
    store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
}

describe('buildExport', () => {
  it('is a pure view over a stream: count, derived state, full events', () => {
    const events = [
      { debate_id: 'd1', sequence_number: 1, event_type: 'debate_started', actor_type: 'engine', actor_id: null, payload: {}, created_at: 't' },
      { debate_id: 'd1', sequence_number: 2, event_type: 'debate_completed', actor_type: 'engine', actor_id: null, payload: {}, created_at: 't' },
    ];
    const exp = buildExport('d1', events);
    expect(exp.debate_id).toBe('d1');
    expect(exp.state).toBe('completed');
    expect(exp.event_count).toBe(2);
    expect(exp.events).toHaveLength(2);
  });
});

describe('exportDebate + toJson', () => {
  let store: SqliteStore;
  beforeEach(async () => { store = openStore(':memory:'); await seed(store); });
  afterEach(() => store.close());

  it('includes every event in sequence order', () => {
    const exp = exportDebate(store, 'd1');
    expect(exp.event_count).toBe(store.readStream('d1').length);
    const seqs = exp.events.map((e) => e.sequence_number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(exp.events[0]?.event_type).toBe('debate_started');
    expect(exp.events.at(-1)?.event_type).toBe('debate_completed');
  });

  it('is byte-stable: re-exporting the same debate is identical', () => {
    expect(toJson(exportDebate(store, 'd1'))).toBe(toJson(exportDebate(store, 'd1')));
  });

  it('round-trips through JSON.parse with the full event list', () => {
    const parsed = JSON.parse(toJson(exportDebate(store, 'd1'))) as { event_count: number; events: unknown[] };
    expect(parsed.events).toHaveLength(parsed.event_count);
    expect(parsed.event_count).toBe(store.readStream('d1').length);
  });

  it('the exported state matches the store state (event-sourced)', () => {
    expect(exportDebate(store, 'd1').state).toBe(store.readState('d1'));
  });
});

describe('redacted export', () => {
  const SECRET = 'TOPSECRET-TOKEN';
  const POLICY: RedactionPolicy = { patterns: [{ match: SECRET }] };
  let store: SqliteStore;

  beforeEach(async () => {
    store = openStore(':memory:');
    // The secret token is placed in the topic, a debater turn, and the rationale.
    const port = new CannedLlm({
      debater_a: [{ text: `argue about ${SECRET} please` }],
      debater_b: [{ text: 'B' }],
      judge: [
        {
          text: JSON.stringify({
            debater_a: { clash: 3, impact: 3, framework_integrity: 3 },
            debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
            rationale: `because ${SECRET}`,
          }),
        },
      ],
    });
    await runDebate({
      store,
      port,
      debateId: 'd1',
      topic: `the ${SECRET} topic`,
      genre: 'philosophy',
      config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    });
  });
  afterEach(() => store.close());

  it('masks topic, turn text, and rationale — the secret is absent from the export', () => {
    const json = toJson(exportDebate(store, 'd1', POLICY));
    expect(json).not.toContain(SECRET);
    expect(json).toContain('[REDACTED]');
  });

  it('never mutates the stored stream — readStream still has the plaintext', () => {
    exportDebate(store, 'd1', POLICY);
    const stream = JSON.stringify(store.readStream('d1'));
    expect(stream).toContain(SECRET);
  });

  it('no-policy export is byte-identical to the unredacted path', () => {
    expect(toJson(exportDebate(store, 'd1'))).toBe(toJson(exportDebate(store, 'd1', undefined)));
  });

  it('masking cannot perturb derived state', () => {
    expect(exportDebate(store, 'd1', POLICY).state).toBe(exportDebate(store, 'd1').state);
  });

  it('buildExport masks a raw event list without touching the input', () => {
    const events = store.readStream('d1');
    const before = JSON.stringify(events);
    buildExport('d1', events, POLICY);
    expect(JSON.stringify(events)).toBe(before); // input untouched
  });
});

describe('multi-judge export (Phase 9b)', () => {
  let store: SqliteStore;
  beforeEach(async () => {
    store = openStore(':memory:');
    // A 3-judge panel: each judge result becomes a judge_result_recorded event,
    // then one aggregate final_result_recorded. Export carries all of them.
    const port = new CannedLlm({
      debater_a: [{ text: 'A' }],
      debater_b: [{ text: 'B' }],
      judge: [
        { text: JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'j1' }) },
        { text: JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'j2' }) },
        { text: JSON.stringify({ debater_a: { clash: 5, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'j3' }) },
      ],
    });
    await runDebate({
      store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: { ...CONFIG, judge_count: 3 },
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    });
  });
  afterEach(() => store.close());

  it('carries the per-judge events and the aggregate in sequence', () => {
    const exp = exportDebate(store, 'd1');
    const perJudge = exp.events.filter((e) => e.event_type === 'judge_result_recorded');
    expect(perJudge).toHaveLength(3);
    expect(perJudge.map((e) => (e.payload as { judge_index: number }).judge_index)).toEqual([0, 1, 2]);
    expect(exp.events.filter((e) => e.event_type === 'final_result_recorded')).toHaveLength(1);
    // Per-judge events precede the aggregate (sequence-correct).
    const lastPerJudge = perJudge.at(-1)!.sequence_number;
    const aggregate = exp.events.find((e) => e.event_type === 'final_result_recorded')!.sequence_number;
    expect(lastPerJudge).toBeLessThan(aggregate);
  });

  it('is byte-stable: re-exporting the panel debate is identical', () => {
    expect(toJson(exportDebate(store, 'd1'))).toBe(toJson(exportDebate(store, 'd1')));
  });
});
