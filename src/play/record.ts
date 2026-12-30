import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { DebateCompletedPayload, DebateFailedPayload, DebateStartedPayload, FinalResultRecordedPayload, FloorPreparedPayload, JudgeEvaluationFailedPayload } from '../events/types.js';
import { formatOf, isFork, sameCase } from '../format/lastWord.js';
import { projectPublic, type PublicDebate } from '../format/projection.js';
import type { LlmPort } from '../llm/port.js';
import { rejudgeDebate, resumeDebate, runDebate } from '../protocol/engine.js';
import { forkWithChallenge } from '../protocol/fork.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';
import { LimitedLlm, MAX_CALLS_IN_FLIGHT } from './limiter.js';
import { isFinished } from './recordings.js';
import { lastWordRun } from './start.js';

const SideSchema = Type.Object({ slug: Type.String({ minLength: 1 }), label: Type.String({ minLength: 1 }), stance: Type.String({ minLength: 1 }) });
const DilemmaSchema = Type.Object({ id: Type.String({ pattern: '^[a-z0-9-]+$' }), motion: Type.String({ minLength: 1 }), a: SideSchema, b: SideSchema });
const DilemmasSchema = Type.Object({ dilemmas: Type.Array(DilemmaSchema, { minItems: 1 }) });
type Dilemma = Static<typeof DilemmaSchema>;

/** Read a dilemmas file. Other keys (notes, guides) are ignored. */
export function loadDilemmas(path: string): Dilemma[] {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
  const issue = Value.Errors(DilemmasSchema, raw).First();
  if (issue) throw new Error(`${path}: ${issue.path || '/'} ${issue.message}`);
  return (raw as Static<typeof DilemmasSchema>).dilemmas;
}

export interface RecordOptions {
  dilemmas: Dilemma[];
  /** Record these ids only. */
  only?: string[];
  outDir: string;
  store: SqliteStore;
  port: LlmPort;
  model?: string;
  log: (line: string) => void;
}

/**
 * Record each dilemma with every question its floor offers, one file per dilemma,
 * named so that the files sort in the order of the list. The database is the
 * memory: what is finished there is not asked for again, what is not is continued.
 * Returns whether everything was finished.
 */
