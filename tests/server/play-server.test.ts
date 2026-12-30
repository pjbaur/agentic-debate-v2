import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { LlmPort } from '@/llm/port.js';
import { loadPlayPage } from '@/play/play.js';
import { servePlay, type PlayServer } from '@/server/play-server.js';
import { openStore, type SqliteStore, type StoredEvent } from '@/store/sqlite.js';
import type { DebateStartedPayload } from '@/events/types.js';
import { lastWordConfig } from '@/play/start.js';
import { buildPersonaDigest } from '@/memory/digest.js';
import { runDebate } from '@/protocol/engine.js';
import { rollup } from '@/protocol/stats.js';
import { CASE, FLOOR, forkAtFloor, params, RULE_B, StepLlm, storeWith } from '../format/_helpers.js';
import { recording, send, until } from '../play/_helpers.js';

const HTML = '<style>p{}</style><p style="color:red">hi</p><script>\nlet x = 1;\n</script>';
const NEW = { motion: 'You should always tell the truth.', a: { slug: 'socrates', label: 'Always' }, b: { slug: 'curie', label: 'Not always' } };
const OTHER = FLOOR.b.cases[1]!;
const recorded = await recording();

let server: PlayServer | null = null;
let store: SqliteStore | null = null;
afterEach(async () => { await server?.close(); server = store = null; vi.restoreAllMocks(); });

async function start(port: LlmPort | null, opts: { store?: SqliteStore | null; recordings?: StoredEvent[][] } = {}): Promise<string> {
  store = opts.store === undefined ? (port ? openStore(':memory:') : null) : opts.store;
  server = await servePlay({ port: 0, html: HTML, recordings: opts.recordings ?? recorded, store, ...(port ? { live: { port, model: 'zai/m' } } : {}) });
  return server.url;
}
const get = (path: string, headers = {}) => send(server!.url, 'GET', path, undefined, headers);
const post = (path: string, body: unknown = {}, headers = {}) => send(server!.url, 'POST', path, body, headers);
const debate = async (id: string) => (await get(`/api/debates/${id}`)).json;
const reaches = (id: string, status: string) => until(async () => { const d = await debate(id); return d.status === status && d; });
/** A model that never answers, until the server stops waiting. */
const silent = (step: string, port = new StepLlm({ [step]: () => new Promise<string>(() => {}) })) => port;

describe('the play server, recordings only', () => {
  it('serves the page under a policy that allows its own script and style and nothing else', async () => {
    await start(null);
    const page = await get('/');
    expect(page.body).toBe(HTML);
    const csp = String(page.headers['content-security-policy']);
    const hash = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
    expect(csp).toContain(`script-src ${hash('\nlet x = 1;\n')};`);
    expect(csp).toContain(`style-src ${hash('p{}')};`);
    expect(csp).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    expect(csp.replace("style-src-attr 'unsafe-inline'", '')).not.toContain('unsafe');
    expect(page.headers['x-content-type-options']).toBe('nosniff');
  });

  it('ships a page the policy fits: one script, one style, no inline handlers, nothing from elsewhere', () => {
    const html = loadPlayPage();
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<style/g)).toHaveLength(1);
    expect(html).not.toMatch(/<[^>]+\son\w+=|javascript:|<(script|link|img)[^>]+(src|href)="(?!data:)/);
  });

  it('lists and shows the recorded debates', async () => {
    await start(null);
    const library = await get('/api/library');
    expect(library.headers['cache-control']).toBe('no-store');
    expect(library.json).toMatchObject({ live: false, items: [{ id: 'rec', recorded: true, status: 'completed', timelines: [{ id: 'rec', challenge: null }, { id: 'rec-b1', stance: 'narrow', winner: 'a' }] }] });
    expect(await debate('rec-b1')).toMatchObject({ id: 'rec-b1', parentId: 'rec', recorded: true, challenge: { who: 'b', text: CASE } });
    expect((await get('/api/debates/nobody')).status).toBe(404);
    expect((await get('/elsewhere')).status).toBe(404);
  });

  it('answers 403 where a model would be needed, and no more than that', async () => {
    await start(null);
    for (const [path, body] of [['/api/debates', NEW], ['/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: OTHER }]] as const) {
      const r = await post(path, body);
      expect([r.status, r.json.error]).toEqual([403, expect.stringMatching(/--live/)]);
    }
    expect((await post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: ` ${CASE} ` })).json).toEqual({ id: 'rec-b1' });
    expect(await post('/api/debates/rec/pass')).toMatchObject({ status: 200, json: {} });
  });

  it('shows stored debates too, but moves none of them', async () => {
    const own = openStore(':memory:');
    await forkAtFloor(own);
    await start(null, { store: own });
    expect((await get('/api/library')).json.items.map((i: { id: string }) => i.id)).toEqual(['rec', 'root']);
    expect((await debate('root')).status).toBe('awaiting_move');
    expect((await debate('fork')).status).toBe('running');
    expect((await post('/api/debates/root/pass')).status).toBe(403);
    expect((await post('/api/debates/root/challenge', { who: 'b', turnSeq: 4, text: CASE })).json).toEqual({ id: 'fork' });
    expect(own.readStream('fork')).toHaveLength(7);
  });
});

