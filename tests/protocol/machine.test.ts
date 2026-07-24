import { describe, it, expect } from 'vitest';
import { EVENT_TYPES } from '@/events/enums.js';
import {
  STATE_TRANSITIONS,
  assertLegalTransition,
  targetState,
  changesState,
  isTerminal,
  IllegalTransitionError,
} from '@/protocol/machine.js';

describe('STATE_TRANSITIONS', () => {
  it('declares a transition for every event type', () => {
    expect(Object.keys(STATE_TRANSITIONS).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it('starts a debate: pending -> running', () => {
    expect(STATE_TRANSITIONS.debate_started).toEqual({ from: 'pending', to: 'running' });
  });

  it('treats the RFD as a mid-debate data event: running -> running', () => {
    // The predecessor's builder declared final_result_recorded as completed ->
    // completed and had to fix it in a later phase. It is a data event; the
    // lifecycle transition is carried by debate_completed.
    expect(STATE_TRANSITIONS.final_result_recorded).toEqual({ from: 'running', to: 'running' });
  });

  it('treats a judge failure as a mid-debate data event: running -> running', () => {
    expect(STATE_TRANSITIONS.judge_evaluation_failed).toEqual({ from: 'running', to: 'running' });
  });

  it('completes only from running', () => {
    expect(STATE_TRANSITIONS.debate_completed).toEqual({ from: 'running', to: 'completed' });
    expect(STATE_TRANSITIONS.debate_failed).toEqual({ from: 'running', to: 'failed' });
    expect(STATE_TRANSITIONS.debate_aborted).toEqual({ from: 'running', to: 'aborted' });
  });

  it('keeps every turn/round event inside running', () => {
    for (const eventType of ['round_started', 'turn_accepted', 'turn_rejected', 'round_completed'] as const) {
      expect(STATE_TRANSITIONS[eventType]).toEqual({ from: 'running', to: 'running' });
    }
  });

  it('is frozen so the law table cannot be mutated at runtime', () => {
    // ESM modules are strict mode, so a write to a frozen object throws.
    expect(() => {
      // @ts-expect-error deliberately attempting a forbidden mutation
      STATE_TRANSITIONS.turn_accepted.to = 'completed';
    }).toThrow(TypeError);
    expect(STATE_TRANSITIONS.turn_accepted.to).toBe('running');
    expect(Object.isFrozen(STATE_TRANSITIONS)).toBe(true);
    expect(Object.isFrozen(STATE_TRANSITIONS.turn_accepted)).toBe(true);
  });
});

describe('assertLegalTransition', () => {
  it('permits an event whose from-state matches the current state', () => {
    expect(() => assertLegalTransition('pending', 'debate_started')).not.toThrow();
    expect(() => assertLegalTransition('running', 'turn_accepted')).not.toThrow();
  });

  it('rejects starting a debate that is already running', () => {
    expect(() => assertLegalTransition('running', 'debate_started')).toThrow(IllegalTransitionError);
  });

  it('rejects any event once the debate is terminal', () => {
    expect(() => assertLegalTransition('completed', 'turn_accepted')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('aborted', 'debate_completed')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('failed', 'round_started')).toThrow(IllegalTransitionError);
  });

  it('names the mismatch in the error', () => {
    try {
      assertLegalTransition('completed', 'turn_accepted');
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalTransitionError);
      expect((error as IllegalTransitionError).current).toBe('completed');
      expect((error as IllegalTransitionError).eventType).toBe('turn_accepted');
      expect((error as IllegalTransitionError).expectedFrom).toBe('running');
    }
  });

  it('reopens a terminal debate: debate_resumed from failed or aborted -> running', () => {
    expect(STATE_TRANSITIONS.debate_resumed).toEqual({ from: ['failed', 'aborted'], to: 'running' });
    expect(() => assertLegalTransition('failed', 'debate_resumed')).not.toThrow();
    expect(() => assertLegalTransition('aborted', 'debate_resumed')).not.toThrow();
    expect(() => assertLegalTransition('completed', 'debate_resumed')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('running', 'debate_resumed')).toThrow(IllegalTransitionError);
    expect(changesState('debate_resumed')).toBe(true);
    expect(targetState('debate_resumed')).toBe('running');
  });

  it('re-judges a terminated debate: debate_rejudged from completed/failed/aborted -> running (Phase A)', () => {
    // Unlike debate_resumed (crash recovery, failed|aborted only), debate_rejudged
    // reopens a debate whose judge FAILED — which leaves it `completed`. So its
    // from-set is exactly TERMINAL_STATES (completed|failed|aborted), NOT the
    // 2-member REOPENABLE_STATES.
    expect(STATE_TRANSITIONS.debate_rejudged).toEqual({ from: ['completed', 'failed', 'aborted'], to: 'running' });
    expect(() => assertLegalTransition('completed', 'debate_rejudged')).not.toThrow();
    expect(() => assertLegalTransition('failed', 'debate_rejudged')).not.toThrow();
    expect(() => assertLegalTransition('aborted', 'debate_rejudged')).not.toThrow();
    expect(() => assertLegalTransition('running', 'debate_rejudged')).toThrow(IllegalTransitionError);
    expect(() => assertLegalTransition('pending', 'debate_rejudged')).toThrow(IllegalTransitionError);
    expect(changesState('debate_rejudged')).toBe(true);
    expect(targetState('debate_rejudged')).toBe('running');
  });
});

describe('targetState / changesState / isTerminal', () => {
  it('returns the to-state', () => {
    expect(targetState('debate_started')).toBe('running');
    expect(targetState('debate_completed')).toBe('completed');
  });

  it('reports whether an event changes the state', () => {
    expect(changesState('debate_started')).toBe(true);
    expect(changesState('debate_completed')).toBe(true);
    expect(changesState('turn_accepted')).toBe(false);
    expect(changesState('final_result_recorded')).toBe(false);
  });

  it('identifies terminal states', () => {
    expect(isTerminal('completed')).toBe(true);
    expect(isTerminal('failed')).toBe(true);
    expect(isTerminal('aborted')).toBe(true);
    expect(isTerminal('pending')).toBe(false);
    expect(isTerminal('running')).toBe(false);
  });
});
