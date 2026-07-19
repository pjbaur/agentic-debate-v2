import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('SPEC.md', () => {
  it('stays within the ~200-line cap the design mandates', () => {
    const spec = readFileSync(fileURLToPath(new URL('../../SPEC.md', import.meta.url)), 'utf-8');
    const lines = spec.split('\n').length;
    expect(lines).toBeLessThanOrEqual(200);
  });
});
