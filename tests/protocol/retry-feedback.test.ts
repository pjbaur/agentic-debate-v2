import { describe, it, expect } from 'vitest';
import { CannedLlm, type CannedResponse } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { buildDebaterRequest } from '@/roles/debater.js';
import { openStore } from '@/store/sqlite.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 3, turn_timeout_ms: 30, max_turn_length: 10, judge_enabled: false, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };

/** debater_a's request prompts, one per attempt. */
async function prompts(debaterA: CannedResponse[]): Promise<string[]> {
  const port = new CannedLlm({ debater_a: debaterA, debater_b: [{ text: 'B' }] });
  await runDebate({
    store: openStore(':memory:'), port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
  });
  return port.calls.filter((c) => c.role === 'debater_a').map((c) => c.prompt);
}

const FIRST = buildDebaterRequest({ persona: P('Socrates'), roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm' }).prompt;

describe('a retried turn says why the last attempt was rejected', () => {
  it('leaves the first attempt byte-identical', async () => {
    expect((await prompts([{ text: 'ok' }]))[0]).toBe(FIRST);
  });

  it('names an empty reply', async () => {
    const [, second] = await prompts([{ text: '  ' }, { text: 'ok' }]);
    expect(second!.startsWith(FIRST)).toBe(true);
    expect(second).toContain('Your previous attempt was not accepted: it was empty.');
  });

  it('gives the length and the limit, never the rejected text, and follows the latest reason', async () => {
    const [, second, third] = await prompts([{ text: 'SECRET-over-long' }, { text: '' }, { text: 'ok' }]);
    expect(second).toContain('not accepted: it was 16 characters long and the limit is 10.');
    expect(second).not.toContain('SECRET');
    expect(third).toContain('it was empty');
    expect(third).not.toContain('16 characters');
    expect(third).not.toContain('SECRET');
  });

  it('says a reply was cut off', async () => {
    const [, second] = await prompts([{ text: 'SECRET', truncated: true }, { text: 'ok' }]);
    expect(second).toContain('not accepted: it was cut off before it finished. The limit is 10 characters.');
    expect(second).not.toContain('SECRET');
  });

  it('says a reply was too slow', async () => {
    const [, second] = await prompts([{ text: 'SECRET', delayMs: 200 }, { text: 'ok' }]);
    expect(second).toContain('not accepted: it was too slow (the time limit is 30 ms).');
    expect(second).not.toContain('SECRET');
  });
});
