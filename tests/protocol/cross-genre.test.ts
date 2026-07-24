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

describe('cross-genre debater hint routing (Phase B)', () => {
  it('applies each debater its own genre hint, the judge the nominal genre hint', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: RFD }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1, genre_hints_enabled: true }),
        personas: { debater_a: P('Darwin'), debater_b: P('Socrates') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        genreHints: 'NOMINAL-PHIL-HINT',
        debaterGenres: { debater_a: 'science', debater_b: 'philosophy' },
        debaterGenreHints: { debater_a: 'SCIENCE-HINT', debater_b: 'PHIL-HINT' },
      });

      // debater_a (science) gets its own hint, not the nominal one.
      expect(sysFor(port, 'debater_a')).toContain('SCIENCE-HINT');
      expect(sysFor(port, 'debater_a')).not.toContain('NOMINAL-PHIL-HINT');
      // debater_b (philosophy) gets its own hint.
      expect(sysFor(port, 'debater_b')).toContain('PHIL-HINT');
      expect(sysFor(port, 'debater_b')).not.toContain('SCIENCE-HINT');
      // The judge gets the nominal genre hint, never a per-debater one.
      expect(sysFor(port, 'judge')).toContain('NOMINAL-PHIL-HINT');
      expect(sysFor(port, 'judge')).not.toContain('SCIENCE-HINT');

      // The per-role snapshot is on debate_started.
      const sp = started(store.readStream('d1'));
      expect(sp.genre).toBe('philosophy');
      expect(sp.debater_genres).toEqual({ debater_a: 'science', debater_b: 'philosophy' });
      expect(sp.debater_genre_hints).toEqual({ debater_a: 'SCIENCE-HINT', debater_b: 'PHIL-HINT' });
    } finally {
      store.close();
    }
  });

  it('a null per-debater hint falls back to the shared (nominal) hint', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: RFD }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1, genre_hints_enabled: true }),
        personas: { debater_a: P('Darwin'), debater_b: P('Socrates') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        genreHints: 'NOMINAL-PHIL-HINT',
        debaterGenres: { debater_a: 'science', debater_b: 'philosophy' },
        // debater_b has no own-genre hint (e.g. a blank hints.md) → shared fallback.
        debaterGenreHints: { debater_a: 'SCIENCE-HINT', debater_b: null },
      });
      expect(sysFor(port, 'debater_a')).toContain('SCIENCE-HINT');
      expect(sysFor(port, 'debater_b')).toContain('NOMINAL-PHIL-HINT');
    } finally {
      store.close();
    }
  });

  it('single-genre (no per-role params) is byte-identical-off: both fields null, shared hint for both', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: RFD }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1, genre_hints_enabled: true }),
        personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        genreHints: 'SHARED-HINT',
      });
      // Both debaters and the judge use the one shared hint.
      expect(sysFor(port, 'debater_a')).toContain('SHARED-HINT');
      expect(sysFor(port, 'debater_b')).toContain('SHARED-HINT');
      expect(sysFor(port, 'judge')).toContain('SHARED-HINT');
      // The two Phase-B fields serialize as null (byte-identical off, per genre_hints).
      const sp = started(store.readStream('d1'));
      expect(sp.debater_genres).toBeNull();
      expect(sp.debater_genre_hints).toBeNull();
    } finally {
      store.close();
    }
  });

  it('resume re-applies the snapshotted per-role hint, not a fresh disk read', async () => {
    // Crash mid-round with a cross-genre snapshot: debater_a already spoke; resume
    // must give debater_b its OWN snapshotted hint (proving the snapshot is
    // re-applied). Mirrors the genre_hints resume test.
    const store = openStore(':memory:');
    try {
      const cfg = validateConfig({ max_rounds: 1, genre_hints_enabled: true });
      let state = persistStart(store, {
        debate_id: 'd1', event_type: 'debate_started', actor_type: 'engine', actor_id: null,
        payload: {
          topic: 'T', genre: 'philosophy', config: cfg,
          personas: { debater_a: P('Darwin'), debater_b: P('Socrates') },
          judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
          genre_hints: 'NOMINAL-HINT',
          debater_genres: { debater_a: 'science', debater_b: 'philosophy' },
          debater_genre_hints: { debater_a: 'A-SCIENCE-HINT', debater_b: 'B-PHIL-HINT' },
          persona_memory: null,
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
      // debater_b's resumed turn carries its OWN snapshotted hint, not debater_a's.
      expect(sysFor(live, 'debater_b')).toContain('B-PHIL-HINT');
      expect(sysFor(live, 'debater_b')).not.toContain('A-SCIENCE-HINT');
      // The judge carries the nominal genre hint.
      expect(sysFor(live, 'judge')).toContain('NOMINAL-HINT');
    } finally {
      store.close();
    }
  });

  it('rejudge re-runs a cross-genre judge-failed debate and preserves the snapshot', async () => {
    const store = openStore(':memory:');
    try {
      const cfg = validateConfig({ max_rounds: 1, genre_hints_enabled: true });
      // A cross-genre debate whose single judge fails to parse → judge_evaluation_failed
      // then debate_completed (acceptance #11).
      const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: 'not json' }] });
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: cfg,
        personas: { debater_a: P('Darwin'), debater_b: P('Socrates') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        genreHints: 'NOMINAL-HINT',
        debaterGenres: { debater_a: 'science', debater_b: 'philosophy' },
        debaterGenreHints: { debater_a: 'A-HINT', debater_b: 'B-HINT' },
      });
      expect(store.readStream('d1').some((e) => e.event_type === 'judge_evaluation_failed')).toBe(true);

      // Rejudge with a good judge — reopener path must rehydrate the snapshot and run.
      const good = new CannedLlm({ judge: [{ text: RFD }] });
      await rejudgeDebate({ store, port: good, debateId: 'd1' });
      const stream = store.readStream('d1');
      const rfd = stream.find((e) => e.event_type === 'final_result_recorded');
      expect(rfd).toBeDefined();
      // The re-run judge used the nominal genre hint (rehydrated from the snapshot).
      expect(sysFor(good, 'judge')).toContain('NOMINAL-HINT');
      // The cross-genre snapshot is intact (append-only).
      const sp = started(stream);
      expect(sp.debater_genres).toEqual({ debater_a: 'science', debater_b: 'philosophy' });
      expect(sp.debater_genre_hints).toEqual({ debater_a: 'A-HINT', debater_b: 'B-HINT' });
    } finally {
      store.close();
    }
  });
});
