import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Type, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { CHALLENGE_TEXT_MAX } from '../events/schemas/common.js';
import { formatOf, isFork, oneLine, sameCase } from '../format/lastWord.js';
import { projectLibrary, projectPublic, type LibraryItem, type PublicDebate, type Who } from '../format/projection.js';
import type { LlmPort } from '../llm/port.js';
import { LimitedLlm } from '../play/limiter.js';
import { importStream } from '../play/recordings.js';
import { lastWordConfig, lastWordRun, personaSlugs, stanceFor } from '../play/start.js';
import { resumeDebate, runDebate } from '../protocol/engine.js';
import { forkWithChallenge } from '../protocol/fork.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

/**
 * The local server behind `debate play`: one page and a small JSON API over
 * recorded and stored `last_word_v1` debates. It answers only this computer and
 * only its own page, because with `live` a request can spend money. Everything a
 * viewer gets goes through `format/projection.ts`.
 */
export interface PlayServerOptions {
  /** 0 lets the system choose (tests). */
  port: number;
  html: string;
  recordings: StoredEvent[][];
  /** Stored debates; null when there is no database. The server closes it. */
  store: SqliteStore | null;
  /** Absent: nothing here can call a model. */
  live?: { port: LlmPort; model?: string };
}

export interface PlayServer {
  url: string;
  close(): Promise<void>;
}

const HOST = '127.0.0.1';
const BODY_MAX = 4096;
/** How many request ids are remembered. */
const REQUESTS_MAX = 1000;
const INTERRUPTED = 'This debate was interrupted. It can be picked up where it stopped.';

/** A request that is turned down, with the sentence the visitor reads. */
class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const notFound = () => new Refusal(404, 'There is no such debate here.');
const notLive = () => new Refusal(403, 'This server only plays what is already written. Start it with --live to write something new.');

