import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CannedLlm } from '@/llm/canned.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';
import { runDebate } from '@/protocol/engine.js';
import type { PersonaSnapshot } from '@/events/types.js';
import Database from 'better-sqlite3';
import { pruneFlagsToPolicy, resumeDebateCommand, rejudgeDebateCommand, runDebateCommand, restoreTyped, runList, textOption } from '@/cli.js';
import { openStore } from '@/store/sqlite.js';

const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock('@/llm/pi.js', () => ({
  modelProblem: async (model: string) => (model === 'zai/nope' ? 'There is no model called zai/nope.' : null),
  PiLlm: class { complete() { calls.n++; return Promise.reject(new Error('no provider in tests')); } },
}));

const dir = mkdtempSync(join(tmpdir(), 'debate-inputs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });

describe('prune bounds', () => {
  it.each(['', ' ', '-1', 'abc', '7d', '1.5', '1e999'])('refuses %j, which would otherwise delete everything or nothing', (value) => {
    expect(() => pruneFlagsToPolicy({ maxCount: value })).toThrow(/--max-count/);
    expect(() => pruneFlagsToPolicy({ maxAgeMs: value })).toThrow(/--max-age-ms/);
  });

  it('accepts whole numbers, zero too, also as the parser hands them over', () => {
    expect(pruneFlagsToPolicy({ maxCount: '0', maxAgeMs: 5 as unknown as string })).toEqual({ max_count: 0, max_age_ms: 5 });
  });
});

describe('text options', () => {
  it('keeps what was typed, the last one winning', () => {
    expect(textOption(['x', '--db', '007'], '--db')).toBe('007');
    expect(textOption(['--db=a', '--db', '1e3'], '--db')).toBe('1e3');
    expect(textOption(['--topic', 'x'], '--db')).toBeUndefined();
  });

  it('refuses an empty value', () => {
    expect(() => textOption(['--db', ''], '--db')).toThrow(/--db needs a value/);
  });
});

describe('a paying command that cannot work', () => {
  it('run says so before a database is created or a call is made', async () => {
    const db = join(dir, 'nomodel.db');
    await expect(runDebateCommand({ topic: 't', db, modelJudge: 'zai/nope' })).rejects.toThrow('There is no model called zai/nope.');
    expect(existsSync(db)).toBe(false);
    expect(calls.n).toBe(0);
  });

  it.each([['resume', resumeDebateCommand], ['rejudge', rejudgeDebateCommand]] as const)('%s creates no database for a mistyped path', async (_name, command) => {
    const db = join(dir, 'missing.db');
    await expect(command({ id: 'x', db })).rejects.toThrow(`no debate with id x in ${db}`);
    expect(existsSync(db)).toBe(false);
  });
});

describe('a database of something else', () => {
  it('is refused and left as it was', () => {
    const db = join(dir, 'foreign.db');
    const other = new Database(db);
    other.exec('CREATE TABLE t (x)');
    other.close();
    const before = readFileSync(db);
    expect(() => runList(db)).toThrow(/not a debate database/);
    expect(() => openStore(db)).toThrow(/not a debate database/);
    expect(readFileSync(db).equals(before)).toBe(true);
  });
});

describe('the command line as typed', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: root, encoding: 'utf-8' });
  async function seeded(name: string): Promise<string> {
    const db = join(dir, name);
    const store = openStore(db);
    await runDebate({
      store, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG_DEFAULTS,
      port: new CannedLlm({ debater_a: Array(10).fill({ text: 'A' }), debater_b: Array(10).fill({ text: 'B' }), judge: [{ text: 'x' }] }),
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') }, judgePrompt: { path: 'p', body: 'judge' },
    });
    store.close();
    return db;
  }
  const count = (db: string) => runList(db).split('\n').filter((l) => l.startsWith('d1')).length;

  it.each([['--max-count', ''], ['--maxCount', ''], ['--max-age-ms', ' ']])('prune %s %j deletes nothing', async (flag, value) => {
    const db = await seeded(`blank${flag}.db`);
    const r = cli('prune', '--db', db, flag, value);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('needs a value');
    expect(count(db)).toBe(1);
  }, 60_000);

  it('--dry-run=true deletes nothing', async () => {
    const db = await seeded('dry.db');
    expect(cli('prune', '--db', db, '--max-count', '0', '--dry-run=true').stdout).toContain('would prune 1');
    expect(count(db)).toBe(1);
  }, 60_000);
});

describe('one option in two spellings, or after --', () => {
  it('takes the last one typed, and nothing after --', () => {
    const argv = ['--max-count', '0', '--maxCount', '100', '--', '--max-count', '0'];
    expect(textOption(argv, '--max-count', '--maxCount')).toBe('100');
    const options: Record<string, unknown> = { maxCount: [0, 100] };
    restoreTyped(options, argv);
    expect(options.maxCount).toBe('100');
  });
});
