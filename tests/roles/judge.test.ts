import { describe, it, expect } from 'vitest';
import { aggregateRfd, buildJudgeRequest, parseJudgeResponse } from '@/roles/judge.js';
import type { Rfd } from '@/events/types.js';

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

const rfd = (aClash: number, rationale: string): Rfd => ({
  debater_a: { clash: aClash, impact: 3, framework_integrity: 3 },
  debater_b: { clash: 3, impact: 3, framework_integrity: 3 },
  rationale,
});

describe('aggregateRfd (Phase 9a)', () => {
  it('returns a single RFD exactly (no rounding, no join prefix)', () => {
    const one = rfd(4, 'only judge');
    expect(aggregateRfd([one])).toBe(one);
  });

  it('means each KPI across the panel (Math.round) and clamps to 1-5', () => {
    // clash: (4 + 3 + 5) / 3 = 4
    const out = aggregateRfd([rfd(4, 'j1'), rfd(3, 'j2'), rfd(5, 'j3')]);
    expect(out.debater_a.clash).toBe(4);
    expect(out.debater_b.clash).toBe(3);
  });

  it('rounds halves to the nearest integer', () => {
    // clash: (4 + 5) / 2 = 4.5 -> 5 (Math.round rounds .5 up)
    const out = aggregateRfd([rfd(4, 'j1'), rfd(5, 'j2')]);
    expect(out.debater_a.clash).toBe(5);
  });

  it('joins each judge rationale as a labeled line, in order', () => {
    const out = aggregateRfd([rfd(4, 'first take'), rfd(2, 'second take')]);
    expect(out.rationale).toBe('Judge 1: first take\n\nJudge 2: second take');
  });

  it('preserves both debaters independently', () => {
    const a = { debater_a: { clash: 5, impact: 5, framework_integrity: 5 }, debater_b: { clash: 1, impact: 1, framework_integrity: 1 }, rationale: 'a' };
    const b = { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 5, impact: 5, framework_integrity: 5 }, rationale: 'b' };
    const out = aggregateRfd([a, b]);
    // a-side mean (5+3)/2=4 ; b-side mean (1+5)/2=3
    expect(out.debater_a).toEqual({ clash: 4, impact: 4, framework_integrity: 4 });
    expect(out.debater_b).toEqual({ clash: 3, impact: 3, framework_integrity: 3 });
  });
});

describe('aggregateRfd (Phase 9b — finalized aggregate: mean, not median)', () => {
  // 9b finalizes the 9a baseline: the aggregate is the arithmetic MEAN (rounded)
  // of each KPI, not the median. A homogeneous single-model panel's outlier
  // magnitude is signal, not noise to discard; mean is the standard rubric
  // aggregation and keeps every judge's full contribution. An LLM-synthesized
  // rationale is the rejected alternative (it would make replay/export spend
  // money + non-deterministic on a read path) — the rationale stays a
  // mechanical join. This test pins the mean-vs-median decision at the boundary
  // where they diverge.
  it('uses the mean, not the median, where they diverge', () => {
    // clash values [3, 3, 5]: mean = 11/3 = 3.67 -> round 4; median would be 3.
    const out = aggregateRfd([rfd(3, 'j1'), rfd(3, 'j2'), rfd(5, 'j3')]);
    expect(out.debater_a.clash).toBe(4); // mean(round)=4, NOT median 3
    expect(out.debater_b.clash).toBe(3);
  });
});
