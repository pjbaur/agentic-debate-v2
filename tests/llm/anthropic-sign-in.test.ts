import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PiLlm } from '@/llm/pi.js';

const TOKEN = 'not-a-real-token';
const OPUS = 'anthropic/claude-opus-5-5';
let dir: string;

/** What `ant auth login` leaves behind. */
function signedIn(expiresInSeconds = 3600): void {
  for (const d of ['configs', 'credentials']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'configs', 'default.json'), JSON.stringify({
    version: '1.0', organization_id: 'org', workspace_id: 'space', authentication: { type: 'user_oauth', client_id: 'client' },
  }));
  writeFileSync(join(dir, 'credentials', 'default.json'), JSON.stringify({
    version: '1.0', type: 'oauth_token', access_token: TOKEN, expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
  }), { mode: 0o600 });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sign-in-'));
  for (const name of Object.keys(process.env).filter((n) => n.startsWith('ANTHROPIC_'))) vi.stubEnv(name, undefined);
  vi.stubEnv('ANTHROPIC_CONFIG_DIR', dir);
  vi.stubGlobal('fetch', () => { throw new Error('no network in tests'); });
  vi.resetModules(); // the sign-in found last is remembered
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });

describe('the Anthropic sign-in', () => {
  const load = () => import('@/llm/pi.js');
  const reply = { content: [{ type: 'text', text: 'ok' }], stopReason: 'stop', usage: { input: 1, output: 1, cost: { total: 0 } } };
  const optionsOf = async (model: string, Llm: typeof PiLlm) => {
    let options: Record<string, unknown> = {};
    const completeFn = (async (_m: unknown, _c: unknown, o: Record<string, unknown>) => { options = o; return reply; }) as never;
    await new Llm({ completeFn, streamFn: (() => {}) as never, modelResolver: (() => ({})) as never }).complete({ role: 'judge', model, system: '', prompt: '' });
    return options;
  };

  it('goes with a call to Anthropic, never as an API key, and with no other call', async () => {
    signedIn();
    const { modelProblem, PiLlm } = await load();
    expect(await modelProblem(OPUS)).toBeNull();
    const options = await optionsOf(OPUS, PiLlm);
    expect(options).toMatchObject({ env: { ANTHROPIC_AUTH_TOKEN: TOKEN }, headers: { 'anthropic-workspace-id': 'space' } });
    expect(options).not.toHaveProperty('apiKey');
    expect(JSON.stringify(await optionsOf('zai/glm-5.4', PiLlm))).not.toContain(TOKEN);
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('gives way to a key in the environment', async () => {
    signedIn();
    vi.stubEnv('ANTHROPIC_API_KEY', 'not a real key');
    const { modelProblem, PiLlm } = await load();
    expect(await modelProblem(OPUS)).toBeNull();
    expect(await optionsOf(OPUS, PiLlm)).not.toHaveProperty('env');
  });

  it('is asked for when there is none, and found once it is there', async () => {
    const { modelProblem } = await load();
    expect(await modelProblem(OPUS)).toBe(`${OPUS} needs a sign-in: run \`ant auth login\`, or set ANTHROPIC_API_KEY in the environment.`);
    signedIn();
    expect(await modelProblem(OPUS)).toBeNull();
  });

  it('that has ended says so without quoting the token', async () => {
    signedIn(-10);
    const { modelProblem, PiLlm } = await load();
    const problem = await modelProblem(OPUS);
    expect(problem).toBe(`${OPUS} cannot be called. The Anthropic sign-in could not be used. Sign in again with \`ant auth login\`.`);
    await expect(optionsOf(OPUS, PiLlm)).rejects.toThrow(/^The Anthropic sign-in could not be used/);
    signedIn();
    expect(await modelProblem(OPUS)).toBeNull();
  });
});
