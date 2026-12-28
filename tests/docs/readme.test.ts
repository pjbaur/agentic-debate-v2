import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('README.md', () => {
  it('says the smoke debate spends money (it uses the real provider)', () => {
    const readme = readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf-8');
    expect(readme).not.toMatch(/no-spend/i);
    expect(readme).toMatch(/smoke debate[^\n]*spends money/i);
  });
});
