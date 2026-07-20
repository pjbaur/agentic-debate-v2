import { describe, it, expect } from 'vitest';
import { buildJudgeRequest, parseJudgeResponse } from '@/roles/judge.js';

const VALID_RFD = {
  debater_a: { clash: 4, impact: 3, framework_integrity: 5 },
  debater_b: { clash: 3, impact: 4, framework_integrity: 2 },
  rationale: 'A engaged the framework directly.',
};

describe('buildJudgeRequest', () => {
  it('uses the judge system prompt and asks for JSON with the three KPIs', () => {
    const req = buildJudgeRequest({ judgeSystem: 'You are the judge.', topic: 'T', transcript: 'Socrates: X', debaterNames: { debater_a: 'Socrates', debater_b: 'Nietzsche' }, model: 'm' });
    expect(req.system).toBe('You are the judge.');
    expect(req.role).toBe('judge');
    expect(req.prompt).toContain('Socrates: X');
    expect(req.prompt.toLowerCase()).toContain('clash');
    expect(req.prompt.toLowerCase()).toContain('impact');
    expect(req.prompt.toLowerCase()).toContain('framework_integrity');
    expect(req.prompt).toContain('JSON');
  });

  it('tells the judge which persona name maps to which role key', () => {
    const req = buildJudgeRequest({ judgeSystem: 'J', topic: 'T', transcript: 'Socrates: X', debaterNames: { debater_a: 'Socrates', debater_b: 'Nietzsche' }, model: 'm' });
    expect(req.prompt).toContain('"Socrates" is debater_a');
    expect(req.prompt).toContain('"Nietzsche" is debater_b');
  });

  it('appends a non-empty genre hint to the system prompt (genre_hints_enabled)', () => {
    const req = buildJudgeRequest({ judgeSystem: 'You are the judge.', topic: 'T', transcript: 'X', debaterNames: { debater_a: 'A', debater_b: 'B' }, model: 'm', genreHints: 'Prefer evidence.' });
    expect(req.system).toBe('You are the judge.\n\nPrefer evidence.');
  });

  it('leaves the system prompt byte-identical when the hint is null/empty', () => {
    for (const genreHints of [null, undefined, '', '   '] as (string | null | undefined)[]) {
      const req = buildJudgeRequest({ judgeSystem: 'You are the judge.', topic: 'T', transcript: 'X', debaterNames: { debater_a: 'A', debater_b: 'B' }, model: 'm', genreHints });
      expect(req.system).toBe('You are the judge.');
    }
  });

  it('composes the Phase 7 prompt flags after the genre hint (judge system prompt)', () => {
    const req = buildJudgeRequest({
      judgeSystem: 'You are the judge.', topic: 'T', transcript: 'X',
      debaterNames: { debater_a: 'A', debater_b: 'B' }, model: 'm',
      genreHints: 'GENRE.', strictCoreText: 'STRICT.', modernContext: 'MODERN.',
    });
    expect(req.system).toBe('You are the judge.\n\nGENRE.\n\nSTRICT.\n\nMODERN.');
  });
});

describe('parseJudgeResponse', () => {
  it('accepts a well-formed RFD', () => {
    const result = parseJudgeResponse(JSON.stringify(VALID_RFD));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.rfd.debater_a.clash).toBe(4);
  });

  it('strips a ```json code fence before parsing', () => {
    const fenced = '```json\n' + JSON.stringify(VALID_RFD) + '\n```';
    expect(parseJudgeResponse(fenced).ok).toBe(true);
  });

  it('returns a parse_error for non-JSON', () => {
    const result = parseJudgeResponse('the debaters were both good');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_kind).toBe('parse_error');
  });

  it('returns a validation_error for JSON that is not a valid RFD', () => {
    const result = parseJudgeResponse(JSON.stringify({ debater_a: { clash: 9, impact: 3, framework_integrity: 5 }, debater_b: VALID_RFD.debater_b, rationale: 'x' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_kind).toBe('validation_error');
  });

  it('returns a validation_error for a missing debater', () => {
    const result = parseJudgeResponse(JSON.stringify({ debater_a: VALID_RFD.debater_a, rationale: 'x' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_kind).toBe('validation_error');
  });

  it('carries a non-empty error message on failure', () => {
    const result = parseJudgeResponse('{not json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error_message.length).toBeGreaterThan(0);
  });
});
