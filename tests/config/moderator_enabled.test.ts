import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { buildDebaterContext, buildJudgeContext } from '@/visibility/contexts.js';
import { runWith, RFD } from './_runtime.js';

const STALL = JSON.stringify({ stalled: true, rationale: 'The exchange is repeating itself with no clash.' });
const NOSTALL = JSON.stringify({ stalled: false, rationale: 'The exchange is advancing.' });

// moderator_enabled (Phase 8a) is an opt-in flag: when true the engine makes a
// moderator stall-detection call after each accepted turn; when false (default)
// no moderator call is made and the stream is byte-identical to the pre-flag run.
describe('moderator_enabled', () => {
  it('accepts true', () => {
    expect(validateConfig({ moderator_enabled: true }).moderator_enabled).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ moderator_enabled: false }).moderator_enabled).toBe(false);
  });
  it('defaults to false when absent', () => {
    expect(validateConfig({}).moderator_enabled).toBe(false);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ moderator_enabled: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

// The anti-theater block: the flag must provably reach a moderator port call,
// not merely validate. Off -> no moderator call and no stall_detected event;
// on -> a moderator call follows each accepted turn. config -> engine -> port.
describe('moderator_enabled — runtime effect', () => {
  it('off: no moderator call is made and no stall_detected event is persisted', async () => {
    const { port, types } = await runWith(
      { moderator_enabled: false, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    expect(port.calls.filter((c) => c.role === 'moderator')).toHaveLength(0);
    expect(types).not.toContain('stall_detected');
  });

  it('on: a moderator call follows each accepted turn', async () => {
    const { port } = await runWith(
      { moderator_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: NOSTALL }, { text: NOSTALL }],
      },
    );
    // One moderator call per accepted turn in a 1-round debate (2 turns).
    expect(port.calls.filter((c) => c.role === 'moderator')).toHaveLength(2);
  });

  it('on + stalled verdict: a stall_detected event is persisted', async () => {
    const { types, events } = await runWith(
      { moderator_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: STALL }, { text: STALL }],
      },
    );
    const stalls = events.filter((e) => e.event_type === 'stall_detected');
    expect(types).toContain('stall_detected');
    expect(stalls).toHaveLength(2);
    // Authored by the engine (the moderator is the engine wearing a judgment hat).
    for (const e of stalls) {
      expect(e.actor_type).toBe('engine');
      expect(e.actor_id).toBeNull();
    }
  });

  it('on + unparseable verdict: degrades to no stall, no event, debate still completes', async () => {
    const { state, types } = await runWith(
      { moderator_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: 'this is not json' }, { text: 'neither is this' }],
      },
    );
    expect(state).toBe('completed');
    expect(types).not.toContain('stall_detected');
  });
});

// Visibility invariant (Phase 8a): a stall_detected rationale is engine-internal
// detection — it must NEVER reach a debater or judge context, even though the
// event is in the stream. contexts.ts reads only turn_accepted, so this holds by
// construction; this pins it explicitly against the new event type.
describe('moderator_enabled — visibility (stall detection is engine-internal)', () => {
  it('a stall_detected rationale never reaches a debater or judge context', async () => {
    const { events } = await runWith(
      { moderator_enabled: true, max_rounds: 1 },
      {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: STALL }, { text: STALL }],
      },
    );
    expect(events.some((e) => e.event_type === 'stall_detected')).toBe(true);
    const names = { debater_a: 'Socrates', debater_b: 'Nietzsche' };
    expect(buildDebaterContext(events, names)).not.toContain('repeating itself');
    expect(buildJudgeContext(events, names)).not.toContain('repeating itself');
  });
});
