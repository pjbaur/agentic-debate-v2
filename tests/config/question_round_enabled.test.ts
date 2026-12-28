import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';
import { runWith, RFD } from './_runtime.js';

const STALL = JSON.stringify({ stalled: true, rationale: 'The exchange is repeating itself with no clash.' });
// A distinctive curveball body so the visibility test can assert it never leaks.
const CURVEBALL = JSON.stringify({
  question: 'CURVEBALL_TOKEN_XYZ What hidden assumption must both sides defend to break this stalemate?',
  rationale: 'Reframes the repeated dispute around a shared unstated premise.',
});

// question_round_enabled (Phase 8b) is an opt-in flag: when a stall is detected
// (requires moderator_enabled) the moderator authors ONE curveball question,
// persisted as a curveball_injected event. Off by default → no curveball call,
// byte-identical to pre-8b. Stall-triggered only (independent injection would
// need a cadence decision — out of scope, see phases/8-moderator-llm.md §8b).
describe('question_round_enabled', () => {
  it('accepts true', () => {
    expect(validateConfig({ question_round_enabled: true }).question_round_enabled).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ question_round_enabled: false }).question_round_enabled).toBe(false);
  });
  it('defaults to false when absent', () => {
    expect(validateConfig({}).question_round_enabled).toBe(false);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ question_round_enabled: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

// The anti-theater block: the flag must provably reach a curveball port call +
// event, not merely validate. moderator_enabled is held constant (true) and
// stall verdicts are present in every case, so question_round_enabled is the
// SOLE cause of the curveball. config -> engine -> port.
describe('question_round_enabled — runtime effect', () => {
  it('off (moderator on, stalls): stalls detected but NO curveball call or event', async () => {
    const { port, types } = await runWith(
      { moderator_enabled: true, question_round_enabled: false, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        // 2 turns -> 2 stall calls (both stall); no curveball because flag is off.
        moderator: [{ text: STALL }, { text: STALL }],
      },
    );
    // 2 moderator calls total (the two stall-detection calls), nothing more.
    expect(port.calls.filter((c) => c.role === 'moderator')).toHaveLength(2);
    expect(types).toContain('stall_detected');
    expect(types).not.toContain('curveball_injected');
  });

  it('on (moderator on, stalls): a curveball call follows each answerable stall and persists curveball_injected', async () => {
    const { port, types, events } = await runWith(
      { moderator_enabled: true, question_round_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        // Call order: stall, curveball, stall. The second stall follows the final
        // turn, so no curveball is authored for it.
        moderator: [{ text: STALL }, { text: CURVEBALL }, { text: STALL }],
      },
    );
    // 3 moderator calls: 2 stall-detection + 1 curveball-authoring.
    expect(port.calls.filter((c) => c.role === 'moderator')).toHaveLength(3);
    expect(types).toContain('stall_detected');
    expect(types).toContain('curveball_injected');
    const curveballs = events.filter((e) => e.event_type === 'curveball_injected');
    expect(curveballs).toHaveLength(1);
    // Authored by the engine (the moderator acting on its own stall judgment).
    for (const e of curveballs) {
      expect(e.actor_type).toBe('engine');
      expect(e.actor_id).toBeNull();
    }
  });

  it('inert without moderator_enabled: no stalls, no curveballs', async () => {
    // question_round_enabled ON but moderator_enabled OFF -> no stall detection
    // ever runs, so there is no stall to respond to. The flag is inert.
    const { port, types } = await runWith(
      { moderator_enabled: false, question_round_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
      },
    );
    expect(port.calls.filter((c) => c.role === 'moderator')).toHaveLength(0);
    expect(types).not.toContain('stall_detected');
    expect(types).not.toContain('curveball_injected');
  });

  it('on + unparseable curveball: degrades to no event, debate still completes', async () => {
    const { state, types } = await runWith(
      { moderator_enabled: true, question_round_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        // Stalls detected, but the curveball authoring returns garbage each time.
        moderator: [
          { text: STALL },
          { text: 'this is not json' },
          { text: STALL },
          { text: 'neither is this' },
        ],
      },
    );
    expect(state).toBe('completed');
    expect(types).toContain('stall_detected');
    expect(types).not.toContain('curveball_injected');
  });
});

// Visibility rule (Phase 8c): a curveball's QUESTION is surfaced to the debaters
// via buildDebaterContext (so the stalled speaker can respond), but NEVER to the
// judge (buildJudgeContext stays accepted-turns-only). This reverses the 8b
// posture (where the curveball was engine-internal and absent from both) — the
// deliberate, narrow widening of SPEC §5. Only the question surfaces; the
// rationale stays internal. Driven through the REAL engine end-to-end.
describe('question_round_enabled — visibility (curveball surfaces to debaters in 8c)', () => {
  it('a curveball question reaches the debater context but not the judge context', async () => {
    const { events } = await runWith(
      { moderator_enabled: true, question_round_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: STALL }, { text: CURVEBALL }, { text: STALL }, { text: CURVEBALL }],
      },
    );
    expect(events.some((e) => e.event_type === 'curveball_injected')).toBe(true);
    const names = { debater_a: 'Socrates', debater_b: 'Nietzsche' };
    // Debaters see the question (the 8c widening).
    expect(buildDebaterContext(events, names)).toContain('CURVEBALL_TOKEN_XYZ');
    expect(buildDebaterContext(events, names)).toContain('Moderator (question for');
    // The judge never does (the 8c asymmetry — judge context is accepted-turns-only).
    expect(buildJudgeContext(events, names)).not.toContain('CURVEBALL_TOKEN_XYZ');
    expect(buildJudgeContext(events, names)).not.toContain('Moderator (question for');
  });

  it('the curveball rationale never reaches either context', async () => {
    const { events } = await runWith(
      { moderator_enabled: true, question_round_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: STALL }, { text: CURVEBALL }, { text: STALL }, { text: CURVEBALL }],
      },
    );
    const names = { debater_a: 'Socrates', debater_b: 'Nietzsche' };
    // Only the question surfaces; the rationale is moderator reasoning, stays internal.
    expect(buildDebaterContext(events, names)).not.toContain('shared unstated premise');
    expect(buildJudgeContext(events, names)).not.toContain('shared unstated premise');
  });
});
