import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DebateEvent, FloorPreparedPayload } from '@/events/types.js';
import type { StoredEvent } from '@/store/sqlite.js';
import { openStore } from '@/store/sqlite.js';
import { importStream, loadRecordings, parseRecording } from '@/play/recordings.js';
import { validateEvent } from '@/events/validate.js';
import { FormatSnapshotSchema } from '@/events/schemas/common.js';
import { Value } from '@sinclair/typebox/value';
import { lastWordRun, personaSlugs, stanceFor } from '@/play/start.js';
import { textsOf } from '@/format/lastWord.js';
import { projectPublic } from '@/format/projection.js';
import { buildPersonaDigest } from '@/memory/digest.js';
import { resumeDebate, runDebate } from '@/protocol/engine.js';
import { forkWithChallenge } from '@/protocol/fork.js';
import { prune } from '@/protocol/retention.js';
import { aggregate, rollup } from '@/protocol/stats.js';
import { CASE, NOTE, RULE_B, StepLlm } from '../format/_helpers.js';
import { A, B, eventCount, MOTION, recording } from './_helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'recordings-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const copy = (s: StoredEvent[][]): StoredEvent[][] => structuredClone(s);
const good = await recording();
const renumber = (events: StoredEvent[]): StoredEvent[] => events.map((e, i) => ({ ...e, sequence_number: i + 1 }));
const without = (events: StoredEvent[], type: string): StoredEvent[] => renumber(events.filter((e) => e.event_type !== type));

