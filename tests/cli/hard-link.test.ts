import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rejudgeDebateCommand, resumeDebateCommand, runDebateCommand, runLiveCommand } from '@/cli.js';
import { serveFeed } from '@/server/feed-server.js';
import { openStore } from '@/store/sqlite.js';

// No command here may reach a provider: a PiLlm is a CannedLlm with nothing to say.
vi.mock('@/llm/pi.js', async () => {
  const { CannedLlm } = await import('@/llm/canned.js');
  return { modelProblem: async () => null, PiLlm: class extends CannedLlm { constructor() { super({}); } } };
});
// `live` would listen and wait for a browser; refusing has to happen before that.
vi.mock('@/server/feed-server.js', () => ({
  serveFeed: vi.fn(async () => ({ url: '', done: Promise.resolve({ state: 'none' }), close: async () => {} })),
}));

const dir = mkdtempSync(join(tmpdir(), 'hard-link-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** A database file that another name reaches too. */
function twoNames(): string {
  const db = join(dir, `${++n}.db`);
  openStore(db).close();
  linkSync(db, `${db}.twin`);
  return db;
}

const REFUSAL = /has a second name \(a hard link\).*copy it/;
const commands: [string, (db: string) => Promise<unknown>][] = [
  ['run', (db) => runDebateCommand({ topic: 't', db })],
  ['live', (db) => runLiveCommand({ topic: 't', db })],
  ['resume', (db) => resumeDebateCommand({ id: 'x', db })],
  ['rejudge', (db) => rejudgeDebateCommand({ id: 'x', db })],
];

describe('a command that spends money, on a database with a second name', () => {
  beforeEach(() => vi.mocked(serveFeed).mockClear());

  it.each(commands)('%s refuses it', async (_name, command) => {
    await expect(command(twoNames())).rejects.toThrow(REFUSAL);
    expect(serveFeed).not.toHaveBeenCalled();
  });

  // The driver drops the space and opens the linked file, so the check must too.
  it.each(commands)('%s refuses it with a space after the name', async (_name, command) => {
    await expect(command(`${twoNames()} `)).rejects.toThrow(REFUSAL);
    expect(serveFeed).not.toHaveBeenCalled();
  });
});
