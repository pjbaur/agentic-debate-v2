import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/**
 * One process at a time may spend money on a database. The stream cursor keeps a
 * second driver from writing, but only after its call was paid for; this lock keeps
 * it from starting. It is a file next to the database, holding a pid.
 */

/** The lock files this process holds: its own pid in any other one is a leftover. */
const held = new Set<string>();

/** SQLite keeps its log beside the name it was given, so two names for one file (hard links) lose rows.
 *  Also asked on its own, by a command that spends money but takes no lock. */
export function refuseSecondName(dbPath: string): void {
  const path = dbPath.trim(); // as the driver does
  if (existsSync(path) && statSync(path).nlink > 1) {
    throw new Error(`The database ${path} has a second name (a hard link), and using both would lose data: copy it to a file of its own first.`);
  }
}

/** One file, whatever name or link the database is opened by. */
function lockPath(dbPath: string): string {
  refuseSecondName(dbPath);
  if (existsSync(dbPath)) {
    return `${realpathSync.native(dbPath)}.lock`;
  }
  const dir = dirname(dbPath);
  if (!existsSync(dir)) throw new Error(`There is no folder ${dir} for the database.`);
  return `${join(realpathSync.native(dir), basename(dbPath))}.lock`;
}

/** Create a file that must not exist yet. False when it does. */
function createNew(path: string, text = `${process.pid}\n`): boolean {
  try {
    writeFileSync(path, text, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

/** What a lock says; null when it was released meanwhile. */
function readLock(lock: string): string | null {
  try {
    return readFileSync(lock, 'utf-8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** A computer and a start time, as `processMark` writes them. */
const MARK = /^([0-9A-F-]{36}) [A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;

/**
 * What tells a process from a later one with the same pid: the computer (its hardware id) and the second it started.
 * Null when that is not known, which must never count as "another process". macOS only: there the start is
 * noted once, at the fork, and `ps` prints it as it is (time zone and language pinned, as both change the text).
 */
function processMark(pid: number): string | null {
  if (process.platform !== 'darwin') return null;
  const ask = (file: string, args: string[]): string =>
    execFileSync(file, args, { encoding: 'utf-8', env: { TZ: 'UTC', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  try {
    const computer = /"IOPlatformUUID" = "([^"]+)"/.exec(ask('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']))?.[1];
    const mark = `${computer} ${ask('/bin/ps', ['-o', 'lstart=', '-p', String(pid)])}`;
    return MARK.test(mark) ? mark : null;
  } catch {
    return null;
  }
}

/**
 * Whether the pid in a lock has certainly gone to another process: both marks known, the same computer, another start.
 * That holds after a restart too. Another computer proves nothing: it may see the same folder, with pids of its own.
 */
function isReused(pid: number, mark: string): boolean {
  const computer = MARK.exec(mark)?.[1];
  if (computer === undefined) return false;
  const now = processMark(pid);
  return now !== null && now !== mark && MARK.exec(now)?.[1] === computer;
}

function isAlive(pid: number, lock: string): boolean {
  if (pid === process.pid) return held.has(lock);
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other error (EPERM) means that there is such a process.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function take(dbPath: string, lock: string): void {
  const mark = processMark(process.pid);
  const own = mark === null ? `${process.pid}\n` : `${process.pid}\n${mark}\n`;
  if (createNew(lock, own)) return;
  const found = readLock(lock);
  if (found !== null) {
    // The pid, and on a second line the mark of its process where that was known.
    const [, pid, itsMark = ''] = /^([1-9]\d*)(?:\n(.*))?$/.exec(found) ?? [];
    if (pid === undefined) {
      throw new Error(`It is not clear who is using the database ${dbPath}: if nothing else is, delete ${lock} and start again.`);
    }
    if (isAlive(Number(pid), lock) && !isReused(Number(pid), itsMark)) {
      throw new Error(`The database ${dbPath} is already in use by another command that spends money (process ${pid}, see ${lock}): stop that one first, or choose another file with --db. If process ${pid} is something else, a killed command left this behind: delete ${lock} and start again.`);
    }
  }
  // Left behind (or given back since we looked). Only one process may clear it away, or the second would clear away
  // the new lock of the first.
  const guard = `${lock}.takeover`;
  if (!createNew(guard)) {
    throw new Error(`Another command is just taking over the database ${dbPath}: if nothing else is running, delete ${guard} and start again.`);
  }
  try {
    // All of it, not the pid alone: the process that has the pid now may have taken the lock itself since.
    if (found !== null && readLock(lock) === found) rmSync(lock, { force: true });
  } finally {
    rmSync(guard, { force: true });
  }
  if (!createNew(lock, own)) {
    throw new Error(`The database ${dbPath} has just been taken by another command that spends money: stop that one first, or choose another file with --db.`);
  }
}

/**
 * Take the lock of a database, or throw a plain sentence that says what to do.
 * Returns what gives it back; the end of the process does so too, also after
 * SIGINT and SIGTERM. A database in memory belongs to one process anyway.
 */
export function lockDatabase(dbPath: string): () => void {
  if (dbPath === ':memory:' || dbPath === '') return () => {};
  const lock = lockPath(dbPath);
  take(dbPath, lock);
  held.add(lock);

  const release = (): void => {
    if (!held.delete(lock)) return;
    process.off('exit', release).off('SIGINT', onSigint).off('SIGTERM', onSigterm);
    rmSync(lock, { force: true });
  };
  // A command with a handler of its own (`play`) finishes its way and then exits.
  const exitUnlessHandled = (signal: 'SIGINT' | 'SIGTERM', code: number): void => {
    if (process.listenerCount(signal) === 0) process.exit(code);
  };
  const onSigint = (): void => exitUnlessHandled('SIGINT', 130);
  const onSigterm = (): void => exitUnlessHandled('SIGTERM', 143);
  process.once('exit', release).once('SIGINT', onSigint).once('SIGTERM', onSigterm);
  return release;
}
