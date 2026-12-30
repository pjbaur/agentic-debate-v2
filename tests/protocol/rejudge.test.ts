import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, resumeDebate, rejudgeDebate, RejudgeError, type RunDebateParams } from '@/protocol/engine.js';
import { deriveState, reconstruct } from '@/replay/reconstruct.js';
import { computeDebateStats } from '@/protocol/stats.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';
import type { ConfigSnapshot, PersonaSnapshot, FinalResultRecordedPayload, JudgeResultRecordedPayload } from '@/events/types.js';
import type { LlmPort } from '@/llm/port.js';

const SOC: PersonaSnapshot = { slug: 'socrates', version: 'v', name: 'Socrates', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Socrates.' };
const NIE: PersonaSnapshot = { slug: 'nietzsche', version: 'v', name: 'Nietzsche', genre: 'philosophy', context: 'c', principles: ['p'], prompt: 'You are Nietzsche.' };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'A engaged directly.' });
const panelRfd = (aClash: number, rationale: string) => JSON.stringify({ debater_a: { clash: aClash, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale });

const config = (over: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({
  max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000,
  judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' }, ...over,
});
const params = (store: SqliteStore, port: LlmPort, over: Partial<RunDebateParams> = {}): RunDebateParams => ({
  store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: config(),
  personas: { debater_a: SOC, debater_b: NIE }, judgePrompt: { path: 'p', body: 'You are the judge.' }, ...over,
});
const types = (s: SqliteStore) => s.readStream('d1').map((e) => e.event_type);
const find = (s: SqliteStore, t: string) => s.readStream('d1').filter((e) => e.event_type === t);

/** Run a debate whose single judge fails to parse (leaves it completed + judge_evaluation_failed). */
async function runFailedJudge(store: SqliteStore, over: Partial<ConfigSnapshot> = {}): Promise<void> {
  const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'not json at all' }] });
  const outcome = await runDebate(params(store, port, { config: config(over) }));
  expect(outcome.state).toBe('completed');
  expect(types(store)).toContain('judge_evaluation_failed');
}

