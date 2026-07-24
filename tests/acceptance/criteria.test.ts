import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '@/store/sqlite.js';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { validateEvent } from '@/events/validate.js';
import type { DebateEvent } from '@/events/types.js';
import type { EventType } from '@/events/enums.js';
import { reconstruct } from '@/replay/reconstruct.js';
import { exportDebate, toJson } from '@/export/toJson.js';
import { buildJudgeContext } from '@/visibility/contexts.js';
import { deriveState } from '@/replay/reconstruct.js';
import { runWith, RFD } from './_helpers.js';

const HAPPY = { debater_a: [{ text: 'The examined life.' }], debater_b: [{ text: 'God is dead.' }], judge: [{ text: RFD }] };

describe('#1 deterministic end-to-end against CannedLlm, no network', () => {
  it('produces the same event stream and state on a repeat run', async () => {
    const a = await runWith({ max_rounds: 1 }, HAPPY);
    const b = await runWith({ max_rounds: 1 }, HAPPY);
    expect(a.state).toBe('completed');
    expect(a.types).toEqual(b.types);
    a.store.close();
    b.store.close();
  });
});

describe('#2 real PiLlm debate is a documented manual smoke step (not automated)', () => {
  it('the smoke path is wired: package.json smoke script and scripts/smoke.ts exist', () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf-8')) as { scripts?: Record<string, string> };
    expect(pkg.scripts?.smoke).toBe('tsx scripts/smoke.ts');
    expect(existsSync(fileURLToPath(new URL('../../scripts/smoke.ts', import.meta.url)))).toBe(true);
  });
});

describe('#3 every persisted event validates against its TypeBox schema', () => {
  it('re-validates each stored payload', async () => {
    const { store } = await runWith({ max_rounds: 2 }, {
      debater_a: [{ text: 'A1' }, { text: 'A2' }], debater_b: [{ text: 'B1' }, { text: 'B2' }], judge: [{ text: RFD }],
    });
    for (const e of store.readStream('d1')) {
      const event: DebateEvent = { debate_id: e.debate_id, event_type: e.event_type as EventType, actor_type: e.actor_type as DebateEvent['actor_type'], actor_id: e.actor_id, payload: e.payload as never };
      expect(() => validateEvent(event)).not.toThrow();
    }
    store.close();
  });

  // debate_failed is never emitted by the core (it's only reachable via handcrafted fixtures);
  // it is covered separately by tests/events/validate.test.ts.

  it('re-validates each stored payload for an abort run (turn_rejected, debate_aborted)', async () => {
    const { store, types } = await runWith({ max_rounds: 1, max_retries_per_turn: 2 }, {
      debater_a: [{ text: '' }, { text: '' }], debater_b: [{ text: 'unused' }], judge: [{ text: RFD }],
    });
    expect(types).toContain('turn_rejected');
    expect(types).toContain('debate_aborted');
    for (const e of store.readStream('d1')) {
      const event: DebateEvent = { debate_id: e.debate_id, event_type: e.event_type as EventType, actor_type: e.actor_type as DebateEvent['actor_type'], actor_id: e.actor_id, payload: e.payload as never };
      expect(() => validateEvent(event)).not.toThrow();
    }
    store.close();
  });

  it('re-validates each stored payload for a judge-failure run (judge_evaluation_failed)', async () => {
    const { store, types } = await runWith({ max_rounds: 1 }, {
      debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'not json' }],
    });
    expect(types).toContain('judge_evaluation_failed');
    for (const e of store.readStream('d1')) {
      const event: DebateEvent = { debate_id: e.debate_id, event_type: e.event_type as EventType, actor_type: e.actor_type as DebateEvent['actor_type'], actor_id: e.actor_id, payload: e.payload as never };
      expect(() => validateEvent(event)).not.toThrow();
    }
    store.close();
  });
});

