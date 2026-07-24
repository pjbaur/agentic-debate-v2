import { describe, it, expect } from 'vitest';
import { rebuildUsage, nextAction, currentAttempt, eventsInCurrentAttempt } from '@/protocol/resume.js';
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

  it('reconstructs the moderator bucket from stall_detected events (Phase 8a)', () => {
    // A stalled moderator call carries its own usage on the stall_detected event,
    // so a resumed run rebuilds the moderator bucket (and the total) from it — the
    // only reconstruction path for moderator tokens (a non-stalled call leaves no
    // event and is lossy, like a rejected attempt). No terminal event: splitIdx=0.
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5, cost: 0.25 } }, 3),
      ev('stall_detected', { role_key: 'debater_a', round: 1, rationale: 'circular', usage: { input_tokens: 8, output_tokens: 4, cost: 0.5 } }, 4),
    ];
    const s = rebuildUsage(events).summary();
    expect(s.by_role.moderator).toEqual({ input_tokens: 8, output_tokens: 4, cost: 0.5 });
    // total folds the moderator bucket in alongside debater_a.
    expect(s.total).toEqual({ input_tokens: 18, output_tokens: 9, cost: 0.75 });
    // one accepted turn call + one moderator (stall) call.
    expect(s.llm_call_count).toBe(2);
  });

  it('reconstructs the moderator bucket from curveball_injected events too (Phase 8b)', () => {
    // A curveball-authoring call that produced a question carries its own usage
    // on the curveball_injected event, folding into the SAME moderator bucket as
    // a stall. Resume reconstructs both; total folds them in alongside the turn.
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5, cost: 0.25 } }, 3),
      ev('stall_detected', { role_key: 'debater_a', round: 1, rationale: 'circular', usage: { input_tokens: 8, output_tokens: 4, cost: 0.5 } }, 4),
      ev('curveball_injected', { role_key: 'debater_a', round: 1, question: 'Q?', rationale: 'reframe', usage: { input_tokens: 12, output_tokens: 6, cost: 0.75 } }, 5),
    ];
    const s = rebuildUsage(events).summary();
    // moderator bucket = stall (8/4/0.5) + curveball (12/6/0.75).
    expect(s.by_role.moderator).toEqual({ input_tokens: 20, output_tokens: 10, cost: 1.25 });
    // total folds debater_a + moderator (stall + curveball).
    expect(s.total).toEqual({ input_tokens: 30, output_tokens: 15, cost: 1.5 });
    // one accepted turn + one stall + one curveball.
    expect(s.llm_call_count).toBe(3);
  });

  it('reconstructs the judge bucket from per-judge panel events (Phase 9a)', () => {
    // A panel judge call (success or failure) carries its own usage on the
    // judge_result_recorded / judge_result_failed event, folding into the judge
    // bucket. Resume reconstructs it; total folds it in. (At judge_count === 1 no
    // per-judge event exists, so the single judge's tokens stay lossy-on-resume
    // exactly as pre-9a — the per-judge event is what makes panel cost recoverable.)
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5, cost: 0.25 } }, 3),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 6, output_tokens: 3, cost: 0.15 } }, 4),
      ev('round_completed', { round: 1 }, 5),
      ev('judge_result_recorded', { judge_index: 0, rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'j0' }, usage: { input_tokens: 20, output_tokens: 10, cost: 0.5 } }, 6),
      ev('judge_result_failed', { judge_index: 1, error_kind: 'parse_error', error_message: 'boom', usage: { input_tokens: 15, output_tokens: 8, cost: 0.4 } }, 7),
    ];
    const s = rebuildUsage(events).summary();
    // judge bucket = j0 success (20/10/0.5) + j1 failure (15/8/0.4).
    expect(s.by_role.judge).toEqual({ input_tokens: 35, output_tokens: 18, cost: 0.9 });
    // total folds debater_a + debater_b + judge.
    expect(s.total).toEqual({ input_tokens: 51, output_tokens: 26, cost: 1.3 });
    // 2 accepted turns + 2 judge calls (success + failure both spent a call).
    expect(s.llm_call_count).toBe(4);
  });

  it('folds a debate_rejudged as a no-op and does not double-count across a rejudge (Phase A)', () => {
    // A full rejudge stream: attempt 1 failed + completed, then rejudge, then a
    // fresh judge call succeeded + completed. rebuildUsage seeds from the LAST
    // terminal event (debate_completed a2) and folds nothing after it, so each
    // attempt's judge call is counted exactly once (no N+1). debate_rejudged is a
    // no-op branch (no LLM call).
    const a2Summary = {
      total: { input_tokens: 40, output_tokens: 20, cost: 0.9 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5, cost: 0.25 },
        debater_b: { input_tokens: 6, output_tokens: 3, cost: 0.15 },
        judge: { input_tokens: 24, output_tokens: 12, cost: 0.5 }, // a1 judge call + a2 judge call
        moderator: { input_tokens: 0, output_tokens: 0, cost: 0 },
      },
      llm_call_count: 4, // 2 turns + a1 judge + a2 judge
    };
    const events = [
      ev('debate_started', {}, 1),
      ev('round_started', { round: 1 }, 2),
      ev('turn_accepted', { role_key: 'debater_a', round: 1, text: 'A', usage: { input_tokens: 10, output_tokens: 5, cost: 0.25 } }, 3),
      ev('turn_accepted', { role_key: 'debater_b', round: 1, text: 'B', usage: { input_tokens: 6, output_tokens: 3, cost: 0.15 } }, 4),
      ev('round_completed', { round: 1 }, 5),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'bad' }, 6),
      ev('debate_completed', { usage_summary: { total: { input_tokens: 28, output_tokens: 14, cost: 0.55 }, by_role: { debater_a: { input_tokens: 10, output_tokens: 5, cost: 0.25 }, debater_b: { input_tokens: 6, output_tokens: 3, cost: 0.15 }, judge: { input_tokens: 12, output_tokens: 6, cost: 0.15 }, moderator: { input_tokens: 0, output_tokens: 0, cost: 0 } }, llm_call_count: 3 } }, 7),
      ev('debate_rejudged', { from_state: 'completed' }, 8),
      ev('final_result_recorded', { rfd: {}, attempt: 2 }, 9),
      ev('debate_completed', { usage_summary: a2Summary }, 10),
    ];
    // Seeded exactly from the final debate_completed; nothing folded after it.
    expect(rebuildUsage(events).summary()).toEqual(a2Summary);
  });

  it('reconstructs each attempt call once when a rejudge crashed before its final debate_completed (Phase A)', () => {
    // Attempt 1 failed + completed; rejudge; the a2 aggregate final_result_recorded
    // landed but the process CRASHED before debate_completed (state running). On
    // resume, the seed is debate_completed(a1); only [debate_rejudged (no-op),
    // final_result_recorded a2 (recordCallOnly)] are folded — so the a2 judge call
    // is counted once, never double with the seed.
    const a1Summary = {
      total: { input_tokens: 28, output_tokens: 14, cost: 0.55 },
      by_role: {
        debater_a: { input_tokens: 10, output_tokens: 5, cost: 0.25 },
        debater_b: { input_tokens: 6, output_tokens: 3, cost: 0.15 },
        judge: { input_tokens: 12, output_tokens: 6, cost: 0.15 },
        moderator: { input_tokens: 0, output_tokens: 0, cost: 0 },
      },
      llm_call_count: 3,
    };
    const events = [
      ev('debate_started', {}, 1),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'bad' }, 2),
      ev('debate_completed', { usage_summary: a1Summary }, 3),
      ev('debate_rejudged', { from_state: 'completed' }, 4),
      ev('final_result_recorded', { rfd: {}, attempt: 2 }, 5),
    ];
    const s = rebuildUsage(events).summary();
    // Seed (3 calls) + one recordCallOnly for the a2 aggregate = 4 calls, once each.
    expect(s.llm_call_count).toBe(4);
    // a2 judge tokens are lossy on resume (final_result_recorded carries none), but
    // the seed's buckets are preserved exactly — no bucket double-count.
    expect(s.by_role.judge).toEqual({ input_tokens: 12, output_tokens: 6, cost: 0.15 });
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
  judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' }, ...over,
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
  it('per-judge panel events do NOT complete the judge phase (Phase 9a) — run_judge continues until the aggregate', () => {
    const base = [ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5)];
    // judge_count 3, one judge recorded: panel incomplete -> still run_judge.
    const oneDone = [...base, ev('judge_result_recorded', { judge_index: 0, rfd: {}, usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 6)];
    expect(nextAction(oneDone, cfg({ max_rounds: 1, judge_count: 3 }))).toEqual({ kind: 'run_judge' });
    // a failed judge likewise does not complete the phase.
    const oneFailed = [...base, ev('judge_result_failed', { judge_index: 0, error_kind: 'parse_error', error_message: 'x', usage: { input_tokens: 1, output_tokens: 1, cost: null } }, 6)];
    expect(nextAction(oneFailed, cfg({ max_rounds: 1, judge_count: 3 }))).toEqual({ kind: 'run_judge' });
    // once the aggregate final_result_recorded lands, the phase completes.
    const aggregate = [...oneDone, ev('final_result_recorded', { rfd: {} }, 7)];
    expect(nextAction(aggregate, cfg({ max_rounds: 1, judge_count: 3 }))).toEqual({ kind: 'complete_debate' });
  });

  it('re-enters the judge phase after a debate_rejudged, scoped to the current attempt (Phase A)', () => {
    // Attempt 1's judge failed and the debate completed; a debate_rejudged reopens
    // it. The judgeDone check is scoped to the window AFTER the last debate_rejudged
    // (empty here), so nextAction returns run_judge even though attempt 1's
    // judge_evaluation_failed is still in the (whole) stream.
    const attempt1 = [
      ev('debate_started', {}, 1), rs(1, 2), ta('debater_a', 1, 3), ta('debater_b', 1, 4), rc(1, 5),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'x' }, 6),
      ev('debate_completed', { usage_summary: {} }, 7),
    ];
    const reopened = [...attempt1, ev('debate_rejudged', { from_state: 'completed' }, 8)];
    expect(nextAction(reopened, cfg({ max_rounds: 1 }))).toEqual({ kind: 'run_judge' });
    // Once attempt 2's aggregate lands (inside the window), the phase completes.
    const readjudged = [...reopened, ev('final_result_recorded', { rfd: {}, attempt: 2 }, 9)];
    expect(nextAction(readjudged, cfg({ max_rounds: 1 }))).toEqual({ kind: 'complete_debate' });
  });
});

