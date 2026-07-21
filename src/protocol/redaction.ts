import type { StoredEvent } from '../store/sqlite.js';

/**
 * One substitution an operator asks the masking layer to apply. `match` is a
 * literal substring by default; `is_regex: true` treats it as a regex source
 * (compiled with the global flag; all matches replaced). `replacement` defaults
 * to `'[REDACTED]'`.
 *
 * Regex patterns are operator-supplied policy: there is no ReDoS sandbox. The
 * literal default is the safe path; regex is opt-in per pattern (see phases/
 * 4-redaction §Scope #6). NOT a `ConfigSnapshot` field — redaction is the
 * parameter set of the export/trace action, supplied at the boundary, not a
 * per-debate runtime knob (§Scope #2).
 */
export interface RedactionPattern {
  /** Non-empty. Literal substring, or regex source when `is_regex` is true. */
  match: string;
  /** Treat `match` as a regex source (default false → literal substring). */
  is_regex?: boolean;
  /** Replacement text; defaults to '[REDACTED]'. */
  replacement?: string;
}

/**
 * An ordered list of patterns. Applied in array order, so a later pattern can
 * see (and mask) an earlier pattern's replacement text. An empty `patterns`
 * array is a valid no-op: everything passes through unchanged.
 */
export interface RedactionPolicy {
  patterns: RedactionPattern[];
}

const DEFAULT_REPLACEMENT = '[REDACTED]';

export class RedactionPolicyError extends Error {
  public readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid redaction policy: ${issues.join('; ')}`);
    this.name = 'RedactionPolicyError';
    this.issues = issues;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Apply a policy's patterns to a string, in order. Pure.
 *
 * Literal patterns use `split(match).join(replacement)` so a `$` in the
 * replacement is treated literally; regex patterns use a *function* replacement
 * for the same reason (otherwise `$&` / `$1` in the replacement would be
 * interpreted). Non-matching patterns and an empty `patterns` array leave the
 * text unchanged. The transform only ever *removes* matched substrings — it
 * never synthesizes or restores original content ("redaction never reveals
 * more").
 */
export function redactText(text: string, policy: RedactionPolicy): string {
  let out = text;
  for (const pattern of policy.patterns) {
    const replacement = pattern.replacement ?? DEFAULT_REPLACEMENT;
    if (pattern.is_regex) {
      // `g` so replaceAll semantics apply; function form keeps `$` literal.
      out = out.replaceAll(new RegExp(pattern.match, 'g'), () => replacement);
    } else {
      // split/join: literal, $-safe, replaces every occurrence.
      out = out.split(pattern.match).join(replacement);
    }
  }
  return out;
}

/**
 * Recurse a JSON-ish value and mask every string leaf, returning a NEW
 * structure. Arrays/objects are rebuilt; numbers/booleans/null pass through;
 * the input is never mutated. Identifiers that do not match a pattern pass
 * through unchanged (§Scope #3).
 */
export function redactValue<T>(value: T, policy: RedactionPolicy): T {
  if (typeof value === 'string') return redactText(value, policy) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, policy)) as unknown as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactValue(v, policy);
    return out as unknown as T;
  }
  return value;
}

/**
 * Return a NEW `StoredEvent` with its `payload` masked and every structural
 * field (`debate_id`, `sequence_number`, `event_type`, `actor_type`,
 * `actor_id`, `created_at`) copied as-is. Structural fields are identifiers and
 * timestamps, not content — masking them would break stream readability and they
 * never carry transcript text. The input event is never mutated (§Scope #3).
 */
export function redactEvent(event: StoredEvent, policy: RedactionPolicy): StoredEvent {
  return {
    debate_id: event.debate_id,
    sequence_number: event.sequence_number,
    event_type: event.event_type,
    actor_type: event.actor_type,
    actor_id: event.actor_id,
    payload: redactValue(event.payload, policy),
    created_at: event.created_at,
  };
}

/** Map `redactEvent` over a stream. Never mutates the input array or its events. */
export function redactEvents(events: StoredEvent[], policy: RedactionPolicy): StoredEvent[] {
  return events.map((e) => redactEvent(e, policy));
}

/**
 * Validate a parsed-but-untrusted object into a `RedactionPolicy`. Structural
 * nonsense is rejected loudly (mirrors `validateConfig`): a non-object, an
 * unknown top-level key, a non-array `patterns`, a non-object entry, a missing
 * or empty or non-string `match`, an unknown pattern key, a non-boolean
 * `is_regex`, or a regex that does not compile all throw `RedactionPolicyError`.
 * An empty `patterns: []` is valid (no-op).
 */
export function parseRedactionPolicy(raw: unknown): RedactionPolicy {
  if (!isPlainObject(raw)) {
    throw new RedactionPolicyError(['policy must be an object']);
  }
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== 'patterns') {
    throw new RedactionPolicyError(['policy must have exactly one key: patterns']);
  }
  const patternsRaw = raw.patterns;
  if (!Array.isArray(patternsRaw)) {
    throw new RedactionPolicyError(['patterns must be an array']);
  }
  const issues: string[] = [];
  const patterns: RedactionPattern[] = [];
  patternsRaw.forEach((entry, i) => {
    const where = `patterns[${i}]`;
    if (!isPlainObject(entry)) {
      issues.push(`${where} must be an object`);
      return;
    }
    for (const k of Object.keys(entry)) {
      if (k !== 'match' && k !== 'is_regex' && k !== 'replacement') {
        issues.push(`${where} unknown key: ${k}`);
      }
    }
    const match = entry.match;
    const matchOk = typeof match === 'string' && match.length > 0;
    if (!matchOk) issues.push(`${where} match must be a non-empty string`);
    const isRegex = entry.is_regex;
    if (isRegex !== undefined && typeof isRegex !== 'boolean') {
      issues.push(`${where} is_regex must be boolean`);
    }
    const replacement = entry.replacement;
    if (
      replacement !== undefined &&
      (typeof replacement !== 'string' || replacement.length === 0)
    ) {
      issues.push(`${where} replacement must be a non-empty string`);
    }
    if (isRegex === true && matchOk) {
      try {
        new RegExp(match, 'g');
      } catch {
        issues.push(`${where} match is not a valid regex`);
      }
    }
    const p: RedactionPattern = { match: matchOk ? (match as string) : '' };
    if (typeof isRegex === 'boolean') p.is_regex = isRegex;
    if (typeof replacement === 'string' && replacement.length > 0) p.replacement = replacement;
    patterns.push(p);
  });
  if (issues.length > 0) throw new RedactionPolicyError(issues);
  return { patterns };
}