describe('recordings', () => {
  it('reads the files of a folder in name order, and an absent folder as empty', async () => {
    const d = join(dir, 'ok');
    mkdirSync(d);
    writeFileSync(join(d, '02-b.json'), JSON.stringify({ streams: good }));
    writeFileSync(join(d, '01-a.json'), JSON.stringify({ streams: await recording('first') }));
    writeFileSync(join(d, 'notes.txt'), 'not a recording');
    const warnings: string[] = [];
    expect(loadRecordings(d, (m) => warnings.push(m)).map((s) => s[0]!.debate_id)).toEqual(['first', 'first-b1', 'rec', 'rec-b1']);
    expect(warnings).toEqual([]);
    expect(loadRecordings(join(dir, 'absent'))).toEqual([]);
  });

  it('reports a broken file and keeps the others', () => {
    const d = join(dir, 'broken');
    mkdirSync(d);
    writeFileSync(join(d, '1.json'), '{ not json');
    writeFileSync(join(d, '2.json'), JSON.stringify({ streams: good }));
    writeFileSync(join(d, '3.json'), JSON.stringify({ streams: good }));
    const warnings: string[] = [];
    expect(loadRecordings(d, (m) => warnings.push(m))).toHaveLength(2);
    expect(warnings).toEqual([expect.stringMatching(/^skipped the recording 1\.json: /), 'skipped the recording 3.json: debate rec is already in another file']);
  });

  it.each<[string, (s: StoredEvent[][]) => unknown, RegExp]>([
    ['no streams', () => ({ streams: [] }), /streams/],
    ['an unknown key', (s) => ({ streams: s, extra: 1 }), /extra/],
    ['an invalid payload', (s) => { (s[0]![2]!.payload as { text: string }).text = ''; return { streams: s }; }, /turn_accepted/],
    ['an unknown event', (s) => { s[0]![1]!.event_type = 'nonsense'; return { streams: s }; }, /nonsense/],
    ['a gap', (s) => { s[0]!.splice(3, 1); return { streams: s }; }, /in order/],
    ['an unfinished debate', (s) => { s[0]!.pop(); return { streams: s }; }, /not finished/],
    ['a fork without its debate', (s) => ({ streams: [s[1]!] }), /does not belong/],
    ['the same debate twice', (s) => ({ streams: [s[0]!, s[1]!, s[1]!] }), /twice/],
    ['a debate without speeches', (s) => ({ streams: [without(s[0]!, 'turn_accepted')] }), /speech/],
    ['a debate without its last speech', (s) => { const i = s[0]!.map((e) => e.event_type).lastIndexOf('turn_accepted'); s[0]!.splice(i, 1); return { streams: [renumber(s[0]!)] }; }, /speech/],
    ['a fork without its answer', (s) => ({ streams: [s[0]!, without(s[1]!, 'challenge_answered')] }), /speech/],
    ['a fork without its question', (s) => ({ streams: [s[0]!, without(s[1]!, 'challenge_raised')] }), /question/],
    ['a debate without its last lines', (s) => ({ streams: [without(s[0]!, 'final_line_recorded')] }), /last lines/],
    ['a quote nobody said', (s) => { (s[0]!.find((e) => e.event_type === 'floor_prepared')!.payload as FloorPreparedPayload).options[0]!.turn_seq = 1; return { streams: s }; }, /quote/],
    ['a debate without the format', (s) => { delete (s[0]![0]!.payload as { format?: unknown }).format; return { streams: s }; }, /last_word_v1/],
  ])('refuses %s', (_name, breakIt, why) => {
    expect(() => parseRecording(breakIt(copy(good)))).toThrow(why);
  });

  it('still takes every recording that is shipped', () => {
    const warnings: string[] = [];
    expect(loadRecordings(undefined, (m) => warnings.push(m))).toHaveLength(45);
    expect(warnings).toEqual([]);
  });

  it('imports a stream once, unchanged but for the mark that it is a copy', () => {
    const store = openStore(':memory:');
    importStream(store, good[0]!);
    importStream(store, good[0]!);
    expect(store.readState('rec')).toBe('completed');
    expect(eventCount(store)).toBe(good[0]!.length);
    const [start, ...rest] = good[0]!.map((e) => [e.event_type, e.actor_type, e.payload]);
    expect(store.readStream('rec').map((e) => [e.event_type, e.actor_type, e.payload]))
      .toEqual([[start![0], start![1], { ...(start![2] as object), imported: true }], ...rest]);
    expect(good[0]![0]!.payload).not.toHaveProperty('imported');
    store.close();
  });

  it('is no debate of this operator: stats and persona memory pass over the copy and its forks', async () => {
    const store = openStore(':memory:');
    importStream(store, good[0]!);
    const ask = (parent: string, id: string) => forkWithChallenge(store, parent, { role_key: 'debater_b', turn_seq: 4, quote: RULE_B, text: CASE }, id);
    ask('rec', 'asked');
    await resumeDebate({ store, port: new StepLlm(), debateId: 'asked' });
    expect(rollup(store)).toEqual(aggregate([]));
    expect(buildPersonaDigest(store, A.slug)).toBeNull();

    // The same motion argued here counts, once.
    await runDebate({ ...lastWordRun(MOTION, A, B), store, port: new StepLlm(), debateId: 'own' });
    expect(store.readStream('own')[0]!.payload).not.toHaveProperty('imported');
    expect(rollup(store)).toMatchObject({ debates: 1, adjudicated: 1 });
    expect(buildPersonaDigest(store, A.slug)!.split('\n')).toHaveLength(2);
    store.close();
  });

  it('is pruned with its forks, as old as the newest of them', async () => {
    const store = openStore(':memory:');
    importStream(store, good[0]!);
    const wait = () => new Promise((r) => setTimeout(r, 5));
    await wait();
    await runDebate({ ...lastWordRun(MOTION, A, B), store, port: new StepLlm(), debateId: 'own' });
    await wait();
    forkWithChallenge(store, 'rec', { role_key: 'debater_b', turn_seq: 4, quote: RULE_B, text: CASE }, 'asked');
    expect(prune(store, { max_count: 1 }, Date.now())).toEqual(['own']);
    expect(prune(store, { max_count: 0 }, Date.now())).toEqual(['rec', 'asked']);
    store.close();
  });
});

