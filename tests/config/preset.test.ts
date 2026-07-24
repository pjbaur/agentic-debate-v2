import { describe, it, expect } from 'vitest';
import { parseDebatePreset, DebatePresetError } from '@/config/preset.js';

const base = {
  topic: 'Does adaptation or first principles better explain the world?',
  personas: { debater_a: 'darwin', debater_b: 'socrates' },
};

describe('parseDebatePreset', () => {
  it('accepts a string-genre preset (single-genre shorthand)', () => {
    const preset = parseDebatePreset({ ...base, genre: 'philosophy' });
    expect(preset.genre).toBe('philosophy');
    expect(preset.topic).toBe(base.topic);
    expect(preset.personas).toEqual({ debater_a: 'darwin', debater_b: 'socrates' });
    expect(preset.config).toBeUndefined();
  });

  it('accepts an object-genre preset (per-role form) and an optional config', () => {
    const preset = parseDebatePreset({
      ...base,
      genre: { debater_a: 'science', debater_b: 'philosophy', judge: 'philosophy' },
      config: { max_rounds: 2, genre_hints_enabled: true },
    });
    expect(preset.genre).toEqual({ debater_a: 'science', debater_b: 'philosophy', judge: 'philosophy' });
    expect(preset.config).toEqual({ max_rounds: 2, genre_hints_enabled: true });
  });

  it('rejects a non-object', () => {
    expect(() => parseDebatePreset(null)).toThrow(DebatePresetError);
    expect(() => parseDebatePreset('nope')).toThrow(DebatePresetError);
    expect(() => parseDebatePreset([])).toThrow(DebatePresetError);
  });

  it('rejects an unknown top-level key loudly', () => {
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', rounds: 3 })).toThrow(/unknown preset key: rounds/);
  });

  it('rejects a missing or empty topic', () => {
    expect(() => parseDebatePreset({ genre: 'philosophy', personas: base.personas })).toThrow(/topic/);
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', topic: '' })).toThrow(/topic/);
  });

  it('rejects a missing or malformed genre', () => {
    expect(() => parseDebatePreset({ ...base })).toThrow(/genre/);
    expect(() => parseDebatePreset({ ...base, genre: '' })).toThrow(/genre/);
    // object genre missing a role
    expect(() => parseDebatePreset({ ...base, genre: { debater_a: 'science', debater_b: 'philosophy' } })).toThrow(/genre/);
    // object genre with an unknown role key
    expect(() => parseDebatePreset({ ...base, genre: { debater_a: 'science', debater_b: 'philosophy', judge: 'philosophy', moderator: 'x' } })).toThrow(/genre/);
    // object genre with a non-string value
    expect(() => parseDebatePreset({ ...base, genre: { debater_a: 1, debater_b: 'philosophy', judge: 'philosophy' } })).toThrow(/genre/);
  });

  it('rejects malformed personas', () => {
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', personas: { debater_a: 'darwin' } })).toThrow(/personas/);
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', personas: { debater_a: 'darwin', debater_b: '' } })).toThrow(/personas/);
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', personas: { debater_a: 'darwin', debater_b: 'socrates', judge: 'x' } })).toThrow(/personas/);
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', personas: 'darwin' })).toThrow(/personas/);
  });

  it('rejects a non-object config (field validity is deferred to validateConfig)', () => {
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', config: 'nope' })).toThrow(/config/);
    expect(() => parseDebatePreset({ ...base, genre: 'philosophy', config: [] })).toThrow(/config/);
  });

  it('collects every issue in one throw', () => {
    try {
      parseDebatePreset({ topic: '', genre: '', personas: {} });
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(DebatePresetError);
      expect((e as DebatePresetError).issues.length).toBeGreaterThan(1);
    }
  });
});
