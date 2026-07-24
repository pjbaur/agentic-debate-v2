import { describe, it, expect } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { JsonlObs, type TraceEvent } from '@/obs/port.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'ok' });
const NAMES = { debater_a: 'Socrates', debater_b: 'Nietzsche' };

/** Run a debate with a capturing JsonlObs; return parsed trace records + the store. Caller closes the store. */
async function traced(script: CannedScript, config: ConfigSnapshot, store: SqliteStore): Promise<{ events: TraceEvent[]; types: string[] }> {
  const lines: string[] = [];
  await runDebate({
    store, port: new CannedLlm(script), obs: new JsonlObs((l) => lines.push(l)),
    debateId: 'd1', topic: 'T', genre: 'philosophy', config,
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
  });
  const events = lines.map((l) => JSON.parse(l) as TraceEvent);
  return { events, types: store.readStream('d1').map((e) => e.event_type) };
}

describe('engine trace — full happy path', () => {
  let store: SqliteStore;
  it('emits the ordered lifecycle/turn/judge sequence', async () => {
    store = openStore(':memory:');
    const { events } = await traced(
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
      CONFIG, store,
    );
    expect(events.map((e) => e.kind)).toEqual([
      'debate_started',
      'round_started',
      'turn_started', 'turn_accepted',
      'turn_started', 'turn_accepted',
      'round_completed',
      'judge_started', 'judge_completed',
      'debate_completed',
    ]);
    const started = events[0]!;
    expect(started).toMatchObject({ kind: 'debate_started', topic: 'T', genre: 'philosophy' });
    const ta = events.find((e) => e.kind === 'turn_accepted') as Extract<TraceEvent, { kind: 'turn_accepted' }>;
    expect(ta.role_key).toBe('debater_a');
    expect(ta.usage).toEqual({ input_tokens: 0, output_tokens: 0, cost: null });
    const jc = events.find((e) => e.kind === 'judge_completed') as Extract<TraceEvent, { kind: 'judge_completed' }>;
    expect(jc.ok).toBe(true);
  });

  it('the debate event stream contains ZERO trace data (side-channel invariant)', async () => {
    // trace records must never be persisted: no ts, no turn_started/judge_started/etc.
    const raw = store.readStream('d1').map((e) => JSON.stringify(e.payload));
    for (const blob of raw) {
      expect(blob).not.toContain('"ts"');
      expect(blob).not.toContain('turn_started');
      expect(blob).not.toContain('judge_started');
      expect(blob).not.toContain('judge_completed');
    }
    // and the debater/judge contexts derive nothing from trace
    const stream = store.readStream('d1');
    expect(buildDebaterContext(stream, NAMES)).not.toContain('turn_started');
    expect(buildJudgeContext(stream, NAMES)).not.toContain('judge_started');
  });

  it('visibility contexts still show only accepted turns (trace did not widen them)', async () => {
    const stream = store.readStream('d1');
    const ctx = buildDebaterContext(stream, NAMES);
    expect(ctx).toContain('Socrates: A');
    expect(ctx).toContain('Nietzsche: B');
    store.close();
  });
});

describe('engine trace — rejection -> abort', () => {
  it('traces each rejected attempt with its reason and attempt number, then debate_aborted', async () => {
    const store = openStore(':memory:');
    const cfg: ConfigSnapshot = { ...CONFIG, max_retries_per_turn: 2 };
    const { events } = await traced(
      { debater_a: [{ text: '' }, { text: '' }] },
      cfg, store,
    );
    const rejected = events.filter((e) => e.kind === 'turn_rejected') as Extract<TraceEvent, { kind: 'turn_rejected' }>[];
    expect(rejected.map((r) => r.attempt)).toEqual([1, 2]);
    expect(rejected.every((r) => r.rejection_reason_code === 'empty_output')).toBe(true);
    expect(events.at(-1)!.kind).toBe('debate_aborted');
    store.close();
  });
});

describe('engine trace — judge failure', () => {
  it('traces judge_completed ok:false with the typed error_kind, debate still completes', async () => {
    const store = openStore(':memory:');
    const { events, types } = await traced(
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'not json' }] },
      CONFIG, store,
    );
    const jc = events.find((e) => e.kind === 'judge_completed') as Extract<TraceEvent, { kind: 'judge_completed' }>;
    expect(jc.ok).toBe(false);
    expect(typeof jc.error_kind).toBe('string');
    expect(types).toContain('judge_evaluation_failed');
    expect(events.at(-1)!.kind).toBe('debate_completed');
    store.close();
  });
});

describe('engine trace — off by default', () => {
  it('omitting obs leaves the debate behavior and persistence untouched', async () => {
    // No obs injected -> NoopObs -> zero trace, and the debate is byte-for-byte
    // the same as a traced run. Observability must not change observable behavior.
    const store = openStore(':memory:');
    const outcome = await runDebate({
      store, port: new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] }),
      debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
    });
    expect(outcome.state).toBe('completed');
    expect(store.readStream('d1').map((e) => e.event_type)).toEqual([
      'debate_started', 'round_started', 'turn_accepted', 'turn_accepted', 'round_completed',
      'final_result_recorded', 'debate_completed',
    ]);
    store.close();
  });
});
