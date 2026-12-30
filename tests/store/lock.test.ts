import { afterAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockDatabase } from '@/store/lock.js';
import { openStore } from '@/store/sqlite.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'lock-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(dir, `${++n}.db`);
/** The pid of a process that has just ended. */
const gone = () => spawnSync(process.execPath, ['-e', '']).pid;

describe('the lock of a process that can spend money', () => {
  it('lets one holder in, names it and what to do, and frees the file on release', () => {
    const db = fresh();
    const release = lockDatabase(db);
    expect(readFileSync(`${db}.lock`, 'utf-8').split('\n')[0]).toBe(String(process.pid));
    expect(() => lockDatabase(db)).toThrow(new RegExp(`already in use .*process ${process.pid}.*--db`));
    release();
    release();
    expect(existsSync(`${db}.lock`)).toBe(false);
    lockDatabase(db)();
  });

  it('takes over the lock of a process that is gone, and one with its own number from an earlier life', () => {
    for (const pid of [gone(), process.pid]) {
      const db = fresh();
      writeFileSync(`${db}.lock`, `${pid}\n`);
      const release = lockDatabase(db);
      expect(readFileSync(`${db}.lock`, 'utf-8').split('\n')[0]).toBe(String(process.pid));
      release();
      expect(existsSync(`${db}.lock.takeover`)).toBe(false);
    }
  });

  it('leaves alone a lock it cannot read, and one that is just being taken over', () => {
    const odd = fresh();
    writeFileSync(`${odd}.lock`, '');
    expect(() => lockDatabase(odd)).toThrow(/delete .*\.lock/);
    const busy = fresh();
    writeFileSync(`${busy}.lock`, `${gone()}`);
    writeFileSync(`${busy}.lock.takeover`, '');
    expect(() => lockDatabase(busy)).toThrow(/delete .*\.takeover/);
    expect(existsSync(`${busy}.lock`)).toBe(true);
  });

  it('refuses a file with a second name, whose log SQLite would keep twice', () => {
    const db = fresh();
    openStore(db).close();
    linkSync(db, join(dir, 'twin.db'));
    expect(() => openStore(db, { exclusive: true })).toThrow(/second name.*copy it/);
    expect(existsSync(`${db}.lock`)).toBe(false);
  });

  it('is the same lock for a name with a space the driver would drop', () => {
    const db = fresh();
    const store = openStore(`${db} `, { exclusive: true });
    expect(() => openStore(db, { exclusive: true })).toThrow(/already in use/);
    store.close();
  });

  it('is the same lock through a link, and none for a database in memory', () => {
    const db = fresh();
    openStore(db).close();
    const link = join(dir, 'link.db');
    symlinkSync(db, link);
    const release = lockDatabase(db);
    expect(() => lockDatabase(link)).toThrow(/already in use/);
    release();
    lockDatabase(':memory:');
    lockDatabase(':memory:');
    expect(existsSync(':memory:.lock')).toBe(false);
  });

  it('is held by an exclusive store until it closes, and by no other store', () => {
    const db = fresh();
    const paying = openStore(db, { exclusive: true });
    expect(() => openStore(db, { exclusive: true })).toThrow(/already in use/);
    openStore(db).close();
    expect(existsSync(`${db}.lock`)).toBe(true);
    paying.close();
    expect(existsSync(`${db}.lock`)).toBe(false);
    const broken = fresh();
    writeFileSync(broken, 'this is no database, whatever its name says');
    expect(() => openStore(broken, { exclusive: true })).toThrow();
    expect(existsSync(`${broken}.lock`)).toBe(false);
  });

  it.each([['exit', null], ['SIGINT', 130], ['SIGTERM', 143]] as const)('is gone after %s', async (how, code) => {
    const db = fresh();
    const script = `const { lockDatabase } = await import('./src/store/lock.ts'); lockDatabase(process.argv[1]); console.log('held'); ${how === 'exit' ? '' : 'setInterval(() => {}, 1000);'}`;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, db], { cwd: ROOT });
    const ended = new Promise((r) => child.once('exit', r));
    await new Promise((r) => child.stdout.once('data', r));
    if (how !== 'exit') {
      expect(existsSync(`${db}.lock`)).toBe(true);
      child.kill(how);
    }
    expect(await ended).toBe(code ?? 0);
    expect(existsSync(`${db}.lock`)).toBe(false);
  }, 30_000);
});
