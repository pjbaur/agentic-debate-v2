import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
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

  it('enumerates exactly the fields the schema declares', () => {
    // CONFIG_FIELDS must not drift from the schema it guards.
    expect([...CONFIG_FIELDS].sort()).toEqual([
      'judge_enabled',
      'max_retries_per_turn',
      'max_rounds',
      'max_turn_length',
      'model',
      'turn_timeout_ms',
    ]);
  });
});
