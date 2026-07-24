import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, type RunDebateParams } from '@/protocol/engine.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';
import { completeAsStream, type CompletionChunk, type CompletionRequest, type CompletionResult, type LlmPort } from '@/llm/port.js';
import type { RoleKey } from '@/events/enums.js';

const SOCRATES: PersonaSnapshot = { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Socrates.' };
const NIETZSCHE: PersonaSnapshot = { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Nietzsche.' };

function config(over: Partial<ConfigSnapshot> = {}): ConfigSnapshot {
  return {
    max_rounds: 1,
    max_retries_per_turn: 1,
    turn_timeout_ms: 1000,
    max_turn_length: 4000,
    judge_enabled: true,
    judge_count: 1,
    genre_hints_enabled: false,
    strict_core_text_only: false,
    apply_modern_context: false,
    persona_memory_enabled: false,
    moderator_enabled: false,
    question_round_enabled: false,
    model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' },
    ...over,
  };
}

function baseParams(store: SqliteStore, port: LlmPort, over: Partial<RunDebateParams> = {}): RunDebateParams {
  return {
    store,
    port,
    debateId: 'd1',
    topic: 'Is the examined life worth living?',
    genre: 'philosophy',
    config: config(),
    personas: { debater_a: SOCRATES, debater_b: NIETZSCHE },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    ...over,
  };
}

const RFD = JSON.stringify({
  debater_a: { clash: 4, impact: 3, framework_integrity: 5 },
  debater_b: { clash: 3, impact: 4, framework_integrity: 2 },
  rationale: 'A engaged directly.',
});

function types(store: SqliteStore): string[] {
  return store.readStream('d1').map((e) => e.event_type);
}

describe('runDebate — happy path', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('runs a one-round debate to completion with an RFD', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'The examined life.', usage: { input_tokens: 10, output_tokens: 5 } }],
      debater_b: [{ text: 'God is dead.', usage: { input_tokens: 12, output_tokens: 6 } }],
      judge: [{ text: RFD, usage: { input_tokens: 20, output_tokens: 8 } }],
    });
    const outcome = await runDebate(baseParams(store, port));
    expect(outcome.state).toBe('completed');
    expect(types(store)).toEqual([
      'debate_started', 'round_started', 'turn_accepted', 'turn_accepted',
      'round_completed', 'final_result_recorded', 'debate_completed',
    ]);
  });

  it('records a usage summary with the call count on debate_completed', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A', usage: { input_tokens: 10, output_tokens: 5 } }],
      debater_b: [{ text: 'B', usage: { input_tokens: 12, output_tokens: 6 } }],
      judge: [{ text: RFD, usage: { input_tokens: 20, output_tokens: 8 } }],
    });
    await runDebate(baseParams(store, port));
    const completed = store.readStream('d1').find((e) => e.event_type === 'debate_completed');
    const summary = (completed?.payload as { usage_summary: { llm_call_count: number; total: { input_tokens: number } } }).usage_summary;
    expect(summary.llm_call_count).toBe(3);
    expect(summary.total.input_tokens).toBe(42);
  });

  it('threads scripted per-call cost into turn_accepted and the usage summary', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A', usage: { input_tokens: 10, output_tokens: 5, cost: 0.1 } }],
      debater_b: [{ text: 'B', usage: { input_tokens: 12, output_tokens: 6, cost: 0.2 } }],
      judge: [{ text: RFD, usage: { input_tokens: 20, output_tokens: 8, cost: 0.05 } }],
    });
    await runDebate(baseParams(store, port));
    const accepted = store.readStream('d1').filter((e) => e.event_type === 'turn_accepted');
    expect(accepted).toHaveLength(2);
    // turn_accepted carries the per-call cost verbatim.
    expect((accepted[0]?.payload as { usage: { cost: number } }).usage.cost).toBe(0.1);
    expect((accepted[1]?.payload as { usage: { cost: number } }).usage.cost).toBe(0.2);
    const completed = store.readStream('d1').find((e) => e.event_type === 'debate_completed');
    const summary = (completed?.payload as { usage_summary: { total: { cost: number }; by_role: { judge: { cost: number } } } }).usage_summary;
    // total cost sums all three roles (debater + judge); judge cost has no
    // turn_accepted but still enters the summary.
    expect(summary.total.cost).toBeCloseTo(0.35, 10);
    expect(summary.by_role.judge.cost).toBeCloseTo(0.05, 10);
  });

  it('normalizes a port that omits cost to null on turn_accepted and 0 in the summary', async () => {
    // CannedLlm with no scripted cost mirrors a fixture/unpriced port.
    const port = new CannedLlm({
      debater_a: [{ text: 'A', usage: { input_tokens: 10, output_tokens: 5 } }],
      debater_b: [{ text: 'B', usage: { input_tokens: 12, output_tokens: 6 } }],
      judge: [{ text: RFD, usage: { input_tokens: 20, output_tokens: 8 } }],
    });
    await runDebate(baseParams(store, port));
    const accepted = store.readStream('d1').filter((e) => e.event_type === 'turn_accepted');
    expect((accepted[0]?.payload as { usage: { cost: number | null } }).usage.cost).toBeNull();
    const completed = store.readStream('d1').find((e) => e.event_type === 'debate_completed');
    const summary = (completed?.payload as { usage_summary: { total: { cost: number } } }).usage_summary;
    expect(summary.total.cost).toBe(0);
  });

  it('runs exactly max_rounds rounds', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A1' }, { text: 'A2' }],
      debater_b: [{ text: 'B1' }, { text: 'B2' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_rounds: 2 }) }));
    expect(types(store).filter((t) => t === 'round_started')).toHaveLength(2);
    expect(types(store).filter((t) => t === 'turn_accepted')).toHaveLength(4);
  });
});