const PersonSchema = Type.Object(
  { slug: Type.Union(personaSlugs().map((s) => Type.Literal(s))), label: Type.String({ minLength: 1, maxLength: 40 }) },
  { additionalProperties: false },
);
const CreateSchema = Type.Object(
  {
    motion: Type.String({ minLength: 5, maxLength: 200 }), a: PersonSchema, b: PersonSchema,
    /** Chosen by the page: the same one again is the same request sent twice. */
    requestId: Type.Optional(Type.String({ pattern: '^[A-Za-z0-9-]{8,64}$' })),
  },
  { additionalProperties: false },
);
const ChallengeSchema = Type.Object(
  {
    who: Type.Union([Type.Literal('a'), Type.Literal('b')]),
    turnSeq: Type.Integer({ minimum: 1 }),
    text: Type.String({ minLength: 1, maxLength: CHALLENGE_TEXT_MAX }),
  },
  { additionalProperties: false },
);
/** `pickup`: only continue what broke off, never pass a move that is waiting. */
const PassSchema = Type.Object({ pickup: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
type Create = { motion: string; a: { slug: string; label: string }; b: { slug: string; label: string }; requestId?: string };
type ChallengeBody = { who: Who; turnSeq: number; text: string };

const COMPLAINTS: Record<string, string> = {
  '/motion': 'Give them something to argue about, in 5 to 200 characters.',
  '/a/label': 'Each side needs a few words, 40 characters at most.',
  '/b/label': 'Each side needs a few words, 40 characters at most.',
  '/a/slug': 'Pick two people from the list.',
  '/b/slug': 'Pick two people from the list.',
  '/text': `Write a case of 1 to ${CHALLENGE_TEXT_MAX} characters.`,
};

function check<T>(schema: TSchema, body: unknown): T {
  const issue = Value.Errors(schema, body).First();
  if (issue) throw new Refusal(400, COMPLAINTS[issue.path] ?? 'That request is not one this server knows.');
  return body as T;
}

/** The page is one file, so its own script and style are allowed by their hashes.
 *  Style attributes cannot be hashed; they can colour the page, not run or load anything. */
function pagePolicy(html: string): string {
  const hashes = (tag: string) =>
    [...html.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))]
      .map((m) => `'sha256-${createHash('sha256').update(m[1]!.replace(/\r\n?/g, '\n')).digest('base64')}'`)
      .join(' ') || "'none'";
  return [
    "default-src 'none'", `script-src ${hashes('script')}`, `style-src ${hashes('style')}`, "style-src-attr 'unsafe-inline'",
    "connect-src 'self'", 'img-src data:', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; ');
}

/** Read a JSON body. Every string is reduced to one line, as it will be stored. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new Refusal(415, 'This server only takes JSON.');
  const chunks: Buffer[] = [];
  let size = 0;
  // The connection must survive a refusal, or the visitor never reads the reason.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_MAX) throw new Refusal(413, 'That is too long.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf-8'), (_key, value: unknown) => (typeof value === 'string' ? oneLine(value) : value));
  } catch {
    throw new Refusal(400, 'That request could not be read.');
  }
}

/** Build and start the server. Rejects when the port cannot be opened. */
export async function servePlay({ port, html, recordings, store, live }: PlayServerOptions): Promise<PlayServer> {
  const stopping = new AbortController();
  const recorded = new Map(recordings.map((events) => [events[0]!.debate_id, events]));
  const running = new Map<string, Promise<void>>();
  /** What every run is driven with. */
  const driver = live && store ? { store, port: new LimitedLlm(live.port), signal: stopping.signal } : null;
  /** What a challenge or a pass runs with, whatever the debate was recorded or started with. */
  const config = live ? lastWordConfig(live.model) : undefined;
  /** The debate each `requestId` started, oldest first. */
  const requests = new Map<string, string>();

  /** One runner per debate, in the background; the engine records how it ends. */
  function run(id: string, go: () => Promise<unknown>): void {
    if (running.has(id)) return;
    const ended = go().then(() => {}, (error: unknown) => {
      console.error(`debate ${id} stopped: ${error instanceof Error ? error.message : String(error)}`);
    });
    running.set(id, ended.finally(() => running.delete(id)));
  }

  const reachedFloor = (id: string): boolean => {
    const events = store!.readStream(id);
    return isFork(events) || events.some((e) => e.event_type === 'floor_prepared');
  };
  /** Pick a stored debate up where it stopped. Before the floor it still stops there. */
  const carryOn = (id: string): void =>
    run(id, () => resumeDebate({ ...driver!, config, debateId: id, stopAtFloor: !reachedFloor(id) }));

  /** A stream nobody drives would look as if it were being written for ever. */
  const honest = <T extends { id: string; status: PublicDebate['status'] }>(d: T): T =>
    driver && !recorded.has(d.id) && d.status === 'running' && !running.has(d.id) ? { ...d, status: 'failed' } : d;

  function view(id: string): PublicDebate {
    const events = recorded.get(id) ?? store?.readStream(id) ?? [];
    if (!formatOf(events)) throw notFound();
    const seen = projectPublic(events, recorded.has(id));
    const shown = honest(seen);
    return shown === seen ? seen : { ...shown, failure: INTERRUPTED };
  }

  /** Recorded debates in file order, then stored ones, newest first. */
  function library(): LibraryItem[] {
    const stored = (store?.listDebates() ?? []).filter((row) => !recorded.has(row.id)).map((row) => store!.readStream(row.id)).filter((events) => events.length > 0); // empty: pruned meanwhile
    const items = projectLibrary([...recordings, ...stored]).map((item) => honest({ ...item, recorded: recorded.has(item.id) }));
    return [...items.filter((i) => i.recorded), ...items.filter((i) => !i.recorded).reverse()];
  }

  function create({ motion, a, b, requestId }: Create): { id: string } {
    const earlier = requestId === undefined ? undefined : requests.get(requestId);
    if (earlier !== undefined) return { id: earlier };
    if (a.slug === b.slug) throw new Refusal(400, 'Pick two different people.');
    const id = randomUUID();
    if (requestId !== undefined) {
      requests.set(requestId, id);
      if (requests.size > REQUESTS_MAX) requests.delete(requests.keys().next().value!);
    }
    const side = (s: Create['a']) => ({ ...s, stance: stanceFor(motion, s.label) });
    const params = lastWordRun(motion, side(a), side(b), live!.model);
    run(id, () => runDebate({ ...params, ...driver!, debateId: id, stopAtFloor: true }));
    return { id };
  }

  function challenge(id: string, { who, turnSeq, text }: ChallengeBody): { id: string } {
    const parent = view(id);
    if (parent.parentId !== null) throw new Refusal(409, 'This one has already had its question. Ask the original debate.');
    const known = library().find((i) => i.id === id)!.timelines.find((t) => t.challenge?.who === who && sameCase(t.challenge.text, text));
    if (known) {
      if (driver && !recorded.has(known.id) && view(known.id).status !== 'completed') carryOn(known.id);
      return { id: known.id };
    }
    if (!driver) throw notLive();
    const option = parent.floor.find((o) => o.who === who && o.turnSeq === turnSeq);
    if (!option) throw new Refusal(409, 'There is no sentence of theirs to ask about.');
    if (recorded.has(id)) importStream(driver.store, recorded.get(id)!);
    // From the lookup above to here nothing waits, so a double click finds this fork.
    const fork = forkWithChallenge(
      driver.store, id, { role_key: who === 'a' ? 'debater_a' : 'debater_b', turn_seq: turnSeq, quote: option.quote, text }, randomUUID(), config,
    );
    carryOn(fork);
    return { id: fork };
  }

  function pass(id: string, pickup = false): Record<string, never> {
    const { status } = view(id);
    if (status === 'completed' || (pickup && status === 'awaiting_move')) return {};
    if (!driver) throw notLive();
    if (running.has(id) && !reachedFloor(id)) throw new Refusal(409, 'They are still giving their openings.');
    carryOn(id);
    return {};
  }

  const address = () => (server.address() as AddressInfo).port;
  const csp = pagePolicy(html);

  async function answer(req: IncomingMessage): Promise<{ page: true } | { json: unknown }> {
    // A page elsewhere can point its own name at this address; it cannot fake these two headers.
    const host = (req.headers.host ?? '').toLowerCase();
    if (host !== `${HOST}:${address()}` && host !== `localhost:${address()}`) throw new Refusal(403, 'This server only answers this computer.');
    const path = (req.url ?? '/').split('?')[0]!;
    const [, id, action] = /^\/api\/debates\/([\w-]{1,100})(?:\/(challenge|pass))?$/.exec(path) ?? [];

    if (req.method === 'GET') {
      if (path === '/' || path === '/index.html') return { page: true };
      if (path === '/api/library') return { json: { live: driver !== null, items: library() } };
      if (id && !action) return { json: view(id) };
    } else if (req.method === 'POST') {
      if (req.headers.origin?.toLowerCase() !== `http://${host}`) throw new Refusal(403, 'Only the page of this server may ask for that.');
      const body = await readJson(req);
      if (path === '/api/debates') {
        if (!driver) throw notLive();
        return { json: create(check<Create>(CreateSchema, body)) };
      }
      if (id && action === 'challenge') return { json: challenge(id, check<ChallengeBody>(ChallengeSchema, body)) };
      if (id && action === 'pass') {
        return { json: pass(id, check<{ pickup?: boolean }>(PassSchema, body).pickup) };
      }
    }
    throw new Refusal(404, 'There is nothing at this address.');
  }

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, type: string, body: string, extra: Record<string, string> = {}) => {
      res.writeHead(status, {
        'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin', ...extra,
      });
      res.end(body);
    };
    answer(req).then(
      (reply) => ('page' in reply
        ? send(200, 'text/html', html, { 'Content-Security-Policy': csp })
        : send(200, 'application/json', JSON.stringify(reply.json))),
      (error: unknown) => {
        const refusal = error instanceof Refusal ? error : null;
        if (!refusal && !stopping.signal.aborted) console.error(error);
        // The rest of a refused body is never read, so the connection cannot be used again.
        send(refusal?.status ?? 500, 'application/json', JSON.stringify({ error: refusal?.message ?? 'Something went wrong here. The terminal says what.' }), { Connection: 'close' });
      },
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });
  return {
    url: `http://${HOST}:${address()}/`,
    // A run in progress is cut off where its stream ends and can be picked up later.
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      stopping.abort();
      await Promise.all([closed, ...running.values()]);
      store?.close();
    },
  };
}
