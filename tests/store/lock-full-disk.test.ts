import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockDatabase } from '@/store/lock.js';

/** A full disk: a new file whose name ends like this is created, holds `written`, and then the write fails. */
const disk = vi.hoisted(() => ({ fullFor: null as string | null, written: '', onOpen: (_path: string): void => {} }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const full = new Set<number>();
  return {
    ...real,
    openSync: (path: string, flags: string) => {
      disk.onOpen(path);
      const fd = real.openSync(path, flags);
      if (disk.fullFor !== null && path.endsWith(disk.fullFor)) full.add(fd);
      return fd;
    },
    writeFileSync: (file: string | number, text: string, options?: object) => {
      if (typeof file === 'string' || !full.delete(file)) return real.writeFileSync(file, text, options);
      real.writeFileSync(file, disk.written);
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    },
  };
});
afterEach(() => { disk.fullFor = null; disk.written = ''; disk.onOpen = () => {}; });

const dir = mkdtempSync(join(tmpdir(), 'lock-full-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('leaves no empty lock behind when the disk is full', () => {
  const db = join(dir, 'a.db');
  disk.fullFor = '.lock';
  expect(() => lockDatabase(db)).toThrow(/ENOSPC/);
  expect(existsSync(`${db}.lock`)).toBe(false);
});

it('leaves no empty takeover file behind when the disk is full, and keeps the old lock', () => {
  const db = join(dir, 'b.db');
  const old = `${spawnSync(process.execPath, ['-e', '']).pid}\n`;
  writeFileSync(`${db}.lock`, old);
  disk.fullFor = '.takeover';
  expect(() => lockDatabase(db)).toThrow(/ENOSPC/);
  expect(existsSync(`${db}.lock.takeover`)).toBe(false);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe(old);
});

it('does not delete a lock that has text in it: by then it may be the lock of another command', () => {
  const db = join(dir, 'c.db');
  disk.fullFor = '.lock';
  disk.written = '4711\n';
  expect(() => lockDatabase(db)).toThrow(/ENOSPC/);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe('4711\n');
});

it('does not delete an empty lock it could not create: another command may be about to write it', () => {
  const db = join(dir, 'd.db');
  disk.onOpen = (path) => {
    writeFileSync(path, '');
    throw Object.assign(new Error('EMFILE: too many open files, open'), { code: 'EMFILE' });
  };
  expect(() => lockDatabase(db)).toThrow(/EMFILE/);
  expect(readFileSync(`${db}.lock`, 'utf-8')).toBe('');
});
