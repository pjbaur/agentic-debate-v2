import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate, type RunDebateParams } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import { P, RFD } from '../acceptance/_helpers.js';

/**
 * The invariant: adding the format changed nothing for a debate without `format`,
 * which sends byte-identical prompts and stores byte-identical payloads. The golden
 * file was recorded at 15d2a62, the commit BEFORE the format existed; never
 * regenerate it to make this test pass.
 *
 * It holds for the same config, and only against that commit. Compared with 9b2a771
 * two things changed on purpose: a retry now tells the debater why the last attempt
 * was rejected (before the recording, so `plain` has it), and the default model went
 * from zai/glm-5.1 to zai/glm-5.4 (outside this test, which names its model).
 */
const GOLDEN = fileURLToPath(new URL('./classic-golden.json', import.meta.url));

/** Spelled out, so that a changed default does not look like a changed engine. */
const MODEL = 'zai/glm-5.1';
const BASE: RawConfig = {
  max_retries_per_turn: 2, turn_timeout_ms: 60_000, max_turn_length: 4_000, judge_enabled: true, judge_count: 1,
  moderator_enabled: false, question_round_enabled: false, genre_hints_enabled: false, strict_core_text_only: false,
  apply_modern_context: false, persona_memory_enabled: false,
  model: { debater_a: MODEL, debater_b: MODEL, judge: MODEL, moderator: MODEL },
};

const usage = { input_tokens: 3, output_tokens: 2, cost: 0.5 };
const T = (text: string) => ({ text, usage });
const SCENARIOS: Record<string, { raw: RawConfig; script: CannedScript; over?: Partial<RunDebateParams> }> = {
  plain: {
    raw: { max_rounds: 2, max_turn_length: 20 },
    script: {
      debater_a: [T(''), T('A one'), T('A two')],
      debater_b: [T('B is far too long for the limit'), T('B one'), T('B two')],
      judge: [T(RFD)],
    },
  },
  every_flag: {
    raw: {
      max_rounds: 2, judge_count: 2, moderator_enabled: true, question_round_enabled: true, genre_hints_enabled: true,
      strict_core_text_only: true, apply_modern_context: true, persona_memory_enabled: true,
    },
    script: {
      debater_a: [T('A one'), T('A two')],
      debater_b: [T('B one'), T('B two')],
      moderator: [
        T('{"stalled":true,"rationale":"circles"}'), T('{"question":"Why?","rationale":"because"}'),
        T('{"stalled":false,"rationale":"fine"}'), T('nonsense'), T('{"stalled":false,"rationale":"fine"}'),
      ],
      judge: [T(RFD), T('not json')],
    },
    over: {
      genreHints: 'HINT', debaterGenres: { debater_a: 'philosophy', debater_b: 'science' },
      debaterGenreHints: { debater_a: 'HA', debater_b: 'HB' }, personaMemory: { debater_a: 'MA', debater_b: null },
    },
  },
  aborted: { raw: { max_rounds: 1 }, script: { debater_a: [T(''), T(' ')] } },
  bad_judge: { raw: { max_rounds: 1 }, script: { debater_a: [T('A')], debater_b: [T('B')], judge: [T('{}')] } },
};

async function record(name: string): Promise<{ calls: string[]; events: string[] }> {
  const { raw, script, over } = SCENARIOS[name]!;
  const store = openStore(':memory:');
  const port = new CannedLlm(script);
  await runDebate({
    store, port, debateId: name, topic: 'Is it?', genre: 'philosophy', config: validateConfig({ ...BASE, ...raw }),
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' }, ...over,
  });
  const events = store.readStream(name).map((e) => `${e.sequence_number} ${e.event_type} ${e.actor_type} ${e.actor_id} ${JSON.stringify(e.payload)}`);
  store.close();
  return { calls: port.calls.map((c) => JSON.stringify(c)), events };
}

describe('a debate without `format`', () => {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf-8')) as Record<string, unknown>;
  it.each(Object.keys(SCENARIOS))('is byte-identical to the engine just before the format: %s', async (name) => {
    expect(await record(name)).toEqual(golden[name]);
  });
});
