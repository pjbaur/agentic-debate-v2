import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate, type RunDebateParams } from '@/protocol/engine.js';
import { validateConfig } from '@/config/validate.js';
import type { RawConfig } from '@/config/defaults.js';
import { P, RFD } from '../acceptance/_helpers.js';

/**
 * The invariant: a debate without `format` sends byte-identical prompts and
 * stores byte-identical payloads. The golden file was recorded by the code as it
 * was BEFORE the format existed; never regenerate it to make this test pass.
 */
const GOLDEN = fileURLToPath(new URL('./classic-golden.json', import.meta.url));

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
    store, port, debateId: name, topic: 'Is it?', genre: 'philosophy', config: validateConfig(raw),
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' }, ...over,
  });
  const events = store.readStream(name).map((e) => `${e.sequence_number} ${e.event_type} ${e.actor_type} ${e.actor_id} ${JSON.stringify(e.payload)}`);
  store.close();
  return { calls: port.calls.map((c) => JSON.stringify(c)), events };
}

describe('a debate without `format`', () => {
  if (!existsSync(GOLDEN)) {
    it('records', async () => {
      const out: Record<string, unknown> = {};
      for (const name of Object.keys(SCENARIOS)) out[name] = await record(name);
      writeFileSync(GOLDEN, `${JSON.stringify(out, null, 1)}\n`);
    });
    return;
  }
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf-8')) as Record<string, unknown>;
  it.each(Object.keys(SCENARIOS))('is byte-identical to the pre-format engine: %s', async (name) => {
    expect(await record(name)).toEqual(golden[name]);
  });
});
