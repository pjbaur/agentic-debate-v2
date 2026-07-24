import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FIELDS } from '@/config/validate.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));

describe('config meta-test', () => {
  it('has a behavior test file for every config field', () => {
    // This is the anti-theater rule made mechanical: adding a config field
    // without a tests/config/<field>.test.ts turns this suite red. A config
    // schema is not enforcement; only behavior tests are.
    const missing = CONFIG_FIELDS.filter(
      (field) => !existsSync(join(HERE, `${field}.test.ts`)),
    );
    expect(missing, `missing test files for: ${missing.join(', ')}`).toEqual([]);
  });

  it('every field test file contains a runtime-effect block, not just validation', () => {
    // Existence alone is satisfiable by a validation-only file. Requiring the
    // 'runtime effect' substring forces each field's test to actually observe
    // the config reaching a port call, not merely that validateConfig accepts it.
    const missingRuntimeEffect = CONFIG_FIELDS.filter((field) => {
      const contents = readFileSync(join(HERE, `${field}.test.ts`), 'utf-8');
      return !contents.includes('runtime effect');
    });
    expect(
      missingRuntimeEffect,
      `test files missing a 'runtime effect' block for: ${missingRuntimeEffect.join(', ')}`,
    ).toEqual([]);
  });

  it('enumerates exactly the fields the schema declares', () => {
    // CONFIG_FIELDS must not drift from the schema it guards.
    expect([...CONFIG_FIELDS].sort()).toEqual([
      'apply_modern_context',
      'genre_hints_enabled',
      'judge_count',
      'judge_enabled',
      'max_retries_per_turn',
      'max_rounds',
      'max_turn_length',
      'model',
      'moderator_enabled',
      'persona_memory_enabled',
      'question_round_enabled',
      'strict_core_text_only',
      'turn_timeout_ms',
    ]);
  });
});
