import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelProblem } from '@/llm/pi.js';
import { ADVICE_MODEL, adviceNotice, lastWordConfig } from '@/play/start.js';
import { startPlay } from '@/play/play.js';
import { StepLlm } from '../format/_helpers.js';
import { recording, send } from './_helpers.js';

vi.setConfig({ testTimeout: 30_000 });
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'play-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const recordings = join(dir, 'recordings');
mkdirSync(recordings);
writeFileSync(join(recordings, '01-novel.json'), JSON.stringify({ streams: await recording() }));

/** No provider key, whatever the machine running the tests has. */
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_(API_KEY|TOKEN)$/.test(k)));
const never = () => { throw new Error('must not be used'); };

describe('startPlay', () => {
  it('without --live makes no port, asks for no key and creates no database', async () => {
    const db = join(dir, 'none.db');
    const createPort = vi.fn(never), problem = vi.fn(never);
    const server = await startPlay({ port: 0, db, live: false }, { createPort, modelProblem: problem }, recordings);
    expect((await send(server.url, 'GET', '/api/library')).json).toMatchObject({ live: false, items: [{ id: 'rec' }] });
    expect((await send(server.url, 'GET', '/')).body).toContain('Last Word');
    await send(server.url, 'POST', '/api/debates/rec/pass', {});
    await server.close();
    expect(createPort).not.toHaveBeenCalled();
    expect(problem).not.toHaveBeenCalled();
    expect(existsSync(db)).toBe(false);
  });

  it('with --live creates the database and the port', async () => {
    const db = join(dir, 'live.db');
    const server = await startPlay({ port: 0, db, live: true }, { createPort: () => new StepLlm(), modelProblem: async () => null }, recordings);
    expect((await send(server.url, 'GET', '/api/library')).json.live).toBe(true);
    await server.close();
    expect(existsSync(db)).toBe(true);
  });

  it('with --live and no key stops before it listens or creates anything', async () => {
    const db = join(dir, 'keyless.db');
    await expect(startPlay({ port: 0, db, live: true }, { createPort: never, modelProblem: async () => 'set THE_KEY' })).rejects.toThrow('set THE_KEY');
    expect(existsSync(db)).toBe(false);
  });

  it('with --live lets no second paying process at the same database, and frees it on close', async () => {
    const db = join(dir, 'shared.db');
    const deps = { createPort: () => new StepLlm(), modelProblem: async () => null };
    const first = await startPlay({ port: 0, db, live: true }, deps, recordings);
    const createPort = vi.fn(never);
    await expect(startPlay({ port: 0, db, live: true }, { ...deps, createPort }, recordings)).rejects.toThrow(/already in use.*--db/);
    expect(createPort).not.toHaveBeenCalled();
    // Looking costs nothing, so it needs no lock.
    await (await startPlay({ port: 0, db, live: false }, { createPort: never, modelProblem: never }, recordings)).close();
    expect(existsSync(`${db}.lock`)).toBe(true);
    await expect(startPlay({ port: Number(new URL(first.url).port), db: join(dir, 'other.db'), live: true }, deps, recordings)).rejects.toThrow(/Port/);
    expect(existsSync(join(dir, 'other.db.lock'))).toBe(false);
    await first.close();
    expect(existsSync(`${db}.lock`)).toBe(false);
    await (await startPlay({ port: 0, db, live: true }, deps, recordings)).close();
  });

  it('names a free port when the wanted one is taken', async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
    const { port } = taken.address() as AddressInfo;
    const error = await startPlay({ port, db: join(dir, 'none.db'), live: false }, { createPort: never, modelProblem: never }).catch((e: Error) => e);
    taken.close();
    const free = Number(/^Port \d+ is already in use\. Try --port (\d+)\.$/.exec((error as Error).message)?.[1]);
    expect(free).toBeGreaterThan(port);
    await expect(startPlay({ port: 70_000, db: 'x', live: false }, { createPort: never, modelProblem: never })).rejects.toThrow(/--port/);
  });
});

