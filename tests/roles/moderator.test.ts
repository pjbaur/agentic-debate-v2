import { describe, it, expect } from 'vitest';
import {
  buildStallDetectionRequest,
  parseStallDetectionResult,
  MODERATOR_STALL_MARKER,
} from '@/roles/moderator.js';

const NAMES = { debater_a: 'Socrates', debater_b: 'Nietzsche' };

describe('buildStallDetectionRequest', () => {
  it('routes to the moderator role with the configured model', () => {
    const req = buildStallDetectionRequest({
      topic: 'T', transcript: 'Socrates: X', roleKey: 'debater_a', round: 1,
      model: 'zai/glm-5.1', speakerNames: NAMES,
    });
    expect(req.role).toBe('moderator');
    expect(req.model).toBe('zai/glm-5.1');
  });

  it('carries the topic, transcript, and trigger speaker in the prompt', () => {
    const req = buildStallDetectionRequest({
      topic: 'Is virtue teachable?', transcript: 'Socrates: X\n\nNietzsche: Y',
      roleKey: 'debater_b', round: 2, model: 'm', speakerNames: NAMES,
    });
    expect(req.system).toContain(MODERATOR_STALL_MARKER);
    expect(req.prompt).toContain('Is virtue teachable?');
    expect(req.prompt).toContain('Socrates: X');
    expect(req.prompt).toContain('Nietzsche'); // the trigger speaker, named
    expect(req.prompt).toContain('round 2');
    expect(req.prompt).toContain('"stalled"');
  });

  it('handles an empty transcript (first turn) without crashing', () => {
    const req = buildStallDetectionRequest({
      topic: 'T', transcript: '', roleKey: 'debater_a', round: 1,
      model: 'm', speakerNames: NAMES,
    });
    expect(req.prompt).toContain('empty');
  });
});

describe('parseStallDetectionResult', () => {
  it('parses a stalled verdict', () => {
    const v = parseStallDetectionResult(JSON.stringify({ stalled: true, rationale: 'repetition' }));
    expect(v).toEqual({ stalled: true, rationale: 'repetition' });
  });
  it('parses a not-stalled verdict', () => {
    const v = parseStallDetectionResult(JSON.stringify({ stalled: false, rationale: 'advancing' }));
    expect(v.stalled).toBe(false);
  });
  it('strips a single markdown code fence', () => {
    const v = parseStallDetectionResult('```json\n{"stalled": true, "rationale": "x"}\n```');
    expect(v.stalled).toBe(true);
  });
  it('degrades to not-stalled on unparseable text', () => {
    expect(parseStallDetectionResult('not json')).toEqual({ stalled: false, rationale: '' });
  });
  it('degrades to not-stalled on a schema-invalid verdict', () => {
    expect(parseStallDetectionResult(JSON.stringify({ stalled: 'yes' }))).toEqual({ stalled: false, rationale: '' });
    expect(parseStallDetectionResult(JSON.stringify({ stalled: true }))).toEqual({ stalled: false, rationale: '' });
  });
});
