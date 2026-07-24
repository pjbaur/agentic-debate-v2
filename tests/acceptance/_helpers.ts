import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import type { PersonaSnapshot } from '@/events/types.js';

export const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
export const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'A engaged directly.' });

export interface RunResult {
  store: SqliteStore;
  port: CannedLlm;
  state: string;
  types: string[];
}

/** Run a debate against CannedLlm with a raw-config override; return store, port, and the event-type stream. Caller closes the store. */
export async function runWith(
  raw: RawConfig,
  script: CannedScript,
  store: SqliteStore = openStore(':memory:'),
  opts: { personaMemory?: { debater_a: string | null; debater_b: string | null } | null } = {},
): Promise<RunResult> {
  const port = new CannedLlm(script);
  const outcome = await runDebate({
    store, port, debateId: 'd1', topic: 'Is the examined life worth living?', genre: 'philosophy',
    config: validateConfig(raw),
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    personaMemory: opts.personaMemory,
  });
  return { store, port, state: outcome.state, types: store.readStream('d1').map((e) => e.event_type) };
}
