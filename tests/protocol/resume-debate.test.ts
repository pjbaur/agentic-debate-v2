import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, resumeDebate, ResumeError, type RunDebateParams } from '@/protocol/engine.js';
import { persistStart, persistEvent } from '@/protocol/persist.js';
import { deriveState } from '@/replay/reconstruct.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';
import type { CompletionRequest, CompletionResult, LlmPort } from '@/llm/port.js';
import type { RoleKey } from '@/events/enums.js';

const SOC: PersonaSnapshot = { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Socrates.' };
const NIE: PersonaSnapshot = { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Nietzsche.' };
const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

const config = (over: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({
  max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000,
  judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' }, ...over,
});
const params = (store: SqliteStore, port: LlmPort, over: Partial<RunDebateParams> = {}): RunDebateParams => ({
  store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: config(),
  personas: { debater_a: SOC, debater_b: NIE }, judgePrompt: { path: 'p', body: 'You are the judge.' }, ...over,
});
const types = (s: SqliteStore) => s.readStream('d1').map((e) => e.event_type);

// Throws for one role; delegates the rest. (Same shape as engine.test.ts.)
class ThrowingLlm implements LlmPort {
  constructor(private readonly throwOn: RoleKey, private readonly delegate: LlmPort | null = null) {}
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    if (req.role === this.throwOn) throw new Error('network down');
    if (this.delegate) return this.delegate.complete(req);
    throw new Error(`unscripted ${req.role}`);
  }
}

describe('resumeDebate', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('resumes a failed debate to completion, without re-running the accepted turn', async () => {
    // Debater_a succeeds; judge throws -> debate_failed after round_completed.
    const first = new ThrowingLlm('judge', new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] }));
    await expect(runDebate(params(store, first))).rejects.toThrow('network down');
    expect(store.readState('d1')).toBe('failed');

    // Resume with a judge that works this time.
    const port = new CannedLlm({ judge: [{ text: RFD }] });
    const outcome = await resumeDebate({ store, port, debateId: 'd1' });
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t.filter((x) => x === 'turn_accepted')).toHaveLength(2); // not re-run
    expect(t).toContain('debate_resumed');
    expect(t[t.length - 1]).toBe('debate_completed');
    const resumed = store.readStream('d1').find((e) => e.event_type === 'debate_resumed');
    expect((resumed?.payload as { from_state: string }).from_state).toBe('failed');
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));

    const completed = store.readStream('d1').find((e) => e.event_type === 'debate_completed');
    expect((completed?.payload as { usage_summary: { llm_call_count: number } }).usage_summary.llm_call_count).toBe(3);
  });

  it('resumes an aborted debate (the outage case): the aborting speaker re-attempts fresh', async () => {
    // debater_a times out its only attempt -> aborted at debater_a.
    const first = new CannedLlm({ debater_a: [{ text: 'slow', delayMs: 50 }] });
    const aborted = await runDebate(params(store, first, { config: config({ turn_timeout_ms: 10, max_retries_per_turn: 1 }) }));
    expect(aborted.state).toBe('aborted');

    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    const outcome = await resumeDebate({ store, port, debateId: 'd1' });
    expect(outcome.state).toBe('completed');
    const resumed = store.readStream('d1').find((e) => e.event_type === 'debate_resumed');
    expect((resumed?.payload as { from_state: string }).from_state).toBe('aborted');
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));
  });

  it('re-terminalizes to failed when a resumed run throws again', async () => {
    const first = new ThrowingLlm('judge', new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] }));
    await expect(runDebate(params(store, first))).rejects.toThrow('network down');
    const stillDown = new ThrowingLlm('judge');
    await expect(resumeDebate({ store, port: stillDown, debateId: 'd1' })).rejects.toThrow('network down');
    expect(store.readState('d1')).toBe('failed');
  });

  it('resumes a running (crashed) debate mid-round without a debate_resumed event', async () => {
    // Simulate a hard crash: persist a partial running stream directly, no terminal event.
    let state = persistStart(store, {
      debate_id: 'd1', event_type: 'debate_started', actor_type: 'engine', actor_id: null,
      payload: { topic: 'T', genre: 'philosophy', config: config(), personas: { debater_a: SOC, debater_b: NIE }, judge_prompt: { path: 'p', body: 'You are the judge.' }, genre_hints: null },
    });
    state = persistEvent(store, state, {
      debate_id: 'd1', event_type: 'round_started', actor_type: 'engine', actor_id: null,
      payload: { round: 1, speaker_order: ['debater_a', 'debater_b'] },
    });
    state = persistEvent(store, state, {
      debate_id: 'd1', event_type: 'turn_accepted', actor_type: 'debater', actor_id: 'debater_a',
      payload: { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 1, output_tokens: 1, cost: null } },
    });
    expect(store.readState('d1')).toBe('running');

    // Resume: only debater_b and the judge remain.
    const port = new CannedLlm({ debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    const outcome = await resumeDebate({ store, port, debateId: 'd1' });
    expect(outcome.state).toBe('completed');
    const t = types(store);
    expect(t).not.toContain('debate_resumed');                        // running needs no reopen
    expect(t.filter((x) => x === 'turn_accepted')).toHaveLength(2);    // pre-crash A not re-run
    expect(t[t.length - 1]).toBe('debate_completed');
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));
  });

  it('refuses to resume a completed debate and an unknown id', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    await runDebate(params(store, port));
    await expect(resumeDebate({ store, port, debateId: 'd1' })).rejects.toBeInstanceOf(ResumeError);
    await expect(resumeDebate({ store, port, debateId: 'nope' })).rejects.toBeInstanceOf(ResumeError);
  });
});
