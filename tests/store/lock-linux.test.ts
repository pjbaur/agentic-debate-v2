import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockDatabase } from '@/store/lock.js';

/**
 * Linux as `/proc` describes it. These tests put the answers in, on any platform: they show what the lock does
 * with them, not that a real Linux gives them. A file that is not listed does not exist.
 */
const proc = vi.hoisted(() => ({ files: {} as Record<string, string>, onRead: (_path: string): void => {} }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const answer = (path: string): string => {
    proc.onRead(path);
    const text = proc.files[path];
    if (text === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
    return text;
  };
  const asked = (path: unknown): path is string => typeof path === 'string' && path.startsWith('/proc/');
  return {
    ...real,
    readFileSync: (path: string, options: 'utf-8') => (asked(path) ? answer(path) : real.readFileSync(path, options)),
    readlinkSync: (path: string) => (asked(path) ? answer(path) : real.readlinkSync(path)),
  };
});

const BOOT = '/proc/sys/kernel/random/boot_id';
/** A line of /proc/<pid>/stat: the name may hold spaces and brackets, and the start is field 22. */
const stat = (pid: number, start: number, name = 'node') =>
  `${pid} (${name}) S 1 ${pid} ${pid} 0 -1 4194560 1 2 3 4 5 6 7 8 20 0 11 0 ${start} 123456 789 18446744073709551615\n`;

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const dir = mkdtempSync(join(tmpdir(), 'lock-linux-'));
let n = 0;

beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
  proc.onRead = () => {};
  proc.files = {
    [BOOT]: '3f2b8c1e-5a4d-4e6f-8b7a-0123456789ab\n',
    '/proc/self': String(process.pid),
    '/proc/self/ns/pid': 'pid:[4026531836]',
    '/proc/self/ns/time': 'time:[4026531834]',
    [`/proc/${process.pid}/stat`]: stat(process.pid, 5000),
    '/proc/1/stat': stat(1, 7000),
  };
});
afterEach(() => { Object.defineProperty(process, 'platform', platform); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * The lock a killed process left, whose pid now belongs to process 1 (alive on every computer, started at 7000).
 * The lock is a real one, of this process, with the number changed.
 */
function leftoverWithReusedPid(): { db: string; lock: string; text: string } {
  const db = join(dir, `${++n}.db`);
  const lock = `${db}.lock`;
  const release = lockDatabase(db);
  const text = readFileSync(lock, 'utf-8').replace(/^\d+/, '1');
  release();
  writeFileSync(lock, text);
  return { db, lock, text };
}

const refusesAndKeeps = (db: string, text: string): void => {
  expect(() => lockDatabase(db)).toThrow(/already in use .*process \d+.*is something else.*delete .*\.lock/);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe(text);
  expect(existsSync(`${db}.lock.takeover`)).toBe(false);
};

describe('on Linux, a lock whose pid belongs to a living process', () => {
  it('is taken over when that process started at another time', () => {
    const { db, lock } = leftoverWithReusedPid();
    const release = lockDatabase(db);
    expect(readFileSync(lock, 'utf-8').split('\n')[0]).toBe(String(process.pid));
    release();
    expect(existsSync(lock)).toBe(false);
  });

  it('is refused when that process started at the same time, whatever it is called', () => {
    const { db, text } = leftoverWithReusedPid();
    for (const name of ['node', 'a) S 1 (b', 'two words']) {
      proc.files['/proc/1/stat'] = stat(1, 5000, name);
      refusesAndKeeps(db, text);
    }
  });

  it.each([
    ['another boot or computer', BOOT, '00000000-0000-4000-8000-000000000000\n'],
    ['another container', '/proc/self/ns/pid', 'pid:[4026532999]'],
    ['another count of time', '/proc/self/ns/time', 'time:[4026532998]'],
  ])('is refused when it comes from %s', (_from, path, value) => {
    const { db, text } = leftoverWithReusedPid();
    proc.files[path] = value;
    refusesAndKeeps(db, text);
  });

  it.each([BOOT, '/proc/self', '/proc/self/ns/pid', '/proc/self/ns/time', '/proc/1/stat'])(
    'is refused when %s gives no answer, or one that makes no sense', (path) => {
      const { db, text } = leftoverWithReusedPid();
      for (const bad of [undefined, '', '0']) {
        if (bad === undefined) delete proc.files[path];
        else proc.files[path] = bad;
        refusesAndKeeps(db, text);
      }
    });

  it('is refused when it was cut short, or written by an older version or a Mac', () => {
    const { db, lock, text } = leftoverWithReusedPid();
    const cut = text.trimEnd().slice(0, -1);
    for (const doubtful of ['1\n', cut, '1\n01234567-89AB-CDEF-0123-456789ABCDEF Mon Jan  5 10:00:00 2026\n']) {
      writeFileSync(lock, doubtful);
      refusesAndKeeps(db, doubtful);
    }
  });

  it('is left alone when that very process takes it over while we look', () => {
    const { db, lock, text } = leftoverWithReusedPid();
    const renewed = text.replace('linux 5000 ', 'linux 7000 ');
    expect(renewed).not.toBe(text);
    proc.onRead = (path) => { if (path === '/proc/1/stat') writeFileSync(lock, renewed); };
    expect(() => lockDatabase(db)).toThrow(/has just been taken/);
    expect(readFileSync(lock, 'utf-8')).toBe(renewed);
  });
});

it('on Linux, still locks, with the pid alone, when /proc tells nothing', () => {
  proc.files = {};
  const db = join(dir, `${++n}.db`);
  const release = lockDatabase(db);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe(`${process.pid}\n`);
  release();
});