describe('the play server guards the money', () => {
  it.each<[string, Record<string, string | undefined>, number]>([
    ['another host name', { host: 'evil.example' }, 403],
    ['the right name with another port', { host: 'localhost:1' }, 403],
    ['a request from another site', { origin: 'https://evil.example' }, 403],
    ['a request from another local server', { origin: 'http://127.0.0.1:1' }, 403],
    ['a sandboxed page', { origin: 'null' }, 403],
    ['no origin', { origin: undefined }, 403],
    ['a form', { 'content-type': 'application/x-www-form-urlencoded' }, 415],
    ['plain text', { 'content-type': 'text/plain' }, 415],
    ['no content type', { 'content-type': undefined }, 415],
  ])('refuses %s', async (_name, headers, status) => {
    const port = new StepLlm();
    await start(port);
    const r = await post('/api/debates', NEW, headers);
    expect([r.status, typeof r.json.error]).toEqual([status, 'string']);
    expect(port.calls).toEqual([]);
    expect(store!.listDebates()).toEqual([]);
  });

  it('checks the host of a GET as well, and takes localhost', async () => {
    await start(null);
    const at = new URL(server!.url).port;
    expect((await get('/api/library', { host: `evil.example:${at}` })).status).toBe(403);
    expect((await get('/api/library', { host: `localhost:${at}` })).status).toBe(200);
  });

  it.each<[string, unknown, RegExp, number]>([
    ['broken JSON', '{', /could not be read/, 400],
    ['a body over 4 KB', { ...NEW, motion: 'x'.repeat(5000) }, /too long/, 413],
    ['a short motion', { ...NEW, motion: ' a  b ' }, /5 to 200/, 400],
    ['a long motion', { ...NEW, motion: 'x'.repeat(201) }, /5 to 200/, 400],
    ['an empty label', { ...NEW, a: { slug: 'curie', label: '  ' } }, /40 characters/, 400],
    ['a long label', { ...NEW, b: { slug: 'curie', label: 'x'.repeat(41) } }, /40 characters/, 400],
    ['an unknown person', { ...NEW, a: { slug: '../../etc/passwd', label: 'x' } }, /from the list/, 400],
    ['one person twice', { ...NEW, a: { slug: 'curie', label: 'x' } }, /two different/, 400],
    ['an unknown key', { ...NEW, model: 'dear/model' }, /not one this server knows/, 400],
    ['an array', [], /not one this server knows/, 400],
  ])('refuses %s with a plain sentence', async (_name, body, why, status) => {
    const port = new StepLlm();
    await start(port);
    const r = await post('/api/debates', body);
    expect([r.status, r.json]).toEqual([status, { error: expect.stringMatching(why) }]);
    expect(port.calls).toEqual([]);
  });

  it('refuses a challenge without a case, a sentence or the right debate', async () => {
    const port = new StepLlm();
    await start(port);
    const ask = async (id: string, body: unknown) => (await post(`/api/debates/${id}/challenge`, body)).status;
    expect(await ask('rec', { who: 'b', turnSeq: 4, text: ' ' })).toBe(400);
    expect(await ask('rec', { who: 'b', turnSeq: 4, text: 'x'.repeat(201) })).toBe(400);
    expect(await ask('rec', { who: 'c', turnSeq: 4, text: 'x' })).toBe(400);
    expect(await ask('rec', { who: 'b', turnSeq: 3, text: 'x' })).toBe(409);
    expect(await ask('rec-b1', { who: 'b', turnSeq: 4, text: 'x' })).toBe(409);
    expect(await ask('nobody', { who: 'b', turnSeq: 4, text: 'x' })).toBe(404);
    expect(port.calls).toEqual([]);
  });

  it('says nothing about its insides when something breaks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await start(null, { store: openStore(':memory:') });
    store!.close();
    const r = await get('/api/library');
    expect([r.status, r.json]).toEqual([500, { error: 'Something went wrong here. The terminal says what.' }]);
    store = openStore(':memory:');
  });
});

