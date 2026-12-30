import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FloorPreparedPayload } from '@/events/types.js';
import type { StoredEvent } from '@/store/sqlite.js';
import { openStore } from '@/store/sqlite.js';
import { importStream, loadRecordings, parseRecording } from '@/play/recordings.js';
import { FormatSnapshotSchema } from '@/events/schemas/common.js';
import { Value } from '@sinclair/typebox/value';
import { lastWordRun, personaSlugs, stanceFor } from '@/play/start.js';
import { textsOf } from '@/format/lastWord.js';
import { projectPublic } from '@/format/projection.js';
import { runDebate } from '@/protocol/engine.js';
import { NOTE, StepLlm } from '../format/_helpers.js';
import { eventCount, recording } from './_helpers.js';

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
    expect(loadRecordings(undefined, (m) => warnings.push(m))).toHaveLength(41);
    expect(warnings).toEqual([]);
  });

  it('imports a stream once, unchanged', () => {
    const store = openStore(':memory:');
    importStream(store, good[0]!);
    importStream(store, good[0]!);
    expect(store.readState('rec')).toBe('completed');
    expect(eventCount(store)).toBe(good[0]!.length);
    expect(store.readStream('rec').map((e) => [e.event_type, e.actor_type, e.payload])).toEqual(good[0]!.map((e) => [e.event_type, e.actor_type, e.payload]));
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
    expect(run.format!.id).toBe('last_word_v2');
    await runDebate({ ...run, store, port, debateId: 'new' });
    const texts = textsOf(run.format!);
    const sent = (role: string) => port.calls.filter((c) => c.role === role);
    expect(sent('debater_a').every((c) => c.system.includes(texts.houseRules))).toBe(true);
    expect(sent('debater_b')[0]!.prompt).toContain(texts.beats[0]!.debater_b.task);
    expect(sent('debater_b').at(-1)!.prompt).toContain(texts.finalLineTask);
    const [one, two, ...advice] = sent('judge');
    expect([one, two].every((c) => c!.system === texts.judgePrompt.body && !c!.prompt.includes('"verdict"'))).toBe(true);
    const { draft, choose, pick } = texts.advice!;
    expect(advice.map((c) => c.system)).toEqual([draft, draft, choose, choose, pick].map((step) => step.system));
    expect(advice.every((c) => c.reasoning === 'low')).toBe(true);
    expect(projectPublic(store.readStream('new')).verdict).toMatchObject({ winner: 'a', toTheLoser: NOTE });
    store.close();
  });
});
