import { describe, it, expect } from 'vitest';
import type { StoredEvent } from '@/store/sqlite.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';

const NAMES = { debater_a: 'Socrates', debater_b: 'Nietzsche' } as const;

function stored(seq: number, eventType: string, payload: unknown): StoredEvent {
  return {
    debate_id: 'd1',
    sequence_number: seq,
    event_type: eventType,
    actor_type: 'engine',
    actor_id: null,
    payload,
    created_at: '2026-07-17T00:00:00Z',
  };
}

// A stream with two accepted turns, one rejected attempt in between, and a
// final RFD. Debaters must see only the two accepted turns.
const STREAM: StoredEvent[] = [
  stored(1, 'debate_started', {}),
  stored(2, 'round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
  stored(3, 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(4, 'turn_rejected', { role_key: 'debater_b', round: 1, attempt: 1, rejection_reason_code: 'empty_output' }),
  stored(5, 'turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(6, 'final_result_recorded', { rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'judge reasoning that debaters must never see' } }),
];

describe('buildDebaterContext', () => {
  it('includes only accepted turns, in sequence order', () => {
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).toContain('Socrates: The examined life.');
    expect(context).toContain('Nietzsche: God is dead.');
  });

  it('never exposes a rejected attempt', () => {
    // There is no rejected text to leak here (rejections carry a code, not
    // text), but the reason code and the concept of a rejected attempt must
    // not appear either.
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).not.toContain('empty_output');
    expect(context).not.toContain('attempt');
    expect(context).not.toContain('rejected');
  });

  it('never exposes judge reasoning', () => {
    const context = buildDebaterContext(STREAM, NAMES);
    expect(context).not.toContain('judge reasoning that debaters must never see');
    expect(context).not.toContain('framework_integrity');
  });

  it('returns an empty string when no turns have been accepted yet', () => {
    const preTurns = STREAM.slice(0, 2);
    expect(buildDebaterContext(preTurns, NAMES)).toBe('');
  });

  it('orders turns by sequence number even if the input is shuffled', () => {
    const shuffled = [STREAM[4], STREAM[2]] as StoredEvent[];
    const context = buildDebaterContext(shuffled, NAMES);
    expect(context.indexOf('Socrates')).toBeLessThan(context.indexOf('Nietzsche'));
  });

  it('produces exactly the accepted transcript and nothing else', () => {
    // Exact equality, not substring absence: this fails the instant any
    // non-accepted event contributes a line, which substring checks cannot catch
    // (hidden events with no text field render as "Name: undefined", not the
    // asserted strings).
    expect(buildDebaterContext(STREAM, NAMES)).toBe(
      'Socrates: The examined life.\n\nNietzsche: God is dead.',
    );
  });

  it('excludes a hidden event even when its payload carries a text field', () => {
    // The real regression risk: a future event type (or a weakened filter) whose
    // payload DOES have a text field. Construct such events directly as
    // StoredEvents (they bypass schema validation, which is the point — we are
    // testing the builder's own whitelist, not the schema). If the filter were a
    // blacklist or were dropped, 'LEAKED' would appear.
    const withLeak: StoredEvent[] = [
      ...STREAM,
      stored(7, 'turn_rejected', {
        role_key: 'debater_a',
        round: 2,
        attempt: 1,
        rejection_reason_code: 'empty_output',
        text: 'LEAKED rejected attempt text',
      }),
      stored(8, 'final_result_recorded', {
        text: 'LEAKED judge text',
        rfd: {
          debater_a: { clash: 3, impact: 3, framework_integrity: 3 },
          debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
          rationale: 'r',
        },
      }),
    ];
    const context = buildDebaterContext(withLeak, NAMES);
    expect(context).not.toContain('LEAKED');
    expect(context).toBe('Socrates: The examined life.\n\nNietzsche: God is dead.');
  });
});

describe('buildJudgeContext', () => {
  it('includes every accepted turn', () => {
    const context = buildJudgeContext(STREAM, NAMES);
    expect(context).toContain('Socrates: The examined life.');
    expect(context).toContain('Nietzsche: God is dead.');
  });

  it('does not include rejected attempts or the RFD it is about to produce', () => {
    const context = buildJudgeContext(STREAM, NAMES);
    expect(context).not.toContain('empty_output');
    expect(context).not.toContain('judge reasoning that debaters must never see');
  });

  it('produces exactly the accepted transcript', () => {
    expect(buildJudgeContext(STREAM, NAMES)).toBe(
      'Socrates: The examined life.\n\nNietzsche: God is dead.',
    );
  });
});

// Phase 8c — moderator curveball visibility. A curveball_injected event is
// surfaced to BOTH debaters via buildDebaterContext (so the stalled speaker can
// respond), but NEVER to the judge (buildJudgeContext stays accepted-turns-only;
// the judge evaluates arguments, not moderator prompts). Only the question text
// surfaces — the rationale is moderator reasoning and stays internal. This is
// the one deliberate, narrow widening of the core's visibility rule (SPEC §5).
const CURVEBALL_Q_A = 'What hidden assumption must Socrates defend to break this stalemate?';
const CURVEBALL_RATIONALE_A = 'Reframes the repeated dispute around an unstated premise.';
const WITH_CURVEBALL: StoredEvent[] = [
  stored(1, 'debate_started', {}),
  stored(2, 'round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
  stored(3, 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 1, output_tokens: 1 } }),
  // Stall detected on debater_a — engine-internal, must surface to NO context.
  stored(4, 'stall_detected', { role_key: 'debater_a', round: 1, rationale: 'Socrates is repeating himself.', usage: { input_tokens: 1, output_tokens: 1 } }),
  // Moderator curveball targeting the stalled speaker (debater_a), seq after the stall.
  stored(5, 'curveball_injected', { role_key: 'debater_a', round: 1, question: CURVEBALL_Q_A, rationale: CURVEBALL_RATIONALE_A, usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(6, 'turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 1, output_tokens: 1 } }),
];

describe('buildDebaterContext — curveball visibility (Phase 8c)', () => {
  it('surfaces the curveball question, labeled for the targeted speaker', () => {
    const context = buildDebaterContext(WITH_CURVEBALL, NAMES);
    expect(context).toContain(`Moderator (question for Socrates): ${CURVEBALL_Q_A}`);
  });

  it('interleaves the curveball at its sequence position (after the triggering turn, before the next)', () => {
    const context = buildDebaterContext(WITH_CURVEBALL, NAMES);
    const iSocrates = context.indexOf('Socrates: The examined life.');
    const iCurveball = context.indexOf('Moderator (question for Socrates)');
    const iNietzsche = context.indexOf('Nietzsche: God is dead.');
    expect(iSocrates).toBeLessThan(iCurveball);
    expect(iCurveball).toBeLessThan(iNietzsche);
  });

  it('never surfaces the curveball rationale', () => {
    const context = buildDebaterContext(WITH_CURVEBALL, NAMES);
    expect(context).not.toContain(CURVEBALL_RATIONALE_A);
    expect(context).not.toContain('unstated premise');
  });

  it('never surfaces a stall_detected rationale', () => {
    const context = buildDebaterContext(WITH_CURVEBALL, NAMES);
    expect(context).not.toContain('Socrates is repeating himself.');
    expect(context).not.toContain('repeating himself');
  });

  it('produces exactly the accepted turns + the labeled curveball, in order', () => {
    // Exact equality pins the full rendering (label shape, ordering, rationale
    // exclusion, stall exclusion) in one assertion.
    expect(buildDebaterContext(WITH_CURVEBALL, NAMES)).toBe(
      [
        'Socrates: The examined life.',
        `Moderator (question for Socrates): ${CURVEBALL_Q_A}`,
        'Nietzsche: God is dead.',
      ].join('\n\n'),
    );
  });

  it('is byte-identical to pre-8c when the stream has no curveballs', () => {
    // STREAM has no curveball_injected events → no Moderator line renders.
    expect(buildDebaterContext(STREAM, NAMES)).toBe(
      'Socrates: The examined life.\n\nNietzsche: God is dead.',
    );
  });

  it('interleaves multiple curveballs with accepted turns in sequence order', () => {
    const many: StoredEvent[] = [
      stored(1, 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'A1', usage: { input_tokens: 1, output_tokens: 1 } }),
      stored(2, 'curveball_injected', { role_key: 'debater_a', round: 1, question: 'Q1?', rationale: 'r1', usage: { input_tokens: 1, output_tokens: 1 } }),
      stored(3, 'turn_accepted', { role_key: 'debater_b', round: 1, text: 'B1', usage: { input_tokens: 1, output_tokens: 1 } }),
      stored(4, 'curveball_injected', { role_key: 'debater_b', round: 1, question: 'Q2?', rationale: 'r2', usage: { input_tokens: 1, output_tokens: 1 } }),
      // Shuffled: feed them out of sequence order to prove the merge re-sorts.
      stored(5, 'turn_accepted', { role_key: 'debater_a', round: 2, text: 'A2', usage: { input_tokens: 1, output_tokens: 1 } }),
    ];
    const shuffled = [many[4], many[3], many[0], many[2], many[1]] as StoredEvent[];
    expect(buildDebaterContext(shuffled, NAMES)).toBe(
      [
        'Socrates: A1',
        'Moderator (question for Socrates): Q1?',
        'Nietzsche: B1',
        'Moderator (question for Nietzsche): Q2?',
        'Socrates: A2',
      ].join('\n\n'),
    );
  });
});

describe('buildJudgeContext — curveball never reaches the judge (Phase 8c)', () => {
  it('does not surface a curveball question even when the event is in the stream', () => {
    const context = buildJudgeContext(WITH_CURVEBALL, NAMES);
    expect(context).not.toContain(CURVEBALL_Q_A);
    expect(context).not.toContain('Moderator (question for');
  });

  it('still produces exactly the accepted-turn transcript', () => {
    // The judge context is unaffected by 8c: accepted turns only, no Moderator line.
    expect(buildJudgeContext(WITH_CURVEBALL, NAMES)).toBe(
      'Socrates: The examined life.\n\nNietzsche: God is dead.',
    );
  });
});

// Phase 9a — per-judge panel events are engine/judge-internal adjudication
// detail. Neither a judge_result_recorded RFD/rationale nor a judge_result_failed
// error message may reach a debater or judge context (the panel aggregates into
// final_result_recorded, which the contexts already exclude). contexts.ts is
// untouched this phase; this pins that the new event types surface to NO context.
const JRR_RATIONALE = 'panel judge private rationale TOKEN_RRR';
const JRF_MESSAGE = 'panel judge private parse error TOKEN_RFF';
const WITH_PANEL: StoredEvent[] = [
  stored(1, 'debate_started', {}),
  stored(2, 'round_started', { round: 1, speaker_order: ['debater_a', 'debater_b'] }),
  stored(3, 'turn_accepted', { role_key: 'debater_a', round: 1, text: 'The examined life.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(4, 'turn_accepted', { role_key: 'debater_b', round: 1, text: 'God is dead.', usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(5, 'judge_result_recorded', { judge_index: 0, rfd: { debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: JRR_RATIONALE }, usage: { input_tokens: 1, output_tokens: 1 } }),
  stored(6, 'judge_result_failed', { judge_index: 1, error_kind: 'parse_error', error_message: JRF_MESSAGE, usage: { input_tokens: 1, output_tokens: 1 } }),
];

describe('per-judge panel events never reach a context (Phase 9a)', () => {
  it('buildDebaterContext excludes the per-judge RFD rationale and the failure message', () => {
    const context = buildDebaterContext(WITH_PANEL, NAMES);
    expect(context).not.toContain(JRR_RATIONALE);
    expect(context).not.toContain('TOKEN_RRR');
    expect(context).not.toContain(JRF_MESSAGE);
    expect(context).not.toContain('TOKEN_RFF');
    expect(context).not.toContain('judge_result');
  });

  it('buildJudgeContext excludes the per-judge RFD rationale and the failure message', () => {
    const context = buildJudgeContext(WITH_PANEL, NAMES);
    expect(context).not.toContain(JRR_RATIONALE);
    expect(context).not.toContain('TOKEN_RRR');
    expect(context).not.toContain(JRF_MESSAGE);
    expect(context).not.toContain('TOKEN_RFF');
  });

  it('both contexts still render exactly the accepted-turn transcript', () => {
    const expected = 'Socrates: The examined life.\n\nNietzsche: God is dead.';
    expect(buildDebaterContext(WITH_PANEL, NAMES)).toBe(expected);
    expect(buildJudgeContext(WITH_PANEL, NAMES)).toBe(expected);
  });
});
