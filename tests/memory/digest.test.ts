import { describe, it, expect } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { PersonaSnapshot } from '@/events/types.js';
import { buildPersonaDigest, DEFAULT_PERSONA_MEMORY_CAP, PERSONA_MEMORY_HEADER } from '@/memory/digest.js';

const P = (slug: string, name = slug): PersonaSnapshot => ({
  slug, version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.`,
});

/** An RFD JSON where the named side wins by unweighted KPI sum (or a draw). */
const rfd = (winner: 'debater_a' | 'debater_b' | 'draw'): string => {
  const hi = { clash: 5, impact: 5, framework_integrity: 5 };
  const lo = { clash: 2, impact: 2, framework_integrity: 2 };
  const ev = { clash: 3, impact: 3, framework_integrity: 3 };
  const a = winner === 'debater_a' ? hi : winner === 'debater_b' ? lo : ev;
  const b = winner === 'debater_b' ? hi : winner === 'debater_a' ? lo : ev;
  return JSON.stringify({ debater_a: a, debater_b: b, rationale: 'r' });
};

/** Seed one adjudicated 1-round debate; returns its id (insertion == recency). */
async function seed(
  store: SqliteStore,
  opts: {
    id: string; topic: string; genre?: string; a: PersonaSnapshot; b: PersonaSnapshot;
    winner: 'debater_a' | 'debater_b' | 'draw';
    /** Phase B cross-genre: per-role effective genres snapshot. */
    debaterGenres?: { debater_a: string; debater_b: string };
  },
): Promise<string> {
  const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: rfd(opts.winner) }] });
  await runDebate({
    store, port, debateId: opts.id, topic: opts.topic, genre: opts.genre ?? 'philosophy',
    config: validateConfig({ max_rounds: 1 }),
    personas: { debater_a: opts.a, debater_b: opts.b },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    debaterGenres: opts.debaterGenres ?? null,
  });
  return opts.id;
}

/** Seed a completed-but-unadjudicated debate (judge disabled → no RFD). */
async function seedNoRfd(store: SqliteStore, id: string, a: PersonaSnapshot, b: PersonaSnapshot): Promise<void> {
  const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] });
  await runDebate({
    store, port, debateId: id, topic: 'no-verdict', genre: 'philosophy',
    config: validateConfig({ max_rounds: 1, judge_enabled: false }),
    personas: { debater_a: a, debater_b: b },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
}

describe('buildPersonaDigest', () => {
  it('returns null for a persona with no prior debates', async () => {
    const store = openStore(':memory:');
    try {
      await seed(store, { id: 'd1', topic: 'T1', a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      expect(buildPersonaDigest(store, 'plato')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('returns null for an empty store', () => {
    const store = openStore(':memory:');
    try {
      expect(buildPersonaDigest(store, 'socrates')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('lists a matching persona’s debates with topic, genre, side, and outcome', async () => {
    const store = openStore(':memory:');
    try {
      // socrates as debater_a and wins.
      await seed(store, { id: 'd1', topic: 'Is virtue knowledge?', genre: 'philosophy', a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      const digest = buildPersonaDigest(store, 'socrates');
      expect(digest).not.toBeNull();
      expect(digest).toContain(PERSONA_MEMORY_HEADER);
      expect(digest).toContain('Is virtue knowledge?');
      expect(digest).toContain('philosophy');
      expect(digest).toContain('debater_a');
      expect(digest!.toLowerCase()).toContain('won');
    } finally {
      store.close();
    }
  });

  it('computes outcome from the persona’s own side (won / lost / drew via KPI sum)', async () => {
    const store = openStore(':memory:');
    try {
      // socrates loses on debater_a; nietzsche (debater_b) wins the same debate.
      await seed(store, { id: 'd1', topic: 'Loss', a: P('socrates'), b: P('nietzsche'), winner: 'debater_b' });
      // socrates draws as debater_b.
      await seed(store, { id: 'd2', topic: 'Tie', a: P('darwin'), b: P('socrates'), winner: 'draw' });
      const soc = buildPersonaDigest(store, 'socrates')!;
      expect(soc.toLowerCase()).toContain('lost');
      expect(soc.toLowerCase()).toContain('drew');
      const nie = buildPersonaDigest(store, 'nietzsche')!;
      expect(nie.toLowerCase()).toContain('won');
    } finally {
      store.close();
    }
  });

  it('only matches on persona slug — the opponent’s history is excluded', async () => {
    const store = openStore(':memory:');
    try {
      await seed(store, { id: 'd1', topic: 'OnlyMine', a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      const soc = buildPersonaDigest(store, 'socrates')!;
      // socrates' digest is about socrates' side only — it must not surface the
      // opponent as if it were socrates' own history line.
      expect(soc).toContain('OnlyMine');
      expect(soc).not.toContain('nietzsche');
      // nietzsche has its own separate digest for the same debate.
      const nie = buildPersonaDigest(store, 'nietzsche')!;
      expect(nie).toContain('OnlyMine');
      expect(nie).not.toContain('socrates');
    } finally {
      store.close();
    }
  });

  it('labels a cross-genre debate with the matched debater’s OWN effective genre, not the nominal', async () => {
    const store = openStore(':memory:');
    try {
      // Phase B cross-genre: nominal (judge) genre is philosophy, but socrates
      // (debater_a) argued under science. The digest is socrates' own history, so
      // its line must carry socrates' effective genre — science, not philosophy.
      await seed(store, {
        id: 'd1', topic: 'Xover', genre: 'philosophy',
        a: P('socrates'), b: P('nietzsche'), winner: 'debater_a',
        debaterGenres: { debater_a: 'science', debater_b: 'philosophy' },
      });
      const soc = buildPersonaDigest(store, 'socrates')!;
      expect(soc.split('\n').slice(1)).toEqual(['- "Xover" [science] — as debater_a, won']);
      expect(soc).not.toContain('[philosophy]');
      // The other side of the SAME debate is labeled with ITS genre (here equal to
      // the nominal) — the lookup keys off the matched role, not a fixed side.
      const nie = buildPersonaDigest(store, 'nietzsche')!;
      expect(nie.split('\n').slice(1)).toEqual(['- "Xover" [philosophy] — as debater_b, lost']);
      expect(nie).not.toContain('[science]');
    } finally {
      store.close();
    }
  });

  it('excludes completed-but-unadjudicated debates (no RFD → no outcome)', async () => {
    const store = openStore(':memory:');
    try {
      await seedNoRfd(store, 'd1', P('socrates'), P('nietzsche'));
      expect(buildPersonaDigest(store, 'socrates')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('is bounded to the cap and notifies the log sink when older debates are dropped', async () => {
    const store = openStore(':memory:');
    try {
      const total = DEFAULT_PERSONA_MEMORY_CAP + 2; // 5 matching debates
      for (let i = 0; i < total; i++) {
        await seed(store, { id: `d${i}`, topic: `topic-${i}`, a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      }
      const dropped: string[] = [];
      const digest = buildPersonaDigest(store, 'socrates', { log: (m) => dropped.push(m) })!;
      // Exactly `cap` entry lines (header + cap lines).
      expect(digest.split('\n').length).toBe(DEFAULT_PERSONA_MEMORY_CAP + 1);
      // The kept entries are literally the three most recent, most-recent-first
      // (pins the ordering — a listDebates() reorder must fail here, not drift).
      expect(digest.split('\n').slice(1)).toEqual([
        '- "topic-4" [philosophy] — as debater_a, won',
        '- "topic-3" [philosophy] — as debater_a, won',
        '- "topic-2" [philosophy] — as debater_a, won',
      ]);
      // The dropped-beyond-cap debates are absent and the log sink was told.
      expect(digest).not.toContain('topic-0');
      expect(digest).not.toContain('topic-1');
      expect(dropped.length).toBe(1);
      expect(dropped[0]).toContain('2 older omitted');
    } finally {
      store.close();
    }
  });

  it('respects a custom cap', async () => {
    const store = openStore(':memory:');
    try {
      await seed(store, { id: 'd0', topic: 'old', a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      await seed(store, { id: 'd1', topic: 'new', a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      const digest = buildPersonaDigest(store, 'socrates', { cap: 1 })!;
      expect(digest).toContain('new');
      expect(digest).not.toContain('old');
    } finally {
      store.close();
    }
  });

  it('is deterministic: same store yields an identical digest', async () => {
    const store = openStore(':memory:');
    try {
      await seed(store, { id: 'd1', topic: 'A', a: P('socrates'), b: P('nietzsche'), winner: 'debater_a' });
      await seed(store, { id: 'd2', topic: 'B', a: P('socrates'), b: P('curie'), winner: 'debater_b' });
      expect(buildPersonaDigest(store, 'socrates')).toBe(buildPersonaDigest(store, 'socrates'));
    } finally {
      store.close();
    }
  });
});