describe('runDebate — judge modes', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('completes with no RFD and never calls the judge when judge_enabled is false', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    const outcome = await runDebate(baseParams(store, port, { config: config({ judge_enabled: false }) }));
    expect(outcome.state).toBe('completed');
    expect(types(store)).not.toContain('final_result_recorded');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
  });

  it('emits judge_evaluation_failed then debate_completed when the judge returns non-JSON', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }],
      judge: [{ text: 'both were splendid' }],
    });
    const outcome = await runDebate(baseParams(store, port));
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t).toContain('judge_evaluation_failed');
    expect(t).not.toContain('final_result_recorded');
    expect(t[t.length - 1]).toBe('debate_completed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('parse_error');
  });

  it('emits judge_evaluation_failed with validation_error for out-of-range scores', async () => {
    const badRfd = JSON.stringify({ debater_a: { clash: 9, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'x' });
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: badRfd }] });
    await runDebate(baseParams(store, port));
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('validation_error');
  });
});

describe('runDebate — retries, rejection, abort', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('rejects an empty turn then accepts a retry', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: '' }, { text: 'a real opening' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD }],
    });
    const outcome = await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_rejected')).toHaveLength(1);
    expect(t.filter((x) => x === 'turn_accepted')).toHaveLength(2);
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('empty_output');
  });

  it('rejects an over-length turn as length_exceeded', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'x'.repeat(50) }, { text: 'short enough' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_turn_length: 20, max_retries_per_turn: 2 }) }));
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('length_exceeded');
  });

  it('aborts cleanly when a turn exhausts its retries', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: '' }, { text: '' }],
      debater_b: [{ text: 'unused' }],
      judge: [{ text: RFD }],
    });
    const outcome = await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    expect(outcome.state).toBe('aborted');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_rejected')).toHaveLength(2);
    expect(t[t.length - 1]).toBe('debate_aborted');
    expect(t).not.toContain('debate_completed');
    expect(store.readState('d1')).toBe('aborted');
    // debater_b never spoke.
    expect(store.readStream('d1').some((e) => e.event_type === 'turn_accepted')).toBe(false);
  });

  it('rejects a slow turn as timeout', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'too slow', delayMs: 50 }, { text: 'fast enough' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ turn_timeout_ms: 10, max_retries_per_turn: 2 }) }));
    const rejected = store.readStream('d1').find((e) => e.event_type === 'turn_rejected');
    expect((rejected?.payload as { rejection_reason_code: string }).rejection_reason_code).toBe('timeout');
  });
});

describe('runDebate — visibility within the loop', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('never shows a debater a rejected attempt', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: 'REJECTED-EMPTY'.replace('REJECTED-EMPTY', '') }, { text: 'Socrates real turn' }],
      debater_b: [{ text: 'Nietzsche turn' }],
      judge: [{ text: RFD }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    // debater_b's request prompt must contain the accepted Socrates turn, never a rejection marker.
    const bCall = port.calls.find((c) => c.role === 'debater_b');
    expect(bCall?.prompt).toContain('Socrates real turn');
    expect(bCall?.prompt).not.toContain('empty_output');
    expect(bCall?.prompt).not.toContain('rejected');
  });
});

