import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { DebateEvent, DebateStartedPayload } from '../events/types.js';
import { validateEvent, type ValidatedEvent } from '../events/validate.js';
import { BEATS, FLOOR_AFTER_ROUND } from '../format/lastWord.js';
import { projectPublic, type PublicDebate } from '../format/projection.js';
import { deriveState } from '../replay/reconstruct.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

/**
 * Recorded debates: `recordings/*.json`, one file per debate with its forks, as
 * the event streams they were stored as. The first stream is the debate without
 * an interruption.
 */
export const RECORDINGS_DIR = fileURLToPath(new URL('../../recordings/', import.meta.url));

const RecordingSchema = Type.Object(
  {
    streams: Type.Array(
      Type.Array(
        Type.Object(
          {
            debate_id: Type.String({ minLength: 1 }),
            sequence_number: Type.Integer({ minimum: 1 }),
            event_type: Type.String(),
            actor_type: Type.String(),
            actor_id: Type.Union([Type.String(), Type.Null()]),
            payload: Type.Unknown(),
            created_at: Type.String({ minLength: 1 }),
          },
          { additionalProperties: false },
        ),
        { minItems: 1 },
      ),
      { minItems: 1 },
    ),
  },
  { additionalProperties: false },
);

/** Only a debate that was argued and judged to the end is worth keeping. */
export const isFinished = (d: PublicDebate): boolean => d.status === 'completed' && d.verdict !== null;

/** The stored event as the validator and the store want it: a fresh object, no position. */
const revalidate = (e: StoredEvent): ValidatedEvent =>
  validateEvent({ debate_id: e.debate_id, event_type: e.event_type, actor_type: e.actor_type, actor_id: e.actor_id, payload: e.payload } as DebateEvent);

/** Refuse a finished debate the page could not play: a speech is missing, or something
 *  points at a sentence that is not there. */
function assertShowable(d: PublicDebate, name: string): void {
  if ((d.parentId === null) !== (d.challenge === null)) throw new Error(`${name} must have a question exactly when it belongs to another debate`);
  const wanted = BEATS.flatMap((round) => [`a ${round.debater_a.beat}`, `b ${round.debater_b.beat}`]);
  if (d.challenge) wanted.splice(2 * FLOOR_AFTER_ROUND, 0, `${d.challenge.who} held`);
  if (!isDeepStrictEqual(d.turns.map((t) => `${t.who} ${t.beat}`), wanted)) throw new Error(`${name} does not have every speech of a debate`);
  if (!d.finals) throw new Error(`${name} does not have both last lines`);
  for (const q of [...d.floor, d.challenge, d.verdict?.turningPoint, d.verdict?.bestLine]) {
    const turn = q && d.turns.find((t) => t.seq === q.turnSeq);
    if (q && (!turn?.text.includes(q.quote) || ('who' in q && q.who !== turn.who))) throw new Error(`${name} has a quote that nobody said`);
  }
}

/** Check a parsed recording file and return its streams. Throws on the first problem. */
export function parseRecording(raw: unknown): StoredEvent[][] {
  const issue = Value.Errors(RecordingSchema, raw).First();
  if (issue) throw new Error(`${issue.path || '/'} ${issue.message}`);
  const { streams } = raw as { streams: StoredEvent[][] };
  const root = streams[0]![0]!.debate_id;
  const seen = new Set<string>();
  for (const [n, events] of streams.entries()) {
    const id = events[0]!.debate_id;
    events.forEach((e, i) => {
      if (e.debate_id !== id || e.sequence_number !== i + 1) throw new Error(`stream ${n + 1} is not one debate in order`);
      revalidate(e);
    });
    const view = projectPublic(events);
    if (seen.has(id)) throw new Error(`debate ${id} is in it twice`);
    if (view.parentId !== (n === 0 ? null : root)) throw new Error(`stream ${n + 1} does not belong to the first`);
    if (!isFinished(view)) throw new Error(`stream ${n + 1} was not finished`);
    assertShowable(view, `stream ${n + 1}`);
    seen.add(id);
  }
  return streams;
}

/** Every recorded stream, file by file in name order. A broken file is reported and left out. */
export function loadRecordings(dir: string = RECORDINGS_DIR, warn: (message: string) => void = (m) => console.error(m)): StoredEvent[][] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const all: StoredEvent[][] = [];
  const ids = new Set<string>();
  for (const file of files) {
    try {
      const streams = parseRecording(JSON.parse(readFileSync(join(dir, file), 'utf-8')));
      const twice = streams.find((s) => ids.has(s[0]!.debate_id));
      if (twice) throw new Error(`debate ${twice[0]!.debate_id} is already in another file`);
      for (const s of streams) ids.add(s[0]!.debate_id);
      all.push(...streams);
    } catch (error) {
      warn(`skipped the recording ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return all;
}

/** Copy a recorded stream into a database, so it can be forked there. Its start is
 *  marked `imported`; nothing else changes. Does nothing when the debate is there already. */
export function importStream(store: SqliteStore, events: StoredEvent[]): void {
  const id = events[0]!.debate_id;
  if (store.readState(id) !== null) return;
  const copies = events.map((e) => revalidate(
    e.event_type === 'debate_started' ? { ...e, payload: { ...(e.payload as DebateStartedPayload), imported: true } } : e,
  ));
  store.transact((tx) => {
    store.createDebate(tx, id, 'pending');
    for (const event of copies) store.appendEvent(tx, event);
    store.setState(tx, id, deriveState(events));
  });
}
