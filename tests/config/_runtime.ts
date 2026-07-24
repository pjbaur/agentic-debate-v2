import { openStore, type StoredEvent } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import type { PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name, version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
export const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

/**
 * Run a debate with the given raw config override and canned script. Owns the
 * `:memory:` store's whole lifecycle — it closes the handle before returning, so
 * callers never see (or leak) it. `events` is the materialized stream; `types`
 * is its event-type projection for the common case.
 */
export async function runWith(
  raw: RawConfig,
  script: CannedScript,
  opts: {
    genreHints?: string | null;
    personaMemory?: { debater_a: string | null; debater_b: string | null } | null;
  } = {},
): Promise<{ port: CannedLlm; state: string; types: string[]; events: StoredEvent[] }> {
  const store = openStore(':memory:');
  const port = new CannedLlm(script);
  try {
    const outcome = await runDebate({
      store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
      config: validateConfig(raw),
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
      genreHints: opts.genreHints,
      personaMemory: opts.personaMemory,
    });
    const events = store.readStream('d1');
    return { port, state: outcome.state, types: events.map((e) => e.event_type), events };
  } finally {
    store.close();
  }
}
