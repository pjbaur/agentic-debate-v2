import { afterAll, describe, expect, it, vi } from 'vitest';
import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLiveCommand } from '@/cli.js';
import { openStore } from '@/store/sqlite.js';

// No command here may reach a provider: a PiLlm is a CannedLlm with nothing to say.
const built = vi.hoisted(() => vi.fn());
vi.mock('@/llm/pi.js', async () => {
  const { CannedLlm } = await import('@/llm/canned.js');
  return { modelProblem: async () => null, PiLlm: class extends CannedLlm { constructor() { super({}); built(); } } };
});

const dir = mkdtempSync(join(tmpdir(), 'live-hard-link-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('live, on a database that gets a second name before the first browser connects', () => {
  it('refuses it when the browser connects, before any LLM call or event', async () => {
    const db = join(dir, 'debates.db');
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const command = runLiveCommand({ topic: 't', db, port: '0' });
    const refused = expect(command).rejects.toThrow(/has a second name \(a hard link\).*copy it/);
    const url = await vi.waitFor(() => {
      const found = /open (\S+)/.exec(said.mock.calls.join('\n'))?.[1];
      expect(found).toBeDefined();
      return found!;
    });

    openStore(db).close();
    linkSync(db, `${db}.twin`);
    const stream = await fetch(`${url}feed`);
    // The stream ends with nothing on it, and the server goes away.
    expect(await stream.text()).toBe('');
    await refused;
    await expect(fetch(url)).rejects.toThrow();

    expect(built).not.toHaveBeenCalled();
    // The command prints the refusal once, as `run` does: the server says nothing of its own.
    expect(said.mock.calls.join('\n')).not.toContain('feed run failed');
    rmSync(`${db}.twin`);
    const store = openStore(db);
    expect(store.listDebates()).toEqual([]);
    store.close();
    said.mockRestore();
  });
});
