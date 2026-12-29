import { describe, it, expect } from 'vitest';
import {
  EVENT_TYPES,
  ACTOR_TYPES,
  DEBATE_STATES,
  REJECTION_REASON_CODES,
  ROLE_KEYS,
} from '@/events/enums.js';

describe('enums', () => {
  it('declares exactly the canonical event types', () => {
    expect([...EVENT_TYPES]).toEqual([
      'debate_started',
      'round_started',
      'turn_accepted',
      'turn_rejected',
      'round_completed',
      'stall_detected',
      'curveball_injected',
      'judge_result_recorded',
      'judge_result_failed',
      'final_result_recorded',
      'judge_evaluation_failed',
      'debate_completed',
      'debate_failed',
      'debate_aborted',
      'debate_resumed',
      'debate_rejudged',
      'floor_prepared',
      'debate_forked',
      'challenge_raised',
      'challenge_answered',
      'final_line_recorded',
    ]);
  });

  it('declares actor types', () => {
    expect([...ACTOR_TYPES]).toEqual(['engine', 'debater', 'judge', 'audience']);
  });

  it('declares debate states', () => {
    expect([...DEBATE_STATES]).toEqual([
      'pending',
      'running',
      'completed',
      'failed',
      'aborted',
    ]);
  });

  it('declares rejection reason codes', () => {
    expect([...REJECTION_REASON_CODES]).toEqual([
      'empty_output',
      'length_exceeded',
      'timeout',
      'unparseable_stance',
    ]);
  });

  it('declares generic role keys, never persona- or genre-specific ones', () => {
    expect([...ROLE_KEYS]).toEqual(['debater_a', 'debater_b', 'judge', 'moderator']);
  });

  it('has no duplicate members in any enum', () => {
    for (const members of [
      EVENT_TYPES,
      ACTOR_TYPES,
      DEBATE_STATES,
      REJECTION_REASON_CODES,
      ROLE_KEYS,
    ]) {
      expect(new Set(members).size).toBe(members.length);
    }
  });
});