describe('a copy imported before imports were marked', () => {
  // The first recording of "If your friend's novel is bad, tell them.", which no longer ships.
  const OLD = 'ac52d7dd-96af-4830-ac21-7f3e65044b44';
  const RECORDED_AT = '2026-12-28T09:04:16.507Z';
  afterEach(() => { vi.useRealTimers(); });

  /** A store that wrote this unmarked, finished debate at that moment, as the old import did. */
  function written(id: string, at: string) {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
    const store = openStore(':memory:');
    store.transact((tx) => {
      store.createDebate(tx, id, 'pending');
      for (const { event_type, actor_type, actor_id, payload } of good[0]!) {
        store.appendEvent(tx, validateEvent({ debate_id: id, event_type, actor_type, actor_id, payload } as DebateEvent));
      }
      store.setState(tx, id, 'completed');
    });
    return store;
  }

  it('does not count either: it has the id of a recording, but was written later', () => {
    const store = written(OLD, '2026-12-28T20:00:00.000Z');
    expect(store.readStream(OLD)[0]!.payload).not.toHaveProperty('imported');
    expect(rollup(store)).toEqual(aggregate([]));
    expect(buildPersonaDigest(store, A.slug)).toBeNull();
    store.close();
  });

  it.each([
    ['the original, in the database it was recorded in', OLD, RECORDED_AT],
    ['a debate that is no recording', '00000000-0000-4000-8000-000000000000', '2026-12-28T20:00:00.000Z'],
  ])('is not taken for %s', (_name, id, at) => {
    const store = written(id, at);
    expect(rollup(store)).toMatchObject({ debates: 1, adjudicated: 1 });
    expect(buildPersonaDigest(store, A.slug)).not.toBeNull();
    store.close();
  });
});

describe('a new last_word_v1 debate', () => {
  it('fits its limits with the longest words a visitor may send, and asks for one rule', () => {
    const motion = 'm'.repeat(200);
    const side = (slug: string) => ({ slug, label: 'l'.repeat(40), stance: stanceFor(motion, 'l'.repeat(40)) });
    const { format, config } = lastWordRun(motion, side('curie'), side('darwin'), 'openai/gpt-x');
    expect(Value.Check(FormatSnapshotSchema, format)).toBe(true);
    expect(format!.sides.debater_a.stance).toMatch(/one plain rule/);
    expect(new Set(Object.values(config.model))).toEqual(new Set(['openai/gpt-x']));
    expect(personaSlugs()).toEqual(['curie', 'darwin', 'nietzsche', 'socrates']);
  });

  it('runs under the plain texts, from the openings to the judge', async () => {
    const store = openStore(':memory:');
    const port = new StepLlm();
    const side = (slug: string) => ({ slug, label: slug, stance: `FOR ${slug}` });
    const run = lastWordRun('Tell them?', side('socrates'), side('nietzsche'));
    expect(run.format!.id).toBe('last_word_v3');
    await runDebate({ ...run, store, port, debateId: 'new' });
    const texts = textsOf(run.format!);
    const sent = (role: string) => port.calls.filter((c) => c.role === role);
    expect(sent('debater_a').every((c) => c.system.includes(texts.houseRules))).toBe(true);
    expect(sent('debater_b')[0]!.prompt).toContain(texts.beats[0]!.debater_b.task);
    expect(sent('debater_b').at(-1)!.prompt).toContain(texts.finalLineTask);
    const [one, two, ...advice] = sent('judge');
    expect([one, two].every((c) => c!.system === texts.judgePrompt.body && !c!.prompt.includes('"verdict"'))).toBe(true);
    expect(advice.map((c) => c.system)).toEqual([texts.advice!.system]);
    expect(advice[0]!.prompt.endsWith(texts.advice!.ask)).toBe(true);
    expect(advice.every((c) => c.reasoning === 'medium')).toBe(true);
    expect(projectPublic(store.readStream('new')).verdict).toMatchObject({ winner: 'a', toTheLoser: NOTE });
    store.close();
  });
});
