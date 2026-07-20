import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { resolveGenreHints, normalizeGenreHint } from '@/cli.js';
import { runWith, RFD } from './_runtime.js';

const HINT = 'GENRE HINT MARKER: ground every claim in evidence.';

// genre_hints_enabled (Phase 6) is an opt-in extension flag: when true the engine
// appends the per-genre hint to the debater + judge SYSTEM prompts; when false
// (the default) prompts are byte-identical to the pre-flag run. Both modes are
// first-class — Part 2 pins that the flag validates both ways and is not coerced.
describe('genre_hints_enabled', () => {
  it('accepts true', () => {
    expect(validateConfig({ genre_hints_enabled: true }).genre_hints_enabled).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ genre_hints_enabled: false }).genre_hints_enabled).toBe(false);
  });
  it('defaults to false when absent', () => {
    expect(validateConfig({}).genre_hints_enabled).toBe(false);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ genre_hints_enabled: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

// The anti-theater block: the flag must provably reach a port call, not merely
// validate. Off → no request carries the hint; on → every debater + judge request
// system prompt carries it. genreHints flows engine → role builder → CompletionRequest.
describe('genre_hints_enabled — runtime effect', () => {
  it('off: no debater or judge request carries the hint', async () => {
    const { port } = await runWith(
      { genre_hints_enabled: false, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
      { genreHints: null },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain('GENRE HINT MARKER');
    }
  });

  it('on: every debater and judge request system prompt carries the hint', async () => {
    const { port } = await runWith(
      { genre_hints_enabled: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
      { genreHints: HINT },
    );
    const roles = port.calls.map((c) => c.role).sort();
    expect(roles).toEqual(['debater_a', 'debater_b', 'judge']);
    for (const call of port.calls) {
      expect(call.system).toContain('GENRE HINT MARKER');
    }
  });

  it('on but genreHints null: flag alone does not invent a hint (no marker leaks)', async () => {
    // The flag enables the seam; the actual hint body is what the builder appends.
    // A true flag with a null body must stay byte-identical to off — the flag is
    // not itself content.
    const { port } = await runWith(
      { genre_hints_enabled: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
      { genreHints: null },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain('GENRE HINT MARKER');
    }
  });
});

// The flag's OWN causal effect: the runtime-effect block above proves the
// `genreHints` param reaches the port, but that param is resolved from the flag
// only in `resolveGenreHints`. Without this block the flag could be inert (a
// dormant knob) while every prompt test still passed. Here we prove the flag —
// not a separately-passed param — decides whether a hint body is produced.
describe('genre_hints_enabled — runtime effect (flag → resolved hint)', () => {
  it('on: resolves the per-genre hints.md body from the flag', () => {
    const cfg = validateConfig({ genre_hints_enabled: true });
    const hint = resolveGenreHints(cfg, 'science');
    expect(hint).not.toBeNull();
    expect(hint).toContain('evidence'); // science hints.md body
  });

  it('off: resolves null even though the genre hints.md exists', () => {
    const cfg = validateConfig({ genre_hints_enabled: false });
    expect(resolveGenreHints(cfg, 'science')).toBeNull();
  });

  it('normalizes a blank hint body to null (never the empty string the snapshot schema rejects)', () => {
    // A whitespace-only hints.md must resolve to null, not "" — else the
    // debate_started.genre_hints (minLength 1) snapshot would crash at start.
    expect(normalizeGenreHint('')).toBeNull();
    expect(normalizeGenreHint('   \n\t ')).toBeNull();
    expect(normalizeGenreHint(null)).toBeNull();
    expect(normalizeGenreHint(undefined)).toBeNull();
    expect(normalizeGenreHint('  keep me  ')).toBe('keep me');
  });
});
