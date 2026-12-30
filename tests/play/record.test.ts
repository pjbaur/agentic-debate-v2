import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LlmPort } from '@/llm/port.js';
import { loadRecordings } from '@/play/recordings.js';
import { loadDilemmas, recordDilemmas } from '@/play/record.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { DRAFT, FLOOR, StepLlm } from '../format/_helpers.js';
import { A, B, eventCount, MOTION } from './_helpers.js';

const NOVEL = { id: 'novel', motion: MOTION, a: A, b: B };
const PHONE = { id: 'phone', motion: 'Check their phone.', a: { ...A, slug: 'curie' }, b: B };
const CALLS = 3 + 15 + 4 * 16;

const root = mkdtempSync(join(tmpdir(), 'record-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let store: SqliteStore, outDir: string, lines: string[];
beforeEach(() => { store = openStore(':memory:'); outDir = join(mkdtempSync(join(root, 'run-')), 'out'); lines = []; });
afterEach(() => store.close());
const record = (port: LlmPort, over: Partial<Parameters<typeof recordDilemmas>[0]> = {}) =>
  recordDilemmas({ dilemmas: [NOVEL], outDir, store, port, log: (l) => lines.push(l), ...over });

describe('debate record', () => {
  it('reads the shipped dilemmas', () => {
    const file = fileURLToPath(new URL('../../docs/renaissance/content/dilemmas.json', import.meta.url));
    expect(loadDilemmas(file).map((d) => d.id)).toEqual(['novel', 'phone', 'slice', 'matchmaker', 'parents', 'memory', 'mammoth', 'recline', 'publish']);
    const bad = join(root, 'bad.json');
    writeFileSync(bad, JSON.stringify({ dilemmas: [{ ...NOVEL, id: '../up' }] }));
    expect(() => loadDilemmas(bad)).toThrow(/dilemmas\/0\/id/);
  });

  it('records a dilemma without a question and with each of the four, in one file the library takes', async () => {
    const port = new StepLlm();
    expect(await record(port, { dilemmas: [PHONE, NOVEL], only: ['novel'] })).toBe(true);
    expect(readdirSync(outDir)).toEqual(['02-novel.json']);
    const streams = loadRecordings(outDir, (m) => { throw new Error(m); });
    expect(streams).toHaveLength(5);
    const cases = streams.slice(1).map((s) => (s.find((e) => e.event_type === 'challenge_raised')!.payload as { text: string }).text);
    expect(cases).toEqual([...FLOOR.a.cases, ...FLOOR.b.cases]);
    expect(port.calls).toHaveLength(CALLS);
    expect(lines).toHaveLength(5);
    expect(lines).toContainEqual(expect.stringMatching(/^novel, no question: no stance, winner Socrates, \d+ s, 18 calls$/));
    expect(lines).toContainEqual(expect.stringMatching(/^novel, question b2: narrow, winner Socrates, \d+ s, 16 calls$/));
  });

  it('replaces a link at the name of a recording, and leaves alone what it points to', async () => {
    const victim = join(outDir, '..', 'victim.db');
    writeFileSync(victim, 'precious');
    mkdirSync(outDir);
    symlinkSync(victim, join(outDir, '01-novel.json'));
    expect(await record(new StepLlm())).toBe(true);
    expect(readFileSync(victim, 'utf-8')).toBe('precious');
    expect(lstatSync(join(outDir, '01-novel.json')).isFile()).toBe(true);
    expect(readdirSync(outDir)).toEqual(['01-novel.json']);
  });

  it('says when the words to the loser came from another model than planned', async () => {
    const port = new StepLlm({ draft: (req) => { if (req.model.startsWith('anthropic/')) throw new Error('no credit'); return JSON.stringify(DRAFT); } });
    expect(await record(port)).toBe(true);
    expect(lines).toHaveLength(5);
    expect(lines.every((l) => l.endsWith('calls, words to the loser by zai/glm-5.4, because: no credit'))).toBe(true);
    expect(readFileSync(join(outDir, '01-novel.json'), 'utf-8')).not.toContain('no credit');
  });

  it('asks for nothing twice', async () => {
    await record(new StepLlm());
    const before = readFileSync(join(outDir, '01-novel.json'), 'utf-8');
    const idle = new StepLlm();
    expect(await record(idle)).toBe(true);
    expect(idle.calls).toEqual([]);
    expect(readFileSync(join(outDir, '01-novel.json'), 'utf-8')).toBe(before);
    expect(lines.slice(5).every((l) => l.endsWith(': already finished'))).toBe(true);
  });

  it('goes on after one failure, says so, and a rerun finishes only what is missing', async () => {
    const broken = new StepLlm({ 'a:HELD TO IT': (req) => { if (req.prompt.includes('FLOOR-A1')) throw new Error('rate limit'); return 'STAND\nYes.'; } });
    expect(await record(broken)).toBe(false);
    expect(lines).toContainEqual('novel, question a1: NOT finished: rate limit');
    expect(loadRecordings(outDir)).toHaveLength(4);
    const again = new StepLlm();
    expect(await record(again)).toBe(true);
    expect(again.calls).toHaveLength(16);
    expect(loadRecordings(outDir)).toHaveLength(5);
    expect(store.listDebates()).toHaveLength(5);
  });

  it('continues openings that broke off instead of starting over', async () => {
    const broken = new StepLlm({ 'b:OPENING': () => { throw new Error('gone'); } });
    expect(await record(broken)).toBe(false);
    expect(lines).toEqual(['novel: stopped before the floor: gone']);
    expect(existsSync(outDir)).toBe(false);
    const again = new StepLlm();
    expect(await record(again)).toBe(true);
    expect(again.steps[0]).toBe('b:OPENING');
    expect(store.listDebates()).toHaveLength(5);
  });

  it('starts afresh when the floor had nothing to ask, and with another model', async () => {
    expect(await record(new StepLlm({ floor: 'no idea' }))).toBe(false);
    expect(await record(new StepLlm())).toBe(true);
    expect(store.listDebates()).toHaveLength(6);
    expect(await record(new StepLlm(), { model: 'openai/gpt-x' })).toBe(true);
    expect(store.listDebates()).toHaveLength(11);
  });

  it('asks only the judge again when the verdict was unusable', async () => {
    expect(await record(new StepLlm({ judge: 'I cannot say' }))).toBe(false);
    expect(existsSync(outDir)).toBe(false);
    const again = new StepLlm();
    expect(await record(again)).toBe(true);
    expect(new Set(again.steps)).toEqual(new Set(['judge', 'draft', 'choose', 'pick']));
  });

  it('puts a case that is there twice, but for capitals and spacing, only once', async () => {
    const [first] = FLOOR.a.cases;
    const port = new StepLlm({ floor: JSON.stringify({ ...FLOOR, a: { ...FLOOR.a, cases: [first, first!.toUpperCase().replace(' ', '  ')] } }) });
    expect(await record(port)).toBe(true);
    expect(port.calls).toHaveLength(CALLS - 16);
    expect(loadRecordings(outDir)).toHaveLength(4);
    const idle = new StepLlm();
    expect(await record(idle)).toBe(true);
    expect(idle.calls).toEqual([]);
  });

  it('exports no raw error, and keeps it in the database', async () => {
    const secret = 'rate limit for account 4711';
    const broken = new StepLlm({ 'b:HIT BACK': () => { throw new Error(secret); } });
    expect(await record(broken)).toBe(false);
    await record(new StepLlm({ judge: 'account 4711 says no' }));
    expect(await record(new StepLlm())).toBe(true);
    const text = readFileSync(join(outDir, '01-novel.json'), 'utf-8');
    expect(text).toContain('debate_failed');
    expect(text).toContain('judge_evaluation_failed');
    expect(text).not.toMatch(/4711|account|uncaught/);
    expect(loadRecordings(outDir, (m) => { throw new Error(m); })).toHaveLength(5);
    expect(JSON.stringify(store.listDebates().map((d) => store.readStream(d.id)))).toContain(secret);
  });

  it('makes at most two calls at once', async () => {
    let now = 0, most = 0;
    const inner = new StepLlm();
    const port: LlmPort = {
      complete: async (req, signal) => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); const reply = await inner.complete(req, signal); now--; return reply; },
      stream: (req, signal) => inner.stream(req, signal),
    };
    await record(port);
    expect(most).toBe(2);
  });

  it('refuses an unknown id before it does anything', async () => {
    await expect(record(new StepLlm(), { only: ['novel', 'nvoel'] })).rejects.toThrow('no dilemma called nvoel');
    expect(eventCount(store)).toBe(0);
  });
});
