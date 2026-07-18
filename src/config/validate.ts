import { Value } from '@sinclair/typebox/value';
import { ConfigSnapshotSchema } from '../events/schemas/common.js';
import type { ConfigSnapshot } from '../events/types.js';
import { CONFIG_DEFAULTS, type RawConfig } from './defaults.js';

/** The config fields, enumerated from the defaults so the list cannot drift. */
export const CONFIG_FIELDS = Object.keys(CONFIG_DEFAULTS) as (keyof ConfigSnapshot)[];

export class ConfigValidationError extends Error {
  public readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid config: ${issues.join('; ')}`);
    this.name = 'ConfigValidationError';
    this.issues = issues;
  }
}

/**
 * Merge a raw config over the defaults and validate the result against the
 * same ConfigSnapshotSchema that the event store enforces. The schema encodes
 * the boundaries (minimum 1 for the integer knobs), so a caller passing
 * max_rounds: 0 or max_retries_per_turn: 0 is rejected here — the predecessor
 * shipped both of those as silent nonsense debates.
 *
 * @throws ConfigValidationError with every issue found.
 */
export function validateConfig(raw: unknown): ConfigSnapshot {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    throw new ConfigValidationError(['config must be an object']);
  }
  const input = (raw ?? {}) as RawConfig;

  const merged: ConfigSnapshot = {
    max_rounds: input.max_rounds ?? CONFIG_DEFAULTS.max_rounds,
    max_retries_per_turn: input.max_retries_per_turn ?? CONFIG_DEFAULTS.max_retries_per_turn,
    turn_timeout_ms: input.turn_timeout_ms ?? CONFIG_DEFAULTS.turn_timeout_ms,
    max_turn_length: input.max_turn_length ?? CONFIG_DEFAULTS.max_turn_length,
    judge_enabled: input.judge_enabled ?? CONFIG_DEFAULTS.judge_enabled,
    model: {
      debater_a: input.model?.debater_a ?? CONFIG_DEFAULTS.model.debater_a,
      debater_b: input.model?.debater_b ?? CONFIG_DEFAULTS.model.debater_b,
      judge: input.model?.judge ?? CONFIG_DEFAULTS.model.judge,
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