describe('rejudgeDebate', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  it('AC1: re-judges a failed judge, appending debate_rejudged + a fresh attempt, rewriting nothing', async () => {
    await runFailedJudge(store);
    const before = store.readStream('d1').map((e) => JSON.stringify(e));

    const outcome = await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });
    expect(outcome.state).toBe('completed');

    const t = types(store);
    // Attempt 1's failure is still present (nothing rewritten); the reopen + fresh
    // attempt appended after it.
    expect(t).toContain('debate_rejudged');
    expect(t.filter((x) => x === 'judge_evaluation_failed')).toHaveLength(1);
    expect(t.filter((x) => x === 'final_result_recorded')).toHaveLength(1);
    expect(t.filter((x) => x === 'debate_completed')).toHaveLength(2); // one per attempt
    expect(t.at(-1)).toBe('debate_completed');

    // The turns were NOT re-run (append-only re-judge reads the same transcript).
    expect(t.filter((x) => x === 'turn_accepted')).toHaveLength(2);

    // The prefix is byte-for-byte the pre-rejudge stream (nothing rewritten).
    const after = store.readStream('d1').map((e) => JSON.stringify(e));
    expect(after.slice(0, before.length)).toEqual(before);

    const rejudged = store.readStream('d1').find((e) => e.event_type === 'debate_rejudged');
    expect((rejudged!.payload as { from_state: string }).from_state).toBe('completed');
  });

  it('AC2: a re-run success stamps attempt:2; reconstruct/stats surface the RFD, not a judge failure', async () => {
    await runFailedJudge(store);
    await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });

    const frr = find(store, 'final_result_recorded')[0]!.payload as FinalResultRecordedPayload & { attempt?: number };
    expect(frr.attempt).toBe(2);

    const replay = reconstruct(store.readStream('d1'));
    expect(replay.result.kind).toBe('rfd');
    if (replay.result.kind === 'rfd') expect(replay.result.attempt).toBe(2);

    const stats = computeDebateStats(store.readStream('d1'));
    expect(stats.adjudicated).toBe(true);
    expect(stats.judge_failed).toBe(false); // the later RFD wins over the stale failure
    expect(stats.winner).toBe('debater_a');
  });

  it('AC3: refuses a successfully-adjudicated debate and appends nothing', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    await runDebate(params(store, port));
    const before = store.readStream('d1').length;
    await expect(rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' })).rejects.toBeInstanceOf(RejudgeError);
    expect(store.readStream('d1').length).toBe(before); // nothing appended
    expect(types(store)).not.toContain('debate_rejudged');
  });

  it('AC4: refuses a judge-disabled debate', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    const outcome = await runDebate(params(store, port, { config: config({ judge_enabled: false }) }));
    expect(outcome.state).toBe('completed');
    await expect(rejudgeDebate({ store, port: new CannedLlm({}), debateId: 'd1' })).rejects.toBeInstanceOf(RejudgeError);
    expect(types(store)).not.toContain('debate_rejudged');
  });

  it('refuses an unknown debate id', async () => {
    await expect(rejudgeDebate({ store, port: new CannedLlm({}), debateId: 'nope' })).rejects.toBeInstanceOf(RejudgeError);
  });

  it('AC5: a re-run that fails again is itself re-judgeable (append-only, unbounded)', async () => {
    await runFailedJudge(store);
    // Second attempt fails too.
    const out2 = await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: 'still not json' }] }), debateId: 'd1' });
    expect(out2.state).toBe('completed');
    expect(find(store, 'judge_evaluation_failed')).toHaveLength(2);
    const jefAttempt2 = find(store, 'judge_evaluation_failed')[1]!.payload as { attempt?: number };
    expect(jefAttempt2.attempt).toBe(2);

    // Third attempt succeeds — the debate had two debate_rejudged, so attempt 3.
    const out3 = await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });
    expect(out3.state).toBe('completed');
    expect(find(store, 'debate_rejudged')).toHaveLength(2);
    const frr = find(store, 'final_result_recorded')[0]!.payload as { attempt?: number };
    expect(frr.attempt).toBe(3);
    expect(reconstruct(store.readStream('d1')).result.kind).toBe('rfd');
  });

  it('AC8: usage across a rejudge counts each attempt call exactly once (no N+1)', async () => {
    await runFailedJudge(store);
    // Attempt 1: 2 turns + 1 (failed) judge call = 3 calls.
    const a1 = find(store, 'debate_completed')[0]!.payload as { usage_summary: { llm_call_count: number } };
    expect(a1.usage_summary.llm_call_count).toBe(3);

    await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });
    // Attempt 2 adds exactly one judge call → 4 total (not 5 — no double-count).
    const a2 = find(store, 'debate_completed')[1]!.payload as { usage_summary: { llm_call_count: number } };
    expect(a2.usage_summary.llm_call_count).toBe(4);
  });

  it('re-judges a PANEL with a fresh, attempt-scoped panel index and attempt:2 stamps (judge_count>1)', async () => {
    // Attempt 1: a 2-judge panel where both fail → judge_evaluation_failed.
    const bad = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'nope' }, { text: 'nope' }] });
    await runDebate(params(store, bad, { config: config({ judge_count: 2 }) }));
    expect(find(store, 'judge_result_failed')).toHaveLength(2);
    expect(find(store, 'judge_evaluation_failed')).toHaveLength(1);
    // Attempt 1's per-judge events carry NO attempt field (byte-identical to pre-A).
    for (const e of find(store, 'judge_result_failed')) {
      expect('attempt' in (e.payload as object)).toBe(false);
    }

    // Rejudge with a fresh 2-judge panel that succeeds.
    await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: panelRfd(3, 'j0') }, { text: panelRfd(5, 'j1') }] }), debateId: 'd1' });

    const recorded = find(store, 'judge_result_recorded').map((e) => e.payload as JudgeResultRecordedPayload & { attempt?: number });
    expect(recorded).toHaveLength(2);
    // Fresh panel: indices restart at 0 (doneCount scoped to the current attempt).
    expect(recorded.map((p) => p.judge_index)).toEqual([0, 1]);
    expect(recorded.map((p) => p.attempt)).toEqual([2, 2]);
    const frr = find(store, 'final_result_recorded')[0]!.payload as FinalResultRecordedPayload & { attempt?: number };
    expect(frr.attempt).toBe(2);
    expect(frr.rfd.debater_a.clash).toBe(4); // mean of 3 and 5
  });

  it('AC6: a normal single-pass debate is byte-identical (no attempt key emitted)', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
    await runDebate(params(store, port));
    const frr = find(store, 'final_result_recorded')[0]!.payload as object;
    expect(Object.keys(frr)).toEqual(['rfd']); // exactly {rfd} — no attempt
    // No event anywhere in a normal run carries an attempt field.
    for (const e of store.readStream('d1')) {
      expect('attempt' in (e.payload as object)).toBe(false);
    }
  });

  it('AC6: a normal panel run is byte-identical (per-judge events carry no attempt key)', async () => {
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: panelRfd(3, 'j0') }, { text: panelRfd(5, 'j1') }] });
    await runDebate(params(store, port, { config: config({ judge_count: 2 }) }));
    for (const e of find(store, 'judge_result_recorded')) {
      expect(Object.keys(e.payload as object)).toEqual(['judge_index', 'rfd', 'usage']); // no attempt
    }
    expect(Object.keys(find(store, 'final_result_recorded')[0]!.payload as object)).toEqual(['rfd']);
  });

  it('visibility: a re-judged debate never leaks judge output into debater/judge context', async () => {
    await runFailedJudge(store);
    await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });
    const names = { debater_a: 'Socrates', debater_b: 'Nietzsche' } as const;
    const debaterCtx = buildDebaterContext(store.readStream('d1'), names);
    const judgeCtx = buildJudgeContext(store.readStream('d1'), names);
    for (const ctx of [debaterCtx, judgeCtx]) {
      expect(ctx).not.toContain('framework_integrity');
      expect(ctx).not.toContain('A engaged directly');
      expect(ctx).not.toContain('rejudged');
    }
  });
});