export async function recordDilemmas(o: RecordOptions): Promise<boolean> {
  const unknown = o.only?.filter((id) => !o.dilemmas.some((d) => d.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`no dilemma called ${unknown.join(', ')}`);
  // Found before anything is paid for, not when the first file is written.
  if (existsSync(o.outDir) && !statSync(o.outDir).isDirectory()) throw new Error(`--out ${o.outDir} is a file, not a folder`);
  const job = { ...o, port: new LimitedLlm(o.port) };
  let complete = true;
  for (const [i, dilemma] of o.dilemmas.entries()) {
    if (o.only && !o.only.includes(dilemma.id)) continue;
    const file = join(o.outDir, `${String(i + 1).padStart(2, '0')}-${dilemma.id}.json`);
    if (!(await recordOne(job, dilemma, file))) complete = false;
  }
  return complete;
}

/** An event as a recording shows it. An earlier attempt may have failed with whatever a
 *  provider or a model wrote, which is not for the public; the database keeps it. */
function forExport(e: StoredEvent): StoredEvent {
  if (e.event_type === 'debate_failed') return { ...e, payload: { ...(e.payload as DebateFailedPayload), reason: 'A call to a model failed.' } };
  if (e.event_type === 'final_result_recorded') {
    const { advice_error: _error, ...payload } = e.payload as FinalResultRecordedPayload;
    return { ...e, payload };
  }
  if (e.event_type === 'judge_evaluation_failed') {
    return { ...e, payload: { ...(e.payload as JudgeEvaluationFailedPayload), error_message: 'The judge gave no usable verdict.' } };
  }
  return e;
}

/** How many of this same debate a recording file holds; 0 when it holds another
 *  one (its motion or model has changed since) or there is none. */
function keptStreams(file: string, params: ReturnType<typeof lastWordRun>): number {
  try {
    const { streams } = JSON.parse(readFileSync(file, 'utf-8')) as { streams: StoredEvent[][] };
    const p = streams[0]![0]!.payload as DebateStartedPayload;
    return p.topic === params.topic && isDeepStrictEqual([p.format, p.config.model], [params.format, params.config.model]) ? streams.length : 0;
  } catch {
    return 0;
  }
}

async function recordOne({ store, port, model, log, outDir }: RecordOptions, dilemma: Dilemma, file: string): Promise<boolean> {
  const params = lastWordRun(dilemma.motion, dilemma.a, dilemma.b, model);
  const view = (id: string): PublicDebate => projectPublic(store.readStream(id));
  const streams = store.listDebates().map((row) => store.readStream(row.id)).filter((events) => formatOf(events));

  // The same debate from an earlier run. One whose floor came back empty has no
  // questions to record, so it is left behind and the dilemma starts afresh.
  const earlier = streams.find((events) => {
    const p = events.find((e) => e.event_type === 'debate_started')!.payload as DebateStartedPayload;
    const floor = events.find((e) => e.event_type === 'floor_prepared')?.payload as FloorPreparedPayload | undefined;
    return !isFork(events) && floor?.options.length !== 0 && p.topic === params.topic
      && isDeepStrictEqual([p.format, p.config.model], [params.format, params.config.model]);
  });
  const root = earlier?.[0]!.debate_id ?? randomUUID();
  try {
    if (!earlier) await runDebate({ ...params, store, port, debateId: root, stopAtFloor: true });
    else if (!earlier.some((e) => e.event_type === 'floor_prepared')) await resumeDebate({ store, port, debateId: root, stopAtFloor: true });
  } catch (error) {
    log(`${dilemma.id}: stopped before the floor: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
  const { floor, failure } = view(root);
  if (floor.length === 0) {
    log(`${dilemma.id}: ${failure ?? 'nobody said a sentence that could be questioned.'}`);
    return false;
  }

  const timelines = new Map([[root, 'no question']]);
  for (const { who, turnSeq, quote, cases } of floor) {
    for (const [n, text] of cases.entries()) {
      // The same case twice is one question, and would be paid for twice.
      if (cases.findIndex((c) => sameCase(c, text)) < n) continue;
      const known = streams.find((events) => {
        const { id, parentId, challenge } = projectPublic(events);
        return id !== root && parentId === root && challenge?.who === who && sameCase(challenge.text, text);
      });
      const role_key = who === 'a' ? 'debater_a' as const : 'debater_b' as const;
      const id = known?.[0]!.debate_id ?? forkWithChallenge(store, root, { role_key, turn_seq: turnSeq, quote, text });
      timelines.set(id, `question ${who}${n + 1}`);
    }
  }

  const finish = async (id: string): Promise<void> => {
    const name = `${dilemma.id}, ${timelines.get(id)!}`;
    if (isFinished(view(id))) return log(`${name}: already finished`);
    const start = Date.now();
    let problem: string | null = null;
    try {
      // Argued to the end without a usable verdict: only the judge is asked again.
      await (store.readState(id) === 'completed' ? rejudgeDebate : resumeDebate)({ store, port, debateId: id });
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    const now = view(id);
    if (!isFinished(now)) return log(`${name}: NOT finished: ${problem ?? now.failure}`);
    const stance = now.turns.find((t) => t.beat === 'held')?.stance ?? 'no stance';
    const winner = now.verdict!.winner ? now.cast[now.verdict!.winner].name : 'nobody';
    const events = store.readStream(id);
    const { usage_summary } = events.at(-1)!.payload as DebateCompletedPayload;
    const { advice_model: other, advice_error: why } = (events.filter((e) => e.event_type === 'final_result_recorded').at(-1)!.payload as FinalResultRecordedPayload);
    log(`${name}: ${stance}, winner ${winner}, ${Math.round((Date.now() - start) / 1000)} s, ${usage_summary.llm_call_count} calls${other ? `, words to the loser by ${other}${why ? `, because: ${why}` : ''}` : ''}`);
  };
  const queue = [...timelines.keys()];
  await Promise.all(Array.from({ length: MAX_CALLS_IN_FLIGHT }, async () => {
    for (let id = queue.shift(); id; id = queue.shift()) await finish(id);
  }));

  // The debate without a question comes first and carries the rest.
  const done: StoredEvent[][] = [...timelines.keys()].filter((id) => isFinished(view(id))).map((id) => store.readStream(id));
  // A run on a new database can finish less than the file holds: that was paid for too.
  const kept = keptStreams(file, params);
  if (done.length < kept) {
    log(`${dilemma.id}: ${file} already holds ${kept} finished debates and this run has ${done.length}: left as it is.`);
    return done.length === timelines.size; // nothing of this run is missing: running it again changes nothing
  }
  if (done[0]?.[0]!.debate_id === root) {
    mkdirSync(outDir, { recursive: true });
    // Written beside it and moved into place, so a half-written file is never read and a link is replaced, not followed.
    const next = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(next, `${JSON.stringify({ streams: done.map((events) => events.map(forExport)) }, null, 1)}\n`, { flag: 'wx' });
      renameSync(next, file);
    } finally {
      rmSync(next, { force: true });
    }
  }
  return done.length === timelines.size;
}
