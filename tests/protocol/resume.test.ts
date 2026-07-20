import { describe, it, expect } from 'vitest';
import { rebuildUsage, nextAction } from '@/protocol/resume.js';
import type { StoredEvent } from '@/store/sqlite.js';
import type { ConfigSnapshot } from '@/events/types.js';

function ev(event_type: string, payload: unknown, seq: number): StoredEvent {
  return { debate_id: 'd1', sequence_number: seq, event_type, actor_type: 'engine', actor_id: null, payload, created_at: 't' };
}

describe('rebuildUsage', () => {
  it('seeds exactly from the last terminal event summary', () => {
    const summary = {
      total: { input_tokens: 42, output_tokens: 19, cost: 0.4 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5, cost: 0.1 },
        debater_b: { input_tokens: 12, output_tokens: 6, cost: 0.2 },
        judge: { input_tokens: 20, output_tokens: 8, cost: 0.1 },
        moderator: { input_tokens: 0, output_tokens: 0, cost: 0 },
      },
      llm_call_count: 3,
    };
    const events = [
      ev('debate_started', {}, 1),
      ev('debate_aborted', { reason: 'retry_exhausted: …', usage_summary: summary }, 2),
    ];
    expect(rebuildUsage(events).summary()).toEqual(summary);
  });

  it('reconstructs from accepted turns when no terminal event exists', () => {
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5 } }, 3),
      ev('turn_rejected', { role_key: 'debater_b', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }, 4),
    ];
    const s = rebuildUsage(events).summary();
    expect(s.by_role.debater_a).toEqual({ input_tokens: 10, output_tokens: 5, cost: 0 });
    expect(s.llm_call_count).toBe(2); // one accepted + one rejected call
  });

  it('composes seed + post-terminal work on a nested resume-then-crash', () => {
    const abortedSummary = {
      total: { input_tokens: 5, output_tokens: 5 },
      by_role: {
        debater_a: { input_tokens: 5, output_tokens: 5 },
        debater_b: { input_tokens: 0, output_tokens: 0 },
        judge: { input_tokens: 0, output_tokens: 0 },
      },
      llm_call_count: 2,
    };
    const events = [
      ev('debate_started', {}, 1),
      ev('debate_aborted', { reason: 'r', usage_summary: abortedSummary }, 2),
      ev('debate_resumed', { from_state: 'aborted' }, 3),
      ev('round_started', { round: 1 }, 4),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 4 } }, 5),
      // hard crash here: state 'running', stale debate_aborted is still the last terminal event
    ];
    const s = rebuildUsage(events).summary();
    expect(s.llm_call_count).toBe(3); // 2 seeded + 1 post-terminal accepted turn
    expect(s.by_role.debater_a).toEqual({ input_tokens: 15, output_tokens: 9, cost: 0 }); // 5+10, 5+4
  });
});

const cfg = (over: Partial<ConfigSnapshot> = {}): ConfigSnapshot => ({
  max_rounds: 2, max_retries_per_turn: 2, turn_timeout_ms: 1000, max_turn_length: 4000,
  judge_enabled: true, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, moderator_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' }, ...over,
});
const rs = (round: number, seq: number) => ev('round_started', { round, speaker_order: ['debater_a', 'debater_b'] }, seq);
const ta = (role: 'debater_a' | 'debater_b', round: number, seq: number) =>
  ev('turn_accepted', { role_key: role, round, text: 't', usage: { input_tokens: 0, output_tokens: 0 } }, seq);
const rc = (round: number, seq: number) => ev('round_completed', { round }, seq);

describe('nextAction', () => {
  it('fresh stream -> start round 1', () => {
    expect(nextAction([ev('debate_started', {}, 1)], cfg())).toEqual({ kind: 'start_round', round: 1 });
  });
  it('round started, nobody spoke -> run debater_a', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2)], cfg())).toEqual({ kind: 'run_turn', round: 1, roleKey: 'debater_a' });
  });
  it('debater_a spoke -> run debater_b', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3)], cfg()))
      .toEqual({ kind: 'run_turn', round: 1, roleKey: 'debater_b' });
  });
  it('both spoke, round not completed -> complete round', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4)], cfg()))
      .toEqual({ kind: 'complete_round', round: 1 });
  });
  it('round completed, more rounds -> start next round', () => {
    expect(nextAction([ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)], cfg()))
      .toEqual({ kind: 'start_round', round: 2 });
  });
  it('all rounds completed, judge enabled, judge pending -> run judge', () => {
    const s = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)];
    expect(nextAction(s, cfg({ max_rounds: 1 }))).toEqual({ kind: 'run_judge' });
  });
  it('all rounds completed, judge disabled -> complete debate', () => {
    const s = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)];
    expect(nextAction(s, cfg({ max_rounds: 1, judge_enabled: false }))).toEqual({ kind: 'complete_debate' });
  });
  it('judge already recorded -> complete debate', () => {
    const s = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5),
      ev('final_result_recorded', { rfd: {} }, 6)];
    expect(nextAction(s, cfg({ max_rounds: 1 }))).toEqual({ kind: 'complete_debate' });
  });
});
