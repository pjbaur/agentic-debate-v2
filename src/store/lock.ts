import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  let file: number;
  try {
    file = openSync(path, 'wx');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeFileSync(file, text);
    return true;
  } catch (error) {
    // A full disk leaves it empty, which nobody could clear but by hand. Only an empty one is certainly still ours:
    // nobody takes over an empty lock.
    if (existsSync(path) && statSync(path).size === 0) rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(file);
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

/** The two kinds of mark, as `macMark` and `linuxMark` write them. One that was cut short is none. */
const MAC_MARK = /^(?<place>[0-9A-F-]{36}) [A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;
const LINUX_MARK = /^linux \d+ (?<place>[0-9a-f-]{36} pid:\[\d+\] time:\[\d+\])$/;

/** Where the pid and the start time in a mark count; undefined when it is no mark. */
const placeOf = (mark: string): string | undefined => (MAC_MARK.exec(mark) ?? LINUX_MARK.exec(mark))?.groups?.place;

/**
 * The computer (its hardware id) and the second the process started. The start is noted once, at the fork, and `ps`
 * prints it as it is (time zone and language pinned, as both change the text).
 */
function macMark(pid: number): string {
  const ask = (file: string, args: string[]): string =>
    execFileSync(file, args, { encoding: 'utf-8', env: { TZ: 'UTC', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  const computer = /"IOPlatformUUID" = "([^"]+)"/.exec(ask('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']))?.[1];
  return `${computer} ${ask('/bin/ps', ['-o', 'lstart=', '-p', String(pid)])}`;
}

/**
 * The clock tick after the boot at which the process started, then what that and the pid count in: the boot, and the
 * namespaces of pids and of time, as containers on one computer share the boot but not the pids. After a restart the
 * boot is another one, as it is on another computer, and nothing here tells these two apart for certain (copied
 * systems share their machine id).
 */
function linuxMark(pid: number): string {
  // A /proc of other pids than ours (that of the host, seen in a container) would describe somebody else.
  if (readlinkSync('/proc/self') !== String(process.pid)) return '';
  // The name, in brackets, may hold anything, brackets too; the start is the 22nd field.
  const start = new RegExp(`^${pid} \\(.*\\) [A-Za-z](?: -?\\d+){18} (\\d+) `, 's').exec(readFileSync(`/proc/${pid}/stat`, 'utf-8'))?.[1];
  const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf-8').trim();
  return `linux ${start} ${boot} ${readlinkSync('/proc/self/ns/pid')} ${readlinkSync('/proc/self/ns/time')}`;
}

/**
 * What tells a process from a later one with the same pid: where it runs and when it started.
 * Null when that is not known, which must never count as "another process".
 */
function processMark(pid: number): string | null {
  const read = process.platform === 'darwin' ? macMark : process.platform === 'linux' ? linuxMark : null;
  if (read === null) return null;
  try {
    const mark = read(pid);
    return placeOf(mark) === undefined ? null : mark;
  } catch {
    return null;
  }
}

/**
 * Whether the pid in a lock has certainly gone to another process: both marks known, the same place, another start.
 * On macOS that holds after a restart too. Another computer proves nothing: it may see the same folder, with pids of its own.
 */
function isReused(pid: number, mark: string): boolean {
  const place = placeOf(mark);
  if (place === undefined) return false;
  const now = processMark(pid);
  return now !== null && now !== mark && placeOf(now) === place;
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

/** A path as one word for the shell, whatever is in it. */
const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;

/** Refusing for a lock from another computer: whoever reads this may never have heard of the lock. */
const fromElsewhere = (dbPath: string, lock: string, pid: string): string => `The database ${dbPath} is locked, and the lock was written on another computer.
A command that spends money (process ${pid} on that computer) left it there. This computer cannot tell whether that command still runs.

1. First make sure that no \`play --live\`, \`record\`, \`resume\` or \`rejudge\` is running on this database on the other computer. Two at once can spend money twice and damage the debate.
2. Then delete the lock, which is the file ${lock}
   This command deletes it:

   rm ${quoted(lock)}

3. Then start this command again.

Or leave the lock alone and choose another database file with --db.`;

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
    // Its pid counts on that computer, so whether there is one here says nothing. Only on macOS: a Linux place changes
    // with every restart (see `linuxMark`), and each kill before one would then need a deletion by hand.
    const itsPlace = placeOf(itsMark);
    if (process.platform === 'darwin' && mark !== null && itsPlace !== undefined && itsPlace !== placeOf(mark)) {
      throw new Error(fromElsewhere(dbPath, lock, pid));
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
