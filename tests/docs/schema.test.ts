import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderSchemaDoc } from '../../scripts/gen-schema.js';

describe('SCHEMA.md', () => {
  it('is up to date with the executable schemas (run `npm run gen:schema` if this fails)', () => {
    const committed = readFileSync(fileURLToPath(new URL('../../SCHEMA.md', import.meta.url)), 'utf-8');
    expect(committed).toBe(renderSchemaDoc());
  });

  it('renders deterministically', () => {
    expect(renderSchemaDoc()).toBe(renderSchemaDoc());
  });
});