describe('runDebate — actor mapping and usage', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('labels every event with the correct actor_type and actor_id', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    await runDebate(baseParams(store, port));
    const actors = store.readStream('d1').map((e) => ({ type: e.event_type, at: e.actor_type, id: e.actor_id }));
    expect(actors).toEqual([
      { type: 'debate_started', at: 'engine', id: null },
      { type: 'round_started', at: 'engine', id: null },
      { type: 'turn_accepted', at: 'debater', id: 'debater_a' },
      { type: 'turn_accepted', at: 'debater', id: 'debater_b' },
      { type: 'round_completed', at: 'engine', id: null },
      { type: 'final_result_recorded', at: 'judge', id: 'judge' },
      { type: 'debate_completed', at: 'engine', id: null },
    ]);
  });

  it('labels a rejected turn as its debater and a judge failure as the judge', async () => {
    const port = new CannedLlm({
      debater_a: [{ text: '' }, { text: 'real opening' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: 'not json at all' }],
    });
    await runDebate(baseParams(store, port, { config: config({ max_retries_per_turn: 2 }) }));
    const stream = store.readStream('d1');
    const rejected = stream.find((e) => e.event_type === 'turn_rejected');
    expect(rejected?.actor_type).toBe('debater');
    expect(rejected?.actor_id).toBe('debater_a');
    const failed = stream.find((e) => e.event_type === 'judge_evaluation_failed');
    expect(failed?.actor_type).toBe('judge');
    expect(failed?.actor_id).toBe('judge');
  });

  it('does not apply the turn deadline to the judge — a slow judge still completes', async () => {
    // turn_timeout_ms is tiny, but the debaters resolve immediately (no delay) and
    // only the judge is slow. If the judge were wrapped in the turn deadline it
    // would be rejected as a timeout; it must not be.
    const port = new CannedLlm({
      debater_a: [{ text: 'A' }],
      debater_b: [{ text: 'B' }],
      judge: [{ text: RFD, delayMs: 40 }],
    });
    const outcome = await runDebate(baseParams(store, port, { config: config({ turn_timeout_ms: 5 }) }));
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t).toContain('final_result_recorded');
    expect(t).not.toContain('judge_evaluation_failed');
  });

  it('aborts after a single failed attempt when max_retries_per_turn is 1 (default)', async () => {
    const port = new CannedLlm({ debater_a: [{ text: '' }], debater_b: [{ text: 'unused' }], judge: [{ text: RFD }] });
    const outcome = await runDebate(baseParams(store, port)); // default config: max_retries_per_turn 1
    expect(outcome.state).toBe('aborted');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_rejected')).toHaveLength(1);
    expect(t[t.length - 1]).toBe('debate_aborted');
  });

  it('counts a timed-out call in the usage summary without adding its tokens', async () => {
    const port = new CannedLlm({
      debater_a: [
        { text: 'too slow', delayMs: 50, usage: { input_tokens: 999, output_tokens: 999 } },
        { text: 'fast enough', usage: { input_tokens: 10, output_tokens: 5 } },
      ],
      debater_b: [{ text: 'B', usage: { input_tokens: 3, output_tokens: 2 } }],
      judge: [{ text: RFD, usage: { input_tokens: 4, output_tokens: 1 } }],
    });
    await runDebate(baseParams(store, port, { config: config({ turn_timeout_ms: 10, max_retries_per_turn: 2 }) }));
    const completed = store.readStream('d1').find((e) => e.event_type === 'debate_completed');
    const summary = (completed?.payload as { usage_summary: { llm_call_count: number; total: { input_tokens: number; output_tokens: number } } }).usage_summary;
    // Four port calls: timed-out a1, accepted a2, b, judge — all counted.
    expect(summary.llm_call_count).toBe(4);
    // The abandoned timed-out call's 999/999 tokens are NOT added; only 10+3+4 and 5+2+1.
    expect(summary.total.input_tokens).toBe(17);
    expect(summary.total.output_tokens).toBe(8);
  });
});

/**
 * A port that throws for one role (simulating a provider/network error), and
 * optionally delegates the other roles to a real port. Unlike CannedLlm's
 * exhaustion throw, this throws a plain Error the engine has no special case for
 * — the general "uncaught throw" path.
 */
class ThrowingLlm implements LlmPort {
  public readonly calls: CompletionRequest[] = [];
  constructor(
    private readonly throwOn: RoleKey,
    private readonly delegate: LlmPort | null = null,
    private readonly message = 'network down',
  ) {}
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    if (req.role === this.throwOn) throw new Error(this.message);
    if (this.delegate) return this.delegate.complete(req);
    throw new Error(`ThrowingLlm: unscripted role ${req.role}`);
  }
  // Phase 10a: stream delegates to the batch path, so the throw/delegate
  // behavior is inherited identically (the engine does not call stream yet).
  stream(req: CompletionRequest): AsyncIterable<CompletionChunk> {
    return completeAsStream(this, req);
  }
}

describe('runDebate — uncaught throw terminalizes the debate', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('records debate_failed and rethrows when a debater call throws', async () => {
    const port = new ThrowingLlm('debater_a');
    await expect(runDebate(baseParams(store, port))).rejects.toThrow('network down');
    // The throw lands before any turn event; the engine still closes the lifecycle.
    expect(types(store)).toEqual(['debate_started', 'round_started', 'debate_failed']);
    expect(store.readState('d1')).toBe('failed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'debate_failed');
    const reason = (failed?.payload as { reason: string }).reason;
    expect(reason).toMatch(/^uncaught_error: /);
    expect(reason).toContain('network down');
    expect((failed?.payload as { usage_summary?: unknown }).usage_summary).toBeDefined();
    // The engine labels its own terminal event.
    expect(failed?.actor_type).toBe('engine');
    expect(failed?.actor_id).toBeNull();
  });

  it('records debate_failed and rethrows when the judge call throws, after the debate ran', async () => {
    const debaters = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    const port = new ThrowingLlm('judge', debaters);
    await expect(runDebate(baseParams(store, port))).rejects.toThrow('network down');
    // Debaters spoke and the round closed; only the judge failed.
    expect(types(store)).toEqual([
      'debate_started', 'round_started', 'turn_accepted', 'turn_accepted',
      'round_completed', 'debate_failed',
    ]);
    expect(types(store)).not.toContain('debate_completed');
    expect(store.readState('d1')).toBe('failed');
  });
});
