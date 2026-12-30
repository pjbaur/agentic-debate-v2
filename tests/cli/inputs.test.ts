import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { pruneFlagsToPolicy, resumeDebateCommand, rejudgeDebateCommand, runDebateCommand, runList, textOption } from '@/cli.js';
import { openStore } from '@/store/sqlite.js';

const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock('@/llm/pi.js', () => ({
  modelProblem: async (model: string) => (model === 'zai/nope' ? 'There is no model called zai/nope.' : null),
  PiLlm: class { complete() { calls.n++; return Promise.reject(new Error('no provider in tests')); } },
}));

const dir = mkdtempSync(join(tmpdir(), 'debate-inputs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
