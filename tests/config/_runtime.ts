import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import type { PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name, version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
export const RFD = JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'ok' });

/** Run a debate with the given raw config override and canned script; return the event-type stream. */
export async function runWith(raw: RawConfig, script: CannedScript): Promise<{ store: SqliteStore; port: CannedLlm; state: string; types: string[] }> {
  const store = openStore(':memory:');
  const port = new CannedLlm(script);
  const outcome = await runDebate({
    store, port, debateId: 'd1', topic: 'T', genre: 'philosophy',
    config: validateConfig(raw),
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
  });
  return { store, port, state: outcome.state, types: store.readStream('d1').map((e) => e.event_type) };
}
