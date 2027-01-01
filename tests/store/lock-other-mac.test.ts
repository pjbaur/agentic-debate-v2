import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCli } from '@/cli.js';
import { lockDatabase } from '@/store/lock.js';

/** macOS as `ioreg` and `ps` describe it, on any platform. `computer` is null when `ioreg` does not answer. */
const THIS_MAC = '01234567-89AB-CDEF-0123-456789ABCDEF';
const OTHER_MAC = 'FEDCBA98-7654-3210-FEDC-BA9876543210';
const START = 'Mon Jan  5 10:00:00 2026';
const mac = vi.hoisted(() => ({ computer: null as string | null }));
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFileSync: (file: string) => {
    if (file.endsWith('/ps')) return `${START}\n`;
    if (mac.computer === null) throw new Error('no such command');
    return `"IOPlatformUUID" = "${mac.computer}"\n`;
  },
}));
// No command here may reach a provider: a PiLlm is a CannedLlm with nothing to say.
vi.mock('@/llm/pi.js', async () => {
  const { CannedLlm } = await import('@/llm/canned.js');
  return { modelProblem: async () => null, PiLlm: class extends CannedLlm { constructor() { super({}); } } };
});

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'lock-other-')));
let n = 0;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  mac.computer = THIS_MAC;
});
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.restoreAllMocks();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The pid of a process that has just ended. */
const gone = (): number => spawnSync(process.execPath, ['-e', '']).pid;

function locked(text: string, name = `${++n}.db`): { db: string; lock: string; text: string } {
  const db = join(dir, name);
  writeFileSync(`${db}.lock`, text);
  return { db, lock: `${db}.lock`, text };
}

function refusal(db: string): string {
  try {
    lockDatabase(db)();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('The lock was taken over.');
}

/** The one line of the message that is a command. */
const commandIn = (message: string): string => /^ *(rm .*)$/m.exec(message)![1]!;

describe('on macOS, a lock from another computer', () => {
  // Process 1 is alive on every computer; the number of this very process may be in use there too.
  it.each([['is not running', gone], ['is running', () => 1], ['is our own', () => process.pid]])(
    'is refused and left as it is when its pid %s here', (_what, pid) => {
      const { db, lock, text } = locked(`${pid()}\n${OTHER_MAC} ${START}\n`);
      expect(refusal(db)).toMatch(/written on another computer/);
      expect(readFileSync(lock, 'utf-8')).toBe(text);
      expect(existsSync(`${lock}.takeover`)).toBe(false);
    });

  it('is refused when that computer is a Linux one', () => {
    const { db, lock, text } = locked(`${gone()}\nlinux 5000 3f2b8c1e-5a4d-4e6f-8b7a-0123456789ab pid:[4026531836] time:[4026531834]\n`);
    expect(refusal(db)).toMatch(/written on another computer/);
    expect(readFileSync(lock, 'utf-8')).toBe(text);
  });

  it('is explained: what to make sure of first, then what to delete, then how to go on', () => {
    const { db, lock } = locked(`${gone()}\n${OTHER_MAC} ${START}\n`);
    const message = refusal(db);
    const parts = ['cannot tell whether', 'make sure', 'play --live', 'record', 'spend money twice', 'damage the debate', lock, `rm '${lock}'`, 'start this command again', '--db'];
    const places = parts.map((part) => message.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("names the lock by its full path and gives a command that deletes it, also with a space and a ' in the path", () => {
    mkdirSync(join(dir, "Paul's shared folder"));
    const { lock } = locked(`${gone()}\n${OTHER_MAC} ${START}\n`, "Paul's shared folder/my debates.db");
    const before = process.cwd();
    process.chdir(dir);
    let message: string;
    try {
      message = refusal("Paul's shared folder/my debates.db");
    } finally {
      process.chdir(before);
    }
    expect(message).toContain(lock);
    expect(spawnSync('/bin/sh', ['-c', commandIn(message)], { cwd: before }).status).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });

  it.each([
    ['play --live', ['play', '--live', '--no-open', '--port', '0']],
    ['record', ['record', 'docs/renaissance/content/dilemmas.json']],
  ])('is explained in full on the terminal by %s', async (_name, args) => {
    const { db, lock, text } = locked(`${gone()}\n${OTHER_MAC} ${START}\n`);
    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cli = buildCli();
    cli.parse(['node', 'debate', ...args, '--db', db], { run: false });
    await cli.runMatchedCommand();
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    expect(printed.mock.calls).toEqual([[refusal(db)]]);
    expect(readFileSync(lock, 'utf-8')).toBe(text);
  });
});

describe('on macOS, a lock whose process is gone is still taken over', () => {
  it.each([
    ['it is from this computer', THIS_MAC, `\n${THIS_MAC} ${START}`],
    ['it has no mark', THIS_MAC, ''],
    ['its mark was cut short', THIS_MAC, `\n${OTHER_MAC} ${START.slice(0, -1)}`],
    ['this computer does not tell its own id', null, `\n${OTHER_MAC} ${START}`],
  ])('when %s', (_when, computer, mark) => {
    mac.computer = computer;
    const { db, lock } = locked(`${gone()}${mark}\n`);
    const release = lockDatabase(db);
    expect(readFileSync(lock, 'utf-8').split('\n')[0]).toBe(String(process.pid));
    release();
    expect(existsSync(lock)).toBe(false);
  });
});
