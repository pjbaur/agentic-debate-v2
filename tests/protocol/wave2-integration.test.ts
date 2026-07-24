import { describe, it, expect } from 'vitest';
import { openStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate, rejudgeDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { DebateStartedPayload, FinalResultRecordedPayload, PersonaSnapshot } from '@/events/types.js';
import { buildPersonaDigest, PERSONA_MEMORY_HEADER } from '@/memory/digest.js';
import { STRICT_CORE_TEXT_MARKER } from '@/roles/debater.js';

/**
 * Wave-2 all-on integration: ONE debate composing the three landed phases —
 * A (`rejudge`), B (cross-genre per-role debater genres), C (persona memory) —
 * plus a Phase 7 prompt flag, over a CannedLlm. The per-phase suites own the
 * exhaustive cases; this pins that the phases compose: each debater's system
 * prompt stacks its OWN genre hint and OWN persona digest in the fixed order,
 * the judge context stays free of both, and a failed judge re-runs to an
 * attempt-2 RFD with every B/C snapshot intact.
 */

const P = (name: string, genre: string): PersonaSnapshot => ({
  slug: name.toLowerCase(), version: 'v', name, genre, context: 'c', principles: ['p'], prompt: `You are ${name}.`,
});
const rfd = (winner: 'debater_a' | 'draw'): string => {
  const hi = { clash: 5, impact: 5, framework_integrity: 5 };
  const lo = { clash: 2, impact: 2, framework_integrity: 2 };
  return JSON.stringify({
    debater_a: hi,
    debater_b: winner === 'debater_a' ? lo : hi,
    rationale: 'r',
  });
};
const started = (events: { event_type: string; payload: unknown }[]): DebateStartedPayload =>
  events.find((e) => e.event_type === 'debate_started')!.payload as DebateStartedPayload;
const callFor = (port: CannedLlm, role: string) => port.calls.find((c) => c.role === role)!;

describe('wave-2 integration (A rejudge × B cross-genre × C persona memory)', () => {
  it('runs one all-on debate: per-role hints + digests compose in order, judge stays clean, rejudge lands attempt 2', async () => {
    const store = openStore(':memory:');
    try {
      // --- Seed one prior adjudicated CROSS-GENRE debate so both personas have
      // memory: socrates argued science (won) opposite nietzsche's philosophy.
      const seedPort = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: rfd('debater_a') }] });
      await runDebate({
        store, port: seedPort, debateId: 'prior', topic: 'Prior clash', genre: 'philosophy',
        config: validateConfig({ max_rounds: 1 }),
        personas: { debater_a: P('Socrates', 'science'), debater_b: P('Nietzsche', 'philosophy') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        debaterGenres: { debater_a: 'science', debater_b: 'philosophy' },
      });

      // --- Resolve the C digests read-side (the CLI resolution path). Each is
      // non-null and labels the prior debate with the DEBATER's effective genre.
      const memA = buildPersonaDigest(store, 'socrates');
      const memB = buildPersonaDigest(store, 'nietzsche');
      const lineA = '- "Prior clash" [science] — as debater_a, won';
      const lineB = '- "Prior clash" [philosophy] — as debater_b, lost';
      expect(memA).toContain(lineA);
      expect(memB).toContain(lineB);

      // --- The all-on main debate: cross-genre (B) + persona memory (C) +
      // strict core text (Phase 7 flag), whose single judge fails to parse.
      const cfg = validateConfig({
        max_rounds: 1, genre_hints_enabled: true, persona_memory_enabled: true, strict_core_text_only: true,
      });
      const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: 'not json' }] });
      await runDebate({
        store, port, debateId: 'main', topic: 'T', genre: 'philosophy', config: cfg,
        personas: { debater_a: P('Socrates', 'science'), debater_b: P('Nietzsche', 'philosophy') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
        genreHints: 'NOMINAL-PHIL-HINT',
        debaterGenres: { debater_a: 'science', debater_b: 'philosophy' },
        debaterGenreHints: { debater_a: 'A-SCIENCE-HINT', debater_b: 'B-PHIL-HINT' },
        personaMemory: { debater_a: memA, debater_b: memB },
      });

      // Each debater's system stacks its OWN hint + OWN digest in the fixed
      // composeSystem order: base → genre hint → strict → persona memory.
      const sysA = callFor(port, 'debater_a').system;
      expect(sysA).toContain('A-SCIENCE-HINT');
      expect(sysA).toContain(lineA);
      expect(sysA).not.toContain('B-PHIL-HINT');
      expect(sysA).not.toContain('NOMINAL-PHIL-HINT');
      expect(sysA).not.toContain(lineB);
      let order = [
        sysA.indexOf('You are Socrates.'),
        sysA.indexOf('A-SCIENCE-HINT'),
        sysA.indexOf(STRICT_CORE_TEXT_MARKER),
        sysA.indexOf(PERSONA_MEMORY_HEADER),
      ];
      expect(Math.min(...order)).toBeGreaterThanOrEqual(0);
      expect(order).toEqual([...order].sort((x, y) => x - y));

      const sysB = callFor(port, 'debater_b').system;
      expect(sysB).toContain('B-PHIL-HINT');
      expect(sysB).toContain(lineB);
      expect(sysB).not.toContain('A-SCIENCE-HINT');
      expect(sysB).not.toContain(lineA);
      order = [
        sysB.indexOf('You are Nietzsche.'),
        sysB.indexOf('B-PHIL-HINT'),
        sysB.indexOf(STRICT_CORE_TEXT_MARKER),
        sysB.indexOf(PERSONA_MEMORY_HEADER),
      ];
      expect(Math.min(...order)).toBeGreaterThanOrEqual(0);
      expect(order).toEqual([...order].sort((x, y) => x - y));

      // The judge carries the nominal hint + strict instruction (their design)
      // but NO per-debater hint and NO persona memory, in system or transcript.
      const judge1 = callFor(port, 'judge');
      expect(judge1.system).toContain('NOMINAL-PHIL-HINT');
      for (const text of [judge1.system, judge1.prompt]) {
        expect(text).not.toContain('A-SCIENCE-HINT');
        expect(text).not.toContain('B-PHIL-HINT');
        expect(text).not.toContain(PERSONA_MEMORY_HEADER);
      }

      // The failed judge terminated the debate per acceptance #11.
      expect(store.readStream('main').some((e) => e.event_type === 'judge_evaluation_failed')).toBe(true);
      expect(store.readState('main')).toBe('completed');

      // --- Phase A: rejudge with a good judge → attempt-2 RFD, snapshots intact.
      const good = new CannedLlm({ judge: [{ text: rfd('draw') }] });
      await rejudgeDebate({ store, port: good, debateId: 'main' });
      const stream = store.readStream('main');
      const frr = stream.find((e) => e.event_type === 'final_result_recorded');
      expect(frr).toBeDefined();
      expect((frr!.payload as FinalResultRecordedPayload & { attempt?: number }).attempt).toBe(2);
      expect(store.readState('main')).toBe('completed');

      // The re-run judge is as clean as the first (rehydrated, nothing leaked).
      const judge2 = callFor(good, 'judge');
      expect(judge2.system).toContain('NOMINAL-PHIL-HINT');
      for (const text of [judge2.system, judge2.prompt]) {
        expect(text).not.toContain('A-SCIENCE-HINT');
        expect(text).not.toContain('B-PHIL-HINT');
        expect(text).not.toContain(PERSONA_MEMORY_HEADER);
      }

      // Every B/C snapshot survives the rejudge append-only (rehydrated verbatim).
      const sp = started(stream);
      expect(sp.debater_genres).toEqual({ debater_a: 'science', debater_b: 'philosophy' });
      expect(sp.debater_genre_hints).toEqual({ debater_a: 'A-SCIENCE-HINT', debater_b: 'B-PHIL-HINT' });
      expect(sp.persona_memory).toEqual({ debater_a: memA, debater_b: memB });
    } finally {
      store.close();
    }
  });
});
