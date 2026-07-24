import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, resumeDebate } from '@/protocol/engine.js';
import { persistStart, persistEvent } from '@/protocol/persist.js';
import { validateConfig } from '@/config/validate.js';
import { loadPersona } from '@/personas/loader.js';
import type { DebateStartedPayload } from '@/events/types.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const promptBody = (genre: string, file: string): string =>
  readFileSync(`${ROOT}/prompts/${genre}/${file}`, 'utf-8');

const RFD = JSON.stringify({
  debater_a: { clash: 3, impact: 3, framework_integrity: 3 },
  debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
  rationale: 'Even on the evidence.',
});

const startedPayload = (events: { event_type: string; payload: unknown }[]): DebateStartedPayload =>
  events.find((e) => e.event_type === 'debate_started')!.payload as DebateStartedPayload;

describe('second genre (science)', () => {
  it('runs a science-genre debate end-to-end via the bundled personas + judge prompt', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({
      debater_a: [{ text: 'Natural selection explains adaptation.' }],
      debater_b: [{ text: 'Only reproducible measurement settles it.' }],
      judge: [{ text: RFD }],
    });
    try {
      const outcome = await runDebate({
        store, port, debateId: 'd1', topic: 'Does evidence outrank elegance?',
        genre: 'science',
        config: validateConfig({ max_rounds: 1 }),
        personas: { debater_a: loadPersona('darwin'), debater_b: loadPersona('curie') },
        judgePrompt: { path: 'prompts/science/judge.md', body: promptBody('science', 'judge.md') },
      });
      expect(outcome.state).toBe('completed');
      const types = store.readStream('d1').map((e) => e.event_type);
      expect(types).toContain('final_result_recorded');
      // Both new personas are genre science and were snapshotted as such.
      const sp = startedPayload(store.readStream('d1'));
      expect(sp.personas.debater_a.genre).toBe('science');
      expect(sp.personas.debater_b.genre).toBe('science');
      expect(sp.genre).toBe('science');
    } finally {
      store.close();
    }
  });
});

describe('genre_hints snapshot + resume', () => {
  it('snapshots genre_hints: null when the flag is off', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1, judge_enabled: false, genre_hints_enabled: false }),
        personas: { debater_a: loadPersona('socrates'), debater_b: loadPersona('nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: promptBody('philosophy', 'judge.md') },
        genreHints: null,
      });
      expect(startedPayload(store.readStream('d1')).genre_hints).toBeNull();
    } finally {
      store.close();
    }
  });

  it('snapshots genre_hints: the hint body when the flag is on', async () => {
    const store = openStore(':memory:');
    const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
    try {
      await runDebate({
        store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1, judge_enabled: false, genre_hints_enabled: true }),
        personas: { debater_a: loadPersona('socrates'), debater_b: loadPersona('nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: promptBody('philosophy', 'judge.md') },
        genreHints: 'HINT BODY MARKER',
      });
      expect(startedPayload(store.readStream('d1')).genre_hints).toBe('HINT BODY MARKER');
    } finally {
      store.close();
    }
  });

  it('resume rehydrates the snapshotted hint and re-applies it to the judge call', async () => {
    // Simulate a hard crash mid-round: persist a partial running stream directly
    // (debater_a already spoke), with genre_hints snapshotted, then resume with a
    // working port and assert the resumed judge call carries the hint. Mirrors the
    // resume-debate.test.ts crash pattern.
    const store = openStore(':memory:');
    try {
      const cfg = validateConfig({ max_rounds: 1, genre_hints_enabled: true });
      let state = persistStart(store, {
        debate_id: 'd1', event_type: 'debate_started', actor_type: 'engine', actor_id: null,
        payload: {
          topic: 'T', genre: 'philosophy', config: cfg,
          personas: { debater_a: loadPersona('socrates'), debater_b: loadPersona('nietzsche') },
          judge_prompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
          genre_hints: 'RESUMED HINT MARKER',
          debater_genres: null,
          debater_genre_hints: null,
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
      expect(startedPayload(store.readStream('d1')).genre_hints).toBe('RESUMED HINT MARKER');

      const live = new CannedLlm({
        debater_b: [{ text: 'A reply.' }],
        judge: [{ text: RFD }],
      });
      await resumeDebate({ store, port: live, debateId: 'd1' });
      expect(store.readState('d1')).toBe('completed');
      const judgeCall = live.calls.find((c) => c.role === 'judge');
      expect(judgeCall?.system).toContain('RESUMED HINT MARKER');
      // debater_b's resumed turn also carries the rehydrated hint.
      const bCall = live.calls.find((c) => c.role === 'debater_b');
      expect(bCall?.system).toContain('RESUMED HINT MARKER');
    } finally {
      store.close();
    }
  });
});

describe('genre hint data files', () => {
  it('ships a non-empty hints.md for every shipped genre (philosophy + science)', () => {
    for (const genre of ['philosophy', 'science']) {
      const body = promptBody(genre, 'hints.md').trim();
      expect(body.length, `${genre}/hints.md must be non-empty`).toBeGreaterThan(0);
    }
  });
});
