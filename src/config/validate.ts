import { Value } from '@sinclair/typebox/value';
import { ROLE_KEYS } from '../events/enums.js';
import { ConfigSnapshotSchema } from '../events/schemas/common.js';
import type { ConfigSnapshot } from '../events/types.js';
import { CONFIG_DEFAULTS, type ModelConfig, type RawConfig } from './defaults.js';

/** The config fields, enumerated from the defaults so the list cannot drift. */
export const CONFIG_FIELDS = Object.keys(CONFIG_DEFAULTS) as (keyof ConfigSnapshot)[];

const CONFIG_FIELD_SET: ReadonlySet<string> = new Set(CONFIG_FIELDS);
const MODEL_ROLE_SET: ReadonlySet<string> = new Set([...ROLE_KEYS, 'advice']);

export class ConfigValidationError extends Error {
  public readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid config: ${issues.join('; ')}`);
    this.name = 'ConfigValidationError';
    this.issues = issues;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merge a raw config over the defaults and validate the result against the
 * same ConfigSnapshotSchema that the event store enforces. The schema encodes
 * the boundaries (minimum 1 for the integer knobs), so a caller passing
 * max_rounds: 0 or max_retries_per_turn: 0 is rejected.
 *
 * Structural nonsense is rejected loudly rather than silently ignored: an
 * unknown top-level key (a typo like max_round), a non-object model, or an
 * unknown model role all fail here instead of quietly reverting to a default.
 * A config field that silently does nothing is exactly what this project
 * exists to avoid.
 *
 * @throws ConfigValidationError with every issue found.
 */
export function validateConfig(raw: unknown): ConfigSnapshot {
  if (raw !== undefined && !isPlainObject(raw)) {
    throw new ConfigValidationError(['config must be an object']);
  }
  const rawObj = (raw ?? {}) as Record<string, unknown>;
  const structuralIssues: string[] = [];

  for (const key of Object.keys(rawObj)) {
    if (!CONFIG_FIELD_SET.has(key)) {
      structuralIssues.push(`unknown config field: ${key}`);
    }
  }

  const rawModel = rawObj.model;
  if (rawModel !== undefined) {
    if (!isPlainObject(rawModel)) {
      structuralIssues.push('model must be an object mapping roles to model identifiers');
    } else {
      for (const key of Object.keys(rawModel)) {
        if (!MODEL_ROLE_SET.has(key)) {
          structuralIssues.push(`unknown model role: ${key}`);
        }
      }
    }
  }

  if (structuralIssues.length > 0) {
    throw new ConfigValidationError(structuralIssues);
  }

  const input = rawObj as RawConfig;
  const modelInput: Partial<ModelConfig> = input.model ?? {};
  const merged: ConfigSnapshot = {
    max_rounds: input.max_rounds ?? CONFIG_DEFAULTS.max_rounds,
    max_retries_per_turn: input.max_retries_per_turn ?? CONFIG_DEFAULTS.max_retries_per_turn,
    turn_timeout_ms: input.turn_timeout_ms ?? CONFIG_DEFAULTS.turn_timeout_ms,
    max_turn_length: input.max_turn_length ?? CONFIG_DEFAULTS.max_turn_length,
    judge_enabled: input.judge_enabled ?? CONFIG_DEFAULTS.judge_enabled,
    judge_count: input.judge_count ?? CONFIG_DEFAULTS.judge_count,
    moderator_enabled: input.moderator_enabled ?? CONFIG_DEFAULTS.moderator_enabled,
    question_round_enabled: input.question_round_enabled ?? CONFIG_DEFAULTS.question_round_enabled,
    genre_hints_enabled: input.genre_hints_enabled ?? CONFIG_DEFAULTS.genre_hints_enabled,
    strict_core_text_only: input.strict_core_text_only ?? CONFIG_DEFAULTS.strict_core_text_only,
    apply_modern_context: input.apply_modern_context ?? CONFIG_DEFAULTS.apply_modern_context,
    persona_memory_enabled: input.persona_memory_enabled ?? CONFIG_DEFAULTS.persona_memory_enabled,
    model: {
      debater_a: modelInput.debater_a ?? CONFIG_DEFAULTS.model.debater_a,
      debater_b: modelInput.debater_b ?? CONFIG_DEFAULTS.model.debater_b,
      judge: modelInput.judge ?? CONFIG_DEFAULTS.model.judge,
      moderator: modelInput.moderator ?? CONFIG_DEFAULTS.model.moderator,
      ...(modelInput.advice === undefined ? {} : { advice: modelInput.advice }),
    },
  };

  const issues = [...Value.Errors(ConfigSnapshotSchema, merged)].map(
    (error) => `${error.path || '/'} ${error.message}`,
  );
  if (issues.length > 0) {
    throw new ConfigValidationError(issues);
  }
  return merged;
}
