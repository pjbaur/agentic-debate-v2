import { describe, it, expect } from 'vitest';
import { openStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, resumeDebate, rejudgeDebate } from '@/protocol/engine.js';
import { persistStart, persistEvent } from '@/protocol/persist.js';
import { validateConfig } from '@/config/validate.js';
import type { DebateStartedPayload, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({
  slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.`,
});
const RFD = JSON.stringify({
  debater_a: { clash: 3, impact: 3, framework_integrity: 3 },
  debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
  rationale: 'Even.',
});
const started = (events: { event_type: string; payload: unknown }[]): DebateStartedPayload =>
  events.find((e) => e.event_type === 'debate_started')!.payload as DebateStartedPayload;
const sysFor = (port: CannedLlm, role: string): string =>
  port.calls.find((c) => c.role === role)!.system;

const MEM_A = 'MEMORY-A-MARKER: you argued determinism once.';
const MEM_B = 'MEMORY-B-MARKER: you argued free will once.';

describe('persona memory snapshot + routing (Phase C)', () => {
  it('snapshots persona_memory: null when the flag is off (byte-identical default)', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: RFD }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1 }),
        personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        // personaMemory omitted → off.
      });
      expect(started(store.readStream('d1')).persona_memory).toBeNull();
      // No debater or judge system carries a memory marker.
      for (const call of port.calls) {
        expect(call.system).not.toContain('MEMORY-');
      }
    } finally {
      store.close();
    }
  });

  it('applies each debater its own snapshotted digest; the judge sees none', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: RFD }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1, persona_memory_enabled: true }),
        personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        personaMemory: { debater_a: MEM_A, debater_b: MEM_B },
      });
      // Snapshotted verbatim.
      expect(started(store.readStream('d1')).persona_memory).toEqual({ debater_a: MEM_A, debater_b: MEM_B });
      // Each debater's own digest on its own system; opponent's absent.
      expect(sysFor(port, 'debater_a')).toContain(MEM_A);
      expect(sysFor(port, 'debater_a')).not.toContain(MEM_B);
      expect(sysFor(port, 'debater_b')).toContain(MEM_B);
      expect(sysFor(port, 'debater_b')).not.toContain(MEM_A);
      // The judge sees neither — visibility invariant (judge context unchanged).
      expect(sysFor(port, 'judge')).not.toContain(MEM_A);
      expect(sysFor(port, 'judge')).not.toContain(MEM_B);
    } finally {
      store.close();
    }
  });

  it('resume rehydrates the persona-memory snapshot and re-applies it to the resumed debater turn', async () => {
    // Simulate a crash after debater_a spoke, with persona_memory snapshotted; then
    // resume and assert debater_b's resumed turn carries the rehydrated digest — NOT
    // a fresh query (the store gains no new debate mid-resume). Mirrors the
    // genre_hints resume test.
    const store = openStore(':memory:');
    try {
      const cfg = validateConfig({ max_rounds: 1, persona_memory_enabled: true });
      let state = persistStart(store, {
        debate_id: 'd1', event_type: 'debate_started', actor_type: 'engine', actor_id: null,
        payload: {
          topic: 'T', genre: 'philosophy', config: cfg,
          personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
          judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
          genre_hints: null, debater_genres: null, debater_genre_hints: null,
          persona_memory: { debater_a: MEM_A, debater_b: MEM_B },
        },
      });
      state = persistEvent(store, state, {
        debate_id: 'd1', event_type: 'round_started', actor_type: 'engine', actor_id: null,
        payload: { round: 1, speaker_order: ['debater_a', 'debater_b'] },
      });
      persistEvent(store, state, {
        debate_id: 'd1', event_type: 'turn_accepted', actor_type: 'debater', actor_id: 'debater_a',
        payload: { role_key: 'debater_a', round: 1, text: 'An opening.', usage: { input_tokens: 1, output_tokens: 1, cost: null } },
      });
      expect(store.readState('d1')).toBe('running');

      const live = new CannedLlm({ debater_b: [{ text: 'A reply.' }], judge: [{ text: RFD }] });
      await resumeDebate({ store, port: live, debateId: 'd1' });
      expect(store.readState('d1')).toBe('completed');
      // debater_b's resumed turn carries its OWN rehydrated digest.
      expect(sysFor(live, 'debater_b')).toContain(MEM_B);
      expect(sysFor(live, 'debater_b')).not.toContain(MEM_A);
      // The judge never carries persona memory.
      expect(sysFor(live, 'judge')).not.toContain(MEM_A);
      expect(sysFor(live, 'judge')).not.toContain(MEM_B);
    } finally {
      store.close();
    }
  });

  it('rejudge re-runs a memory-enabled judge-failed debate and preserves the snapshot', async () => {
    const store = openStore(':memory:');
    try {
      const cfg = validateConfig({ max_rounds: 1, persona_memory_enabled: true });
      const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: 'not json' }] });
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: cfg,
        personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        personaMemory: { debater_a: MEM_A, debater_b: MEM_B },
      });
      expect(store.readStream('d1').some((e) => e.event_type === 'judge_evaluation_failed')).toBe(true);

      // The rejudge reopener path rehydrates persona_memory (?? null) and re-runs.
      const good = new CannedLlm({ judge: [{ text: RFD }] });
      await rejudgeDebate({ store, port: good, debateId: 'd1' });
      const stream = store.readStream('d1');
      expect(stream.some((e) => e.event_type === 'final_result_recorded')).toBe(true);
      // The snapshot is intact (append-only) and the re-run judge saw no memory.
      expect(started(stream).persona_memory).toEqual({ debater_a: MEM_A, debater_b: MEM_B });
      expect(sysFor(good, 'judge')).not.toContain(MEM_A);
      expect(sysFor(good, 'judge')).not.toContain(MEM_B);
    } finally {
      store.close();
    }
  });
});