describe('#4 replay reconstructs an identical transcript from persisted bytes', () => {
  it('reopens the file store and rebuilds the same transcript the judge saw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-acc-'));
    const dbPath = join(dir, 'debates.db');
    const { store } = await runWith({ max_rounds: 1 }, HAPPY, openStore(dbPath));
    const names = { debater_a: 'Socrates', debater_b: 'Nietzsche' };
    const liveTranscript = buildJudgeContext(store.readStream('d1'), names);
    store.close();

    const reopened = openStore(dbPath);
    const replay = reconstruct(reopened.readStream('d1'));
    expect(replay.transcript).toBe(liveTranscript);
    expect(replay.transcript).toBe('Socrates: The examined life.\n\nNietzsche: God is dead.');
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('#5 JSON export is stable and complete', () => {
  it('re-export is byte-identical and carries every event in order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-acc-'));
    const dbPath = join(dir, 'debates.db');
    const { store } = await runWith({ max_rounds: 1 }, HAPPY, openStore(dbPath));
    store.close();

    const reopened = openStore(dbPath);
    const first = toJson(exportDebate(reopened, 'd1'));
    const second = toJson(exportDebate(reopened, 'd1'));
    expect(first).toBe(second);
    const parsed = JSON.parse(first) as { event_count: number; events: { sequence_number: number }[] };
    expect(parsed.events).toHaveLength(parsed.event_count);
    expect(parsed.event_count).toBe(reopened.readStream('d1').length);
    expect(parsed.events.length).toBe(reopened.readStream('d1').length);
    expect(parsed.events.map((e) => e.sequence_number)).toEqual([...parsed.events.map((e) => e.sequence_number)].sort((a, b) => a - b));
    reopened.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('#6 retry exhaustion aborts cleanly with state preserved', () => {
  it('aborts with debate_aborted last and the state persisted', async () => {
    const { store, state, types } = await runWith({ max_retries_per_turn: 2 }, {
      debater_a: [{ text: '' }, { text: '' }], debater_b: [{ text: 'unused' }], judge: [{ text: RFD }],
    });
    expect(state).toBe('aborted');
    expect(types.at(-1)).toBe('debate_aborted');
    expect(types).not.toContain('debate_completed');
    expect(store.readState('d1')).toBe('aborted');
    store.close();
  });
});

describe('#7 every config boundary completes or aborts cleanly (or is rejected at validation)', () => {
  it('rejects the zero boundaries at validation', () => {
    expect(() => validateConfig({ max_rounds: 0 })).toThrow(ConfigValidationError);
    expect(() => validateConfig({ max_retries_per_turn: 0 })).toThrow(ConfigValidationError);
  });

  it('reaches a clean terminal state at each runnable boundary', async () => {
    const one = await runWith({ max_rounds: 1 }, HAPPY);
    expect(one.state).toBe('completed');
    one.store.close();

    const singleAttempt = await runWith({ max_retries_per_turn: 1 }, {
      debater_a: [{ text: '' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }],
    });
    expect(singleAttempt.state).toBe('aborted');
    singleAttempt.store.close();

    // With max_retries_per_turn: 1, a single failed attempt (timeout or length_exceeded)
    // exhausts the turn, so the only legitimate outcome is 'aborted'.
    const timedOut = await runWith({ turn_timeout_ms: 1, max_retries_per_turn: 1 }, {
      debater_a: [{ text: 'slow', delayMs: 40 }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }],
    });
    expect(timedOut.state).toBe('aborted');
    expect(timedOut.store.readState('d1')).toBe(timedOut.state);
    timedOut.store.close();

    const overLength = await runWith({ max_turn_length: 1, max_retries_per_turn: 1 }, {
      debater_a: [{ text: 'too long' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }],
    });
    expect(overLength.state).toBe('aborted');
    overLength.store.close();

    const noJudge = await runWith({ max_rounds: 1, judge_enabled: false }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    expect(noJudge.state).toBe('completed');
    noJudge.store.close();
  });
});

describe('#8 judge_enabled true records an RFD with KPI scores for both debaters', () => {
  it('records final_result_recorded with both debaters scored', async () => {
    const { store, types } = await runWith({ max_rounds: 1, judge_enabled: true }, HAPPY);
    expect(types).toContain('final_result_recorded');
    const replay = reconstruct(store.readStream('d1'));
    expect(replay.result.kind).toBe('rfd');
    if (replay.result.kind === 'rfd') {
      // Exact values from the canned RFD in _helpers.ts — catches a debater_a/debater_b swap or field mismatch.
      expect(replay.result.rfd.debater_a.clash).toBe(4);
      expect(replay.result.rfd.debater_a.impact).toBe(3);
      expect(replay.result.rfd.debater_a.framework_integrity).toBe(5);
      expect(replay.result.rfd.debater_b.clash).toBe(3);
      expect(replay.result.rfd.debater_b.impact).toBe(4);
      expect(replay.result.rfd.debater_b.framework_integrity).toBe(2);
    }
    store.close();
  });
});

describe('#9 judge_enabled false completes with no RFD and no judge invocation', () => {
  it('never records an RFD and never calls the judge', async () => {
    const { store, port, state, types } = await runWith({ max_rounds: 1, judge_enabled: false }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    expect(state).toBe('completed');
    expect(types).not.toContain('final_result_recorded');
    expect(port.calls.some((c) => c.role === 'judge')).toBe(false);
    store.close();
  });
});

describe('#10 debaters never receive rejected attempts, judge reasoning, or internal state', () => {
  it('a rejected attempt and the RFD never appear in any debater prompt', async () => {
    const { store, port } = await runWith({ max_rounds: 1, max_retries_per_turn: 2 }, {
      debater_a: [{ text: '' }, { text: 'Socrates real turn' }], debater_b: [{ text: 'Nietzsche turn' }], judge: [{ text: RFD }],
    });
    for (const call of port.calls.filter((c) => c.role === 'debater_a' || c.role === 'debater_b')) {
      expect(call.prompt).not.toContain('empty_output');
      expect(call.prompt).not.toContain('rejected');
      expect(call.prompt).not.toContain('framework_integrity');
      expect(call.prompt).not.toContain('rationale');
    }
    const bCall = port.calls.find((c) => c.role === 'debater_b');
    expect(bCall?.prompt).toContain('Socrates real turn');
    store.close();
  });

  it('a persona-memory digest never appears in any judge prompt or system (Phase C)', async () => {
    // Persona memory rides the debater SYSTEM prompt only; the judge context is
    // unchanged. Prove the digest reaches a debater but never the judge.
    // Deliberate: personaMemory is injected at the engine while the flag stays
    // off — persona_memory_enabled gates RESOLUTION at the CLI, not APPLICATION
    // at the engine (same pattern as genreHints).
    const { store, port } = await runWith(
      { max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
      openStore(':memory:'),
      { personaMemory: { debater_a: 'PERSONA-MEMORY-MARKER-A', debater_b: 'PERSONA-MEMORY-MARKER-B' } },
    );
    // The debater carries its own digest (the seam is live)…
    expect(port.calls.find((c) => c.role === 'debater_a')?.system).toContain('PERSONA-MEMORY-MARKER-A');
    // …but the judge sees it in neither its system nor its prompt.
    for (const call of port.calls.filter((c) => c.role === 'judge')) {
      expect(call.system).not.toContain('PERSONA-MEMORY-MARKER');
      expect(call.prompt).not.toContain('PERSONA-MEMORY-MARKER');
    }
    store.close();
  });
});

describe('#11 unparseable/invalid judge JSON yields judge_evaluation_failed then debate_completed', () => {
  it('parse error: non-JSON judge output', async () => {
    const { store, state, types } = await runWith({ max_rounds: 1 }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'both were splendid' }] });
    expect(state).toBe('completed');
    expect(types).toContain('judge_evaluation_failed');
    expect(types).not.toContain('final_result_recorded');
    expect(types.at(-1)).toBe('debate_completed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('parse_error');
    store.close();
  });

  it('validation error: JSON that is not a valid RFD', async () => {
    const bad = JSON.stringify({ debater_a: { clash: 9, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'x' });
    const { store, state } = await runWith({ max_rounds: 1 }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: bad }] });
    expect(state).toBe('completed');
    const failed = store.readStream('d1').find((e) => e.event_type === 'judge_evaluation_failed');
    expect((failed?.payload as { error_kind: string }).error_kind).toBe('validation_error');
    store.close();
  });
});

describe('event-sourcing invariant used by the gate', () => {
  it('deriveState(readStream) equals readState for a completed debate', async () => {
    const { store } = await runWith({ max_rounds: 1 }, HAPPY);
    expect(deriveState(store.readStream('d1'))).toBe(store.readState('d1'));
    store.close();
  });
});
