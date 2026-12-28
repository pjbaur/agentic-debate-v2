import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatReplay, runExport, runList, runReplay, runStats } from '@/cli.js';
import { CONFIG_DEFAULTS } from '@/config/defaults.js';
import { validateConfig } from '@/config/validate.js';
import { ProjectionError, projectLibrary, projectPublic } from '@/format/projection.js';
import { buildPersonaDigest } from '@/memory/digest.js';
import { resumeDebate, runDebate } from '@/protocol/engine.js';
import { forkWithChallenge } from '@/protocol/fork.js';
import { rollup } from '@/protocol/stats.js';
import { reconstruct } from '@/replay/reconstruct.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CASE, forkAtFloor, OPENING_B, params, RULE_B, StepLlm, VERDICT } from './_helpers.js';

describe('projectPublic', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());
  const view = (id: string) => projectPublic(store.readStream(id));

  it('shows a waiting debate with its floor', async () => {
    await runDebate(params(store, new StepLlm(), { stopAtFloor: true }));
    const v = view('root');
    expect(v).toMatchObject({ id: 'root', parentId: null, recorded: false, status: 'awaiting_move', failure: null, challenge: null, finals: null, verdict: null });
    expect(v.motion).toBe('If the novel is bad, tell them.');
    expect(v.cast.b).toEqual({ slug: 'nietzsche', name: 'Nietzsche', label: 'Let them dream', writtenBy: CONFIG_DEFAULTS.model.debater_b });
    expect(v.turns.map((t) => [t.seq, t.who, t.beat])).toEqual([[3, 'a', 'opening'], [4, 'b', 'opening']]);
    expect(v.floor[1]).toEqual({ who: 'b', turnSeq: 4, quote: RULE_B, cases: [CASE, expect.any(String)] });
    expect(v.turns[1]!.text).toContain(v.floor[1]!.quote);
  });

  it('shows a finished fork: challenge, stance, beats, both lines, verdict', async () => {
    await forkAtFloor(store);
    await resumeDebate({ store, port: new StepLlm(), debateId: 'fork' });
    const v = view('fork');
    expect(v).toMatchObject({ parentId: 'root', status: 'completed', floor: [], challenge: { who: 'b', turnSeq: 4, quote: RULE_B, text: CASE } });
    expect(v.turns.map((t) => t.beat)).toEqual(['opening', 'opening', 'held', 'question', 'answer', 'press', 'hit_back', 'last_word', 'last_word']);
    expect(v.turns[2]).toMatchObject({ who: 'b', stance: 'narrow' });
    expect(v.finals).toEqual({ a: 'SEALED-A one two three four', b: 'SEALED-B one two three four' });
    expect(v.verdict).toMatchObject({ winner: 'a', scores: { a: { clash: 5, impact: 4, integrity: 4 }, b: { clash: 4, impact: 4, integrity: 3 } } });
    expect(v.turns.find((t) => t.seq === v.verdict!.turningPoint!.turnSeq)!.text).toContain(v.verdict!.turningPoint!.quote);
  });

  it('never carries prompts, cards, instructions, usage, rejections or error texts', async () => {
    await expect(runDebate(params(store, new StepLlm({ 'a:OPENING': ['', 'Hello.'], judge: () => { throw new Error('SECRET-URL'); } })))).rejects.toThrow();
    const v = view('root');
    expect(v.status).toBe('failed');
    expect(v.failure).toMatch(/call to a model failed/);
    for (const secret of ['SECRET-URL', 'CARD-', 'PRIVATE-', 'LONG PERSONA', 'You decide who won', 'usage', 'tokens', 'reject', 'empty_output']) {
      expect(JSON.stringify(v)).not.toContain(secret);
    }
  });

  it('keeps the first sealed line sealed until the second exists', async () => {
    await expect(runDebate(params(store, new StepLlm({ 'b:FIVE WORDS': () => { throw new Error('down'); } })))).rejects.toThrow();
    expect(view('root').finals).toBeNull();
    expect(JSON.stringify(view('root'))).not.toContain('SEALED');
  });

  it('breaks a tie by the named winner, and has none without one', async () => {
    const tie = { ...VERDICT, two: VERDICT.one };
    await runDebate(params(store, new StepLlm({ judge: JSON.stringify({ ...tie, winner: 'TWO' }) }), { debateId: 'named' }));
    await runDebate(params(store, new StepLlm({ judge: JSON.stringify({ ...tie, winner: null }) }), { debateId: 'open' }));
    expect(view('named').verdict).toMatchObject({ winner: 'b', toTheLoser: expect.any(String) });
    expect(view('open').verdict).toMatchObject({ winner: null, toTheLoser: null });
  });

  it('says in plain words that there is no verdict, and that a debate was aborted', async () => {
    await runDebate(params(store, new StepLlm({ judge: 'no' })));
    expect(view('root')).toMatchObject({ status: 'completed', verdict: null, failure: expect.stringContaining('no usable verdict') });
    await runDebate(params(store, new StepLlm({ 'a:OPENING': '' }), { debateId: 'gone' }));
    expect(view('gone')).toMatchObject({ status: 'aborted', failure: expect.stringContaining('no usable reply') });
  });

  it('refuses a classic debate', async () => {
    const { format: _omit, ...classic } = params(store, new StepLlm({ 'a:undefined': 'A', 'b:undefined': 'B' }), { config: validateConfig({ max_rounds: 1, judge_enabled: false }) });
    await runDebate(classic);
    expect(() => view('root')).toThrow(ProjectionError);
    expect(projectLibrary([store.readStream('root')])).toEqual([]);
  });
});

