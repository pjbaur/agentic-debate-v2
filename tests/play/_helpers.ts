import { request } from 'node:http';
import { lastWordRun } from '@/play/start.js';
import { resumeDebate, runDebate } from '@/protocol/engine.js';
import { forkWithChallenge } from '@/protocol/fork.js';
import { openStore, type SqliteStore, type StoredEvent } from '@/store/sqlite.js';
import { CASE, RULE_B, StepLlm } from '../format/_helpers.js';

export const MOTION = 'If the novel is bad, tell them.';
export const A = { slug: 'socrates', label: 'Tell them', stance: 'Argue FOR telling.' };
export const B = { slug: 'nietzsche', label: 'Let them dream', stance: 'Argue AGAINST telling.' };

/** A finished debate called `rec` and its finished fork `rec-b1` on CASE, as recorded streams. */
export async function recording(id = 'rec'): Promise<StoredEvent[][]> {
  const store = openStore(':memory:');
  const port = new StepLlm();
  await runDebate({ ...lastWordRun(MOTION, A, B), store, port, debateId: id });
  forkWithChallenge(store, id, { role_key: 'debater_b', turn_seq: 4, quote: RULE_B, text: CASE }, `${id}-b1`);
  await resumeDebate({ store, port, debateId: `${id}-b1` });
  const streams = [store.readStream(id), store.readStream(`${id}-b1`)];
  store.close();
  return streams;
}

export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: any;
}

/** One request to a local server, with any header a browser would not let a page forge. */
export function send(url: string, method: string, path: string, body?: unknown, headers: Record<string, string | undefined> = {}): Promise<Reply> {
  const at = new URL(url);
  const all: Record<string, string | undefined> = { ...(method === 'POST' ? { origin: at.origin, 'content-type': 'application/json' } : {}), ...headers };
  return new Promise((resolve, reject) => {
    const req = request({ host: at.hostname, port: at.port, method, path, headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string> }, (res) => {
      let text = '';
      res.setEncoding('utf-8').on('data', (c: string) => { text += c; }).on('end', () => {
        let json: unknown = null;
        try { json = JSON.parse(text); } catch { /* the page */ }
        resolve({ status: res.statusCode!, headers: res.headers, body: text, json });
      });
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}

/** Wait until `ready` returns something. */
export async function until<T>(ready: () => Promise<T | false | null | undefined> | T | false | null | undefined): Promise<T> {
  for (let i = 0; i < 1000; i++) {
    const value = await ready();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('it never happened');
}

export const eventCount = (store: SqliteStore): number => store.listDebates().reduce((n, d) => n + store.readStream(d.id).length, 0);
