import { describe, it, expect } from 'vitest';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate, rejudgeDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const BASE: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 30, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'r' });
const SLOW = { text: RFD, delayMs: 300 };
const TURNS: CannedScript = { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] };
const STALL = { text: JSON.stringify({ stalled: true, rationale: 'circling' }) };

async function run(script: CannedScript, config: Partial<ConfigSnapshot> = {}) {
  const store = openStore(':memory:');
  const outcome = await runDebate({
    store, port: new CannedLlm({ ...TURNS, ...script }), debateId: 'd1', topic: 'T', genre: 'philosophy', config: { ...BASE, ...config },
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
  });
  const events = store.readStream('d1');
  const find = (type: string) => events.find((e) => e.event_type === type)?.payload as Record<string, unknown> | undefined;
  return { store, state: outcome.state, types: events.map((e) => e.event_type), find };
}

describe('judge and moderator calls have a deadline', () => {
  it('records a timed-out judge call as a judge failure that can be re-run', async () => {
    const { store, state, find, types } = await run({ judge: [SLOW] });
    expect(state).toBe('completed');
    expect(find('judge_evaluation_failed')).toMatchObject({ error_kind: 'timeout' });
    expect(types).not.toContain('final_result_recorded');
    const again = await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1' });
    expect(again.state).toBe('completed');
    expect(store.readStream('d1').map((e) => e.event_type)).toContain('final_result_recorded');
  });

  it('records a timed-out panel judge and aggregates the others', async () => {
    const { find } = await run({ judge: [SLOW, { text: RFD }] }, { judge_count: 2 });
    expect(find('judge_result_failed')).toMatchObject({ judge_index: 0, error_kind: 'timeout', usage: { input_tokens: 0, output_tokens: 0, cost: null } });
    expect(find('final_result_recorded')).toBeDefined();
  });

  it('drops a timed-out stall check', async () => {
    const { state, types, find } = await run({ judge: [{ text: RFD }], moderator: [{ ...STALL, delayMs: 300 }, { ...STALL, delayMs: 300 }] }, { moderator_enabled: true });
    expect(state).toBe('completed');
    expect(types).not.toContain('stall_detected');
    // 2 turns + 2 abandoned checks + 1 judge.
    expect((find('debate_completed')!.usage_summary as { llm_call_count: number }).llm_call_count).toBe(5);
  });

  it('drops a timed-out curveball', async () => {
    const { state, types } = await run(
      { judge: [{ text: RFD }], moderator: [STALL, { text: JSON.stringify({ question: 'Q?', rationale: 'r' }), delayMs: 300 }, STALL] },
      { moderator_enabled: true, question_round_enabled: true },
    );
    expect(state).toBe('completed');
    expect(types).toContain('stall_detected');
    expect(types).not.toContain('curveball_injected');
  });
});