describe('modelProblem', () => {
  it('names an unknown model and the variable a key is missing from', async () => {
    expect(await modelProblem('zai/nope')).toBe('There is no model called zai/nope.');
    vi.stubEnv('ZAI_API_KEY', '');
    expect(await modelProblem()).toMatch(/^zai\/\S+ needs a key: set ZAI_API_KEY in the environment\.$/);
    vi.stubEnv('ZAI_API_KEY', 'not a real key');
    expect(await modelProblem()).toBeNull();
    vi.unstubAllEnvs();
  });
});

describe('the model of the words to the loser', () => {
  it('is Opus, unless one model is to do everything', () => {
    expect(lastWordConfig().model).toMatchObject({ judge: 'zai/glm-5.4', advice: ADVICE_MODEL });
    expect(lastWordConfig('zai/m').model).toEqual({ debater_a: 'zai/m', debater_b: 'zai/m', judge: 'zai/m', moderator: 'zai/m' });
  });

  it('is missed aloud, and only when it is wanted', async () => {
    expect(await adviceNotice(async () => 'No sign-in.')).toBe('NOTE: No sign-in. Until then zai/glm-5.4 writes the words to the loser.');
    expect(await adviceNotice(async () => null)).toBeNull();
    expect(await adviceNotice(never, 'zai/m')).toBeNull();
  });
});

describe('the commands', () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: ROOT, encoding: 'utf-8', env });

  it('play serves, says where, and stops cleanly on Ctrl-C', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'play', '--port', '0', '--no-open', '--db', join(dir, 'none.db')], { cwd: ROOT, env });
    const line = await new Promise<string>((resolve) => child.stdout.setEncoding('utf-8').once('data', resolve));
    expect(line).toMatch(/^Last Word: http:\/\/127\.0\.0\.1:\d+\/ \(live writing is off; Ctrl-C stops\)\n$/);
    expect((await send(/http:\S+/.exec(line)![0], 'GET', '/api/library')).json.live).toBe(false);
    child.kill('SIGINT');
    expect(await new Promise((r) => child.once('exit', r))).toBe(0);
  });

  it('play --live and record name the missing key and leave nothing behind', () => {
    const db = join(dir, 'cli.db');
    const file = 'docs/renaissance/content/dilemmas.json';
    for (const args of [['play', '--live', '--no-open', '--port', '0'], ['record', file, '--out', join(dir, 'out')]]) {
      const r = cli(...args, '--db', db);
      expect([r.status, r.stdout]).toEqual([1, '']);
      expect(r.stderr).toMatch(/needs a key: set ZAI_API_KEY/);
    }
    expect(existsSync(db)).toBe(false);
  });

  it('record, resume and rejudge stop at a database somebody else is paying in', async () => {
    const db = join(dir, 'busy.db');
    writeFileSync(`${db}.lock`, String(process.pid));
    // None of these could reach a model even without the lock: they name nothing that exists.
    const all = [['record', 'docs/renaissance/content/dilemmas.json', '--only', 'nothing'], ['resume', 'nobody'], ['rejudge', 'nobody']];
    await Promise.all(all.map(async (args) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args, '--db', db], { cwd: ROOT, env: { ...env, ZAI_API_KEY: 'not a real key' } });
      let stderr = '';
      child.stderr.setEncoding('utf-8').on('data', (c: string) => { stderr += c; });
      expect(await new Promise((r) => child.once('close', r))).toBe(1);
      expect(stderr).toMatch(/already in use .*--db/);
    }));
    expect(existsSync(db)).toBe(false);
    expect(existsSync(`${db}.lock`)).toBe(true);
  });

  it('record says in its help that it spends money', () => {
    expect(cli('record', '--help').stdout).toMatch(/spends money/);
  });
});
