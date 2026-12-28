import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredEvent } from '@/store/sqlite.js';
import { openStore } from '@/store/sqlite.js';
import { importStream, loadRecordings, parseRecording } from '@/play/recordings.js';
import { FormatSnapshotSchema } from '@/events/schemas/common.js';
import { Value } from '@sinclair/typebox/value';
import { lastWordRun, personaSlugs, stanceFor } from '@/play/start.js';
import { eventCount, recording } from './_helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'recordings-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const copy = (s: StoredEvent[][]): StoredEvent[][] => structuredClone(s);
const good = await recording();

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
    ['a debate without the format', (s) => { delete (s[0]![0]!.payload as { format?: unknown }).format; return { streams: s }; }, /last_word_v1/],
  ])('refuses %s', (_name, breakIt, why) => {
    expect(() => parseRecording(breakIt(copy(good)))).toThrow(why);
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
});