describe('the play server, live', () => {
  it('writes a new debate up to the floor, and to the end after a pass', async () => {
    const port = new StepLlm();
    await start(port);
    const { id } = (await post('/api/debates', NEW)).json;
    const waiting = await reaches(id, 'awaiting_move');
    expect(waiting).toMatchObject({ motion: NEW.motion, recorded: false, cast: { a: { slug: 'socrates', label: 'Always', writtenBy: 'zai/m' }, b: { slug: 'curie' } } });
    expect(port.steps).toEqual(['a:OPENING', 'b:OPENING', 'floor']);
    // Picking up is not passing: sent again after the floor has come, it costs nothing.
    expect(await post(`/api/debates/${id}/pass`, { pickup: true })).toMatchObject({ status: 200, json: {} });
    expect((await debate(id)).status).toBe('awaiting_move');
    // Looking costs nothing.
    await get('/api/library'); await debate(id);
    expect(port.calls).toHaveLength(3);
    expect((await get('/api/library')).json).toMatchObject({ live: true, items: [{ id: 'rec' }, { id, recorded: false }] });
    await Promise.all([post(`/api/debates/${id}/pass`), post(`/api/debates/${id}/pass`)]);
    expect((await reaches(id, 'completed')).verdict.winner).toBe('a');
    expect(port.calls).toHaveLength(18);
    expect(await post(`/api/debates/${id}/pass`)).toMatchObject({ status: 200, json: {} });
  });

  it('refuses a pass before the openings are over', async () => {
    await start(silent('b:OPENING'));
    const { id } = (await post('/api/debates', NEW)).json;
    expect(await post(`/api/debates/${id}/pass`)).toMatchObject({ status: 409 });
  });

  it('answers a new case to a recorded debate in a fork of an imported copy', async () => {
    const port = new StepLlm();
    await start(port);
    const ask = () => post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: OTHER });
    const [first, second] = await Promise.all([ask(), ask()]);
    const { id } = first.json;
    expect(second.json).toEqual({ id });
    const done = await reaches(id, 'completed');
    expect(done).toMatchObject({ parentId: 'rec', recorded: false, challenge: { who: 'b', quote: RULE_B, text: OTHER } });
    expect(port.steps.filter((s) => s === 'b:HELD TO IT')).toHaveLength(1);
    expect((await ask()).json).toEqual({ id });
    // One item, with the recorded and the new answers together.
    const { items } = (await get('/api/library')).json;
    expect(items.map((i: { id: string; timelines: { id: string }[] }) => [i.id, i.timelines.map((t) => t.id)])).toEqual([['rec', ['rec', 'rec-b1', id]]]);
    expect(store!.listDebates().map((d) => d.id).sort()).toEqual(['rec', id].sort());
    // Nobody ran the recorded debate here.
    expect(rollup(store!).debates).toBe(0);
    expect(buildPersonaDigest(store!, 'socrates')).toBeNull();
  });

  it('runs a challenge to a recording with its own models and limits, and says who wrote what', async () => {
    const strange = structuredClone(recorded);
    for (const s of strange) {
      const { config } = s[0]!.payload as DebateStartedPayload;
      Object.assign(config, { max_retries_per_turn: 9, turn_timeout_ms: 1, max_turn_length: 99_999 });
      config.model = { debater_a: 'dear/x', debater_b: 'dear/x', judge: 'dear/x', moderator: 'dear/x' };
    }
    const port = new StepLlm();
    await start(port, { recordings: strange });
    const { id } = (await post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: OTHER })).json;
    const done = await reaches(id, 'completed');
    expect(new Set(port.calls.map((c) => c.model))).toEqual(new Set(['zai/m']));
    const own = store!.readStream(id)[0]!.payload as DebateStartedPayload;
    expect(own.config).toEqual(lastWordConfig('zai/m'));
    expect(done.cast.b.writtenBy).toBe('x and m');
    expect(store!.readStream('rec').map((e) => e.payload)).toEqual(strange[0]!.map((e, i) => (i === 0 ? { ...(e.payload as object), imported: true } : e.payload)));
    expect((await debate('rec')).cast.b.writtenBy).toBe('dear/x');
  });

  it('runs a pass with its own models and limits too', async () => {
    const own = openStore(':memory:');
    await runDebate(params(own, new StepLlm(), { stopAtFloor: true }));
    const before = own.readStream('root');
    const port = new StepLlm();
    await start(port, { store: own });
    await post('/api/debates/root/pass');
    const done = await reaches('root', 'completed');
    expect(new Set(port.calls.map((c) => c.model))).toEqual(new Set(['zai/m']));
    expect(own.readStream('root').slice(0, before.length)).toEqual(before);
    expect(done.cast.a.writtenBy).toBe('glm-5.4 and m');
  });

  it('starts one debate for one requestId, however often it is sent', async () => {
    const port = new StepLlm();
    await start(port);
    const requestId = 'a1b2c3d4-0000';
    const [first, second] = await Promise.all([post('/api/debates', { ...NEW, requestId }), post('/api/debates', { ...NEW, requestId })]);
    expect(first.json.id).toEqual(expect.any(String));
    expect(second.json).toEqual(first.json);
    await reaches(first.json.id, 'awaiting_move');
    expect((await post('/api/debates', { ...NEW, requestId })).json).toEqual(first.json);
    expect(port.calls).toHaveLength(3);
    expect(store!.listDebates()).toHaveLength(1);
    expect((await post('/api/debates', { ...NEW, requestId: 'another-one' })).json.id).not.toBe(first.json.id);
    expect((await post('/api/debates', NEW)).json.id).not.toBe(first.json.id);
  });

  it.each(['short', 'x'.repeat(65), 'has space', 'under_score', 7, null])('refuses the requestId %j', async (requestId) => {
    const port = new StepLlm();
    await start(port);
    expect((await post('/api/debates', { ...NEW, requestId })).status).toBe(400);
    expect(port.calls).toEqual([]);
  });

  it('takes a case that differs only in capitals and spacing for the one already answered', async () => {
    const port = new StepLlm();
    await start(port);
    expect((await post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: CASE.toUpperCase() })).json).toEqual({ id: 'rec-b1' });
    expect(port.calls).toEqual([]);
  });

  it('makes no call for a case that has its answer', async () => {
    const port = new StepLlm();
    await start(port);
    expect((await post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: CASE })).json).toEqual({ id: 'rec-b1' });
    expect(port.calls).toEqual([]);
    expect(store!.listDebates()).toEqual([]);
  });

  it('leaves unfinished debates alone until somebody asks, then continues them', async () => {
    const own = openStore(':memory:');
    await forkAtFloor(own);
    const port = new StepLlm();
    await start(port, { store: own });
    expect(await debate('fork')).toMatchObject({ status: 'failed', failure: expect.stringMatching(/interrupted/) });
    expect(await debate('root')).toMatchObject({ status: 'awaiting_move', failure: null });
    expect(port.calls).toEqual([]);
    expect((await post('/api/debates/root/challenge', { who: 'b', turnSeq: 4, text: CASE })).json).toEqual({ id: 'fork' });
    await reaches('fork', 'completed');
    await post('/api/debates/root/pass');
    await reaches('root', 'completed');
    expect(port.steps.filter((s) => s.endsWith('OPENING'))).toEqual([]);
  });

  it('continues a debate that was cut off in its openings, and still stops at the floor', async () => {
    const full = openStore(':memory:');
    await forkAtFloor(full);
    const port = new StepLlm();
    await start(port, { store: storeWith(full.readStream('root').slice(0, 3)) });
    full.close();
    await post('/api/debates/root/pass');
    await reaches('root', 'awaiting_move');
    expect(port.steps).toEqual(['b:OPENING', 'floor']);
  });

  it('continues a failed debate on the next ask', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    await start(new StepLlm({ 'b:HELD TO IT': () => { if (broken) throw new Error('secret provider detail'); return 'STAND\nI would.'; } }));
    const ask = () => post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text: OTHER });
    const { id } = (await ask()).json;
    const failed = await reaches(id, 'failed');
    expect(failed.failure).not.toContain('secret');
    broken = false;
    expect((await ask()).json).toEqual({ id });
    await reaches(id, 'completed');
  });

  it('keeps to two calls at once over all debates', async () => {
    let now = 0, most = 0;
    const slow = async (text: string) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return text; };
    await start(new StepLlm({ 'b:HELD TO IT': () => slow('STAND\nYes.'), 'a:THE QUESTION': () => slow('A asks') }));
    const ids = await Promise.all(['one?', 'two?', 'three?', 'four?', 'five?'].map(async (text) => (await post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text })).json.id));
    for (const id of ids) await reaches(id, 'completed');
    expect(most).toBe(2);
  });

  it('stops without a trace: calls are cut, nothing is recorded, nothing new starts', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const port = silent('b:HELD TO IT');
    await start(port);
    for (const text of ['one?', 'two?', 'three?']) await post('/api/debates/rec/challenge', { who: 'b', turnSeq: 4, text });
    await until(() => port.calls.length === 2);
    const states: (string | null)[] = [];
    const close = store!.close.bind(store!);
    store!.close = () => { states.push(...store!.listDebates().filter((d) => d.id !== 'rec').map((d) => `${d.state} ${store!.readStream(d.id).at(-1)!.event_type}`)); close(); };
    await server!.close();
    server = null;
    expect(states).toEqual(Array(3).fill('running challenge_raised'));
    expect(port.signals.every((s) => s!.aborted)).toBe(true);
    expect(port.calls).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
  });
});
