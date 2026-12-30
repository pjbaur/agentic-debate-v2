import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockDatabase } from '@/store/lock.js';

/** Runs just before the lock asks the system something; it may throw, as a missing command would, or answer itself. */
const probe = vi.hoisted(() => ({ before: (_args: readonly string[]): string | void => {} }));
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return {
    ...real,
    execFileSync: (file: string, args: string[], options: object) => {
      return probe.before(args) ?? real.execFileSync(file, args, options);
    },
  };
});
afterEach(() => { probe.before = () => {}; });

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'lock-pid-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(dir, `${++n}.db`);

/** A real process that holds the real lock of a database. */
async function holder(db: string): Promise<{ pid: number; kill: () => Promise<void> }> {
  const script = "const { lockDatabase } = await import('./src/store/lock.ts'); lockDatabase(process.argv[1]); console.log('held'); setInterval(() => {}, 1000);";
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, db], { cwd: ROOT });
  const ended = new Promise<void>((r) => child.once('exit', () => r()));
  await new Promise((r) => child.stdout.once('data', r));
  return { pid: child.pid!, kill: () => { child.kill('SIGKILL'); return ended; } };
}

/**
 * The lock a killed process left, whose pid now belongs to another process. A pid cannot be reused on
 * demand, so the number in the lock is changed instead, to that of process 1: alive, and started at boot.
 * All else in the lock is what the killed process wrote.
 */
async function leftoverWithReusedPid(): Promise<{ db: string; lock: string; text: string }> {
  const db = fresh();
  const lock = `${db}.lock`;
  const owner = await holder(db);
  await owner.kill();
  const text = readFileSync(lock, 'utf-8').replace(/^\d+/, '1');
  writeFileSync(lock, text);
  return { db, lock, text };
}

const refusesAndKeeps = (db: string, text: string): void => {
  expect(() => lockDatabase(db)).toThrow(/already in use .*process \d+.*is something else.*delete .*\.lock/);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe(text);
  expect(existsSync(`${db}.lock.takeover`)).toBe(false);
};

describe('a lock whose pid belongs to a living process', () => {
  it.runIf(process.platform === 'darwin')('is taken over when that process is not the one that wrote it', async () => {
    const { db, lock } = await leftoverWithReusedPid();
    const release = lockDatabase(db);
    expect(readFileSync(lock, 'utf-8').split('\n')[0]).toBe(String(process.pid));
    release();
    expect(existsSync(lock)).toBe(false);
  }, 30_000);

  it.runIf(process.platform === 'darwin')('is taken over after a restart of the computer, too', async () => {
    const { db, lock } = await leftoverWithReusedPid();
    // What a restart changes besides the processes: the system gives the boot another id.
    probe.before = (args) => (args.includes('kern.bootsessionuuid') ? '00000000-0000-4000-8000-000000000000\n' : undefined);
    const release = lockDatabase(db);
    expect(readFileSync(lock, 'utf-8').split('\n')[0]).toBe(String(process.pid));
    release();
  }, 30_000);

  it('is refused while its owner lives, in whatever time zone and language we ask', async () => {
    const db = fresh();
    const owner = await holder(db);
    try {
      vi.stubEnv('TZ', 'Asia/Tokyo');
      vi.stubEnv('LC_ALL', 'de_DE.UTF-8');
      refusesAndKeeps(db, readFileSync(`${db}.lock`, 'utf-8'));
    } finally {
      vi.unstubAllEnvs();
      await owner.kill();
    }
  }, 30_000);

  it.runIf(process.platform === 'darwin')('is refused when the lock does not say, in full, when and on which computer its owner started', async () => {
    const { db, lock, text } = await leftoverWithReusedPid();
    const otherComputer = text.replace(/\n[0-9A-F]{8}/, '\n00000000');
    // As the version before this one wrote it, cut short, from another computer, and with something unknown.
    for (const doubtful of ['1\n', text.trimEnd().slice(0, -1), otherComputer, '1\nsomething else\n']) {
      writeFileSync(lock, doubtful);
      refusesAndKeeps(db, doubtful);
    }
  }, 30_000);

  it('is refused when the system does not tell who has the pid now', async () => {
    const { db, text } = await leftoverWithReusedPid();
    probe.before = (args) => { if (args.at(-1) === '1') throw new Error('no such command'); };
    refusesAndKeeps(db, text);
  }, 30_000);

  it.runIf(process.platform === 'darwin')('is left alone when that very process takes it over while we look', async () => {
    const { db, lock, text } = await leftoverWithReusedPid();
    const renewed = text.replace(/\d{4}\n$/, '2099\n');
    expect(renewed).not.toBe(text);
    probe.before = (args) => { if (args.at(-1) === '1') writeFileSync(lock, renewed); };
    expect(() => lockDatabase(db)).toThrow(/has just been taken/);
    expect(readFileSync(lock, 'utf-8')).toBe(renewed);
  }, 30_000);
});

it('still locks, with the pid alone, when the system tells nothing', () => {
  const db = fresh();
  probe.before = () => { throw new Error('no such command'); };
  const release = lockDatabase(db);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe(`${process.pid}\n`);
  release();
});
