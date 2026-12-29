import { describe, it, expect } from 'vitest';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 2, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: false, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: true, question_round_enabled: true, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };

describe('curveball after the final debater turn', () => {
  it('is not authored: nobody is left to answer it', async () => {
    const stall = { text: JSON.stringify({ stalled: true, rationale: 'circling' }) };
    const curveball = { text: JSON.stringify({ question: 'Q?', rationale: 'r' }) };
    // Four turns, each stalls; only the first three get a curveball.
    const port = new CannedLlm({
      debater_a: [{ text: 'a1' }, { text: 'a2' }],
      debater_b: [{ text: 'b1' }, { text: 'b2' }],
      moderator: [stall, curveball, stall, curveball, stall, curveball, stall],
    });
    const store = openStore(':memory:');
    const outcome = await runDebate({
      store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
    });
    expect(outcome.state).toBe('completed');
    const types = store.readStream('d1').map((e) => e.event_type);
    expect(types.filter((t) => t === 'stall_detected')).toHaveLength(4);
    expect(types.filter((t) => t === 'curveball_injected')).toHaveLength(3);
    expect(port.calls.filter((c) => c.role === 'moderator')).toHaveLength(7);
  });
});
