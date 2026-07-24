import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { resolvePersonaMemory } from '@/cli.js';
import { PERSONA_MEMORY_HEADER } from '@/memory/digest.js';
import type { PersonaSnapshot } from '@/events/types.js';
import { runWith, RFD } from './_runtime.js';

const HAPPY = { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] };
const P = (slug: string): PersonaSnapshot => ({
  slug, version: 'v', name: slug, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${slug}.`,
});

/** Seed one adjudicated debate with `a`/`b` on the two sides, so a later digest has
 *  history to reduce. */
async function seed(store: SqliteStore, id: string, topic: string, a: PersonaSnapshot, b: PersonaSnapshot): Promise<void> {
  const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
  await runDebate({
    store, port, debateId: id, topic, genre: 'philosophy',
    config: validateConfig({ max_rounds: 1 }),
    personas: { debater_a: a, debater_b: b },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
}

// persona_memory_enabled (Phase C) is an opt-in extension flag: on → the engine
// appends a digest of each persona's OWN prior debates to that debater's SYSTEM
// prompt; off (default) → no cross-debate query, no digest, byte-identical prompts.
describe('persona_memory_enabled', () => {
  it('accepts true', () => {
    expect(validateConfig({ persona_memory_enabled: true }).persona_memory_enabled).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ persona_memory_enabled: false }).persona_memory_enabled).toBe(false);
  });
  it('defaults to false when absent', () => {
    expect(validateConfig({}).persona_memory_enabled).toBe(false);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ persona_memory_enabled: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

// The anti-theater block: the resolved digest must provably reach a debater's port
// call, and ONLY that debater's — never the opponent's, never the judge's (the
// judge context is unchanged, SPEC §5). personaMemory flows engine → role builder →
// CompletionRequest.system.
describe('persona_memory_enabled — runtime effect', () => {
  it('off: no debater or judge request system carries a persona-memory digest', async () => {
    const { port } = await runWith(
      { persona_memory_enabled: false, max_rounds: 1 },
      HAPPY,
      { personaMemory: null },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain(PERSONA_MEMORY_HEADER);
    }
  });

  it('on: each debater’s OWN digest reaches its system; the opponent’s and the judge’s do not', async () => {
    const memory = {
      debater_a: `${PERSONA_MEMORY_HEADER}\n- "MEM-A" [philosophy] — as debater_a, won`,
      debater_b: `${PERSONA_MEMORY_HEADER}\n- "MEM-B" [philosophy] — as debater_b, lost`,
    };
    const { port } = await runWith(
      { persona_memory_enabled: true, max_rounds: 1 },
      HAPPY,
      { personaMemory: memory },
    );
    const a = port.calls.find((c) => c.role === 'debater_a')!;
    const b = port.calls.find((c) => c.role === 'debater_b')!;
    const j = port.calls.find((c) => c.role === 'judge')!;
    // Each debater sees its own history only.
    expect(a.system).toContain('MEM-A');
    expect(a.system).not.toContain('MEM-B');
    expect(b.system).toContain('MEM-B');
    expect(b.system).not.toContain('MEM-A');
    // The judge sees NO persona memory — visibility invariant (judge context unchanged).
    expect(j.system).not.toContain(PERSONA_MEMORY_HEADER);
    expect(j.system).not.toContain('MEM-A');
    expect(j.system).not.toContain('MEM-B');
  });

  it('on but one persona has no history (digest null): that debater stays byte-identical', async () => {
    const memory = {
      debater_a: `${PERSONA_MEMORY_HEADER}\n- "MEM-A" [philosophy] — as debater_a, won`,
      debater_b: null,
    };
    const { port } = await runWith(
      { persona_memory_enabled: true, max_rounds: 1 },
      HAPPY,
      { personaMemory: memory },
    );
    const b = port.calls.find((c) => c.role === 'debater_b')!;
    // A null digest adds nothing — the base persona prompt is unchanged.
    expect(b.system).toBe('You are Nietzsche.');
  });
});

// The flag's OWN causal effect: `resolvePersonaMemory` produces a digest ONLY when
// the flag is on — the flag, not a separately-threaded param, decides whether the
// cross-debate query even runs. Without this block the flag could be inert (a
// dormant knob) while every prompt test still passed.
describe('persona_memory_enabled — runtime effect (flag → resolved digest)', () => {
  it('on: resolves each persona’s own-history digest from the store', async () => {
    const store = openStore(':memory:');
    try {
      await seed(store, 'd1', 'SEED-TOPIC', P('socrates'), P('nietzsche'));
      const cfg = validateConfig({ persona_memory_enabled: true });
      const memory = resolvePersonaMemory(cfg, store, P('socrates'), P('plato'));
      expect(memory).not.toBeNull();
      expect(memory!.debater_a).toContain(PERSONA_MEMORY_HEADER);
      expect(memory!.debater_a).toContain('SEED-TOPIC');
      // plato has no prior debates → its digest is null (no empty block).
      expect(memory!.debater_b).toBeNull();
    } finally {
      store.close();
    }
  });

  it('off: resolves null even with prior debates present (the flag gates the query)', async () => {
    const store = openStore(':memory:');
    try {
      await seed(store, 'd1', 'SEED-TOPIC', P('socrates'), P('nietzsche'));
      const cfg = validateConfig({ persona_memory_enabled: false });
      // Flag off ⇒ null, so `buildPersonaDigest` is never called (no cross-debate
      // query) even though socrates has adjudicated history.
      expect(resolvePersonaMemory(cfg, store, P('socrates'), P('plato'))).toBeNull();
    } finally {
      store.close();
    }
  });
});
