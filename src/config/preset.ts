import type { RawConfig } from './defaults.js';

/**
 * A per-role genre object in a preset (Phase B cross-genre). `judge` is the
 * nominal genre (the judge rubric + the debate's `debate_started.genre`);
 * `debater_a`/`debater_b` are the two debaters' effective genres, which may
 * differ from each other and from `judge`.
 */
export interface DebatePresetGenre {
  debater_a: string;
  debater_b: string;
  judge: string;
}

/**
 * A whole debate specified by a `debate-configs/<name>.json` file (Phase B).
 * `genre` is either a single string (single-genre shorthand — all roles equal,
 * byte-identical to a plain `--genre` run) or a per-role object. `config` is an
 * optional raw config; its FIELD validity is left to `validateConfig` at merge
 * time (still before any LLM call), so a preset carries the same knobs the CLI
 * flags do.
 */
export interface DebatePreset {
  topic: string;
  genre: string | DebatePresetGenre;
  personas: { debater_a: string; debater_b: string };
  config?: RawConfig;
}

export class DebatePresetError extends Error {
  public readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid debate preset: ${issues.join('; ')}`);
    this.name = 'DebatePresetError';
    this.issues = issues;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * Validate a parsed-but-untrusted object into a `DebatePreset`. Structural
 * nonsense is rejected loudly (mirrors `parseRedactionPolicy`/`validateConfig`):
 * a non-object, an unknown top-level key, a missing/empty `topic`, a malformed
 * `genre` (neither a non-empty string nor a closed `{debater_a,debater_b,judge}`
 * of non-empty strings), a malformed `personas` (not a closed
 * `{debater_a,debater_b}` of non-empty slug strings), or a non-object `config`.
 * Every issue is collected into one `DebatePresetError`. Reading eagerly at the
 * CLI boundary means a bad preset fails before any LLM call or write.
 */
export function parseDebatePreset(raw: unknown): DebatePreset {
  if (!isPlainObject(raw)) {
    throw new DebatePresetError(['preset must be an object']);
  }
  const issues: string[] = [];

  const ALLOWED = new Set(['topic', 'genre', 'personas', 'config']);
  for (const key of Object.keys(raw)) {
    if (!ALLOWED.has(key)) issues.push(`unknown preset key: ${key}`);
  }

  if (!isNonEmptyString(raw.topic)) issues.push('topic must be a non-empty string');

  const genre = raw.genre;
  if (isNonEmptyString(genre)) {
    // single-genre shorthand — fine
  } else if (isPlainObject(genre)) {
    const roleKeys = Object.keys(genre);
    const known = new Set(['debater_a', 'debater_b', 'judge']);
    const unknown = roleKeys.filter((k) => !known.has(k));
    if (unknown.length > 0) issues.push(`genre object has unknown key(s): ${unknown.join(', ')}`);
    for (const role of ['debater_a', 'debater_b', 'judge']) {
      if (!isNonEmptyString(genre[role])) issues.push(`genre.${role} must be a non-empty string`);
    }
  } else {
    issues.push('genre must be a non-empty string or a {debater_a, debater_b, judge} object');
  }

  const personas = raw.personas;
  if (!isPlainObject(personas)) {
    issues.push('personas must be a {debater_a, debater_b} object');
  } else {
    const known = new Set(['debater_a', 'debater_b']);
    const unknown = Object.keys(personas).filter((k) => !known.has(k));
    if (unknown.length > 0) issues.push(`personas has unknown key(s): ${unknown.join(', ')}`);
    for (const role of ['debater_a', 'debater_b']) {
      if (!isNonEmptyString(personas[role])) issues.push(`personas.${role} must be a non-empty slug string`);
    }
  }

  if (raw.config !== undefined && !isPlainObject(raw.config)) {
    issues.push('config must be an object');
  }

  if (issues.length > 0) throw new DebatePresetError(issues);

  const preset: DebatePreset = {
    topic: raw.topic as string,
    genre: isNonEmptyString(genre)
      ? genre
      : {
          debater_a: (genre as Record<string, unknown>).debater_a as string,
          debater_b: (genre as Record<string, unknown>).debater_b as string,
          judge: (genre as Record<string, unknown>).judge as string,
        },
    personas: {
      debater_a: (personas as Record<string, unknown>).debater_a as string,
      debater_b: (personas as Record<string, unknown>).debater_b as string,
    },
  };
  if (raw.config !== undefined) preset.config = raw.config as RawConfig;
  return preset;
}
