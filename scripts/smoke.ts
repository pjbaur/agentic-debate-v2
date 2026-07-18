/**
 * Manual real-LLM smoke debate. Not part of the test suite; runs a single short
 * debate against PiLlm and prints the transcript. Requires a provider API key in
 * the environment (e.g. ZAI_API_KEY). Run with: npm run smoke
 */
import { openStore } from '../src/store/sqlite.js';
import { PiLlm } from '../src/llm/pi.js';
import { runDebate } from '../src/protocol/engine.js';
import { validateConfig } from '../src/config/validate.js';
import { loadPersona } from '../src/personas/loader.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

async function main(): Promise<void> {
  const judgeBody = readFileSync(
    fileURLToPath(new URL('../prompts/philosophy/judge.md', import.meta.url)),
    'utf-8',
  );
  const store = openStore(':memory:');
  const outcome = await runDebate({
    store,
    port: new PiLlm(),
    debateId: `smoke-${process.pid}`,
    topic: 'Is the unexamined life worth living?',
    genre: 'philosophy',
    config: validateConfig({ max_rounds: 1, judge_enabled: true }),
    personas: { debater_a: loadPersona('socrates'), debater_b: loadPersona('nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: judgeBody },
  });

  for (const event of store.readStream(outcome.debate_id)) {
    if (event.event_type === 'turn_accepted') {
      const p = event.payload as { role_key: string; text: string };
      console.log(`\n[${p.role_key}]\n${p.text}`);
    }
    if (event.event_type === 'final_result_recorded') {
      console.log('\n[RFD]\n' + JSON.stringify((event.payload as { rfd: unknown }).rfd, null, 2));
    }
    if (event.event_type === 'judge_evaluation_failed') {
      console.log('\n[judge failed]\n' + JSON.stringify(event.payload));
    }
  }
  console.log(`\nfinal state: ${outcome.state}`);
  store.close();
}

main().catch((error) => {
  console.error('smoke debate failed:', error);
  process.exitCode = 1;
});