describe('forks on the read side', () => {
  let dir: string;
  let path: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'forks-'));
    path = join(dir, 'd.db');
    const store = openStore(path);
    await forkAtFloor(store);
    await resumeDebate({ store, port: new StepLlm(), debateId: 'root' });
    await resumeDebate({ store, port: new StepLlm({ judge: JSON.stringify({ ...VERDICT, one: VERDICT.two, two: VERDICT.one, winner: 'TWO' }) }), debateId: 'fork' });
    forkWithChallenge(store, 'root', { role_key: 'debater_a', turn_seq: 3, quote: 'Say so.', text: 'Even to a child?' }, 'fresh');
    store.close();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const withStore = <T>(fn: (s: SqliteStore) => T): T => {
    const s = openStore(path);
    try { return fn(s); } finally { s.close(); }
  };

  it('groups timelines under their debate, the uninterrupted one first', () => {
    const items = withStore((s) => projectLibrary(s.listDebates().reverse().map((d) => s.readStream(d.id)), true));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'root', recorded: true, status: 'completed', createdAt: expect.stringMatching(/^\d{4}-/) });
    const [first, ...others] = items[0]!.timelines;
    expect(first).toEqual({ id: 'root', challenge: null, stance: null, winner: 'a', judged: true });
    expect(others.find((t) => t.id === 'fork')).toMatchObject({ stance: 'narrow', winner: 'b', challenge: { text: CASE } });
    expect(others.find((t) => t.id === 'fresh')).toMatchObject({ stance: null, winner: null, judged: false, challenge: { who: 'a' } });
  });

  it('counts a debate once in stats and in persona memory', () => {
    withStore((s) => {
      expect(rollup(s)).toMatchObject({ debates: 1, adjudicated: 1, wins: { debater_a: 1, debater_b: 0, draw: 0 }, total_llm_calls: 13 });
      expect(buildPersonaDigest(s, 'nietzsche')!.split('\n').slice(1)).toEqual([expect.stringContaining('lost')]);
    });
    expect(runStats(path)).toContain('1');
  });

  it('replays, lists and exports the new events', () => {
    const text = runReplay(path, 'fork');
    expect(text).toContain(`A reader, to Nietzsche: You said "${RULE_B}" ${CASE}`);
    expect(text).toContain('Nietzsche: I would stop him at the bank.');
    expect(text).toContain('SEALED-B one two three four');
    expect(text).toContain('to the loser:');
    expect(formatReplay(withStore((s) => reconstruct(s.readStream('fresh'))))).toContain('Even to a child?');
    expect(runList(path).split('\n').filter((l) => l.endsWith('(challenge to root)'))).toHaveLength(2);
    const exported = JSON.parse(runExport(path, 'fork')) as { state: string; events: { event_type: string }[] };
    expect(exported.state).toBe('completed');
    expect(exported.events.map((e) => e.event_type)).toEqual(expect.arrayContaining(['debate_forked', 'challenge_raised', 'challenge_answered', 'final_line_recorded']));
    expect(withStore((s) => JSON.stringify(projectPublic(s.readStream('root'))))).toContain(OPENING_B);
  });
});