describe('currentAttempt / eventsInCurrentAttempt (Phase A)', () => {
  it('currentAttempt = 1 + count(debate_rejudged)', () => {
    expect(currentAttempt([ev('debate_started', {}, 1)])).toBe(1);
    expect(currentAttempt([ev('debate_started', {}, 1), ev('debate_rejudged', { from_state: 'completed' }, 2)])).toBe(2);
    expect(currentAttempt([
      ev('debate_started', {}, 1),
      ev('debate_rejudged', { from_state: 'completed' }, 2),
      ev('debate_rejudged', { from_state: 'completed' }, 3),
    ])).toBe(3);
  });

  it('eventsInCurrentAttempt returns the whole stream when never rejudged', () => {
    const events = [ev('debate_started', {}, 1), ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'x' }, 2)];
    expect(eventsInCurrentAttempt(events)).toEqual(events);
  });

  it('eventsInCurrentAttempt returns only the events after the last debate_rejudged', () => {
    const events = [
      ev('debate_started', {}, 1),
      ev('judge_evaluation_failed', { error_kind: 'parse_error', error_message: 'x' }, 2),
      ev('debate_completed', { usage_summary: {} }, 3),
      ev('debate_rejudged', { from_state: 'completed' }, 4),
      ev('final_result_recorded', { rfd: {}, attempt: 2 }, 5),
      ev('debate_completed', { usage_summary: {} }, 6),
    ];
    expect(eventsInCurrentAttempt(events).map((e) => e.event_type)).toEqual([
      'final_result_recorded',
      'debate_completed',
    ]);
  });
});