describe('rejudgeDebate with a signal (shutdown)', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());

  /** A judge call that ends only by being aborted, as a real provider call does. */
  function hangingJudge(onCall: () => void): { port: LlmPort; seen: AbortSignal[] } {
    const seen: AbortSignal[] = [];
    const port: LlmPort = {
      complete: (_req, signal) => new Promise((_resolve, reject) => {
        seen.push(signal!);
        signal!.addEventListener('abort', () => reject(new Error('aborted by provider')));
        onCall();
      }),
      stream: () => { throw new Error('unused'); },
    };
    return { port, seen };
  }

  it('aborts the judge call in flight and records nothing for it; resume finishes the attempt', async () => {
    await runFailedJudge(store);
    const before = types(store);
    const stop = new AbortController();
    const { port, seen } = hangingJudge(() => setTimeout(() => stop.abort(), 5));

    const outcome = await rejudgeDebate({ store, port, debateId: 'd1', signal: stop.signal });

    expect(outcome).toEqual({ debate_id: 'd1', state: 'running', stopped: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.aborted).toBe(true);
    // The reopening is all that is left: no judge event, no debate_failed.
    expect(types(store)).toEqual([...before, 'debate_rejudged']);
    expect(store.readState('d1')).toBe('running');

    const resumed = await resumeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });
    expect(resumed.state).toBe('completed');
    expect((find(store, 'final_result_recorded')[0]!.payload as { attempt?: number }).attempt).toBe(2);
  });

  it('reopens nothing when the signal has already fired', async () => {
    await runFailedJudge(store);
    const before = store.readStream('d1').length;

    const outcome = await rejudgeDebate({ store, port: new CannedLlm({}), debateId: 'd1', signal: AbortSignal.abort() });

    expect(outcome).toEqual({ debate_id: 'd1', state: 'completed', stopped: true });
    expect(store.readStream('d1')).toHaveLength(before);
  });
});

describe('the state of a reopened debate, as replay derives it', () => {
  it('is running after debate_rejudged, as the store says', async () => {
    const store = openStore(':memory:');
    await runFailedJudge(store);
    const stop = new AbortController();
    const port: LlmPort = { complete: async () => { stop.abort(); return { text: RFD, usage: { input_tokens: 0, output_tokens: 0 } }; }, stream: () => { throw new Error('unused'); } };
    await rejudgeDebate({ store, port, debateId: 'd1', signal: stop.signal });
    expect(store.readState('d1')).toBe('running');
    expect(deriveState(store.readStream('d1'))).toBe('running');
    store.close();
  });
});
