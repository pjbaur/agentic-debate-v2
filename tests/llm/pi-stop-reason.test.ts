import { describe, it, expect } from 'vitest';
import { PiLlm } from '@/llm/pi.js';
import { CannedLlm } from '@/llm/canned.js';
import { collectStream, type CompletionRequest } from '@/llm/port.js';
import { runDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const message = (stopReason: string, text: string, errorMessage?: string) => ({
  role: 'assistant',
  content: text ? [{ type: 'text', text }] : [],
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason,
  ...(errorMessage ? { errorMessage } : {}),
});
const REQ: CompletionRequest = { role: 'debater_a', model: 'm', system: 's', prompt: 'p' };
const batch = (m: unknown) => new PiLlm({ completeFn: (async () => m) as never, modelResolver: (() => ({})) as never });

describe('PiLlm.complete — provider stop reason', () => {
  it('throws the provider error instead of returning partial text', async () => {
    await expect(batch(message('error', 'half a sent', '401 invalid key')).complete(REQ)).rejects.toThrow(
      /pi-ai completion error: 401 invalid key/,
    );
  });

  it('throws on an aborted message, naming the reason when there is no detail', async () => {
    await expect(batch(message('aborted', '')).complete(REQ)).rejects.toThrow(/pi-ai completion error: aborted/);
  });

  it('marks a reply cut off by the length limit, and only that one', async () => {
    expect((await batch(message('length', 'cut off mid')).complete(REQ)).truncated).toBe(true);
    expect(await batch(message('stop', 'whole')).complete(REQ)).not.toHaveProperty('truncated');
  });

  it('marks the streamed done result the same way', async () => {
    const llm = new PiLlm({
      streamFn: (() => (async function* () {
        yield { type: 'done', reason: 'length', message: message('length', 'cut off mid') };
      })()) as never,
      modelResolver: (() => ({})) as never,
    });
    expect((await collectStream(llm.stream(REQ))).truncated).toBe(true);
  });
});

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 2, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: false, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };

describe('engine — a truncated reply is not a finished turn', () => {
  it('rejects it as length_exceeded and retries', async () => {
    const store = openStore(':memory:');
    await runDebate({
      store,
      port: new CannedLlm({ debater_a: [{ text: 'cut off mid', truncated: true }, { text: 'whole' }], debater_b: [{ text: 'B' }] }),
      debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
    });
    const events = store.readStream('d1');
    expect(events.filter((e) => e.event_type === 'turn_rejected').map((e) => (e.payload as { rejection_reason_code: string }).rejection_reason_code)).toEqual(['length_exceeded']);
    expect(events.filter((e) => e.event_type === 'turn_accepted').map((e) => (e.payload as { text: string }).text)).toEqual(['whole', 'B']);
  });
});
